/** IndexedDB 持久化：工程正式稿与待采用稿分键存放 */

import type { Project } from '../model/types';
import type { TakeSnapshot } from '../model/recording';

const DB_NAME = 'score-workbench-db';
const DB_VERSION = 1;
const STORE = 'kv';
const PROJECT_KEY = 'project:current';
const DRAFT_KEY = 'project:draft';
const TAKES_KEY = 'recording:takes';

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function put(key: string, value: unknown): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  }).finally(() => db.close());
}

async function get<T>(key: string): Promise<T | undefined> {
  const db = await openDB();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export const storage = {
  async saveProject(project: Project): Promise<void> {
    await put(PROJECT_KEY, project);
  },
  async loadProject(): Promise<Project | undefined> {
    return get<Project>(PROJECT_KEY);
  },
  async saveDraft(project: Project): Promise<void> {
    await put(DRAFT_KEY, project);
  },
  async loadDraft(): Promise<Project | undefined> {
    return get<Project>(DRAFT_KEY);
  },
  async clearDraft(): Promise<void> {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(DRAFT_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    }).finally(() => db.close());
  },
  async reset(): Promise<void> {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    }).finally(() => db.close());
  },
  /** 录制轮次快照（原录制保持可查看；刷新后仍能整轮撤销） */
  async saveTakes(takes: TakeSnapshot[]): Promise<void> {
    await put(TAKES_KEY, takes);
  },
  async loadTakes(): Promise<TakeSnapshot[]> {
    const v = await get<TakeSnapshot[]>(TAKES_KEY);
    return Array.isArray(v) ? v : [];
  },
};

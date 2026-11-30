/** 工作台状态钩子：撤销历史、IndexedDB 持久化、播放中编辑的待采用稿 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AudioEngine } from '../audio/AudioEngine';
import { ProjectHistory } from '../model/history';
import { buildSampleProject } from '../model/sampleProject';
import { storage } from '../storage/idb';
import type { Project } from '../model/types';

export interface WorkbenchStatus {
  playing: boolean;
  paused: boolean;
  currentTick: number;
  activeSourceIds: string[];
  /** 当前播放序列是否对应已采用工程（false = 存在待采用稿） */
  adopted: boolean;
}

export function useWorkbench() {
  const historyRef = useRef<ProjectHistory | null>(null);
  const engineRef = useRef<AudioEngine | null>(null);
  const [engine, setEngine] = useState<AudioEngine | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState<WorkbenchStatus>({
    playing: false,
    paused: false,
    currentTick: 0,
    activeSourceIds: [],
    adopted: true,
  });
  const [draftNotice, setDraftNotice] = useState(false);

  // 初始化：优先恢复待采用稿，其次正式稿，否则载入虚构谱例
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const draft = await storage.loadDraft();
      const saved = await storage.loadProject();
      const initial = draft ?? saved ?? buildSampleProject();
      if (cancelled) return;
      if (draft) {
        await storage.saveProject(draft);
        await storage.clearDraft();
        setDraftNotice(true);
      } else if (!saved) {
        // 首次进入：把内置虚构谱例落库，保证重开一致
        await storage.saveProject(initial);
      }
      historyRef.current = new ProjectHistory(initial);
      engineRef.current = new AudioEngine({
        onTick: (tick, ids) =>
          setStatus((s) => ({ ...s, currentTick: tick, activeSourceIds: ids })),
        onEnded: () => {
          // 自然结束：待采用稿随本次播放会话结束而转正
          const h = historyRef.current;
          if (h) {
            void storage.saveProject(h.value);
            void storage.clearDraft();
          }
          setStatus({ playing: false, paused: false, currentTick: 0, activeSourceIds: [], adopted: true });
        },
      });
      setEngine(engineRef.current);
      setProject(initial);
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
      engineRef.current?.dispose();
    };
  }, []);

  /** 编辑落库策略：播放/暂停（非 idle）时进入待采用稿，idle 时直接写正式稿 */
  const persistEdit = useCallback((next: Project) => {
    const engine = engineRef.current;
    if (engine && !engine.isIdle) {
      engine.markPendingAdoption();
      setStatus((s) => ({ ...s, adopted: false }));
      void storage.saveDraft(next);
    } else {
      void storage.saveProject(next);
    }
  }, []);

  /** 应用一次编辑；播放中进入待采用稿，不干扰当前发声序列 */
  const apply = useCallback((mutator: (p: Project) => Project | null) => {
    const h = historyRef.current;
    if (!h) return;
    const next = mutator(h.value);
    if (!next || next === h.value) return;
    const committed = h.commit(next);
    setProject(structuredClone(committed));
    persistEdit(committed);
  }, [persistEdit]);

  const undo = useCallback(() => {
    const h = historyRef.current;
    if (!h || !h.canUndo) return;
    const prev = h.undo();
    setProject(structuredClone(prev));
    persistEdit(prev);
  }, [persistEdit]);

  const redo = useCallback(() => {
    const h = historyRef.current;
    if (!h || !h.canRedo) return;
    const next = h.redo();
    setProject(structuredClone(next));
    persistEdit(next);
  }, [persistEdit]);

  const play = useCallback(() => {
    const engine = engineRef.current;
    const h = historyRef.current;
    if (!engine || !h) return;
    engine.play(h.value);
    setStatus((s) => ({ ...s, playing: true, paused: false, adopted: true }));
  }, []);

  const pause = useCallback(() => {
    const engine = engineRef.current;
    const h = historyRef.current;
    if (!engine || !h) return;
    const tick = engine.pause(h.value);
    setStatus((s) => ({ ...s, playing: false, paused: true, currentTick: tick, activeSourceIds: [] }));
  }, []);

  const stop = useCallback(() => {
    const engine = engineRef.current;
    const pending = engine ? !engine.usesAdoptedProject : false;
    engine?.stop();
    // 停止即结束本次播放会话：待采用稿转正，避免旧草稿在下次打开时覆盖正式稿
    if (pending) {
      const h = historyRef.current;
      if (h) {
        void storage.saveProject(h.value);
        void storage.clearDraft();
      }
    }
    setStatus((s) => ({ ...s, playing: false, paused: false, currentTick: 0, activeSourceIds: [], adopted: true }));
  }, []);

  const seek = useCallback((tick: number) => {
    const engine = engineRef.current;
    const h = historyRef.current;
    if (!engine || !h) return;
    engine.seek(h.value, tick);
    setStatus((s) => ({
      ...s,
      playing: false,
      paused: true,
      currentTick: tick,
      activeSourceIds: engine.isPlaying ? s.activeSourceIds : [],
    }));
  }, []);

  const loadSample = useCallback(() => {
    const p = buildSampleProject();
    historyRef.current = new ProjectHistory(p);
    engineRef.current?.stop();
    setProject(structuredClone(p));
    setStatus({ playing: false, paused: false, currentTick: 0, activeSourceIds: [], adopted: true });
    void storage.saveProject(p);
    void storage.clearDraft();
  }, []);

  const resetAll = useCallback(async () => {
    await storage.reset();
    const p = buildSampleProject();
    historyRef.current = new ProjectHistory(p);
    engineRef.current?.stop();
    setProject(structuredClone(p));
    setStatus({ playing: false, paused: false, currentTick: 0, activeSourceIds: [], adopted: true });
    setDraftNotice(false);
  }, []);

  const canUndo = historyRef.current?.canUndo ?? false;
  const canRedo = historyRef.current?.canRedo ?? false;

  const memo = useMemo(
    () => ({ project, loaded, status, draftNotice, canUndo, canRedo, engine, apply, undo, redo, play, pause, stop, seek, loadSample, resetAll }),
    [project, loaded, status, draftNotice, canUndo, canRedo, engine, apply, undo, redo, play, pause, stop, seek, loadSample, resetAll],
  );
  return memo;
}

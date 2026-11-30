import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildSampleProject } from '../model/sampleProject';
import { collectSoundedItems } from '../model/project';
import { layoutProject } from '../model/layout';
import { storage } from './idb';

describe('IndexedDB 持久化', () => {
  beforeEach(async () => {
    await storage.reset();
  });

  it('正式稿保存后可重新载入，内容一致', async () => {
    const p = buildSampleProject();
    await storage.saveProject(p);
    const loaded = await storage.loadProject();
    expect(loaded).toBeDefined();
    expect(JSON.stringify(loaded)).toBe(JSON.stringify(p));
  });

  it('待采用稿独立存放，清除后不再恢复', async () => {
    const p = buildSampleProject();
    await storage.saveProject(p);
    const draft = structuredClone(p);
    draft.name = '播放中修改稿';
    await storage.saveDraft(draft);
    expect((await storage.loadDraft())!.name).toBe('播放中修改稿');
    await storage.clearDraft();
    expect(await storage.loadDraft()).toBeUndefined();
    expect((await storage.loadProject())!.name).toBe(p.name);
  });

  it('保存重开后谱形宽度、事件与发声顺序一致', async () => {
    const p = buildSampleProject();
    const beforeWidths = layoutProject(p).widths;
    const beforeOrder = p.tracks.flatMap((t) => collectSoundedItems(t)).map((i) => `${i.trackId}:${i.start}:${i.pitches.join('-')}`);
    await storage.saveProject(p);
    const reloaded = (await storage.loadProject())!;
    const afterWidths = layoutProject(reloaded).widths;
    const afterOrder = reloaded.tracks.flatMap((t) => collectSoundedItems(t)).map((i) => `${i.trackId}:${i.start}:${i.pitches.join('-')}`);
    expect(afterWidths).toEqual(beforeWidths);
    expect(afterOrder).toEqual(beforeOrder);
  });

  it('录制轮次快照独立存取：原录制刷新后仍可查看', async () => {
    const { RecordingTake } = await import('../model/recording');
    const take = new RecordingTake(120, { nowMs: 1 });
    take.press('k1', 60, 70);
    take.release('k1', 280);
    take.finish(2);
    await storage.saveTakes([take.toJSON()]);
    const loaded = await storage.loadTakes();
    expect(loaded).toHaveLength(1);
    expect(loaded[0].bpm).toBe(120);
    expect(loaded[0].notes[0].rawStart).toBe(70);
    expect(loaded[0].notes[0].rawEnd).toBe(280);
    await storage.reset();
    expect(await storage.loadTakes()).toEqual([]);
  });
});

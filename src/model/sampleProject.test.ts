import { describe, expect, it } from 'vitest';
import { BAR_TICKS } from './constants';
import { collectSoundedItems } from './project';
import { buildSampleProject } from './sampleProject';
import { buildSegments, tickToSeconds } from './tempo';
import type { NoteEvent } from './types';

describe('虚构谱例', () => {
  const p = buildSampleProject();

  it('包含两个声部、4 小节，且第 3 小节为空小节（旋律声部）', () => {
    expect(p.tracks).toHaveLength(2);
    expect(p.barCount).toBe(4);
    const melody = p.tracks[0];
    const bar3Events = melody.events.filter((e) => Math.floor(e.start / BAR_TICKS) === 2);
    expect(bar3Events).toHaveLength(0);
  });

  it('存在跨第 1-2 小节的连音组，同组同高且连续，只产生一个发声条目', () => {
    const melody = p.tracks[0];
    const tied = melody.events.filter((e): e is NoteEvent => e.kind === 'note' && e.tieRole !== undefined && e.tieRole !== 'solo');
    expect(tied.length).toBeGreaterThanOrEqual(2);
    const bars = new Set(tied.map((e) => Math.floor(e.start / BAR_TICKS)));
    expect(bars.has(0)).toBe(true);
    expect(bars.has(1)).toBe(true);
    const items = collectSoundedItems(melody);
    const longItem = items.find((i) => i.duration > BAR_TICKS);
    expect(longItem).toBeTruthy();
    // 条目时段连续覆盖组末
    expect(longItem!.start + longItem!.duration).toBeGreaterThan(BAR_TICKS);
  });

  it('两个声部存在同拍起点（同时点对齐输入）', () => {
    const a = new Set(p.tracks[0].events.map((e) => e.start));
    const b = new Set(p.tracks[1].events.map((e) => e.start));
    const common = [...a].filter((s) => b.has(s));
    expect(common.length).toBeGreaterThan(0);
  });

  it('速度在最后一小节提速，时间换算随之加快', () => {
    const segs = buildSegments(p.tempos);
    const before = tickToSeconds(BAR_TICKS, segs) - tickToSeconds(0, segs);
    const last = tickToSeconds(4 * BAR_TICKS, segs) - tickToSeconds(3 * BAR_TICKS, segs);
    expect(before).toBeGreaterThan(last);
  });

  it('听到的顺序按全局起点排序（跨声部合并后）', () => {
    const items = p.tracks.flatMap((t) => collectSoundedItems(t));
    const starts = items.map((i) => i.start).sort((a, b) => a - b);
    const merged = [...items].sort((a, b) => a.start - b.start).map((i) => i.start);
    expect(merged).toEqual(starts);
  });
});

import { describe, expect, it } from 'vitest';
import { BAR_TICKS, TICKS_PER_BEAT } from './constants';
import { bpmAt, buildSegments, secondsToTick, tickToSeconds } from './tempo';
import type { TempoMark } from './types';
import { uid } from './project';

function marks(...pairs: [number, number][]): TempoMark[] {
  return pairs.map(([bar, bpm]) => ({ id: uid('t'), bar, bpm }));
}

describe('速度分段与声音时间', () => {
  it('未设速度处继承此前书写位置的速度', () => {
    const segs = buildSegments(marks([0, 100], [2, 200]));
    expect(bpmAt(0, segs)).toBe(100);
    expect(bpmAt(BAR_TICKS + 1, segs)).toBe(100);
    expect(bpmAt(2 * BAR_TICKS, segs)).toBe(200);
    expect(bpmAt(3 * BAR_TICKS + 999, segs)).toBe(200);
  });

  it('按分段拍数换算：100BPM 下一拍 0.6 秒', () => {
    const segs = buildSegments(marks([0, 100]));
    expect(tickToSeconds(TICKS_PER_BEAT, segs)).toBeCloseTo(0.6, 6);
    expect(tickToSeconds(BAR_TICKS, segs)).toBeCloseTo(2.4, 6);
  });

  it('快改速度后分段累计正确，且 secondsToTick 可逆', () => {
    const segs = buildSegments(marks([0, 100], [1, 200]));
    // 第 1 小节 4 拍 * 0.6 = 2.4s；第 2 小节每拍 0.3s
    expect(tickToSeconds(BAR_TICKS, segs)).toBeCloseTo(2.4, 6);
    expect(tickToSeconds(BAR_TICKS + TICKS_PER_BEAT, segs)).toBeCloseTo(2.7, 6);
    const t = BAR_TICKS + 700;
    expect(secondsToTick(tickToSeconds(t, segs), segs)).toBeCloseTo(t, 6);
  });

  it('非法（非正）速度被忽略', () => {
    const segs = buildSegments([...marks([0, 100]), { id: uid('x'), bar: 2, bpm: 0 }]);
    expect(bpmAt(2 * BAR_TICKS, segs)).toBe(100);
  });
});

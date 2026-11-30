/** 速度分段与“刻 -> 声音时间”换算：声音时间只能由速度分段拍数决定，不能用图上距离 */

import { BAR_TICKS, DEFAULT_BPM, TICKS_PER_BEAT } from './constants';
import type { TempoMark } from './types';

/** 规整后的速度分段（按位置升序、去重合并） */
export interface TempoSegment {
  /** 该速度生效的起始全局刻 */
  startTick: number;
  bpm: number;
}

/** 把速度标记规整为分段；bar 0 之前使用缺省速度 */
export function buildSegments(marks: TempoMark[]): TempoSegment[] {
  const sorted = [...marks].sort((a, b) => a.bar - b.bar || a.id.localeCompare(b.id));
  const segs: TempoSegment[] = [{ startTick: 0, bpm: DEFAULT_BPM }];
  for (const m of sorted) {
    const startTick = m.bar * BAR_TICKS;
    if (!(m.bpm > 0) || !Number.isFinite(m.bpm)) continue;
    const last = segs[segs.length - 1];
    if (last.startTick === startTick) {
      last.bpm = m.bpm; // 同一位置后写覆盖
    } else {
      segs.push({ startTick, bpm: m.bpm });
    }
  }
  return segs;
}

/** 查询某全局刻处生效的速度（未设则继承此前书写位置的速度） */
export function bpmAt(tick: number, segs: TempoSegment[]): number {
  let bpm = segs[0].bpm;
  for (const s of segs) {
    if (s.startTick <= tick) bpm = s.bpm;
    else break;
  }
  return bpm;
}

/** 某区间（按速度分段切分）包含的拍数 */
export function beatsBetween(fromTick: number, toTick: number, segs: TempoSegment[]): number {
  let beats = 0;
  let cursor = fromTick;
  let idx = 0;
  while (idx < segs.length && segs[idx].startTick <= cursor) idx++;
  while (cursor < toTick) {
    const nextStart = idx < segs.length ? segs[idx].startTick : Infinity;
    const segEnd = Math.min(toTick, nextStart);
    beats += (segEnd - cursor) / TICKS_PER_BEAT;
    cursor = segEnd;
    idx++;
  }
  return beats;
}

/** 全局刻 -> 工程内声音时间（秒，0 刻为 0 秒），按分段拍数累计 */
export function tickToSeconds(tick: number, segs: TempoSegment[]): number {
  let seconds = 0;
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const segEnd = i + 1 < segs.length ? segs[i + 1].startTick : Infinity;
    if (tick <= seg.startTick) break;
    const span = Math.min(tick, segEnd) - seg.startTick;
    if (span > 0) seconds += (span / TICKS_PER_BEAT) * (60 / seg.bpm);
    if (tick <= segEnd) break;
  }
  return seconds;
}

/** 声音时间（秒）-> 全局刻（用于播放头/定位反查，分段线性） */
export function secondsToTick(seconds: number, segs: TempoSegment[]): number {
  let remain = seconds;
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const nextStart = i + 1 < segs.length ? segs[i + 1].startTick : Infinity;
    const segTickLen = nextStart === Infinity ? Infinity : nextStart - seg.startTick;
    const segSecLen = segTickLen === Infinity ? Infinity : (segTickLen / TICKS_PER_BEAT) * (60 / seg.bpm);
    if (remain < segSecLen || segSecLen === Infinity) {
      return seg.startTick + (remain * seg.bpm * TICKS_PER_BEAT) / 60;
    }
    remain -= segSecLen;
  }
  return 0;
}

/** 整个工程（给定总刻数）的声音时长（秒） */
export function totalSeconds(totalTicks: number, segs: TempoSegment[]): number {
  return tickToSeconds(totalTicks, segs);
}

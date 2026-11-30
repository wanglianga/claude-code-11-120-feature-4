/** 代码生成的简化记谱几何：音符头、符干、符尾、休止符与音高 -> 五线谱位置 */

import { TICKS_PER_BEAT } from './constants';
import { pitchInfo } from './pitches';
import type { NoteEvent, RestEvent, ScoreEvent } from './types';

/** 线间距（像素），相邻自然音级相差一个线/间位置 */
export const STAFF_LINE_GAP = 8;
/** 每线/间高度 = 线间距的一半 */
export const STEP_HEIGHT = STAFF_LINE_GAP / 2;

const LETTER_STEPS: Record<string, number> = { C: 0, D: 1, E: 2, F: 3, G: 4, A: 5, B: 6 };

/** 半音编号 -> 相对 C 大调音阶的自然音阶级数（含八度） */
export function diatonicStep(midi: number): number {
  const octave = Math.floor(midi / 12) - 1;
  const pc = ((midi % 12) + 12) % 12;
  // 各音级在八度内的自然音序号
  const pcToStep = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];
  return octave * 7 + pcToStep[pc] + LETTER_STEPS.C;
}

/**
 * 以参考音（默认 C4=60）落在中线附近计算 y。
 * y 越小音越高。
 */
export function pitchY(midi: number, referenceMidi = 60, referenceY = 4 * STEP_HEIGHT): number {
  return referenceY - (diatonicStep(midi) - diatonicStep(referenceMidi)) * STEP_HEIGHT;
}

/** 是否带升降记号（黑键） */
export function accidentalOf(midi: number): '#' | 'b' | null {
  const pc = ((midi % 12) + 12) % 12;
  return [1, 3, 6, 8, 10].includes(pc) ? '#' : null;
}

export interface NoteGlyph {
  headCx: number;
  headCy: number;
  headRx: number;
  headRy: number;
  filled: boolean;
  stemX: number;
  stemFromY: number;
  stemToY: number;
  hasStem: boolean;
  /** 符尾/连梁数量（八分=1，十六分=2…） */
  flags: number;
  accidental: '#' | 'b' | null;
  label: string;
}

/** 由事件与列 x 计算音符图形几何 */
export function noteGlyph(ev: NoteEvent, x: number, lowestMidi: number): NoteGlyph {
  const topMidi = Math.max(...ev.pitches);
  const cy = pitchY(topMidi, lowestMidi + 14, 4 * STEP_HEIGHT);
  const filled = ev.duration < TICKS_PER_BEAT * 2;
  const hasStem = ev.duration < TICKS_PER_BEAT * 4;
  const stemUp = true;
  const headRx = 6;
  const headRy = 4.2;
  const stemX = stemUp ? x + headRx - 1 : x - headRx + 1;
  const stemLen = 28;
  const flags = ev.duration <= TICKS_PER_BEAT / 2 ? (ev.duration <= TICKS_PER_BEAT / 4 ? 2 : 1) : 0;
  const info = pitchInfo(topMidi);
  return {
    headCx: x,
    headCy: cy,
    headRx,
    headRy,
    filled,
    stemX,
    stemFromY: cy,
    stemToY: cy - stemLen,
    hasStem,
    flags,
    accidental: accidentalOf(topMidi),
    label: info.sharpName,
  };
}

export interface RestGlyph {
  x: number;
  cy: number;
  /** 简化休止记号：用文字符号 + 时值刻数 */
  symbol: string;
  duration: number;
}

export function restGlyph(ev: RestEvent, x: number): RestGlyph {
  const symbol =
    ev.duration >= TICKS_PER_BEAT * 4
      ? '𝄻'
      : ev.duration >= TICKS_PER_BEAT * 2
        ? '𝄼'
        : ev.duration >= TICKS_PER_BEAT
          ? '𝄽'
          : '𝄾';
  return { x, cy: 4 * STEP_HEIGHT, symbol, duration: ev.duration };
}

/** 连音线：从 head 到 tail 的弧线端点 */
export function tieArc(fromX: number, toX: number, y: number): string {
  const midX = (fromX + toX) / 2;
  const dip = 6;
  return `M ${fromX} ${y} Q ${midX} ${y + dip} ${toX} ${y}`;
}

export function isNoteEvent(e: ScoreEvent): e is NoteEvent {
  return e.kind === 'note';
}

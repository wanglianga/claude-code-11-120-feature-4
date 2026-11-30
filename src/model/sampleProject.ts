/** 虚构谱例：代码生成的演示工程，覆盖单音、和弦、休止、跨小节连音组、空小节与多速度 */

import { BAR_TICKS, TICKS_PER_BEAT } from './constants';
import { nameToMidi } from './pitches';
import { addEvent, createProject, makeNote, makeRest, setTempo, uid } from './project';
import type { Project } from './types';

function n(name: string): number {
  const v = nameToMidi(name);
  if (v === null) throw new Error(`bad pitch ${name}`);
  return v;
}

/**
 * 谱例结构（4 小节）：
 * - 声部「旋律」：第 1 小节一个跨小节长音（拆为连音组），第 2 小节接续，
 *   第 3 小节为空小节，第 4 小节密集八分音符。
 * - 声部「伴奏」：和弦与休止交替，与旋律存在同拍起点（验证同时点对齐）。
 * - 速度：小节 0 = 100，小节 3 提速到 160。
 */
export function buildSampleProject(): Project {
  let p = createProject('虚构谱例 · 星港练习曲');
  const t1 = uid('track');
  const t2 = uid('track');
  // 直接构造声部
  p.tracks.push({ id: t1, name: '旋律', color: '#2563eb', events: [] });
  p.tracks.push({ id: t2, name: '伴奏', color: '#dc2626', events: [] });

  // 旋律：跨小节长音 C4，从第 1 小节第 2 拍持续到第 2 小节第 3 拍（1.5+3 = 4.5 拍）
  p = addEvent(p, t1, makeNote(TICKS_PER_BEAT, Math.round(4.5 * TICKS_PER_BEAT), [n('C4')])).project!;
  // 第 4 小节密集八分音符（最密处：120 刻一列）
  const bar4 = 3 * BAR_TICKS;
  const seq = ['E4', 'G4', 'A4', 'G4', 'E4', 'D4', 'C4', 'D4'];
  seq.forEach((name, i) => {
    p = addEvent(p, t1, makeNote(bar4 + i * 120, 120, [n(name)])).project!;
  });

  // 伴奏：第 1 小节和弦（与旋律同拍起点 480）、休止、和弦
  p = addEvent(p, t2, makeNote(TICKS_PER_BEAT, TICKS_PER_BEAT, [n('C3'), n('E3'), n('G3')])).project!;
  p = addEvent(p, t2, makeRest(2 * TICKS_PER_BEAT, TICKS_PER_BEAT)).project!;
  p = addEvent(p, t2, makeNote(3 * TICKS_PER_BEAT, TICKS_PER_BEAT, [n('F3'), n('A3'), n('C4')])).project!;
  // 第 2 小节伴奏
  const bar2 = BAR_TICKS;
  p = addEvent(p, t2, makeNote(bar2, TICKS_PER_BEAT, [n('G3'), n('B3'), n('D4')])).project!;
  p = addEvent(p, t2, makeNote(bar2 + 2 * TICKS_PER_BEAT, 2 * TICKS_PER_BEAT, [n('C3'), n('G3')])).project!;
  // 第 4 小节伴奏四分和弦
  [0, 1, 2, 3].forEach((b) => {
    p = addEvent(p, t2, makeNote(bar4 + b * TICKS_PER_BEAT, TICKS_PER_BEAT, [n('C3'), n('E3')])).project!;
  });

  p = setTempo(p, 0, 100).project!;
  p = setTempo(p, 3, 160).project!;
  p.barCount = 4;
  return p;
}

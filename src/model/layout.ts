/**
 * 横向列布局。
 * 约束：同一小节同时点必须对齐、先后不能倒置；邻列包围框+留白合计最小列距 20px。
 * - proportional：统一放大每拍比例以满足最密处，空处也被撑开。
 * - local：按相邻列局部补间距，稀疏处保持基准比例，更紧凑。
 * 布局只决定图上距离，声音时间始终由速度分段换算，两者互不影响。
 */

import { BAR_TICKS, LOCAL_BASE_SCALE, MIN_COLUMN_GAP, TICKS_PER_BEAT, tickInBar } from './constants';
import type { ColumnLayout, LayoutMode, Project, ScoreEvent } from './types';

export interface ColumnInput {
  /** 小节内刻 */
  tick: number;
  /** 该列包围框宽度（和弦/带变音记号时更宽） */
  boxWidth: number;
}

/** 提取某小节的列：全体声部事件起点的并集，保证跨声部同拍对齐；末列恒为小节末线 */
export function columnsOfBar(project: Project, bar: number): ColumnInput[] {
  const start = bar * BAR_TICKS;
  const end = start + BAR_TICKS;
  const map = new Map<number, number>();
  for (const track of project.tracks) {
    for (const e of track.events) {
      if (e.start >= start && e.start < end) {
        const w = boxWidthOf(e);
        map.set(e.start - start, Math.max(map.get(e.start - start) ?? 0, w));
      }
    }
  }
  const cols: ColumnInput[] = [...map.entries()]
    .map(([tick, boxWidth]) => ({ tick, boxWidth }))
    .sort((a, b) => a.tick - b.tick);
  if (cols.length === 0 || cols[0].tick !== 0) cols.unshift({ tick: 0, boxWidth: 0 });
  cols.push({ tick: BAR_TICKS, boxWidth: 0 }); // 末线 4 拍
  return cols;
}

/** 事件包围框宽度（像素）：单音 12，多音和弦按叠加的音名标签适度加宽 */
export function boxWidthOf(e: ScoreEvent): number {
  if (e.kind === 'rest') return 10;
  return 12 + Math.max(0, e.pitches.length - 1) * 4;
}

/** 相邻列要求的最小中心距：包围框之半 + 固定留白，且不低于 20px 的合计列距 */
export function requiredGap(a: ColumnInput, b: ColumnInput): number {
  return Math.max(MIN_COLUMN_GAP, (a.boxWidth + b.boxWidth) / 2);
}

function beatsOf(tick: number): number {
  return tick / TICKS_PER_BEAT;
}

/** 比例布局：全小节单一每拍像素，取满足最密相邻列的最小比例 */
export function layoutProportional(cols: ColumnInput[]): ColumnLayout {
  let scale = LOCAL_BASE_SCALE;
  for (let i = 1; i < cols.length; i++) {
    const beatDelta = beatsOf(cols[i].tick) - beatsOf(cols[i - 1].tick);
    const need = requiredGap(cols[i - 1], cols[i]);
    if (beatDelta > 0) scale = Math.max(scale, need / beatDelta);
  }
  const xs = new Map<number, number>();
  for (const c of cols) xs.set(c.tick, scale * beatsOf(c.tick));
  return { xs, width: scale * 4, scale, updatedBars: [] };
}

/** 局部布局：基准比例定位后从左到右只在违反列距处局部补间距 */
export function layoutLocal(cols: ColumnInput[]): ColumnLayout {
  const scale = LOCAL_BASE_SCALE;
  const xs = new Map<number, number>();
  let prevX: number | null = null;
  let prev: ColumnInput | null = null;
  for (const c of cols) {
    const natural = scale * beatsOf(c.tick);
    let x = natural;
    if (prevX !== null && prev) {
      const minX = prevX + requiredGap(prev, c);
      if (x < minX) x = minX;
    }
    xs.set(c.tick, x);
    prevX = x;
    prev = c;
  }
  const width = xs.get(BAR_TICKS) ?? scale * 4;
  return { xs, width, scale, updatedBars: [] };
}

export function layoutBar(cols: ColumnInput[], mode: LayoutMode): ColumnLayout {
  return mode === 'proportional' ? layoutProportional(cols) : layoutLocal(cols);
}

export interface ProjectLayout {
  mode: LayoutMode;
  bars: ColumnLayout[];
  /** 各小节宽度序列（记录布局宽） */
  widths: number[];
  totalWidth: number;
  updatedBars: number[];
}

/**
 * 整工程布局。updatedBars 显式记录本次更新覆盖的小节范围；
 * 未传则视为全量更新。
 */
export function layoutProject(project: Project, updatedBars?: number[]): ProjectLayout {
  const bars: ColumnLayout[] = [];
  const widths: number[] = [];
  let totalWidth = 0;
  for (let bar = 0; bar < project.barCount; bar++) {
    const lay = layoutBar(columnsOfBar(project, bar), project.layoutMode);
    lay.updatedBars = updatedBars ?? range(project.barCount);
    bars.push(lay);
    widths.push(lay.width);
    totalWidth += lay.width;
  }
  return {
    mode: project.layoutMode,
    bars,
    widths,
    totalWidth,
    updatedBars: updatedBars ?? range(project.barCount),
  };
}

/** 播放头/任意刻在小节内的 x：比例布局线性；局部布局按相邻列分段线性插值 */
export function xAtTick(layout: ColumnLayout, tickWithinBar: number): number {
  const entries = [...layout.xs.entries()].sort((a, b) => a[0] - b[0]);
  for (let i = 0; i < entries.length - 1; i++) {
    const [t0, x0] = entries[i];
    const [t1, x1] = entries[i + 1];
    if (tickWithinBar >= t0 && tickWithinBar <= t1) {
      if (t1 === t0) return x0;
      return x0 + ((tickWithinBar - t0) / (t1 - t0)) * (x1 - x0);
    }
  }
  return entries[entries.length - 1][1];
}

export function headX(project: Project, layout: ProjectLayout, globalTick: number): { bar: number; x: number } {
  const bar = Math.min(Math.floor(globalTick / BAR_TICKS), project.barCount - 1);
  return { bar, x: xAtTick(layout.bars[bar], tickInBar(globalTick)) };
}

function range(n: number): number[] {
  return Array.from({ length: n }, (_, i) => i);
}

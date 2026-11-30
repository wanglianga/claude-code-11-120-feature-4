/** 全局记谱常量：本题简化记谱体系 */

/** 每拍的刻数（MIDI 风格 tick） */
export const TICKS_PER_BEAT = 480;
/** 每小节拍数：固定 4/4 */
export const BEATS_PER_BAR = 4;
/** 每小节刻数 1920 */
export const BAR_TICKS = TICKS_PER_BEAT * BEATS_PER_BAR;
/** 事件起点与正时值的最小量化单位：120 刻（八分音符） */
export const STEP_TICKS = 120;
/** 相邻列包围框之间的最小净间隙（像素） */
export const MIN_COLUMN_GAP = 20;
/** 局部布局默认的每拍像素基准（稀疏处不被统一放大撑开） */
export const LOCAL_BASE_SCALE = 20;
/** 工程缺省速度（小节 0 之前的隐式速度） */
export const DEFAULT_BPM = 100;

/** 合法量化值：整数且为 120 的倍数（起点允许为 0） */
export function isQuantized(ticks: number): boolean {
  return Number.isInteger(ticks) && ticks >= 0 && ticks % STEP_TICKS === 0;
}

/** 正时值：120 的正整数倍 */
export function isPositiveDuration(ticks: number): boolean {
  return isQuantized(ticks) && ticks > 0;
}

/** 全局刻 -> 小节序号（从 0 起） */
export function barOfTick(tick: number): number {
  return Math.floor(tick / BAR_TICKS);
}

/** 全局刻 -> 小节内刻（0..1919） */
export function tickInBar(tick: number): number {
  return tick - barOfTick(tick) * BAR_TICKS;
}

/** 小节序号 -> 该小节起点全局刻 */
export function barStartTick(bar: number): number {
  return bar * BAR_TICKS;
}

/** 刻 -> 拍（浮点，用于布局与显示） */
export function ticksToBeats(ticks: number): number {
  return ticks / TICKS_PER_BEAT;
}

/** 工程领域类型 */

/** 单音或和弦事件（和弦 = 多个半音编号同时起声） */
export interface NoteEvent {
  kind: 'note';
  id: string;
  /** 全局起点（刻，120 的倍数） */
  start: number;
  /** 正时值（刻，120 的倍数） */
  duration: number;
  /** 半音编号（MIDI note number），单音长度 1，和弦长度 >1 */
  pitches: number[];
  /** 连音组 id：同一组来自同一个被拆分的长音 */
  tieGroupId?: string;
  /** 在连音组中的角色 */
  tieRole?: 'head' | 'middle' | 'tail' | 'solo';
  /** 组来源事件 id（拆分前的原始长音） */
  originEventId?: string;
  /** 录制来源轮次 id（键盘演奏确认写入的事件） */
  takeId?: string;
}

/** 显式休止事件 */
export interface RestEvent {
  kind: 'rest';
  id: string;
  start: number;
  /** 正时值（刻） */
  duration: number;
}

export type ScoreEvent = NoteEvent | RestEvent;

/** 速度标记：只允许落在小节开始处，正数 BPM */
export interface TempoMark {
  id: string;
  /** 所在小节（标记位于该小节第一拍） */
  bar: number;
  /** 每分钟四分音符数，必须为正数 */
  bpm: number;
}

export interface Track {
  id: string;
  name: string;
  color: string;
  events: ScoreEvent[];
  /** 由哪一轮录制生成（手动创建的声部无此字段） */
  takeId?: string;
}

export type LayoutMode = 'proportional' | 'local';

export interface Project {
  version: 1;
  name: string;
  tracks: Track[];
  tempos: TempoMark[];
  barCount: number;
  layoutMode: LayoutMode;
}

/** 布局计算出的单列定位结果 */
export interface ColumnLayout {
  /** 该小节各列的全局刻 -> 像素 x（小节内坐标） */
  xs: Map<number, number>;
  /** 小节内容总宽（末线 x，不含外部共同边距） */
  width: number;
  /** 实际采用的每拍像素（比例布局为统一值，局部布局为基准值） */
  scale: number;
  /** 本次更新覆盖的小节范围 */
  updatedBars: number[];
}

/** 播放用的发声条目：连音组合并后只出现一次 */
export interface SoundedItem {
  /** 组来源 id（普通事件即其自身 id） */
  sourceId: string;
  /** 组成员事件 id */
  memberIds: string[];
  start: number;
  /** 合并后的总时值（刻） */
  duration: number;
  pitches: number[];
  trackId: string;
}

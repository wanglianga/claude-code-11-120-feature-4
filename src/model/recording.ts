/**
 * 屏幕键盘演奏录制模型。
 *
 * 设计约束（题目）：
 * - 发声时间只认“整数音乐刻”：每个按下/抬起都带演奏轮次、按键身份与整数刻，
 *   由可推进的音乐时钟给刻，绝不使用浏览器回调的到达时间。
 * - 录制期间速度解释固定：时钟以开录时锁定的 BPM 把流逝毫秒换算成刻，暂停时刻冻结。
 * - 重复按下同一未抬起键忽略；缺抬起的音保持未完成，供人工补终点；取消整轮不写谱。
 * - 松键永远归属原按键与原轮次，不能结束新一轮的同音。
 * - 量化网格 120 刻，每端容差最多 90 刻，时值至少一格；超出容差无可行结果的音留待调整。
 * - 起点优先：按下即锁最近起点，抬起再选合法最近终点（平局取早）；
 *   联合：抬起后联合求起止，先最小时值误差，再总端点误差，再取早起点。
 *
 * 本模块全部为可单测的纯数据/纯逻辑，不依赖 React、DOM 与 Web Audio。
 */

import { STEP_TICKS } from './constants';
import { addEvent, makeNote, uid } from './project';
import type { Project } from './types';

/** 量化网格：120 刻（八分音符） */
export const QUANT_GRID = STEP_TICKS;
/** 每一端允许的最大偏移：90 刻 */
export const QUANT_TOLERANCE = 90;
/** 量化后最小时值：一格 120 刻 */
export const QUANT_MIN_DURATION = QUANT_GRID;

/** 量化策略 */
export type QuantizeMode = 'start-priority' | 'joint';

/** 原始按键事件：按下或抬起，携带轮次、按键身份与整数音乐刻 */
export interface RawKeyEvent {
  type: 'press' | 'release';
  /** 演奏轮次序号（同一 take 内每次被接受的按下 +1） */
  round: number;
  /** 按键身份（屏幕键盘 key 或电脑键盘 code），同一物理键复用同一身份 */
  key: string;
  /** 半音编号 */
  midi: number;
  /** 事件发生时的整数音乐刻（相对 take 起点） */
  tick: number;
}

/** 一次完整按键（按下->抬起）录到的原演奏音 */
export interface PerformedNote {
  id: string;
  round: number;
  key: string;
  midi: number;
  /** 原演奏起点（整数刻） */
  rawStart: number;
  /** 原演奏终点（整数刻）；缺抬起时为 null，保持未完成 */
  rawEnd: number | null;
  /** 暂定音出现的刻（按下时刻）；联合模式不产生暂定音 */
  tentativeAt: number;
  /** 最终音出现的刻（抬起时刻），未抬起为 null */
  finalAt: number | null;
  /** 手动补过终点：旧量化已失效，需要重新量化 */
  endpointEdited: boolean;
}

/** 单个音的量化结果 */
export interface QuantizedNote {
  noteId: string;
  round: number;
  key: string;
  midi: number;
  rawStart: number;
  rawEnd: number | null;
  /**
   * tentative：起点优先模式下按下即出现的暂定音；
   * open：联合模式下等待松键；
   * pending-end：take 结束仍缺抬起，等待人工补终点；
   * infeasible：容差内无可行网格，留待调整；
   * final：已有合法量化起止。
   */
  status: 'tentative' | 'open' | 'pending-end' | 'infeasible' | 'final';
  /** 按下时锁定的暂定起点（仅起点优先） */
  tentativeStart: number | null;
  /** 最终量化起点/终点 */
  start: number | null;
  end: number | null;
  /** 不可行/等待原因 */
  reason?: string;
}

/** 试听用发声条目（与工程 SoundedItem 同构，trackId 固定为 preview） */
export interface PreviewItem {
  sourceId: string;
  memberIds: string[];
  start: number;
  duration: number;
  pitches: number[];
  trackId: 'preview';
}

export type TakeState = 'recording' | 'finished' | 'cancelled';

interface ActivePress {
  round: number;
  noteId: string;
  startTick: number;
}

/**
 * 可推进的音乐时钟。
 * 固定 BPM：tick = 原点刻 + 流逝毫秒 × BPM × 480 / 60000。
 * 暂停时冻结，sample 不再增长；恢复后从冻结刻继续。
 */
export class MusicClock {
  readonly bpm: number;
  private running = false;
  private originTick = 0;
  private originMs = 0;
  private frozenTick = 0;

  constructor(bpm: number) {
    if (!(bpm > 0) || !Number.isFinite(bpm)) throw new Error('时钟速度必须为正数');
    this.bpm = bpm;
  }

  /** 开录/重置：从 originTick（默认 0）开始走 */
  start(nowMs: number, originTick = 0): void {
    this.running = true;
    this.originTick = originTick;
    this.frozenTick = originTick;
    this.originMs = nowMs;
  }

  pause(nowMs: number): number {
    if (!this.running) return this.frozenTick;
    this.frozenTick = this.currentTick(nowMs);
    this.running = false;
    return this.frozenTick;
  }

  resume(nowMs: number): void {
    if (this.running) return;
    this.running = true;
    this.originTick = this.frozenTick;
    this.originMs = nowMs;
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** 当前浮点音乐刻 */
  currentTick(nowMs: number): number {
    if (!this.running) return this.frozenTick;
    const elapsedMs = Math.max(0, nowMs - this.originMs);
    return this.originTick + (elapsedMs * this.bpm * 480) / 60000;
  }

  /** 当前整数音乐刻（录制事件只记录整数刻） */
  integerTick(nowMs: number): number {
    return Math.round(this.currentTick(nowMs));
  }

  get pausedTick(): number {
    return this.frozenTick;
  }
}

/** 距离 raw 最近的两个网格刻（向下取整与向上取整），raw 落在网格上时只返回一个 */
function nearestGridCandidates(raw: number): number[] {
  const lower = Math.floor(raw / QUANT_GRID) * QUANT_GRID;
  const upper = lower + QUANT_GRID;
  if (lower === raw) return [lower];
  return [lower, upper];
}

function withinTolerance(gridTick: number, rawTick: number): boolean {
  return Math.abs(gridTick - rawTick) <= QUANT_TOLERANCE;
}

/** 起点量化：容差内最近网格，平局（恰在两格正中）取早 */
export function quantizeStart(rawStart: number): { start: number } | null {
  const candidates = nearestGridCandidates(rawStart).filter((s) => withinTolerance(s, rawStart));
  if (candidates.length === 0) return null;
  // candidates 已按升序；误差相同取第一个即“取早”
  candidates.sort((a, b) => Math.abs(a - rawStart) - Math.abs(b - rawStart) || a - b);
  return { start: candidates[0] };
}

/**
 * 起点优先：起点已在按下时锁定，抬起时只选合法最近终点。
 * 合法 = 终点在容差内、终点 > 锁定起点、时值至少一格；平局取早。
 */
export function quantizeEndPriority(lockedStart: number, rawEnd: number): { start: number; end: number } | null {
  const candidates = nearestGridCandidates(rawEnd)
    .filter((e) => withinTolerance(e, rawEnd))
    .filter((e) => e - lockedStart >= QUANT_MIN_DURATION);
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => Math.abs(a - rawEnd) - Math.abs(b - rawEnd) || a - b);
  return { start: lockedStart, end: candidates[0] };
}

/**
 * 联合量化：抬起后联合求起止。
 * 排序键：① 时值误差最小；② 两端总误差最小；③ 起点取早。
 * 只考虑两端各自落在容差内、时值至少一格的 (起点, 终点) 组合。
 */
export function quantizeJoint(rawStart: number, rawEnd: number): { start: number; end: number } | null {
  const rawDuration = rawEnd - rawStart;
  const startCandidates = nearestGridCandidates(rawStart).filter((s) => withinTolerance(s, rawStart));
  const endCandidates = nearestGridCandidates(rawEnd).filter((e) => withinTolerance(e, rawEnd));
  let best: { start: number; end: number } | null = null;
  let bestKey: [number, number, number] | null = null;
  for (const start of startCandidates) {
    for (const end of endCandidates) {
      if (end - start < QUANT_MIN_DURATION) continue;
      const durationError = Math.abs(end - start - rawDuration);
      const endpointError = Math.abs(start - rawStart) + Math.abs(end - rawEnd);
      const key: [number, number, number] = [durationError, endpointError, start];
      if (bestKey === null || keyLess(key, bestKey)) {
        bestKey = key;
        best = { start, end };
      }
    }
  }
  return best;
}

function keyLess(a: [number, number, number], b: [number, number, number]): boolean {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return false;
}

/** take 的可序列化快照（用于 IndexedDB 持久化） */
export interface TakeSnapshot {
  id: string;
  name: string;
  bpm: number;
  originTick: number;
  state: TakeState;
  round: number;
  events: RawKeyEvent[];
  notes: PerformedNote[];
  startedAtMs: number;
  finishedAtMs: number | null;
}

/**
 * 一轮录制（take）。
 * 轮次语义：每次被接受的按下开启一个新轮次；重复按下同一未抬起键被忽略，不产生新轮次；
 * 松键按按键身份找到原轮次的按下并收尾，结束的永远是原轮次的同音。
 */
export class RecordingTake {
  readonly id: string;
  name: string;
  readonly bpm: number;
  readonly originTick: number;
  state: TakeState = 'recording';
  round = 0;
  events: RawKeyEvent[] = [];
  notes: PerformedNote[] = [];
  startedAtMs: number;
  finishedAtMs: number | null = null;
  private active = new Map<string, ActivePress>();
  /** 量化缓存：noteId -> 各策略结果；补终点后清除该音缓存（旧量化失效） */
  private cache = new Map<string, { start: QuantizedNote; joint: QuantizedNote }>();

  constructor(bpm: number, opts: { id?: string; name?: string; originTick?: number; nowMs?: number } = {}) {
    if (!(bpm > 0) || !Number.isFinite(bpm)) throw new Error('录制速度必须为正数');
    this.id = opts.id ?? uid('take');
    this.name = opts.name ?? `录制 ${this.id.slice(-4)}`;
    this.bpm = bpm;
    this.originTick = opts.originTick ?? 0;
    this.startedAtMs = opts.nowMs ?? 0;
  }

  /** 当前仍按下未抬起的按键身份 */
  get activeKeys(): string[] {
    return [...this.active.keys()];
  }

  /**
   * 按下。返回被接受的音 id；重复按下同一未抬起键或 take 已结束（含旧轮次迟到消息）返回 null。
   */
  press(key: string, midi: number, integerTick: number): { noteId: string; round: number } | null {
    if (this.state !== 'recording') return null; // 旧轮次/结束后迟到消息：拒绝
    if (this.active.has(key)) return null; // 重复按下同一未抬起键：忽略
    this.round += 1;
    const noteId = uid('note');
    this.active.set(key, { round: this.round, noteId, startTick: integerTick });
    this.events.push({ type: 'press', round: this.round, key, midi, tick: integerTick });
    this.notes.push({
      id: noteId,
      round: this.round,
      key,
      midi,
      rawStart: integerTick,
      rawEnd: null,
      tentativeAt: integerTick,
      finalAt: null,
      endpointEdited: false,
    });
    return { noteId, round: this.round };
  }

  /**
   * 抬起。归属原按键与原轮次；找不到未抬起按下（无对应按下/迟到抬起）返回 null。
   */
  release(key: string, integerTick: number): { noteId: string; round: number } | null {
    if (this.state !== 'recording') return null;
    const entry = this.active.get(key);
    if (!entry) return null; // 不属于任何活跃按下：忽略
    this.active.delete(key);
    this.events.push({ type: 'release', round: entry.round, key, midi: this.midiOf(key, entry.round), tick: integerTick });
    const note = this.notes.find((n) => n.id === entry.noteId);
    if (note) {
      // 暂停期间刻不增长，抬起刻可能等于按下刻；原始终点如实记录，量化最小时值由引擎保证
      note.rawEnd = integerTick;
      note.finalAt = integerTick;
    }
    this.cache.delete(entry.noteId); // 终点已变：按下时缓存的暂定/开放量化立即失效
    return { noteId: entry.noteId, round: entry.round };
  }

  private midiOf(key: string, round: number): number {
    const ev = [...this.events].reverse().find((e) => e.type === 'press' && e.key === key && e.round === round);
    return ev?.midi ?? 0;
  }

  /** 结束录制：缺抬起的音保持未完成（pending-end），不自动补终点 */
  finish(nowMs: number): void {
    if (this.state !== 'recording') return;
    this.state = 'finished';
    this.finishedAtMs = nowMs;
    this.cache.clear(); // 状态从录制中转结束：暂定/开放缓存全部失效，按结束态重算
  }

  /** 取消整轮：清空全部事件与音，不写谱 */
  cancel(): void {
    this.state = 'cancelled';
    this.events = [];
    this.notes = [];
    this.active.clear();
    this.cache.clear();
  }

  /** 人工给缺抬起的音补终点；终点必须是整数刻且晚于原起点，补后旧量化失效 */
  setEnd(noteId: number | string, integerTick: number): { ok: boolean; reason?: string } {
    const note = this.notes.find((n) => n.id === noteId);
    if (!note) return { ok: false, reason: '原演奏音不存在' };
    if (!Number.isInteger(integerTick)) return { ok: false, reason: '终点必须是整数音乐刻' };
    if (integerTick <= note.rawStart) return { ok: false, reason: '终点必须晚于原起点' };
    note.rawEnd = integerTick;
    note.finalAt = integerTick;
    note.endpointEdited = true;
    this.cache.delete(note.id); // 旧量化立即失效
    // 同步补一条 release 原始事件，保持原始事件流可查看且归属原轮次
    if (!this.events.some((e) => e.type === 'release' && e.round === note.round && e.key === note.key)) {
      this.events.push({ type: 'release', round: note.round, key: note.key, midi: note.midi, tick: integerTick });
    }
    return { ok: true };
  }

  /** 计算单个音在指定策略下的量化结果 */
  quantize(note: PerformedNote, mode: QuantizeMode): QuantizedNote {
    const cached = this.cache.get(note.id);
    if (cached) return mode === 'start-priority' ? cached.start : cached.joint;
    const base: QuantizedNote = {
      noteId: note.id,
      round: note.round,
      key: note.key,
      midi: note.midi,
      rawStart: note.rawStart,
      rawEnd: note.rawEnd,
      status: 'open',
      tentativeStart: null,
      start: null,
      end: null,
    };

    let startResult: QuantizedNote;
    let jointResult: QuantizedNote;

    // 起点优先分支
    const locked = quantizeStart(note.rawStart);
    if (!locked) {
      startResult = { ...base, status: 'infeasible', reason: '起点附近 90 刻内无量化网格' };
    } else if (note.rawEnd === null) {
      startResult = { ...base, status: this.state === 'recording' ? 'tentative' : 'pending-end', tentativeStart: locked.start, reason: this.state === 'recording' ? undefined : '缺抬起，等待人工补终点' };
    } else {
      const r = quantizeEndPriority(locked.start, note.rawEnd);
      startResult = r
        ? { ...base, status: 'final', tentativeStart: locked.start, start: r.start, end: r.end }
        : { ...base, status: 'infeasible', tentativeStart: locked.start, reason: '终点容差内无满足最小时值的合法网格' };
    }

    // 联合分支
    if (note.rawEnd === null) {
      jointResult = {
        ...base,
        status: this.state === 'recording' ? 'open' : 'pending-end',
        reason: this.state === 'recording' ? '等待松键后联合定谱' : '缺抬起，等待人工补终点',
      };
    } else {
      const r = quantizeJoint(note.rawStart, note.rawEnd);
      jointResult = r
        ? { ...base, status: 'final', start: r.start, end: r.end }
        : { ...base, status: 'infeasible', reason: '两端容差内无满足最小时值的可行组合' };
    }

    this.cache.set(note.id, { start: startResult, joint: jointResult });
    return mode === 'start-priority' ? startResult : jointResult;
  }

  /** 全部音的量化结果（按轮次/起点排序） */
  quantizedNotes(mode: QuantizeMode): QuantizedNote[] {
    return [...this.notes]
      .sort((a, b) => a.round - b.round)
      .map((n) => this.quantize(n, mode));
  }

  /** 状态统计 */
  stats(mode: QuantizeMode): { tentative: number; open: number; final: number; pendingEnd: number; infeasible: number } {
    const out = { tentative: 0, open: 0, final: 0, pendingEnd: 0, infeasible: 0 };
    for (const q of this.quantizedNotes(mode)) {
      if (q.status === 'tentative') out.tentative += 1;
      else if (q.status === 'open') out.open += 1;
      else if (q.status === 'final') out.final += 1;
      else if (q.status === 'pending-end') out.pendingEnd += 1;
      else out.infeasible += 1;
    }
    return out;
  }

  toJSON(): TakeSnapshot {
    return {
      id: this.id,
      name: this.name,
      bpm: this.bpm,
      originTick: this.originTick,
      state: this.state,
      round: this.round,
      events: structuredClone(this.events),
      notes: structuredClone(this.notes),
      startedAtMs: this.startedAtMs,
      finishedAtMs: this.finishedAtMs,
    };
  }

  static revive(snap: TakeSnapshot): RecordingTake {
    const take = new RecordingTake(snap.bpm, { id: snap.id, name: snap.name, originTick: snap.originTick, nowMs: snap.startedAtMs });
    take.state = snap.state;
    take.round = snap.round;
    take.events = structuredClone(snap.events);
    take.notes = structuredClone(snap.notes);
    take.finishedAtMs = snap.finishedAtMs;
    return take;
  }
}

/** 原演奏试听条目：使用原始整数刻，不做任何量化 */
export function buildOriginalItems(take: RecordingTake): PreviewItem[] {
  return take.notes
    .filter((n) => n.rawEnd !== null && n.rawEnd > n.rawStart)
    .map((n) => ({
      sourceId: n.id,
      memberIds: [n.id],
      start: take.originTick + n.rawStart,
      duration: n.rawEnd! - n.rawStart,
      pitches: [n.midi],
      trackId: 'preview' as const,
    }))
    .sort((a, b) => a.start - b.start);
}

/** 量化试听条目：只包含已有合法最终结果的音 */
export function buildQuantizedItems(take: RecordingTake, mode: QuantizeMode): PreviewItem[] {
  return take
    .quantizedNotes(mode)
    .filter((q): q is QuantizedNote & { start: number; end: number } => q.status === 'final' && q.start !== null && q.end !== null)
    .map((q) => ({
      sourceId: q.noteId,
      memberIds: [q.noteId],
      start: take.originTick + q.start!,
      duration: q.end! - q.start!,
      pitches: [q.midi],
      trackId: 'preview' as const,
    }))
    .sort((a, b) => a.start - b.start);
}

/** 等起止的量化音分组（和弦）；交叠且不等起止的音保留为独立组 */
interface FittedGroup {
  start: number;
  end: number;
  pitches: number[];
  noteIds: string[];
}

function groupFinalNotes(take: RecordingTake, mode: QuantizeMode): FittedGroup[] {
  const finals = take
    .quantizedNotes(mode)
    .filter((q): q is QuantizedNote & { start: number; end: number } => q.status === 'final' && q.start !== null && q.end !== null);
  const map = new Map<string, FittedGroup>();
  for (const q of finals) {
    const key = `${q.start}@${q.end}`;
    const g = map.get(key);
    if (g) {
      g.pitches.push(q.midi);
      g.noteIds.push(q.noteId);
    } else {
      map.set(key, { start: q.start, end: q.end, pitches: [q.midi], noteIds: [q.noteId] });
    }
  }
  return [...map.values()].sort((a, b) => a.start - b.start || a.end - b.end);
}

function groupsOverlap(a: FittedGroup, b: FittedGroup): boolean {
  return a.start < b.end && b.start < a.end;
}

export interface VoicePlan {
  /** 每个新声部内的分组（已按起点排序，组内互不交叠） */
  voices: FittedGroup[][];
  /** 无可行量化、未写入的音 */
  skipped: QuantizedNote[];
}

/**
 * 分声部规划：
 * - 等起止的不同音已在 groupFinalNotes 合并为和弦；
 * - 各组按起点排序，贪心地放入第一个与之互不交叠的声部，放不下就开新声部；
 *   交叠且不等起止的事件因此分流到不同声部，不截短、不合并来源。
 */
export function planVoices(take: RecordingTake, mode: QuantizeMode): VoicePlan {
  const groups = groupFinalNotes(take, mode);
  const voices: FittedGroup[][] = [];
  for (const g of groups) {
    const placed = voices.find((voice) => voice.every((other) => !groupsOverlap(other, g)));
    if (placed) placed.push(g);
    else voices.push([g]);
  }
  const skipped = take.quantizedNotes(mode).filter((q) => q.status !== 'final');
  return { voices, skipped };
}

/** 模拟器脚本条目：atMs 为相对开录的毫秒时刻；pause/resume 控制音乐时钟冻结/恢复 */
export type ScriptEvent =
  | { atMs: number; type: 'press' | 'release'; key: string; midi: number }
  | { atMs: number; type: 'pause' | 'resume' };

export interface SimulatorHooks {
  /** 调度一个回调（默认 setTimeout） */
  schedule?: (fn: () => void, delayMs: number) => number;
  cancel?: (handle: number) => void;
  /** 每个脚本事件触发时回调（供 UI 即时发声） */
  onEvent?: (e: ScriptEvent, accepted: boolean) => void;
}

/**
 * 本地输入模拟器：按脚本把按下/抬起喂给 take，时刻由音乐时钟换算成整数刻，
 * 不使用浏览器回调到达时间——回调只负责“在 atMs 唤醒”，记入的刻来自时钟对 atMs 的解释。
 */
export class InputSimulator {
  private handles: number[] = [];
  private stopped = false;

  constructor(
    private take: RecordingTake,
    private clock: MusicClock,
    private hooks: SimulatorHooks = {},
  ) {}

  run(script: ScriptEvent[], nowProvider: () => number): void {
    const schedule = this.hooks.schedule ?? ((fn, delay) => setTimeout(fn, delay) as unknown as number);
    const base = nowProvider();
    const sorted = [...script].sort((a, b) => a.atMs - b.atMs);
    for (const e of sorted) {
      const handle = schedule(() => {
        if (this.stopped) return;
        if (e.type === 'pause') {
          this.clock.pause(base + e.atMs);
          this.hooks.onEvent?.(e, true);
          return;
        }
        if (e.type === 'resume') {
          this.clock.resume(base + e.atMs);
          this.hooks.onEvent?.(e, true);
          return;
        }
        // 刻由时钟按“脚本约定的音乐时刻 atMs”解释，与回调实际到达时刻无关
        const tick = this.clock.integerTick(base + e.atMs);
        const keyEvent = e as Extract<ScriptEvent, { type: 'press' | 'release' }>;
        const accepted =
          keyEvent.type === 'press'
            ? this.take.press(keyEvent.key, keyEvent.midi, tick) !== null
            : this.take.release(keyEvent.key, tick) !== null;
        this.hooks.onEvent?.(e, accepted);
      }, Math.max(0, e.atMs));
      this.handles.push(handle);
    }
  }

  stop(): void {
    this.stopped = true;
    const cancel = this.hooks.cancel ?? ((h) => clearTimeout(h));
    for (const h of this.handles) cancel(h);
    this.handles = [];
  }
}

/**
 * 内置模拟脚本预设，覆盖题目要求的边界场景。
 * 速度固定 120 BPM（每拍 0.5s，120 刻 = 0.25s）。
 */
export const SAMPLE_SCRIPTS: { name: string; description: string; events: ScriptEvent[] }[] = [
  {
    name: '题目算例（70/280 刻）',
    description: '按下于 70 刻、抬起于 280 刻：起点优先 120→240，联合 0→240',
    // 120 BPM 下 1 刻 ≈ 1.0417ms：70 刻 ≈ 73ms，280 刻 ≈ 292ms
    events: [
      { atMs: 73, type: 'press', key: 'sim:C4', midi: 60 },
      { atMs: 292, type: 'release', key: 'sim:C4', midi: 60 },
    ],
  },
  {
    name: '很短按键',
    description: '约 48 刻的极短音：终点容差内无满足最小时值的网格，留待人工补终点',
    // 按下 100ms≈96 刻，抬起 150ms≈144 刻，原时长仅 48 刻
    events: [
      { atMs: 100, type: 'press', key: 'sim:D4', midi: 62 },
      { atMs: 150, type: 'release', key: 'sim:D4', midi: 62 },
    ],
  },
  {
    name: '重叠不同音',
    description: 'C4 保持期间按下 E4 再抬起，两个音起止不等，必须分流到两个声部',
    events: [
      { atMs: 0, type: 'press', key: 'sim:C4', midi: 60 },
      { atMs: 250, type: 'press', key: 'sim:E4', midi: 64 },
      { atMs: 500, type: 'release', key: 'sim:E4', midi: 64 },
      { atMs: 750, type: 'release', key: 'sim:C4', midi: 60 },
    ],
  },
  {
    name: '暂停后抬起',
    description: '按下后暂停 500ms（刻不增长），恢复后抬起：松键归属原轮次且时值不含暂停段',
    events: [
      { atMs: 0, type: 'press', key: 'sim:G4', midi: 67 },
      { atMs: 250, type: 'pause' },
      { atMs: 750, type: 'resume' },
      { atMs: 1000, type: 'release', key: 'sim:G4', midi: 67 },
    ],
  },
  {
    name: '临近小节线',
    description: '在 1850 刻附近按下、跨小节线抬起，验证跨小节按父规则拆分连音',
    // 1850 刻 ≈ 1927ms；2050 刻 ≈ 2135ms
    events: [
      { atMs: 1927, type: 'press', key: 'sim:A4', midi: 69 },
      { atMs: 2135, type: 'release', key: 'sim:A4', midi: 69 },
    ],
  },
  {
    name: '重复按下与和弦',
    description: '同一未抬起键重复按下被忽略；两个音等起止组成和弦',
    events: [
      { atMs: 0, type: 'press', key: 'sim:C4', midi: 60 },
      { atMs: 100, type: 'press', key: 'sim:C4', midi: 60 },
      { atMs: 0, type: 'press', key: 'sim:E4', midi: 64 },
      { atMs: 500, type: 'release', key: 'sim:C4', midi: 60 },
      { atMs: 500, type: 'release', key: 'sim:E4', midi: 64 },
    ],
  },
];

/** 提交录制到工程：把分声部规划写成新声部；越小节的事件由 addEvent 按父规则拆分并连音 */
export interface CommitResult {
  ok: boolean;
  reason?: string;
  project?: Project;
  /** 本次生成的声部 id */
  trackIds: string[];
  /** 无可行量化而未写入的音（留待调整） */
  skipped: QuantizedNote[];
}

const VOICE_COLORS = ['#059669', '#7c3aed', '#d97706', '#0891b2', '#be185d'];

export function commitTakeToProject(project: Project, take: RecordingTake, mode: QuantizeMode): CommitResult {
  if (take.state === 'cancelled') return { ok: false, reason: '该轮录制已取消，不写谱', trackIds: [], skipped: [] };
  const plan = planVoices(take, mode);
  if (plan.voices.length === 0) {
    return { ok: false, reason: '没有可写入的最终量化音', trackIds: [], skipped: plan.skipped };
  }
  let next: Project = structuredClone(project);
  const trackIds: string[] = [];
  plan.voices.forEach((voice, vi) => {
    const trackId = uid('track');
    const name = `${take.name} · 声部 ${vi + 1}`;
    next = {
      ...next,
      tracks: [...next.tracks, { id: trackId, name, color: VOICE_COLORS[next.tracks.length % VOICE_COLORS.length], events: [], takeId: take.id }],
    };
    for (const g of voice) {
      const note = makeNote(take.originTick + g.start, g.end - g.start, [...g.pitches].sort((a, b) => a - b));
      note.takeId = take.id;
      note.originEventId = note.id;
      const r = addEvent(next, trackId, note);
      if (!r.ok || !r.project) {
        // 规划已保证同声部不交叠且全部量化合法；走到这里说明工程不变量被外部破坏
        return { ok: false, reason: `写入失败：${r.reason ?? '未知错误'}`, trackIds, skipped: plan.skipped };
      }
      next = r.project;
      // addEvent 拆分可能换 id（首段保留原 id），给所有成员补上来源轮次标记
      const track = next.tracks.find((t) => t.id === trackId)!;
      for (const e of track.events) {
        if (e.kind === 'note' && (e.originEventId === note.id || e.id === note.id)) e.takeId = take.id;
      }
    }
    trackIds.push(trackId);
  });
  return { ok: true, project: next, trackIds, skipped: plan.skipped };
}

/** 确认一次撤销：移除本轮生成的全部声部与带本轮标记的事件，工程其余内容不动 */
export function removeTakeFromProject(project: Project, takeId: string): Project {
  const next = structuredClone(project);
  next.tracks = next.tracks
    .filter((t) => t.takeId !== takeId)
    .map((t) => ({
      ...t,
      // 兜底：即使声部不是整轮生成，也剔除混入的本轮事件
      events: t.events.filter((e) => !(e.kind === 'note' && e.takeId === takeId)),
    }));
  return next;
}

/** 工程里是否存在某轮录制生成的内容（控制“整轮撤销”按钮可用性） */
export function projectHasTake(project: Project, takeId: string): boolean {
  return project.tracks.some((t) => t.takeId === takeId || t.events.some((e) => e.kind === 'note' && e.takeId === takeId));
}

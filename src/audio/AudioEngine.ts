/**
 * Web Audio 播放引擎。
 * - 声音时间只由速度分段的拍数换算（tickToSeconds），绝不使用图上距离。
 * - 连音组在 collectSoundedItems 阶段已合并，这里每组只发声一次，持续至组末。
 * - 和弦（多音高）同时起声。
 * - 暂停/定位：立即停止旧声音；若定位点落在某个仍在持续的组内部，
 *   按剩余时值恢复该组声音。
 * - 播放中编辑进入待采用稿：不重排当前发声序列，旧结束事件不得推进新播放。
 */

import { buildSegments, secondsToTick, tickToSeconds } from '../model/tempo';
import type { TempoSegment } from '../model/tempo';
import { midiToFrequency } from '../model/pitches';
import { collectSoundedItems } from '../model/project';
import { BAR_TICKS, TICKS_PER_BEAT } from '../model/constants';
import type { Project, SoundedItem } from '../model/types';

export interface ActiveVoice {
  osc: OscillatorNode;
  gain: GainNode;
  /** 计划停止的 AudioContext 时间 */
  stopAt: number;
  item: SoundedItem;
}

export interface PlaybackState {
  status: 'idle' | 'playing' | 'paused';
  /** 起点（全局刻） */
  originTick: number;
  /** 起点对应的 AudioContext 时间（秒） */
  originCtxTime: number;
  /** 暂停时已播放到的全局刻 */
  pausedTick: number;
}

export interface EngineCallbacks {
  onTick?: (globalTick: number, activeItemIds: string[]) => void;
  onEnded?: () => void;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private voices: ActiveVoice[] = [];
  private items: SoundedItem[] = [];
  private state: PlaybackState = { status: 'idle', originTick: 0, originCtxTime: 0, pausedTick: 0 };
  private rafId: number | null = null;
  private cb: EngineCallbacks;
  private endTick = 0;
  /** 待采用稿标记：当前序列对应的工程版本 */
  private adopted = true;
  /** 会话类型：工程播放 vs 录制试听（试听结束不触发草稿转正） */
  private kind: 'project' | 'preview' = 'project';

  constructor(cb: EngineCallbacks = {}) {
    this.cb = cb;
  }

  private ensureCtx(): AudioContext {
    if (!this.ctx) {
      const Ctor: typeof AudioContext =
        window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctor();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.2;
      this.master.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  get isPlaying(): boolean {
    return this.state.status === 'playing';
  }

  get isPaused(): boolean {
    return this.state.status === 'paused';
  }

  get isIdle(): boolean {
    return this.state.status === 'idle';
  }

  /** 从工程构建发声序列（连音组已合并） */
  private buildItems(project: Project): void {
    this.items = project.tracks.flatMap((t) => collectSoundedItems(t)).sort((a, b) => a.start - b.start);
    this.endTick = project.barCount * BAR_TICKS;
    this.adopted = true;
    this.kind = 'project';
  }

  /** 当前是否为录制试听会话（试听结束不得推进正式稿/草稿状态） */
  get isPreviewSession(): boolean {
    return this.kind === 'preview';
  }

  /** 标记工程在播放中被修改：新稿待下一次启动采用 */
  markPendingAdoption(): void {
    this.adopted = false;
  }

  get usesAdoptedProject(): boolean {
    return this.adopted;
  }

  /** 当前发声序列条目数（测试/诊断用；待采用稿不会改变此值，直到下次 play 重建） */
  get scheduledCount(): number {
    return this.items.length;
  }

  private stopAllVoices(): void {
    const now = this.ctx ? this.ctx.currentTime : 0;
    for (const v of this.voices) {
      try {
        v.gain.gain.cancelScheduledValues(now);
        v.gain.gain.setTargetAtTime(0, now, 0.01);
        v.osc.stop(now + 0.05);
      } catch {
        /* 已停止的节点忽略 */
      }
    }
    this.voices = [];
  }

  private startVoice(item: SoundedItem, when: number, durationSec: number): void {
    if (!this.ctx || !this.master || durationSec <= 0) return;
    for (const midi of item.pitches) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = midiToFrequency(midi);
      gain.gain.setValueAtTime(0.0001, when);
      gain.gain.exponentialRampToValueAtTime(0.9, when + 0.02);
      gain.gain.setValueAtTime(0.9, Math.max(when, when + durationSec - 0.05));
      gain.gain.exponentialRampToValueAtTime(0.0001, when + durationSec);
      osc.connect(gain);
      gain.connect(this.master);
      osc.start(when);
      osc.stop(when + durationSec + 0.02);
      this.voices.push({ osc, gain, stopAt: when + durationSec, item });
    }
  }

  /**
   * 从指定全局刻开始播放。
   * 先停掉所有旧声音；若起点位于某持续组内部，则以剩余时值恢复该组。
   */
  play(project: Project, fromTick?: number): void {
    const ctx = this.ensureCtx();
    if (ctx.state === 'suspended') void ctx.resume();
    this.stopAllVoices();
    if (this.state.status !== 'paused' || fromTick !== undefined || !this.adopted) {
      this.buildItems(project);
    }
    const segs = buildSegments(project.tempos);
    const startTick = fromTick ?? (this.state.status === 'paused' ? this.state.pausedTick : 0);
    this.scheduleItems(this.items, startTick, segs, project.barCount * BAR_TICKS);
  }

  /**
   * 试听任意发声序列（原演奏/量化预览）。
   * 使用固定 BPM 的单段速度解释（录制期间速度固定，不读工程速度标记），
   * 与工程播放会话隔离：结束回调不触发草稿转正。
   */
  playItems(items: SoundedItem[], bpm: number, originTick = 0): void {
    const ctx = this.ensureCtx();
    if (ctx.state === 'suspended') void ctx.resume();
    this.stopAllVoices();
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    const segs: TempoSegment[] = [{ startTick: 0, bpm }];
    this.items = [...items].sort((a, b) => a.start - b.start);
    this.kind = 'preview';
    // 试听序列不是工程稿：强制下次工程 play 重建，避免暂停后恢复误重播试听条目
    this.adopted = false;
    const endTick = this.items.reduce((mx, i) => Math.max(mx, i.start + i.duration), originTick);
    this.endTick = Math.max(endTick, originTick + TICKS_PER_BEAT);
    this.scheduleItems(this.items, originTick, segs, this.endTick);
  }

  /**
   * 按键即时反馈：立刻发声固定时长，不进入工程播放序列、不动播放状态。
   * 用于屏幕键盘/电脑键盘按下时的可听反馈。
   */
  playNoteNow(midi: number, durationSec = 0.18): void {
    const ctx = this.ensureCtx();
    if (ctx.state === 'suspended') void ctx.resume();
    this.startVoice(
      { sourceId: `live-${midi}`, memberIds: [], start: 0, duration: 0, pitches: [midi], trackId: 'live' },
      ctx.currentTime + 0.01,
      durationSec,
    );
  }

  /** 调度核心：按速度分段把条目排到 AudioContext 时间轴并启动推进循环 */
  private scheduleItems(items: SoundedItem[], startTick: number, segs: TempoSegment[], endTick: number): void {
    const ctx = this.ctx!;
    const originCtx = ctx.currentTime + 0.03;
    this.state = { status: 'playing', originTick: startTick, originCtxTime: originCtx, pausedTick: startTick };
    this.endTick = endTick;

    for (const item of items) {
      const itemEnd = item.start + item.duration;
      if (itemEnd <= startTick) continue;
      const soundStartTick = Math.max(item.start, startTick);
      const startSec = tickToSeconds(soundStartTick, segs) - tickToSeconds(startTick, segs);
      const stopSec = tickToSeconds(itemEnd, segs) - tickToSeconds(startTick, segs);
      this.startVoice(item, originCtx + startSec, stopSec - startSec);
    }
    this.loop(segs);
  }

  private loop(segs: ReturnType<typeof buildSegments>): void {
    const tick = () => {
      if (!this.ctx || this.state.status !== 'playing') return;
      const elapsed = this.ctx.currentTime - this.state.originCtxTime;
      const absSec = tickToSeconds(this.state.originTick, segs) + Math.max(0, elapsed);
      const cur = secondsToTickClamped(absSec, segs, this.endTick);
      const active = this.voices.filter((v) => v.stopAt > this.ctx!.currentTime).map((v) => v.item.sourceId);
      this.cb.onTick?.(cur, [...new Set(active)]);
      if (cur >= this.endTick) {
        const wasPreview = this.kind === 'preview';
        this.stopInternal();
        // 试听自然结束不触发工程 onEnded（不得推进正式稿/草稿状态）
        if (!wasPreview) this.cb.onEnded?.();
        return;
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  /** 暂停：停止旧声音并记录当前刻，恢复时只重播剩余时长 */
  pause(project: Project): number {
    if (!this.ctx || this.state.status !== 'playing') return this.state.pausedTick;
    const segs = buildSegments(project.tempos);
    const elapsed = this.ctx.currentTime - this.state.originCtxTime;
    const absSec = tickToSeconds(this.state.originTick, segs) + Math.max(0, elapsed);
    const cur = secondsToTickClamped(absSec, segs, this.endTick);
    this.stopAllVoices();
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.state = { ...this.state, status: 'paused', pausedTick: cur };
    this.cb.onTick?.(cur, []);
    return cur;
  }

  /** 定位：暂停旧声音；若目标点在持续组内，恢复该组剩余时长 */
  seek(project: Project, targetTick: number): void {
    const ctx = this.ensureCtx();
    this.stopAllVoices();
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    if (this.state.status === 'idle' || this.state.status === 'paused' || !this.adopted) {
      this.buildItems(project);
    }
    const segs = buildSegments(project.tempos);
    this.state = { status: 'paused', originTick: targetTick, originCtxTime: ctx.currentTime, pausedTick: targetTick };
    // 预览目标点仍在持续的组（剩余时长），让“恢复剩余时长”可被听见
    const originCtx = ctx.currentTime + 0.03;
    for (const item of this.items) {
      const itemEnd = item.start + item.duration;
      if (item.start <= targetTick && itemEnd > targetTick) {
        const stopSec = tickToSeconds(itemEnd, segs) - tickToSeconds(targetTick, segs);
        this.startVoice(item, originCtx, stopSec);
      }
    }
    this.cb.onTick?.(targetTick, this.voices.map((v) => v.item.sourceId));
  }

  stop(): void {
    this.stopInternal();
    this.cb.onTick?.(0, []);
  }

  private stopInternal(): void {
    this.stopAllVoices();
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.state = { status: 'idle', originTick: 0, originCtxTime: 0, pausedTick: 0 };
    // 会话结束：下次工程 play 从 idle 重建序列，复位会话标记避免误判待采用稿
    this.kind = 'project';
    this.adopted = true;
  }

  dispose(): void {
    this.stopInternal();
    if (this.ctx) void this.ctx.close();
    this.ctx = null;
    this.master = null;
  }

  get currentTick(): number {
    return this.state.status === 'paused' ? this.state.pausedTick : this.state.originTick;
  }
}

function secondsToTickClamped(seconds: number, segs: ReturnType<typeof buildSegments>, endTick: number): number {
  return Math.min(secondsToTick(seconds, segs), endTick);
}

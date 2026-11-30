import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioEngine } from './AudioEngine';
import { BAR_TICKS, TICKS_PER_BEAT } from '../model/constants';
import { collectSoundedItems } from '../model/project';
import { buildSampleProject } from '../model/sampleProject';
import { buildSegments, tickToSeconds } from '../model/tempo';

interface FakeOsc {
  type: string;
  frequency: { value: number };
  startedAt: number[];
  stoppedAt: number[];
  start(t: number): void;
  stop(t: number): void;
  connect(): void;
}
interface FakeParam {
  value: number;
  setValueAtTime(v: number, t: number): void;
  exponentialRampToValueAtTime(v: number, t: number): void;
  cancelScheduledValues(t: number): void;
  setTargetAtTime(v: number, t: number, c: number): void;
}
interface FakeGain {
  gain: FakeParam;
  connect(): void;
}

class FakeAudioContext {
  currentTime = 10;
  state = 'running';
  destination = {};
  oscillators: FakeOsc[] = [];
  resume(): Promise<void> {
    return Promise.resolve();
  }
  private param(): FakeParam {
    return {
      value: 0,
      setValueAtTime() {},
      exponentialRampToValueAtTime() {},
      cancelScheduledValues() {},
      setTargetAtTime() {},
    };
  }
  createGain(): FakeGain {
    return { gain: this.param(), connect() {} };
  }
  createOscillator(): FakeOsc {
    const osc: FakeOsc = {
      type: '',
      frequency: { value: 0 },
      startedAt: [],
      stoppedAt: [],
      start(t) {
        this.startedAt.push(t);
      },
      stop(t) {
        this.stoppedAt.push(t);
      },
      connect() {},
    };
    this.oscillators.push(osc);
    return osc;
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}

beforeEach(() => {
  (globalThis as unknown as { window: unknown }).window = { AudioContext: FakeAudioContext };
  (globalThis as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = () => 0;
  (globalThis as unknown as { cancelAnimationFrame: unknown }).cancelAnimationFrame = () => {};
});

describe('音频引擎调度', () => {
  it('连音组只发声一次、和弦同时起声，调度数与发声条目一致', () => {
    const engine = new AudioEngine();
    const p = buildSampleProject();
    engine.play(p);
    const ctx = (engine as unknown as { ctx: FakeAudioContext }).ctx;
    const expectedOsc = p.tracks.flatMap((t) => collectSoundedItems(t)).reduce((n, i) => n + i.pitches.length, 0);
    expect(ctx.oscillators.length).toBe(expectedOsc);
    // 每个振荡器只 start 一次
    for (const o of ctx.oscillators) expect(o.startedAt).toHaveLength(1);
    engine.dispose();
  });

  it('暂停停止旧声音并记录刻位；恢复时从该刻继续调度', () => {
    const engine = new AudioEngine();
    const p = buildSampleProject();
    engine.play(p);
    const ctx = (engine as unknown as { ctx: FakeAudioContext }).ctx;
    ctx.currentTime = 11; // 已过 1 秒
    const pausedTick = engine.pause(p);
    expect(pausedTick).toBeGreaterThan(0);
    // 旧声音均被 stop
    for (const o of ctx.oscillators) expect(o.stoppedAt.length).toBeGreaterThan(0);
    const before = ctx.oscillators.length;
    engine.play(p);
    expect(ctx.oscillators.length).toBeGreaterThan(before); // 恢复产生新调度
    engine.dispose();
  });

  it('定位到持续组内部时按剩余时长恢复（短于完整时长）', () => {
    const engine = new AudioEngine();
    const p = buildSampleProject();
    // 长音组 480 -> 2640 刻；定位到 1200 刻（该刻只有长音组在发声，伴奏处为休止）
    const target = 1200;
    engine.seek(p, target);
    const ctx = (engine as unknown as { ctx: FakeAudioContext }).ctx;
    const segs = buildSegments(p.tempos);
    const remaining = tickToSeconds(2640, segs) - tickToSeconds(target, segs);
    // 此刻仅长音组被恢复，取最新振荡器即可
    const recent = ctx.oscillators[ctx.oscillators.length - 1];
    const dur = recent.stoppedAt[0] - recent.startedAt[0];
    // stop 时刻含 0.02s 释放尾音，用一位小数容差
    expect(dur).toBeCloseTo(remaining, 1);
    expect(dur).toBeLessThan(tickToSeconds(2640 - 480, segs));
    engine.dispose();
  });

  it('播放中编辑进入待采用稿：旧序列不被推进，下次播放才重建', () => {
    const engine = new AudioEngine();
    const p = buildSampleProject();
    engine.play(p);
    const countBefore = engine.scheduledCount;
    engine.markPendingAdoption();
    expect(engine.usesAdoptedProject).toBe(false);
    expect(engine.scheduledCount).toBe(countBefore); // 旧结束事件不推进新播放
    // 下一次 play 采用新稿（这里用同工程重建，计数恢复为 adopted）
    engine.play(p);
    expect(engine.usesAdoptedProject).toBe(true);
    expect(engine.scheduledCount).toBe(countBefore);
    engine.dispose();
  });

  it('声音时间不随布局变化：两种布局下调度时刻完全相同', () => {
    const engineA = new AudioEngine();
    const engineB = new AudioEngine();
    const p1 = { ...buildSampleProject(), layoutMode: 'proportional' as const };
    const p2 = { ...buildSampleProject(), layoutMode: 'local' as const };
    engineA.play(p1);
    engineB.play(p2);
    const a = (engineA as unknown as { ctx: FakeAudioContext }).ctx.oscillators.map((o) => [o.startedAt[0], o.stoppedAt[0]]);
    const b = (engineB as unknown as { ctx: FakeAudioContext }).ctx.oscillators.map((o) => [o.startedAt[0], o.stoppedAt[0]]);
    expect(a).toEqual(b);
    engineA.dispose();
    engineB.dispose();
  });

  it('快改速度：提速小节（第 4 小节 160 BPM）的事件调度间隔更短', () => {
    const engine = new AudioEngine();
    const p = buildSampleProject();
    engine.play(p);
    const segs = buildSegments(p.tempos);
    // 第 1 小节 100 BPM 一拍 0.6s；第 4 小节 160 BPM 一拍 0.375s
    const slowBeat = tickToSeconds(TICKS_PER_BEAT, segs) - tickToSeconds(0, segs);
    const fastBeat = tickToSeconds(3 * BAR_TICKS + TICKS_PER_BEAT, segs) - tickToSeconds(3 * BAR_TICKS, segs);
    expect(slowBeat).toBeCloseTo(0.6, 5);
    expect(fastBeat).toBeCloseTo(0.375, 5);
    expect(fastBeat).toBeLessThan(slowBeat);
    engine.dispose();
  });

  it('playItems 用固定 BPM 单段速度调度试听序列，并标记为预览会话', () => {
    const engine = new AudioEngine();
    const items = [
      { sourceId: 'a', memberIds: ['a'], start: 0, duration: 240, pitches: [60], trackId: 'preview' as const },
      { sourceId: 'b', memberIds: ['b'], start: 480, duration: 120, pitches: [64], trackId: 'preview' as const },
    ];
    engine.playItems(items, 120);
    expect(engine.isPreviewSession).toBe(true);
    const ctx = (engine as unknown as { ctx: FakeAudioContext }).ctx;
    // 两个单音各一个振荡器
    const previewOsc = ctx.oscillators.slice(-2);
    // 120 BPM：240 刻 = 0.25s，第二条起点 480 刻 = 0.5s
    const firstStart = previewOsc[0].startedAt[0];
    expect(previewOsc[1].startedAt[0] - firstStart).toBeCloseTo(0.5, 5);
    // stop 含 0.02s 释放尾音（与工程播放同一调度核心）
    expect(previewOsc[0].stoppedAt[0] - previewOsc[0].startedAt[0]).toBeCloseTo(0.27, 5);
    engine.dispose();
  });

  it('试听自然结束不触发工程 onEnded；下次工程播放重建为工程会话', () => {
    const rafHolder: { cb: (() => void) | null } = { cb: null };
    (globalThis as unknown as { requestAnimationFrame: (cb: () => void) => number }).requestAnimationFrame = (cb) => {
      rafHolder.cb = cb;
      return 1;
    };
    const onEnded = vi.fn();
    const engine = new AudioEngine({ onEnded });
    engine.playItems(
      [{ sourceId: 'a', memberIds: ['a'], start: 0, duration: 120, pitches: [60], trackId: 'preview' as const }],
      120,
    );
    const ctx = (engine as unknown as { ctx: FakeAudioContext }).ctx;
    // 试听 endTick 至少为一拍 480 刻（0.5s）；把时钟拨到结束之后再跑一帧
    ctx.currentTime = 20;
    rafHolder.cb?.();
    expect(onEnded).not.toHaveBeenCalled();
    expect(engine.isIdle).toBe(true);

    const p = buildSampleProject();
    engine.play(p);
    expect(engine.isPreviewSession).toBe(false);
    expect(engine.usesAdoptedProject).toBe(true);
    expect(engine.scheduledCount).toBe(p.tracks.flatMap((t) => collectSoundedItems(t)).length);
    engine.dispose();
  });

  it('playNoteNow 即时发声但不改变播放状态', () => {
    const engine = new AudioEngine();
    expect(engine.isIdle).toBe(true);
    engine.playNoteNow(60);
    const ctx = (engine as unknown as { ctx: FakeAudioContext }).ctx;
    expect(ctx.oscillators.length).toBe(1);
    expect(engine.isIdle).toBe(true);
    engine.dispose();
  });
});

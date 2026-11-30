/**
 * 键盘录制状态钩子：把纯模型（RecordingTake/MusicClock/InputSimulator）接到 React、
 * AudioEngine 与 IndexedDB。
 *
 * 时刻纪律：所有 press/release 携带的刻都来自 MusicClock 对 performance.now 的固定速度解释；
 * RAF 只负责刷新显示刻，暂停时停止推进（刻不增长）。浏览器键盘/指针回调的到达时间不参与计时。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AudioEngine } from '../audio/AudioEngine';
import {
  InputSimulator,
  MusicClock,
  RecordingTake,
  buildOriginalItems,
  buildQuantizedItems,
  commitTakeToProject,
  projectHasTake,
  removeTakeFromProject,
} from '../model/recording';
import type { QuantizeMode, QuantizedNote, RawKeyEvent, ScriptEvent, TakeSnapshot } from '../model/recording';
import type { Project } from '../model/types';
import { storage } from '../storage/idb';

export type RecordingPhase = 'idle' | 'recording' | 'paused' | 'finished';

export interface TakeSummary {
  id: string;
  name: string;
  bpm: number;
  state: 'recording' | 'finished' | 'cancelled';
  noteCount: number;
  eventCount: number;
  committed: boolean;
}

interface Options {
  engine: AudioEngine | null;
  project: Project | null;
  applyProject: (mutator: (p: Project) => Project | null) => void;
  onToast: (msg: string) => void;
}

export function useRecording({ engine, project, applyProject, onToast }: Options) {
  const [takes, setTakes] = useState<RecordingTake[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [phase, setPhase] = useState<RecordingPhase>('idle');
  const [mode, setMode] = useState<QuantizeMode>('start-priority');
  const [bpm, setBpm] = useState(120);
  const [simulating, setSimulating] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const clockRef = useRef<MusicClock | null>(null);
  const simRef = useRef<InputSimulator | null>(null);
  const finishHandleRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  /** 显示刻放 ref：RAF 只通知订阅者，不触发 App 级重渲染 */
  const tickRef = useRef(0);
  const tickListeners = useRef(new Set<(tick: number) => void>());

  const current = useMemo(() => takes.find((t) => t.id === currentId) ?? null, [takes, currentId]);

  /** 面板订阅音乐刻（本地 state 更新，重渲染范围限录制面板） */
  const subscribeTick = useCallback((fn: (tick: number) => void) => {
    tickListeners.current.add(fn);
    fn(tickRef.current);
    return () => {
      tickListeners.current.delete(fn);
    };
  }, []);

  // 初始恢复：原录制快照从 IndexedDB 复活，保持可查看与可整轮撤销
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const snaps = await storage.loadTakes();
      if (cancelled) return;
      const revived = snaps.filter((s) => s.state !== 'cancelled').map((s) => RecordingTake.revive(s));
      setTakes(revived);
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const persist = useCallback((list: RecordingTake[]) => {
    const snaps: TakeSnapshot[] = list.map((t) => t.toJSON());
    void storage.saveTakes(snaps);
  }, []);

  const replaceTakes = useCallback(
    (updater: (list: RecordingTake[]) => RecordingTake[]) => {
      setTakes((prev) => {
        const next = updater(prev);
        persist(next);
        return next;
      });
    },
    [persist],
  );

  const emitTick = useCallback((tick: number) => {
    tickRef.current = tick;
    for (const fn of tickListeners.current) fn(tick);
  }, []);

  // 显示刻推进：仅在录音运行中跑 RAF；暂停/结束后刻冻结，且不触发 App 级渲染
  useEffect(() => {
    if (phase !== 'recording') {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      return;
    }
    const tick = () => {
      const clock = clockRef.current;
      if (clock) emitTick(clock.integerTick(performance.now()));
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, [phase, emitTick]);

  const stopSimulation = useCallback(() => {
    simRef.current?.stop();
    simRef.current = null;
    if (finishHandleRef.current !== null) {
      clearTimeout(finishHandleRef.current);
      finishHandleRef.current = null;
    }
    setSimulating(false);
  }, []);

  /** 工程整体清空重置时同步丢弃全部轮次（IDB 由调用方 storage.reset 清除） */
  const resetTakes = useCallback(() => {
    stopSimulation();
    clockRef.current = null;
    setTakes([]);
    setCurrentId(null);
    setPhase('idle');
    emitTick(0);
    void storage.saveTakes([]);
  }, [stopSimulation, emitTick]);

  /** 开新一轮录制；若上一轮模拟器仍有未触发回调，先停掉，迟到消息因此被拒绝 */
  const startTake = useCallback(
    (takeBpm = bpm) => {
      stopSimulation();
      const now = performance.now();
      // 上一轮未正常收尾（如模拟器中途重录）：自动结束，缺抬起的音转为待人工补终点
      if (current && current.state === 'recording') {
        current.finish(now);
      }
      const take = new RecordingTake(takeBpm, { nowMs: now });
      const clock = new MusicClock(takeBpm);
      clock.start(now);
      clockRef.current = clock;
      replaceTakes((list) => [...list, take]);
      setCurrentId(take.id);
      setPhase('recording');
      setBpm(takeBpm);
      emitTick(0);
    },
    [bpm, current, replaceTakes, stopSimulation, emitTick],
  );

  const pauseTake = useCallback(() => {
    const clock = clockRef.current;
    if (!clock || phase !== 'recording') return;
    const frozen = clock.pause(performance.now());
    emitTick(frozen);
    setPhase('paused');
  }, [phase, emitTick]);

  const resumeTake = useCallback(() => {
    const clock = clockRef.current;
    if (!clock || phase !== 'paused') return;
    clock.resume(performance.now());
    setPhase('recording');
  }, [phase]);

  const finishTake = useCallback(() => {
    if (!current) return;
    stopSimulation();
    current.finish(performance.now());
    const frozen = clockRef.current?.integerTick(performance.now()) ?? tickRef.current;
    emitTick(frozen);
    replaceTakes((list) => list.map((t) => (t.id === current.id ? current : t)));
    setPhase('finished');
  }, [current, replaceTakes, stopSimulation, emitTick]);

  /** 取消整轮：清空事件与音，不写谱，不留快照 */
  const cancelTake = useCallback(() => {
    if (!current) return;
    stopSimulation();
    current.cancel();
    replaceTakes((list) => list.filter((t) => t.id !== current.id));
    setCurrentId(null);
    setPhase('idle');
    emitTick(0);
    clockRef.current = null;
  }, [current, replaceTakes, stopSimulation, emitTick]);

  const pressKey = useCallback(
    (key: string, midi: number) => {
      if (!current || phase === 'idle' || phase === 'finished') return;
      const clock = clockRef.current;
      if (!clock) return;
      const tick = clock.integerTick(performance.now());
      current.press(key, midi, tick);
      engine?.playNoteNow(midi);
      replaceTakes((list) => [...list]);
    },
    [current, phase, engine, replaceTakes],
  );

  const releaseKey = useCallback(
    (key: string) => {
      if (!current || phase === 'idle' || phase === 'finished') return;
      const clock = clockRef.current;
      if (!clock) return;
      const tick = clock.integerTick(performance.now());
      current.release(key, tick);
      replaceTakes((list) => [...list]);
    },
    [current, phase, clockRef, replaceTakes],
  );

  /** 人工给缺抬起的音补终点（整数刻）；旧量化在模型层立即失效并重新计算 */
  const setEnd = useCallback(
    (noteId: string, integerTick: number) => {
      if (!current) return { ok: false, reason: '无进行中的录制' };
      const r = current.setEnd(noteId, integerTick);
      replaceTakes((list) => [...list]);
      if (!r.ok) onToast(r.reason ?? '补终点失败');
      return r;
    },
    [current, replaceTakes, onToast],
  );

  /** 运行本地输入模拟器；结束后自动收尾本轮（缺抬起的音保持未完成） */
  const runSimulation = useCallback(
    (takeBpm: number, script: ScriptEvent[]) => {
      stopSimulation();
      const now = performance.now();
      // 中途重录：自动结束上一轮，旧轮次未触发的回调在 stop 后全部作废
      if (current && current.state === 'recording') {
        current.finish(now);
      }
      const take = new RecordingTake(takeBpm, { nowMs: now, name: '模拟录制' });
      const clock = new MusicClock(takeBpm);
      clock.start(now);
      clockRef.current = clock;
      replaceTakes((list) => [...list, take]);
      setCurrentId(take.id);
      setPhase('recording');
      setBpm(takeBpm);
      emitTick(0);
      setSimulating(true);

      const sim = new InputSimulator(take, clock, {
        onEvent: (e, accepted) => {
          if (e.type === 'press' && accepted) engine?.playNoteNow(e.midi);
          emitTick(clock.integerTick(performance.now()));
          replaceTakes((list) => [...list]);
        },
      });
      simRef.current = sim;
      // 基准时刻固定为时钟原点：回调实际何时到达不影响记刻，只按脚本约定的 atMs 解释
      sim.run(script, () => now);
      const lastAt = script.reduce((mx, e) => Math.max(mx, e.atMs), 0);
      finishHandleRef.current = window.setTimeout(() => {
        take.finish(performance.now());
        simRef.current = null;
        finishHandleRef.current = null;
        setSimulating(false);
        setPhase('finished');
        emitTick(clock.integerTick(performance.now()));
        replaceTakes((list) => [...list]);
      }, lastAt + 120);
    },
    [current, engine, replaceTakes, stopSimulation, emitTick],
  );

  const previewOriginal = useCallback(() => {
    if (!current || !engine) return;
    const items = buildOriginalItems(current);
    if (items.length === 0) return onToast('原录制没有完整按键可试听（缺抬起的音不计入）');
    engine.playItems(items, current.bpm, current.originTick);
  }, [current, engine, onToast]);

  const previewQuantized = useCallback(() => {
    if (!current || !engine) return;
    const items = buildQuantizedItems(current, mode);
    if (items.length === 0) return onToast('当前策略还没有可行的最终量化音可试听');
    engine.playItems(items, current.bpm, current.originTick);
  }, [current, engine, mode, onToast]);

  /** 确认：把互不交叠的事件组织为新声部写入工程（一次历史记录） */
  const commit = useCallback(() => {
    if (!current || !project) return;
    const r = commitTakeToProject(project, current, mode);
    if (!r.ok || !r.project) {
      onToast(r.reason ?? '确认写入失败');
      return;
    }
    const committed = r.project;
    applyProject(() => committed);
    replaceTakes((list) => [...list]);
    onToast(
      `已生成 ${r.trackIds.length} 个新声部${r.skipped.length ? `；${r.skipped.length} 个音无可行量化，留待调整` : '；无遗留音'}`,
    );
  }, [current, project, mode, applyProject, replaceTakes, onToast]);

  /** 选中查看某一已结束的历史轮次（只读；进行中的轮次不可切走） */
  const selectTake = useCallback(
    (id: string) => {
      const t = takes.find((x) => x.id === id);
      if (!t || t.state !== 'finished') return;
      stopSimulation();
      setCurrentId(id);
      setPhase('finished');
      const lastTick = t.notes.reduce((mx, n) => Math.max(mx, n.rawStart, n.rawEnd ?? 0), 0);
      emitTick(lastTick);
    },
    [takes, stopSimulation, emitTick],
  );

  /** 确认一次撤销：移除本轮生成的全部事件/声部 */
  const undoTake = useCallback(
    (takeId: string) => {
      if (!project) return;
      applyProject((p) => removeTakeFromProject(p, takeId));
      onToast('已移除该轮录制生成的全部事件');
    },
    [project, applyProject, onToast],
  );

  const quantized: QuantizedNote[] = useMemo(
    () => (current ? current.quantizedNotes(mode) : []),
    [current, mode, takes],
  );
  const stats = useMemo(() => (current ? current.stats(mode) : null), [current, mode, takes]);
  const rawEvents: RawKeyEvent[] = useMemo(() => (current ? [...current.events] : []), [current, takes]);

  const history: TakeSummary[] = useMemo(
    () =>
      takes.map((t) => ({
        id: t.id,
        name: t.name,
        bpm: t.bpm,
        state: t.state,
        noteCount: t.notes.length,
        eventCount: t.events.length,
        committed: project ? projectHasTake(project, t.id) : false,
      })),
    [takes, project],
  );

  return {
    loaded,
    phase,
    mode,
    bpm,
    subscribeTick,
    simulating,
    current,
    quantized,
    stats,
    rawEvents,
    history,
    setMode,
    setBpm,
    startTake,
    pauseTake,
    resumeTake,
    finishTake,
    cancelTake,
    pressKey,
    releaseKey,
    setEnd,
    runSimulation,
    stopSimulation,
    resetTakes,
    selectTake,
    previewOriginal,
    previewQuantized,
    commit,
    undoTake,
  };
}

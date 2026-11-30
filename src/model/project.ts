/** 工程编辑：纯函数操作 + 撤销/恢复历史。所有不变量在此层保证 */

import { BAR_TICKS, DEFAULT_BPM, barOfTick, isPositiveDuration, isQuantized } from './constants';
import type { NoteEvent, Project, RestEvent, ScoreEvent, TempoMark, Track } from './types';

let counter = 0;
/** 确定性 id（额外传入前缀便于阅读；时间戳仅用于弱随机） */
export function uid(prefix = 'id'): string {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}_${counter}`;
}

export interface OpResult {
  ok: boolean;
  reason?: string;
  project?: Project;
}

export function createProject(name = '新工程'): Project {
  return {
    version: 1,
    name,
    tracks: [],
    tempos: [{ id: uid('tempo'), bar: 0, bpm: DEFAULT_BPM }],
    barCount: 4,
    layoutMode: 'proportional',
  };
}

export function eventEnd(e: ScoreEvent): number {
  return e.start + e.duration;
}

/** 同声部事件是否时间交叠（端点相接不算交叠） */
export function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/** 越界长音/长休止按小节线切分；音符保留同一连音组、同组同高、时段连续 */
export function splitAtBars(ev: ScoreEvent): ScoreEvent[] {
  const segments: ScoreEvent[] = [];
  const totalEnd = ev.start + ev.duration;
  let cursor = ev.start;
  const groupId = ev.kind === 'note' ? ev.tieGroupId ?? uid('tie') : undefined;
  const boundaries: number[] = [];
  while (cursor < totalEnd) {
    const bar = barOfTick(cursor);
    const barEnd = (bar + 1) * BAR_TICKS;
    const segEnd = Math.min(totalEnd, barEnd);
    boundaries.push(segEnd);
    cursor = segEnd;
  }
  cursor = ev.start;
  for (let i = 0; i < boundaries.length; i++) {
    const segEnd = boundaries[i];
    const isFirst = i === 0;
    const isLast = i === boundaries.length - 1;
    if (ev.kind === 'note') {
      const role = boundaries.length === 1 ? 'solo' : isFirst ? 'head' : isLast ? 'tail' : 'middle';
      segments.push({
        ...ev,
        id: isFirst ? ev.id : uid('note'),
        start: cursor,
        duration: segEnd - cursor,
        tieGroupId: groupId,
        tieRole: role,
        originEventId: ev.originEventId ?? ev.id,
      });
    } else {
      segments.push({
        ...ev,
        id: isFirst ? ev.id : uid('rest'),
        start: cursor,
        duration: segEnd - cursor,
      });
    }
    cursor = segEnd;
  }
  return segments;
}

function trackIndex(p: Project, trackId: string): number {
  return p.tracks.findIndex((t) => t.id === trackId);
}

function validateEvent(p: Project, trackId: string, segments: ScoreEvent[], ignoreId?: string): string | null {
  const ti = trackIndex(p, trackId);
  if (ti < 0) return '声部不存在';
  for (const s of segments) {
    if (!isQuantized(s.start) || !isPositiveDuration(s.duration)) return '起点必须是 120 刻的非负整数倍，时值必须是 120 刻的正整数倍';
    if (s.start < 0) return '起点不能早于工程开头';
    if (barOfTick(s.start) !== barOfTick(s.start + s.duration - 1)) return '切分后仍有事件越小节';
    if (s.kind === 'note') {
      if (s.pitches.length === 0) return '音符至少包含一个音高';
      for (const m of s.pitches) if (!Number.isInteger(m)) return '半音编号必须为整数';
    }
    for (const ex of p.tracks[ti].events) {
      if (ex.id === ignoreId) continue;
      if (overlaps(s.start, s.start + s.duration, ex.start, ex.start + ex.duration)) {
        return `与既有事件（起点 ${ex.start} 刻）交叠，同声部不允许交叠`;
      }
    }
  }
  return null;
}

/** 新建声部 */
export function addTrack(p: Project, name: string, color: string): OpResult {
  const np = cloneProject(p);
  np.tracks.push({ id: uid('track'), name, color, events: [] });
  return { ok: true, project: np };
}

export function renameTrack(p: Project, trackId: string, name: string): OpResult {
  const np = cloneProject(p);
  const t = np.tracks.find((x) => x.id === trackId);
  if (!t) return { ok: false, reason: '声部不存在' };
  t.name = name;
  return { ok: true, project: np };
}

/** 加入事件；若越小节则自动拆分（音符生成连音组，休止拆成独立休止） */
export function addEvent(p: Project, trackId: string, ev: ScoreEvent): OpResult {
  const segments = splitAtBars(ev);
  const err = validateEvent(p, trackId, segments);
  if (err) return { ok: false, reason: err };
  const np = cloneProject(p);
  const t = np.tracks[trackIndex(np, trackId)];
  t.events.push(...segments);
  sortTrack(t);
  np.barCount = Math.max(np.barCount, barOfTick(segments[segments.length - 1].start + segments[segments.length - 1].duration - 1) + 1);
  return { ok: true, project: np };
}

/** 删除事件；连音组成员删除会移除整组（长音整体删除） */
export function deleteEvent(p: Project, trackId: string, eventId: string): OpResult {
  const np = cloneProject(p);
  const t = np.tracks[trackIndex(np, trackId)];
  if (!t) return { ok: false, reason: '声部不存在' };
  const target = t.events.find((e) => e.id === eventId);
  if (!target) return { ok: false, reason: '事件不存在' };
  const groupId = target.kind === 'note' ? target.tieGroupId : undefined;
  t.events = t.events.filter((e) => !(groupId && e.kind === 'note' && e.tieGroupId === groupId) && e.id !== eventId);
  return { ok: true, project: np };
}

/** 改时值：连音组任意成员都会以组来源起点重新切分整组 */
export function changeDuration(p: Project, trackId: string, eventId: string, newDuration: number): OpResult {
  if (!isPositiveDuration(newDuration)) return { ok: false, reason: '时值必须是 120 刻的正整数倍' };
  const np = cloneProject(p);
  const ti = trackIndex(np, trackId);
  const t = np.tracks[ti];
  const target = t.events.find((e) => e.id === eventId);
  if (!target) return { ok: false, reason: '事件不存在' };
  const groupId = target.kind === 'note' ? target.tieGroupId : undefined;
  const originStart = target.start;
  const base: ScoreEvent =
    target.kind === 'note'
      ? { ...target, start: originStart, duration: newDuration, tieGroupId: groupId, tieRole: undefined, originEventId: target.originEventId ?? target.id }
      : { ...target, start: originStart, duration: newDuration };
  const removed = new Set(
    t.events.filter((e) => groupId && e.kind === 'note' && e.tieGroupId === groupId).map((e) => e.id),
  );
  removed.add(target.id);
  const rest = t.events.filter((e) => !removed.has(e.id));
  const probe: Project = { ...np, tracks: np.tracks.map((x, i) => (i === ti ? { ...x, events: rest } : x)) };
  const segments = splitAtBars(base);
  const err = validateEvent(probe, trackId, segments);
  if (err) return { ok: false, reason: err };
  t.events = [...rest, ...segments];
  sortTrack(t);
  np.barCount = Math.max(np.barCount, barOfTick(segments[segments.length - 1].start + segments[segments.length - 1].duration - 1) + 1);
  return { ok: true, project: np };
}

/**
 * 移动小节：与相邻小节交换内容。
 * 连音组只要有成员落在被移动小节，整组一起平移，保证同组时段始终连续。
 * 速度标记随小节一起移动；产生交叠则整体拒绝。
 */
export function moveBar(p: Project, bar: number, direction: -1 | 1): OpResult {
  const target = bar + direction;
  if (bar < 0 || target < 0 || bar >= p.barCount || target >= p.barCount) {
    return { ok: false, reason: '目标小节越界' };
  }
  const np = cloneProject(p);
  const delta = direction * BAR_TICKS;
  const inBar = (tick: number) => barOfTick(tick) === bar;
  for (const t of np.tracks) {
    const movingIds = new Set<string>();
    for (const e of t.events) {
      if (!inBar(e.start)) continue;
      movingIds.add(e.id);
      if (e.kind === 'note' && e.tieGroupId) {
        for (const g of t.events) if (g.kind === 'note' && g.tieGroupId === e.tieGroupId) movingIds.add(g.id);
      }
    }
    for (const e of t.events) {
      if (movingIds.has(e.id)) e.start += delta;
    }
  }
  // 速度标记随内容交换
  for (const m of np.tempos) {
    if (m.bar === bar) m.bar = target;
    else if (m.bar === target) m.bar = bar;
  }
  for (const t of np.tracks) {
    sortTrack(t);
    for (let i = 1; i < t.events.length; i++) {
      const a = t.events[i - 1];
      const b = t.events[i];
      if (overlaps(a.start, a.start + a.duration, b.start, b.start + b.duration)) {
        return { ok: false, reason: '移动后出现同声部交叠，已拒绝' };
      }
    }
    for (const e of t.events) {
      if (e.start < 0) return { ok: false, reason: '移动后事件早于工程开头，已拒绝' };
      if (barOfTick(e.start) >= np.barCount) return { ok: false, reason: '移动后事件超出小节范围，已拒绝' };
    }
  }
  return { ok: true, project: np };
}

/** 在小节起点设置正数速度；同位置覆盖 */
export function setTempo(p: Project, bar: number, bpm: number): OpResult {
  if (!(bpm > 0) || !Number.isFinite(bpm)) return { ok: false, reason: '速度必须为正数' };
  if (bar < 0 || bar >= p.barCount) return { ok: false, reason: '小节越界' };
  const np = cloneProject(p);
  const existing = np.tempos.find((m) => m.bar === bar);
  if (existing) existing.bpm = bpm;
  else np.tempos.push({ id: uid('tempo'), bar, bpm });
  return { ok: true, project: np };
}

export function removeTempo(p: Project, bar: number): OpResult {
  const np = cloneProject(p);
  np.tempos = np.tempos.filter((m) => m.bar !== bar || bar === 0);
  return { ok: true, project: np };
}

export function setBarCount(p: Project, barCount: number): OpResult {
  if (!Number.isInteger(barCount) || barCount < 1) return { ok: false, reason: '小节数必须为正整数' };
  const occupied = p.tracks.reduce((mx, t) => {
    for (const e of t.events) if (e.start + e.duration > mx * BAR_TICKS) return barOfTick(e.start + e.duration - 1) + 1;
    return mx;
  }, 1);
  if (barCount < occupied) return { ok: false, reason: `仍有事件占用，至少需要 ${occupied} 小节` };
  const np = cloneProject(p);
  np.barCount = barCount;
  np.tempos = np.tempos.filter((m) => m.bar < barCount);
  return { ok: true, project: np };
}

export function setLayoutMode(p: Project, mode: Project['layoutMode']): OpResult {
  const np = cloneProject(p);
  np.layoutMode = mode;
  return { ok: true, project: np };
}

export function renameProject(p: Project, name: string): OpResult {
  const np = cloneProject(p);
  np.name = name;
  return { ok: true, project: np };
}

function sortTrack(t: Track): void {
  t.events.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
}

export function cloneProject(p: Project): Project {
  return structuredClone(p);
}

/** 把连音组合并为发声条目：同组只出现一次，持续到组末 */
export function collectSoundedItems(track: Track): import('./types').SoundedItem[] {
  const groups = new Map<string, import('./types').SoundedItem>();
  const solos: import('./types').SoundedItem[] = [];
  for (const e of track.events) {
    if (e.kind !== 'note') continue;
    if (e.tieGroupId && e.tieRole !== 'solo') {
      const existing = groups.get(e.tieGroupId);
      if (existing) {
        existing.memberIds.push(e.id);
        existing.start = Math.min(existing.start, e.start);
        existing.duration = Math.max(existing.duration, e.start + e.duration - existing.start);
      } else {
        groups.set(e.tieGroupId, {
          sourceId: e.originEventId ?? e.id,
          memberIds: [e.id],
          start: e.start,
          duration: e.duration,
          pitches: [...e.pitches],
          trackId: track.id,
        });
      }
    } else {
      solos.push({ sourceId: e.id, memberIds: [e.id], start: e.start, duration: e.duration, pitches: [...e.pitches], trackId: track.id });
    }
  }
  return [...solos, ...groups.values()].sort((a, b) => a.start - b.start);
}

/** 构造音符事件的便捷函数（自动量化校验留给 addEvent） */
export function makeNote(start: number, duration: number, pitches: number[]): NoteEvent {
  return { kind: 'note', id: uid('note'), start, duration, pitches: [...pitches] };
}

export function makeRest(start: number, duration: number): RestEvent {
  return { kind: 'rest', id: uid('rest'), start, duration };
}

export type { TempoMark };

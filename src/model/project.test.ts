import { describe, expect, it } from 'vitest';
import { BAR_TICKS, TICKS_PER_BEAT } from './constants';
import {
  addEvent,
  addTrack,
  changeDuration,
  collectSoundedItems,
  createProject,
  deleteEvent,
  makeNote,
  makeRest,
  moveBar,
} from './project';
import { ProjectHistory } from './history';
import type { NoteEvent } from './types';

function projectWithTrack() {
  let p = createProject();
  const r = addTrack(p, 'T', '#2563eb');
  p = r.project!;
  return { p, trackId: p.tracks[0].id };
}

describe('事件校验与越界拆分连音组', () => {
  it('起点/时值必须是 120 刻的正整数倍', () => {
    const { p, trackId } = projectWithTrack();
    expect(addEvent(p, trackId, makeNote(100, 480, [60])).ok).toBe(false);
    expect(addEvent(p, trackId, makeNote(0, 300, [60])).ok).toBe(false);
  });

  it('同声部交叠被拒绝，端点相接允许', () => {
    const { p, trackId } = projectWithTrack();
    const p1 = addEvent(p, trackId, makeNote(0, 480, [60])).project!;
    expect(addEvent(p1, trackId, makeNote(240, 240, [62])).ok).toBe(false);
    expect(addEvent(p1, trackId, makeNote(480, 240, [62])).ok).toBe(true);
  });

  it('长音越小节自动拆分，同组同高且时段连续，演奏只发声一次持续到组末', () => {
    const { p, trackId } = projectWithTrack();
    // 第 1 小节第 2 拍起，持续 4.5 拍 => 跨到第 2 小节
    const start = TICKS_PER_BEAT;
    const dur = Math.round(4.5 * TICKS_PER_BEAT);
    const r = addEvent(p, trackId, makeNote(start, dur, [60, 64]));
    expect(r.ok).toBe(true);
    const track = r.project!.tracks[0];
    const notes = track.events.filter((e): e is NoteEvent => e.kind === 'note');
    expect(notes.length).toBe(2);
    const gid = notes[0].tieGroupId;
    expect(gid).toBeTruthy();
    expect(notes[0].tieRole).toBe('head');
    expect(notes[1].tieRole).toBe('tail');
    expect(notes[0].tieGroupId).toBe(notes[1].tieGroupId);
    expect(notes[0].pitches).toEqual(notes[1].pitches);
    // 时段连续
    expect(notes[0].start + notes[0].duration).toBe(notes[1].start);
    // 不越小节
    for (const n of notes) {
      expect(Math.floor(n.start / BAR_TICKS)).toBe(Math.floor((n.start + n.duration - 1) / BAR_TICKS));
    }
    const items = collectSoundedItems(track);
    expect(items).toHaveLength(1);
    expect(items[0].start).toBe(start);
    expect(items[0].duration).toBe(dur);
    expect(items[0].pitches).toEqual([60, 64]);
  });

  it('删除连音组任一成员会移除整组', () => {
    const { p, trackId } = projectWithTrack();
    const r = addEvent(p, trackId, makeNote(0, BAR_TICKS + 480, [60])).project!;
    const track = r.tracks[0];
    expect(track.events.length).toBe(2);
    const r2 = deleteEvent(r, trackId, track.events[1].id).project!;
    expect(r2.tracks[0].events.length).toBe(0);
  });

  it('改时值后连音组按新时长重切并保持连续', () => {
    const { p, trackId } = projectWithTrack();
    const r = addEvent(p, trackId, makeNote(0, BAR_TICKS + 480, [60])).project!;
    const id = r.tracks[0].events[0].id;
    const r2 = changeDuration(r, trackId, id, 2 * BAR_TICKS + 240).project!;
    const notes = r2.tracks[0].events.filter((e): e is NoteEvent => e.kind === 'note');
    expect(notes.length).toBe(3);
    for (let i = 1; i < notes.length; i++) expect(notes[i - 1].start + notes[i - 1].duration).toBe(notes[i].start);
    expect(collectSoundedItems(r2.tracks[0])[0].duration).toBe(2 * BAR_TICKS + 240);
  });

  it('长休止同样拆到相邻小节', () => {
    const { p, trackId } = projectWithTrack();
    const r = addEvent(p, trackId, makeRest(0, BAR_TICKS + 120)).project!;
    expect(r.tracks[0].events.length).toBe(2);
  });
});

describe('移动小节', () => {
  it('连音组随小节整体平移，平移后仍连续且无交叠', () => {
    const { p, trackId } = projectWithTrack();
    let p1 = addEvent(p, trackId, makeNote(0, BAR_TICKS + 480, [60])).project!;
    // 独立事件放在第 4 小节，避免与整组平移后的时段冲突
    p1 = addEvent(p1, trackId, makeNote(3 * BAR_TICKS, 480, [72])).project!;
    const r = moveBar(p1, 0, 1);
    expect(r.ok).toBe(true);
    const track = r.project!.tracks[0];
    const notes = track.events.filter((e): e is NoteEvent => e.kind === 'note').sort((a, b) => a.start - b.start);
    // 原组整体后移一小节：头到第 2 小节、尾到第 3 小节
    expect(notes[0].start).toBe(BAR_TICKS);
    expect(notes[1].start).toBe(2 * BAR_TICKS);
    expect(notes[0].tieGroupId).toBe(notes[1].tieGroupId);
    expect(notes[0].start + notes[0].duration).toBe(notes[1].start);
    // 第 4 小节独立事件不动
    expect(notes[2].start).toBe(3 * BAR_TICKS);
    const items = collectSoundedItems(track);
    expect(items).toHaveLength(2);
  });

  it('移动后若产生同声部交叠则整体拒绝，工程不变', () => {
    const { p, trackId } = projectWithTrack();
    let p1 = addEvent(p, trackId, makeNote(0, BAR_TICKS + 480, [60])).project!;
    // 目标落位处已有事件，整组平移会与之交叠
    p1 = addEvent(p1, trackId, makeNote(2 * BAR_TICKS, 480, [72])).project!;
    const r = moveBar(p1, 0, 1);
    expect(r.ok).toBe(false);
  });

  it('把含连音组尾部的首段前移会越界，整体拒绝', () => {
    const { p, trackId } = projectWithTrack();
    const p1 = addEvent(p, trackId, makeNote(0, BAR_TICKS + 480, [60])).project!;
    // 移动第 2 小节（含连音组尾），整组 -1920 后头部进入负时刻
    expect(moveBar(p1, 1, -1).ok).toBe(false);
    // 原工程保持不变
    const notes = p1.tracks[0].events.filter((e): e is NoteEvent => e.kind === 'note');
    expect(notes[0].start).toBe(0);
    expect(notes[1].start).toBe(BAR_TICKS);
  });

  it('边界外移动被拒绝', () => {
    const { p } = projectWithTrack();
    expect(moveBar(p, 0, -1).ok).toBe(false);
    expect(moveBar(p, p.barCount - 1, 1).ok).toBe(false);
  });
});

describe('撤销/恢复', () => {
  it('历史栈支持 undo/redo，播放中场景由状态层另行处理', () => {
    const { p, trackId } = projectWithTrack();
    const h = new ProjectHistory(p);
    const p1 = h.commit(addEvent(h.value, trackId, makeNote(0, 480, [60])).project!);
    expect(p1.tracks[0].events.length).toBe(1);
    expect(h.canUndo).toBe(true);
    expect(h.undo().tracks[0].events.length).toBe(0);
    expect(h.canRedo).toBe(true);
    expect(h.redo().tracks[0].events.length).toBe(1);
  });
});

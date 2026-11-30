import { describe, expect, it, vi } from 'vitest';
import {
  InputSimulator,
  MusicClock,
  QUANT_GRID,
  QUANT_MIN_DURATION,
  QUANT_TOLERANCE,
  RecordingTake,
  buildOriginalItems,
  buildQuantizedItems,
  commitTakeToProject,
  planVoices,
  projectHasTake,
  quantizeEndPriority,
  quantizeJoint,
  quantizeStart,
  removeTakeFromProject,
} from './recording';
import type { ScriptEvent } from './recording';
import { createProject } from './project';
import type { NoteEvent } from './types';

/** 便捷构造：在 take 上完成一次按下->抬起 */
function playKey(take: RecordingTake, key: string, midi: number, startTick: number, endTick: number | null): string {
  const p = take.press(key, midi, startTick);
  if (!p) throw new Error('press rejected');
  if (endTick !== null) {
    const r = take.release(key, endTick);
    if (!r) throw new Error('release rejected');
  }
  return p.noteId;
}

describe('音乐时钟：固定速度解释，暂停冻结', () => {
  it('按固定 BPM 把毫秒换算成刻，不用回调到达时间', () => {
    const clock = new MusicClock(120);
    clock.start(0);
    // 120 BPM：1 拍 0.5s = 480 刻，故 1000ms = 960 刻
    expect(clock.currentTick(1000)).toBeCloseTo(960, 6);
    expect(clock.integerTick(1000)).toBe(960);
  });

  it('暂停时刻不增长，恢复后从冻结刻继续', () => {
    const clock = new MusicClock(120);
    clock.start(0);
    const frozen = clock.pause(1000); // 960 刻
    expect(frozen).toBe(960);
    expect(clock.currentTick(5000)).toBe(960); // 暂停多久都不增长
    clock.resume(5000);
    expect(clock.integerTick(5500)).toBe(960 + 480); // 恢复后新增 500ms = 480 刻
  });

  it('非正数速度被拒绝', () => {
    expect(() => new MusicClock(0)).toThrow();
    expect(() => new RecordingTake(-5)).toThrow();
  });
});

describe('轮次纪律：重复按下、缺抬起、取消、迟到消息、松键归属', () => {
  it('重复按下同一未抬起键忽略，不产生新轮次', () => {
    const take = new RecordingTake(120);
    expect(take.press('k1', 60, 0)?.round).toBe(1);
    expect(take.press('k1', 60, 50)).toBeNull();
    expect(take.round).toBe(1);
    expect(take.notes).toHaveLength(1);
  });

  it('松键归属原按键与原轮次，不能结束新一轮同音', () => {
    const take = new RecordingTake(120);
    take.press('k1', 60, 0);
    take.press('k2', 62, 100);
    take.release('k1', 300);
    // k2 仍按下；对 k1 的再次抬起找不到活跃按下，被忽略
    expect(take.release('k1', 320)).toBeNull();
    // 无对应按下的抬起同样忽略
    expect(take.release('ghost', 400)).toBeNull();
    const n1 = take.notes[0];
    const n2 = take.notes[1];
    expect(n1.rawEnd).toBe(300);
    expect(n2.rawEnd).toBeNull();
    expect(n2.round).toBe(2);
  });

  it('缺抬起保持未完成，可人工补终点；补后旧量化失效重算', () => {
    const take = new RecordingTake(120);
    const id = playKey(take, 'k1', 60, 70, null);
    take.finish(0);
    const before = take.quantize(take.notes[0], 'start-priority');
    expect(before.status).toBe('pending-end');
    expect(take.setEnd(id, 280).ok).toBe(true);
    const note = take.notes.find((n) => n.id === id)!;
    expect(note.endpointEdited).toBe(true);
    expect(note.rawEnd).toBe(280);
    // 原始事件流补了一条归属原轮次的 release
    expect(take.events.some((e) => e.type === 'release' && e.round === 1 && e.key === 'k1')).toBe(true);
    const after = take.quantize(note, 'start-priority');
    expect(after.status).toBe('final');
    // 补终点必须晚于原起点且为整数
    expect(take.setEnd(id, 70).ok).toBe(false);
    expect(take.setEnd(id, 70.5).ok).toBe(false);
  });

  it('取消整轮清空事件与音，不写谱', () => {
    const take = new RecordingTake(120);
    playKey(take, 'k1', 60, 0, 200);
    take.cancel();
    expect(take.state).toBe('cancelled');
    expect(take.events).toHaveLength(0);
    expect(take.notes).toHaveLength(0);
    expect(commitTakeToProject(createProject(), take, 'joint').ok).toBe(false);
  });

  it('结束后到达的旧轮次消息一律拒绝', () => {
    const take = new RecordingTake(120);
    take.press('k1', 60, 0);
    take.finish(0);
    expect(take.press('late', 62, 500)).toBeNull();
    expect(take.release('k1', 600)).toBeNull();
    expect(take.notes).toHaveLength(1);
    expect(take.notes[0].rawEnd).toBeNull();
  });
});

describe('量化基础规则：120 网格、90 容差、最小时值、平局取早', () => {
  it('网格与容差常量', () => {
    expect(QUANT_GRID).toBe(120);
    expect(QUANT_TOLERANCE).toBe(90);
    expect(QUANT_MIN_DURATION).toBe(120);
  });

  it('起点量化取容差内最近网格，平局取早；120 网格上非负刻距最近网格至多 60，单点恒可行', () => {
    expect(quantizeStart(70)).toEqual({ start: 120 }); // 距 0/120 为 70/50
    expect(quantizeStart(60)).toEqual({ start: 0 }); // 正中 0 与 120，平局取早
    expect(quantizeStart(215)).toEqual({ start: 240 }); // 距 120 为 95（超容差剔除），240 差 25
    expect(quantizeStart(1000)).toEqual({ start: 960 });
    expect(quantizeStart(0)).toEqual({ start: 0 });
  });

  it('终点优先：锁起点后选合法最近终点，时值至少一格，平局取早', () => {
    // 锁 120，原终 280：候选 240(差40)/360(差80) => 240
    expect(quantizeEndPriority(120, 280)).toEqual({ start: 120, end: 240 });
    // 锁 120，原终 130：合法终点至少 240，240 在容差外（110）=> 无可行
    expect(quantizeEndPriority(120, 130)).toBeNull();
    // 平局：原终 300 距 240/360 均 60，取早 240
    expect(quantizeEndPriority(120, 300)).toEqual({ start: 120, end: 240 });
  });

  it('联合量化：先时值误差、再总端点误差、再取早起点', () => {
    // 原 70->280（时长 210）：
    // 候选 (0,240): 时值 240 差 30，端点差 70+40=110
    //      (120,240): 时值 120 差 90，端点差 50+40=90
    // 时值误差 30 < 90 => 选 (0,240)
    expect(quantizeJoint(70, 280)).toEqual({ start: 0, end: 240 });
    // 时值误差打平时比总端点误差
    // 原 60->300（240）：(0,240) 时值差0 端点 60+60=120；(120,360) 时值差0 端点 60+60=120；
    // (0,360) 时值差120；(120,240) 时值差120 => 前两者打平，取早起点 0
    expect(quantizeJoint(60, 300)).toEqual({ start: 0, end: 240 });
  });

  it('两端容差内无满足最小时值的组合时无结果', () => {
    // 原 96->144（48 刻）：起 96 候选 120（差24），终 144 候选 120（差24），同点时值 0 不合法 => 无
    expect(quantizeJoint(96, 144)).toBeNull();
  });
});

describe('题目算例：原事件 70 至 280 刻，两路量化对照', () => {
  function setup() {
    const take = new RecordingTake(120);
    playKey(take, 'k1', 60, 70, 280);
    return take;
  }

  it('起点优先：暂定音按下即出现（70 刻），最终音抬起出现（280 刻），得 120->240，时值差 90', () => {
    const take = setup();
    const note = take.notes[0];
    expect(note.tentativeAt).toBe(70);
    expect(note.finalAt).toBe(280);
    const q = take.quantize(note, 'start-priority');
    expect(q.status).toBe('final');
    expect(q.tentativeStart).toBe(120);
    expect(q.start).toBe(120);
    expect(q.end).toBe(240);
    expect(q.end! - q.start! - 210).toBe(-90); // 原时值 210，量化 120，差 90
  });

  it('联合：等待完整按键才定谱，得 0->240，时值差 30，起点移动 70', () => {
    const take = setup();
    const note = take.notes[0];
    const q = take.quantize(note, 'joint');
    expect(q.status).toBe('final');
    expect(q.start).toBe(0);
    expect(q.end).toBe(240);
    expect(q.end! - q.start! - 210).toBe(30);
    expect(Math.abs(q.start! - note.rawStart)).toBe(70);
  });

  it('两路结果都在端点容差 90 刻内', () => {
    const take = setup();
    const sp = take.quantize(take.notes[0], 'start-priority');
    const jt = take.quantize(take.notes[0], 'joint');
    for (const q of [sp, jt]) {
      expect(Math.abs(q.start! - 70)).toBeLessThanOrEqual(90);
      expect(Math.abs(q.end! - 280)).toBeLessThanOrEqual(90);
    }
  });
});

describe('分声部：和弦合并、交叠分流、不截短不合并来源', () => {
  it('等起止的不同音组成和弦（同一声部同一事件多音高）', () => {
    const take = new RecordingTake(120);
    playKey(take, 'c', 60, 0, 480);
    playKey(take, 'e', 64, 0, 480);
    const plan = planVoices(take, 'joint');
    expect(plan.voices).toHaveLength(1);
    expect(plan.voices[0]).toHaveLength(1);
    expect([...plan.voices[0][0].pitches].sort((a, b) => a - b)).toEqual([60, 64]);
  });

  it('交叠且不等起止的事件分流到不同声部，各自完整保留', () => {
    const take = new RecordingTake(120);
    playKey(take, 'c', 60, 0, 720);
    playKey(take, 'e', 64, 240, 480);
    const plan = planVoices(take, 'joint');
    expect(plan.voices).toHaveLength(2);
    const all = plan.voices.flat();
    expect(all).toHaveLength(2);
    // 来源未被截短：时值与原量化结果一致
    const c = all.find((g) => g.pitches.includes(60))!;
    const e = all.find((g) => g.pitches.includes(64))!;
    expect(c.end - c.start).toBe(720);
    expect(e.end - e.start).toBe(240);
  });

  it('互不交叠的事件共享同一声部', () => {
    const take = new RecordingTake(120);
    playKey(take, 'c', 60, 0, 240);
    playKey(take, 'd', 62, 240, 480); // 端点相接不算交叠
    playKey(take, 'e', 64, 480, 720);
    const plan = planVoices(take, 'joint');
    expect(plan.voices).toHaveLength(1);
    expect(plan.voices[0]).toHaveLength(3);
  });

  it('无可行结果的音不进规划，列入 skipped 留待调整', () => {
    const take = new RecordingTake(120);
    playKey(take, 'ok', 60, 0, 240);
    playKey(take, 'bad', 62, 96, 144); // 联合无可行组合
    const plan = planVoices(take, 'joint');
    expect(plan.voices).toHaveLength(1);
    expect(plan.skipped.some((q) => q.midi === 62 && q.status === 'infeasible')).toBe(true);
  });
});

describe('提交工程与整轮撤销', () => {
  it('确认后生成新声部、跨小节按父规则拆分连音，再来一次撤销移除全部本轮事件', () => {
    const take = new RecordingTake(120);
    // 1850 -> 2050 跨 1920 小节线
    playKey(take, 'a', 69, 1850, 2050);
    const project = createProject();
    const r = commitTakeToProject(project, take, 'joint');
    expect(r.ok).toBe(true);
    expect(r.project!.tracks).toHaveLength(1);
    const track = r.project!.tracks[0];
    expect(track.takeId).toBe(take.id);
    const notes = track.events.filter((e): e is NoteEvent => e.kind === 'note');
    expect(notes.length).toBe(2); // 跨小节拆分
    expect(notes[0].tieGroupId).toBeTruthy();
    expect(notes[0].start + notes[0].duration).toBe(notes[1].start);
    for (const n of notes) {
      expect(n.takeId).toBe(take.id);
      expect(Math.floor(n.start / 1920)).toBe(Math.floor((n.start + n.duration - 1) / 1920));
    }
    expect(projectHasTake(r.project!, take.id)).toBe(true);

    const removed = removeTakeFromProject(r.project!, take.id);
    expect(removed.tracks).toHaveLength(0);
    expect(projectHasTake(removed, take.id)).toBe(false);
  });

  it('多声部提交后整轮撤销不影响其他声部', () => {
    const take = new RecordingTake(120);
    playKey(take, 'c', 60, 0, 720);
    playKey(take, 'e', 64, 240, 480);
    let project = createProject();
    const r = commitTakeToProject(project, take, 'joint');
    project = r.project!;
    expect(project.tracks.length).toBe(2);
    const removed = removeTakeFromProject(project, take.id);
    expect(removed.tracks.length).toBe(0);
  });
});

describe('试听序列构造', () => {
  it('原演奏试听使用原始整数刻，量化试听只含最终音', () => {
    const take = new RecordingTake(120);
    playKey(take, 'c', 60, 70, 280);
    playKey(take, 'd', 62, 400, null); // 缺抬起不计入原演奏试听
    const original = buildOriginalItems(take);
    expect(original).toHaveLength(1);
    expect(original[0].start).toBe(70);
    expect(original[0].duration).toBe(210);
    const quant = buildQuantizedItems(take, 'start-priority');
    expect(quant).toHaveLength(1);
    expect(quant[0].start).toBe(120);
    expect(quant[0].duration).toBe(120);
  });
});

describe('本地输入模拟器', () => {
  it('用可控时钟与脚本驱动 take，刻来自时钟而非回调到达时间', () => {
    vi.useFakeTimers();
    const take = new RecordingTake(120);
    const clock = new MusicClock(120);
    clock.start(0);
    const script: ScriptEvent[] = [
      { atMs: 0, type: 'press', key: 's1', midi: 60 },
      { atMs: 250, type: 'press', key: 's2', midi: 64 },
      { atMs: 500, type: 'release', key: 's2', midi: 64 },
      { atMs: 750, type: 'release', key: 's1', midi: 60 },
    ];
    const sim = new InputSimulator(take, clock);
    sim.run(script, () => 0);
    vi.advanceTimersByTime(1000);
    expect(take.notes).toHaveLength(2);
    // 250ms @120BPM = 240 刻；500ms = 480；750ms = 720
    expect(take.notes[0].rawStart).toBe(0);
    expect(take.notes[0].rawEnd).toBe(720);
    expect(take.notes[1].rawStart).toBe(240);
    expect(take.notes[1].rawEnd).toBe(480);
    sim.stop();
    vi.useRealTimers();
  });

  it('暂停脚本段内刻不增长，恢复后抬起归属原轮次', () => {
    vi.useFakeTimers();
    const take = new RecordingTake(120);
    const clock = new MusicClock(120);
    clock.start(0);
    const script: ScriptEvent[] = [
      { atMs: 0, type: 'press', key: 'g', midi: 67 },
      { atMs: 250, type: 'pause' },
      { atMs: 750, type: 'resume' },
      { atMs: 1000, type: 'release', key: 'g', midi: 67 },
    ];
    new InputSimulator(take, clock).run(script, () => 0);
    vi.advanceTimersByTime(1200);
    // 暂停 500ms 不计刻：按下 0，恢复时仍为 240 刻；再走 250ms => 抬起 480 刻
    expect(take.notes[0].rawStart).toBe(0);
    expect(take.notes[0].rawEnd).toBe(480);
    expect(take.notes[0].round).toBe(1);
    vi.useRealTimers();
  });

  it('重录时旧轮次迟到消息被新 take 拒绝（stop 后回调不再生效）', () => {
    vi.useFakeTimers();
    const take = new RecordingTake(120);
    const clock = new MusicClock(120);
    clock.start(0);
    const sim = new InputSimulator(take, clock);
    sim.run(
      [
        { atMs: 0, type: 'press', key: 'a', midi: 60 },
        { atMs: 900, type: 'release', key: 'a', midi: 60 },
      ],
      () => 0,
    );
    vi.advanceTimersByTime(100);
    sim.stop(); // 提前停止，未触发的 900ms 回调作废
    vi.advanceTimersByTime(2000);
    expect(take.notes[0].rawEnd).toBeNull();
    vi.useRealTimers();
  });

  it('同一未抬起键的重复按下脚本事件被忽略', () => {
    vi.useFakeTimers();
    const take = new RecordingTake(120);
    const clock = new MusicClock(120);
    clock.start(0);
    new InputSimulator(take, clock).run(
      [
        { atMs: 0, type: 'press', key: 'a', midi: 60 },
        { atMs: 100, type: 'press', key: 'a', midi: 60 },
        { atMs: 500, type: 'release', key: 'a', midi: 60 },
      ],
      () => 0,
    );
    vi.advanceTimersByTime(800);
    expect(take.notes).toHaveLength(1);
    expect(take.round).toBe(1);
    vi.useRealTimers();
  });
});

describe('快照持久化', () => {
  it('toJSON/revive 往返保留轮次、事件流与补终点标记', () => {
    const take = new RecordingTake(100, { nowMs: 1234 });
    const id = playKey(take, 'k', 60, 70, null);
    take.finish(2000);
    take.setEnd(id, 280);
    const snap = take.toJSON();
    const revived = RecordingTake.revive(snap);
    expect(revived.id).toBe(take.id);
    expect(revived.bpm).toBe(100);
    expect(revived.state).toBe('finished');
    expect(revived.notes[0].endpointEdited).toBe(true);
    expect(revived.notes[0].rawEnd).toBe(280);
    expect(revived.events).toHaveLength(2);
    // 复活后量化能力正常
    expect(revived.quantize(revived.notes[0], 'joint').status).toBe('final');
  });
});

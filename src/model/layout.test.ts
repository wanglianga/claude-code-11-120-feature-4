import { describe, expect, it } from 'vitest';
import { BAR_TICKS, MIN_COLUMN_GAP, TICKS_PER_BEAT } from './constants';
import { columnsOfBar, layoutLocal, layoutProject, layoutProportional, xAtTick } from './layout';
import { measureSample, sampleColumns } from './sampleLayout';
import { addEvent, addTrack, createProject, makeNote } from './project';

describe('题目指定布局样例', () => {
  it('比例布局至少 320px（实测 320），局部布局可 100px（实测 100）', () => {
    const m = measureSample();
    expect(m.proportionalWidth).toBeGreaterThanOrEqual(320);
    expect(m.proportionalWidth).toBeCloseTo(320, 6);
    expect(m.localWidth).toBeLessThanOrEqual(100);
    expect(m.localWidth).toBeCloseTo(100, 6);
  });

  it('两模式下列的先后顺序一致，同时点 x 相同（与声音时间无关）', () => {
    const cols = sampleColumns();
    const prop = layoutProportional(cols);
    const local = layoutLocal(cols);
    const propOrder = [...prop.xs.entries()].sort((a, b) => a[0] - b[0]).map(([t]) => t);
    const localOrder = [...local.xs.entries()].sort((a, b) => a[0] - b[0]).map(([t]) => t);
    expect(propOrder).toEqual(localOrder);
    for (const [t] of prop.xs) {
      expect(prop.xs.get(t)).toBeGreaterThanOrEqual(local.xs.get(t)! - 1e-9);
    }
  });
});

describe('列约束', () => {
  it('邻列中心距始终满足包围框+留白最小列距 20px', () => {
    for (const lay of [layoutProportional(sampleColumns()), layoutLocal(sampleColumns())]) {
      const entries = [...lay.xs.entries()].sort((a, b) => a[0] - b[0]);
      for (let i = 1; i < entries.length; i++) {
        expect(entries[i][1] - entries[i - 1][1]).toBeGreaterThanOrEqual(MIN_COLUMN_GAP - 1e-9);
      }
    }
  });

  it('不同声部同拍事件合并为同一列（同时点对齐）', () => {
    let p = createProject();
    p = addTrack(p, 'A', '#000').project!;
    p = addTrack(p, 'B', '#111').project!;
    p = addEvent(p, p.tracks[0].id, makeNote(480, 120, [60])).project!;
    p = addEvent(p, p.tracks[1].id, makeNote(480, 120, [72])).project!;
    const cols = columnsOfBar(p, 0);
    const ticks = cols.map((c) => c.tick);
    expect(ticks.filter((t) => t === 480)).toHaveLength(1);
  });

  it('比例布局在密集处统一放大，局部布局保持更紧凑且不倒置', () => {
    let p = createProject();
    p = addTrack(p, 'A', '#000').project!;
    // 八分音符密集列 + 一个远端列
    for (let i = 0; i < 4; i++) p = addEvent(p, p.tracks[0].id, makeNote(i * 120, 120, [60 + i])).project!;
    const prop = layoutProject({ ...p, layoutMode: 'proportional' });
    const local = layoutProject({ ...p, layoutMode: 'local' });
    expect(prop.widths[0]).toBeGreaterThan(local.widths[0]);
    // 单调性：先后不倒置
    for (const lay of [prop.bars[0], local.bars[0]]) {
      const xs = [...lay.xs.values()];
      for (let i = 1; i < xs.length; i++) expect(xs[i]).toBeGreaterThanOrEqual(xs[i - 1]);
    }
  });

  it('记录更新范围；播放头在小节内可插值定位', () => {
    let p = createProject();
    p = addTrack(p, 'A', '#000').project!;
    p = addEvent(p, p.tracks[0].id, makeNote(0, 480, [60])).project!;
    const lay = layoutProject(p, [1]);
    expect(lay.updatedBars).toEqual([1]);
    const x = xAtTick(lay.bars[0], TICKS_PER_BEAT / 2);
    expect(x).toBeGreaterThan(0);
    expect(x).toBeLessThan(lay.bars[0].width);
    expect(xAtTick(lay.bars[0], BAR_TICKS)).toBeCloseTo(lay.bars[0].width, 6);
  });
});

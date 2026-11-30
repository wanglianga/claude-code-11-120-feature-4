/**
 * 题目指定布局样例：内容起点 0、1/4、1、2、3 拍及末线 4 拍，
 * 包围框与留白合计最小列距 20px，忽略共同边距。
 * 比例布局至少 320px（实测恰为 320），局部布局可 100px（实测恰为 100）。
 */

import { BAR_TICKS, TICKS_PER_BEAT } from './constants';
import { layoutLocal, layoutProportional, type ColumnInput } from './layout';

const beatFractions = [0, 1 / 4, 1, 2, 3, 4];

export function sampleColumns(): ColumnInput[] {
  return beatFractions.map((b) => ({ tick: Math.round(b * TICKS_PER_BEAT), boxWidth: 0 }));
}

export interface SampleLayoutResult {
  proportionalWidth: number;
  localWidth: number;
  proportionalScale: number;
  expectedProportionalMin: number;
  expectedLocalMax: number;
  barTicks: number;
}

export function measureSample(): SampleLayoutResult {
  const cols = sampleColumns();
  const prop = layoutProportional(cols);
  const local = layoutLocal(cols);
  return {
    proportionalWidth: prop.width,
    localWidth: local.width,
    proportionalScale: prop.scale,
    expectedProportionalMin: 320,
    expectedLocalMax: 100,
    barTicks: BAR_TICKS,
  };
}

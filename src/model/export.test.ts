import { describe, expect, it } from 'vitest';
import { exportProjectJSON, exportScoreSVG } from './export';
import { buildSampleProject } from './sampleProject';

describe('导出', () => {
  const p = buildSampleProject();

  it('工程 JSON 可往返解析且结构不变', () => {
    const json = exportProjectJSON(p);
    const parsed = JSON.parse(json);
    expect(parsed.format).toBe('score-workbench/project');
    expect(parsed.project.tracks).toHaveLength(p.tracks.length);
    expect(parsed.project.barCount).toBe(p.barCount);
    expect(JSON.stringify(parsed.project)).toBe(JSON.stringify(p));
  });

  it('SVG 谱页带声音时间说明与发声序列注释', () => {
    const svg = exportScoreSVG(p);
    expect(svg.startsWith('<?xml version="1.0"')).toBe(true);
    expect(svg).toContain('<svg');
    expect(svg).toContain('声音时间由速度分段拍数换算');
    expect(svg).toContain('data-sound-time=');
    expect(svg).toContain('发声序列');
    // 连音组在发声序列注释中只出现一次（按 sourceId 计）
    const sourceMatches = svg.match(/item source=/g) ?? [];
    const expected = p.tracks.reduce((n, t) => n + collectCount(t), 0);
    expect(sourceMatches.length).toBe(expected);
  });
});

function collectCount(track: { events: { kind: string; tieRole?: string }[] }): number {
  // 与 collectSoundedItems 等价的计数：solo 音符 + 连音组数
  const groups = new Set<string>();
  let solos = 0;
  for (const e of track.events) {
    if (e.kind !== 'note') continue;
    if (e.tieRole && e.tieRole !== 'solo') groups.add('g');
    else solos++;
  }
  return solos + groups.size;
}

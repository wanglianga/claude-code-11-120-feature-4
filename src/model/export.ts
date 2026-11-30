/** 导出：工程 JSON 与带声音时间说明的 SVG 谱页 */

import { BAR_TICKS, tickInBar } from './constants';
import { layoutProject, xAtTick } from './layout';
import { pitchInfo } from './pitches';
import { buildSegments, tickToSeconds } from './tempo';
import { noteGlyph, restGlyph, tieArc } from './notation';
import { collectSoundedItems } from './project';
import type { Project } from './types';

export function exportProjectJSON(project: Project): string {
  return JSON.stringify(
    {
      format: 'score-workbench/project',
      exportedAt: new Date().toISOString(),
      project,
    },
    null,
    2,
  );
}

export function download(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const STAFF_HEIGHT = 64;
const TRACK_GAP = 28;
const MARGIN_X = 24;
const MARGIN_Y = 30;

/** 生成整页 SVG 字符串，含每列声音时间（秒）与速度分段说明 */
export function exportScoreSVG(project: Project): string {
  const layout = layoutProject(project);
  const segs = buildSegments(project.tempos);
  const totalTicks = project.barCount * BAR_TICKS;
  const totalSec = tickToSeconds(totalTicks, segs);

  const width = Math.ceil(layout.totalWidth + MARGIN_X * 2 + project.barCount * 12);
  const height = Math.ceil(MARGIN_Y * 2 + project.tracks.length * (STAFF_HEIGHT + TRACK_GAP) + 60);

  const parts: string[] = [];
  parts.push(
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="sans-serif" font-size="10">`,
    `  <!-- 工程：${escapeXml(project.name)} -->`,
    `  <!-- 声音时间由速度分段拍数换算，与图上距离无关；总时长 ${totalSec.toFixed(3)} 秒，共 ${project.barCount} 小节 ${totalTicks} 刻 -->`,
    `  <!-- 速度分段：${segs.map((s) => `起${s.startTick}刻=${s.bpm}BPM`).join('，')} -->`,
  );

  let xCursor = MARGIN_X;
  const barX: number[] = [];
  for (let bar = 0; bar < project.barCount; bar++) {
    barX.push(xCursor);
    const bw = layout.bars[bar].width;
    const barStart = bar * BAR_TICKS;
    const barTime = tickToSeconds(barStart, segs);
    parts.push(`  <!-- 小节 ${bar + 1}：起点声音时间 ${barTime.toFixed(3)}s，布局宽 ${bw.toFixed(1)}px，模式 ${layout.mode} -->`);
    parts.push(`  <text x="${xCursor}" y="${MARGIN_Y - 12}" fill="#666">小节${bar + 1} · ${barTime.toFixed(2)}s</text>`);
    xCursor += bw + 12;
  }
  const endX = xCursor - 12;

  project.tracks.forEach((track, ti) => {
    const topY = MARGIN_Y + ti * (STAFF_HEIGHT + TRACK_GAP);
    parts.push(`  <g data-track="${escapeXml(track.name)}">`);
    parts.push(`    <text x="${MARGIN_X - 20}" y="${topY + STAFF_HEIGHT / 2}" fill="${track.color}" font-weight="bold">${escapeXml(track.name)}</text>`);
    // 五条谱线
    for (let l = 0; l < 5; l++) {
      const y = topY + l * 8 + 12;
      parts.push(`    <line x1="${MARGIN_X}" y1="${y}" x2="${endX}" y2="${y}" stroke="#999" stroke-width="0.6"/>`);
    }
    // 小节线
    for (let bar = 0; bar <= project.barCount; bar++) {
      const x = bar === project.barCount ? endX : barX[bar];
      parts.push(`    <line x1="${x}" y1="${topY + 12}" x2="${x}" y2="${topY + 44}" stroke="#555" stroke-width="1"/>`);
    }

    for (const e of track.events) {
      const bar = Math.floor(e.start / BAR_TICKS);
      const lay = layout.bars[bar];
      const x = barX[bar] + xAtTick(lay, tickInBar(e.start));
      const tSec = tickToSeconds(e.start, segs);
      if (e.kind === 'note') {
        const g = noteGlyph(e, x, 48);
        const fill = g.filled ? track.color : 'white';
        parts.push(
          `    <ellipse cx="${g.headCx}" cy="${topY + g.headCy}" rx="${g.headRx}" ry="${g.headRy}" fill="${fill}" stroke="${track.color}" stroke-width="1.2" data-event="${e.id}" data-start-tick="${e.start}" data-sound-time="${tSec.toFixed(3)}"/>`,
        );
        if (g.hasStem) {
          parts.push(`    <line x1="${g.stemX}" y1="${topY + g.stemFromY}" x2="${g.stemX}" y2="${topY + g.stemToY}" stroke="${track.color}" stroke-width="1.1"/>`);
        }
        const name = e.pitches.map((m) => pitchInfo(m).sharpName).join('/');
        parts.push(`    <text x="${x - 4}" y="${topY + 4}" fill="#333">${escapeXml(name)}</text>`);
        if (e.tieRole === 'head' || e.tieRole === 'middle') {
          const next = track.events.find((x2) => x2.kind === 'note' && x2.tieGroupId === e.tieGroupId && x2.start > e.start);
          if (next) {
            const nb = Math.floor(next.start / BAR_TICKS);
            const nx = barX[nb] + xAtTick(layout.bars[nb], tickInBar(next.start));
            parts.push(`    <path d="${tieArc(x, nx, topY + g.headCy)}" fill="none" stroke="${track.color}" stroke-width="1.2" data-tie="${e.tieGroupId}"/>`);
          }
        }
      } else {
        const r = restGlyph(e, x);
        parts.push(`    <text x="${r.x - 4}" y="${topY + r.cy + 4}" fill="#777" font-size="14">${r.symbol}</text>`);
      }
    }
    parts.push(`  </g>`);
  });

  // 发声条目时间说明（连音组只列一次）
  parts.push(`  <!-- 发声序列（连音组已合并，每组一次，持续至组末） -->`);
  for (const track of project.tracks) {
    for (const item of collectSoundedItems(track)) {
      const startSec = tickToSeconds(item.start, segs);
      const endSec = tickToSeconds(item.start + item.duration, segs);
      parts.push(
        `  <!-- item source=${item.sourceId} track="${escapeXml(track.name)}" start=${item.start}t (${startSec.toFixed(3)}s) end=${item.start + item.duration}t (${endSec.toFixed(3)}s) pitches=[${item.pitches.join(',')}] -->`,
      );
    }
  }
  parts.push(`</svg>`);
  return parts.join('\n');
}

function escapeXml(s: string): string {
  return s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c] as string);
}

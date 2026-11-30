/** 工具栏：传输控制、撤销恢复、布局模式、导出、布局样例读数 */

import { measureSample } from '../model/sampleLayout';
import type { LayoutMode, Project } from '../model/types';
import { exportProjectJSON, exportScoreSVG, download } from '../model/export';
import { BAR_TICKS } from '../model/constants';
import { buildSegments, tickToSeconds } from '../model/tempo';

interface Props {
  project: Project;
  status: { playing: boolean; paused: boolean; currentTick: number; adopted: boolean };
  canUndo: boolean;
  canRedo: boolean;
  onPlay: () => void;
  onPause: () => void;
  onStop: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onApply: (fn: (p: Project) => Project | null) => void;
  onToast: (msg: string) => void;
}

export function Toolbar(p: Props) {
  const sample = measureSample();
  const segs = buildSegments(p.project.tempos);
  const sec = tickToSeconds(p.status.currentTick, segs);
  const totalSec = tickToSeconds(p.project.barCount * BAR_TICKS, segs);

  return (
    <div className="toolbar">
      <div className="group">
        <button type="button" onClick={p.onPlay} disabled={p.status.playing}>
          ▶ 播放
        </button>
        <button type="button" onClick={p.onPause} disabled={!p.status.playing}>
          ⏸ 暂停
        </button>
        <button type="button" onClick={p.onStop}>
          ⏹ 停止
        </button>
        <span className="readout" data-testid="time-readout">
          {sec.toFixed(2)}s / {totalSec.toFixed(2)}s · 刻 {Math.round(p.status.currentTick)}
        </span>
      </div>
      <div className="group">
        <button type="button" onClick={p.onUndo} disabled={!p.canUndo}>
          ↶ 撤销
        </button>
        <button type="button" onClick={p.onRedo} disabled={!p.canRedo}>
          ↷ 恢复
        </button>
      </div>
      <div className="group">
        <label>
          布局：
          <select
            value={p.project.layoutMode}
            onChange={(e) =>
              p.onApply((proj) => ({ ...proj, layoutMode: e.target.value as LayoutMode }))
            }
          >
            <option value="proportional">统一比例（最密处撑开，空处也宽）</option>
            <option value="local">局部补间距（紧凑）</option>
          </select>
        </label>
      </div>
      <div className="group">
        <button
          type="button"
          onClick={() => {
            download(`${p.project.name}.json`, exportProjectJSON(p.project), 'application/json');
            p.onToast('已导出工程 JSON');
          }}
        >
          导出 JSON
        </button>
        <button
          type="button"
          onClick={() => {
            download(`${p.project.name}.svg`, exportScoreSVG(p.project), 'image/svg+xml');
            p.onToast('已导出带时间说明的 SVG 谱页');
          }}
        >
          导出 SVG
        </button>
      </div>
      <div className="group sample-readout" title="题目指定布局样例实测宽度">
        样例宽：比例 {sample.proportionalWidth.toFixed(0)}px（要求≥{sample.expectedProportionalMin}）· 局部{' '}
        {sample.localWidth.toFixed(0)}px（要求≤{sample.expectedLocalMax}）
      </div>
      {!p.status.adopted && <div className="draft-flag">待采用稿：本次编辑将在下次启动播放时生效</div>}
    </div>
  );
}

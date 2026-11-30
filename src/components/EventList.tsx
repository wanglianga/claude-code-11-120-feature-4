/** 事件列表：查看/删除事件、改时值（连音组整体重切） */

import { BAR_TICKS } from '../model/constants';
import { changeDuration, deleteEvent } from '../model/project';
import { pitchInfo } from '../model/pitches';
import type { Project } from '../model/types';

interface Props {
  project: Project;
  selectedTrackId: string | null;
  onApply: (fn: (p: Project) => Project | null) => void;
  onToast: (msg: string) => void;
}

export function EventList({ project, selectedTrackId, onApply, onToast }: Props) {
  const track = project.tracks.find((t) => t.id === selectedTrackId);
  if (!track) return <div className="panel muted">请选择声部查看事件</div>;
  return (
    <div className="panel event-list">
      <h3>事件（{track.name}）</h3>
      {track.events.length === 0 && <div className="muted">暂无事件</div>}
      {track.events.map((e) => {
        const bar = Math.floor(e.start / BAR_TICKS) + 1;
        const label =
          e.kind === 'rest'
            ? `休止 ${e.duration}刻`
            : `${e.pitches.map((m) => pitchInfo(m).sharpName).join('/')} ${e.duration}刻${
                e.tieRole && e.tieRole !== 'solo' ? ` · 连音${e.tieRole}` : ''
              }`;
        return (
          <div key={e.id} className="event-row" data-eventid={e.id}>
            <span className="muted">小节{bar}</span>
            <span>@{e.start}</span>
            <span>{label}</span>
            <select
              value={e.duration}
              onChange={(ev) =>
                onApply((p) => {
                  const r = changeDuration(p, track.id, e.id, parseInt(ev.target.value, 10));
                  if (!r.ok) {
                    onToast(r.reason ?? '改时值失败');
                    return null;
                  }
                  onToast('时值已更新（连音组按新时长重切）');
                  return r.project!;
                })
              }
            >
              {[120, 240, 480, 960, 1440, 1920, 2880].map((d) => (
                <option key={d} value={d}>
                  {d}刻
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() =>
                onApply((p) => {
                  const r = deleteEvent(p, track.id, e.id);
                  if (!r.ok) {
                    onToast(r.reason ?? '删除失败');
                    return null;
                  }
                  return r.project!;
                })
              }
            >
              删除
            </button>
          </div>
        );
      })}
    </div>
  );
}

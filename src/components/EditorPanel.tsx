/** 编辑面板：声部、休止/单音/和弦事件、时值、速度、移动小节 */

import { useState } from 'react';
import { BAR_TICKS, TICKS_PER_BEAT } from '../model/constants';
import { addTrack, addEvent, makeNote, makeRest, moveBar, setTempo } from '../model/project';
import type { Project } from '../model/types';
import { PitchCatalog } from './PitchCatalog';

interface Props {
  project: Project;
  selectedTrackId: string | null;
  onSelectTrack: (id: string) => void;
  onApply: (fn: (p: Project) => Project | null) => void;
  onToast: (msg: string) => void;
}

const DURATIONS = [
  { label: '八分(120)', v: 120 },
  { label: '四分(480)', v: 480 },
  { label: '二分(960)', v: 960 },
  { label: '全音(1920)', v: 1920 },
  { label: '长音3拍(1440)', v: 1440 },
];

export function EditorPanel({ project, selectedTrackId, onSelectTrack, onApply, onToast }: Props) {
  const [bar, setBar] = useState(0);
  const [beat, setBeat] = useState(0);
  const [eighth, setEighth] = useState(0);
  const [duration, setDuration] = useState(480);
  const [pitches, setPitches] = useState<number[]>([60]);
  const [trackName, setTrackName] = useState('');
  const [tempoBpm, setTempoBpm] = useState(120);
  const [tempoBar, setTempoBar] = useState(0);

  const startTick = bar * BAR_TICKS + beat * TICKS_PER_BEAT + eighth * 120;

  const togglePitch = (midi: number) =>
    setPitches((ps) => (ps.includes(midi) ? ps.filter((x) => x !== midi) : [...ps, midi].sort((a, b) => a - b)));

  const handleAddTrack = () => {
    const name = trackName.trim() || `声部 ${project.tracks.length + 1}`;
    const colors = ['#2563eb', '#dc2626', '#059669', '#7c3aed', '#d97706'];
    onApply((p) => {
      const r = addTrack(p, name, colors[p.tracks.length % colors.length]);
      if (!r.ok) {
        onToast(r.reason ?? '失败');
        return null;
      }
      return r.project!;
    });
    setTrackName('');
  };

  const addNote = () => {
    if (!selectedTrackId) return onToast('请先选择声部');
    if (pitches.length === 0) return onToast('请至少选择一个音高');
    onApply((p) => {
      const r = addEvent(p, selectedTrackId, makeNote(startTick, duration, pitches));
      if (!r.ok) {
        onToast(r.reason ?? '失败');
        return null;
      }
      onToast(`已写入：起点 ${startTick} 刻，时值 ${duration}${pitches.length > 1 ? '（和弦）' : ''}`);
      return r.project!;
    });
  };

  const addRest = () => {
    if (!selectedTrackId) return onToast('请先选择声部');
    onApply((p) => {
      const r = addEvent(p, selectedTrackId, makeRest(startTick, duration));
      if (!r.ok) {
        onToast(r.reason ?? '失败');
        return null;
      }
      onToast(`已写入休止：起点 ${startTick} 刻`);
      return r.project!;
    });
  };

  return (
    <div className="panel">
      <section>
        <h3>声部</h3>
        <div className="row">
          <input value={trackName} onChange={(e) => setTrackName(e.target.value)} placeholder="新声部名称" />
          <button type="button" onClick={handleAddTrack}>
            新建声部
          </button>
        </div>
        <div className="track-list">
          {project.tracks.map((t) => (
            <label key={t.id} className={`track-item${selectedTrackId === t.id ? ' active' : ''}`}>
              <input type="radio" name="track" checked={selectedTrackId === t.id} onChange={() => onSelectTrack(t.id)} />
              <span className="dot" style={{ background: t.color }} />
              {t.name}
              <span className="muted">（{t.events.length} 事件）</span>
            </label>
          ))}
        </div>
      </section>

      <section>
        <h3>输入事件（量化到 120 刻）</h3>
        <div className="grid3">
          <label>
            小节
            <input type="number" min={0} max={project.barCount - 1} value={bar} onChange={(e) => setBar(clampInt(e.target.value, 0, project.barCount - 1))} />
          </label>
          <label>
            拍(0-3)
            <input type="number" min={0} max={3} value={beat} onChange={(e) => setBeat(clampInt(e.target.value, 0, 3))} />
          </label>
          <label>
            八分偏移
            <input type="number" min={0} max={3} value={eighth} onChange={(e) => setEighth(clampInt(e.target.value, 0, 3))} />
          </label>
        </div>
        <div className="muted small">起点 = {startTick} 刻</div>
        <label>
          时值
          <select value={duration} onChange={(e) => setDuration(parseInt(e.target.value, 10))}>
            {DURATIONS.map((d) => (
              <option key={d.v} value={d.v}>
                {d.label}
              </option>
            ))}
          </select>
        </label>
        <PitchCatalog selected={pitches} onToggle={togglePitch} />
        <div className="row">
          <button type="button" onClick={addNote}>
            写入单音/和弦
          </button>
          <button type="button" onClick={addRest}>
            写入休止
          </button>
        </div>
        <div className="muted small">选中半音编号：{pitches.join(', ') || '（无）'}</div>
      </section>

      <section>
        <h3>速度（仅小节起点，正数；未设则继承此前速度）</h3>
        <div className="row">
          <label>
            小节
            <input type="number" min={0} max={project.barCount - 1} value={tempoBar} onChange={(e) => setTempoBar(clampInt(e.target.value, 0, project.barCount - 1))} />
          </label>
          <label>
            BPM
            <input type="number" min={1} value={tempoBpm} onChange={(e) => setTempoBpm(parseInt(e.target.value || '0', 10))} />
          </label>
          <button
            type="button"
            onClick={() =>
              onApply((p) => {
                const r = setTempo(p, tempoBar, tempoBpm);
                if (!r.ok) {
                  onToast(r.reason ?? '失败');
                  return null;
                }
                onToast(`小节 ${tempoBar + 1} 速度设为 ${tempoBpm} BPM`);
                return r.project!;
              })
            }
          >
            设速度
          </button>
        </div>
        <ul className="tempo-list">
          {[...project.tempos]
            .sort((a, b) => a.bar - b.bar)
            .map((m) => (
              <li key={m.id}>
                小节 {m.bar + 1}：{m.bpm} BPM
              </li>
            ))}
        </ul>
      </section>

      <section>
        <h3>移动小节（连音组整体平移）</h3>
        <div className="row">
          <label>
            小节
            <input type="number" min={0} max={project.barCount - 1} value={bar} onChange={(e) => setBar(clampInt(e.target.value, 0, project.barCount - 1))} />
          </label>
          <button
            type="button"
            onClick={() =>
              onApply((p) => {
                const r = moveBar(p, bar, -1);
                if (!r.ok) {
                  onToast(r.reason ?? '失败');
                  return null;
                }
                return r.project!;
              })
            }
          >
            ← 前移
          </button>
          <button
            type="button"
            onClick={() =>
              onApply((p) => {
                const r = moveBar(p, bar, 1);
                if (!r.ok) {
                  onToast(r.reason ?? '失败');
                  return null;
                }
                return r.project!;
              })
            }
          >
            后移 →
          </button>
        </div>
      </section>
    </div>
  );
}

function clampInt(v: string, min: number, max: number): number {
  const n = parseInt(v || '0', 10);
  if (Number.isNaN(n)) return min;
  return Math.min(max, Math.max(min, n));
}

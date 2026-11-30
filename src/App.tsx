import { useEffect, useMemo, useState } from 'react';
import { EditorPanel } from './components/EditorPanel';
import { EventList } from './components/EventList';
import { KeyboardPanel } from './components/KeyboardPanel';
import { ScoreView } from './components/ScoreView';
import { Toolbar } from './components/Toolbar';
import { layoutProject } from './model/layout';
import { useRecording } from './state/useRecording';
import { useWorkbench } from './state/useWorkbench';

export default function App() {
  const wb = useWorkbench();
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [toast, setToast] = useState('');

  useEffect(() => {
    if (!wb.project) return;
    // 当前选择失效（如重置/载入谱例后）时自动回到第一个声部
    if (!wb.project.tracks.some((t) => t.id === selectedTrackId)) {
      setSelectedTrackId(wb.project.tracks[0]?.id ?? null);
    }
  }, [wb.project, selectedTrackId]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 2600);
    return () => clearTimeout(t);
  }, [toast]);

  const layoutInfo = useMemo(() => (wb.project ? layoutProject(wb.project) : null), [wb.project]);

  const rec = useRecording({
    engine: wb.engine,
    project: wb.project,
    applyProject: wb.apply,
    onToast: setToast,
  });

  if (!wb.loaded || !wb.project) {
    return <div className="loading">正在从 IndexedDB 载入工程…</div>;
  }

  return (
    <div className="app">
      <header className="app-header">
        <h1>乐谱编排与排练工作台</h1>
        <div className="sub">
          4/4 · 每拍 480 刻 · 量化 120 刻 · 频率 440×2^((半音-69)/12) · 声音时间只由速度分段决定
        </div>
      </header>

      <Toolbar
        project={wb.project}
        status={wb.status}
        canUndo={wb.canUndo}
        canRedo={wb.canRedo}
        onPlay={wb.play}
        onPause={wb.pause}
        onStop={wb.stop}
        onUndo={wb.undo}
        onRedo={wb.redo}
        onApply={wb.apply}
        onToast={setToast}
      />

      {wb.draftNotice && <div className="draft-banner">已从上次未采用的草稿恢复，刷新后即为正式稿。</div>}

      <main className="main">
        <section className="score-area">
          {layoutInfo && (
            <div className="layout-meta">
              布局模式：{wb.project.layoutMode === 'proportional' ? '统一比例' : '局部补间距'} · 总宽{' '}
              {layoutInfo.totalWidth.toFixed(0)}px · 各小节宽 [{layoutInfo.widths.map((w) => w.toFixed(0)).join(', ')}]px ·
              更新范围 小节 {layoutInfo.updatedBars.map((b) => b + 1).join(',')}
            </div>
          )}
          <ScoreView
            project={wb.project}
            currentTick={wb.status.currentTick}
            activeSourceIds={wb.status.activeSourceIds}
            onSeek={wb.seek}
          />
          <div className="row gap">
            <button type="button" onClick={wb.loadSample}>
              载入虚构谱例
            </button>
            <button
              type="button"
              onClick={() => {
                void wb.resetAll();
                rec.resetTakes();
              }}
            >
              清空并重置
            </button>
          </div>
        </section>
        <aside className="side">
          <EditorPanel
            project={wb.project}
            selectedTrackId={selectedTrackId}
            onSelectTrack={setSelectedTrackId}
            onApply={wb.apply}
            onToast={setToast}
          />
          <EventList project={wb.project} selectedTrackId={selectedTrackId} onApply={wb.apply} onToast={setToast} />
        </aside>
      </main>

      <KeyboardPanel rec={rec} />

      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

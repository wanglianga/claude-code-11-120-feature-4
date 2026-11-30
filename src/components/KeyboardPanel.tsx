/**
 * 屏幕键盘录制面板。
 * - 两八度屏幕键盘（指针按下/抬起）+ 电脑键盘路由，全部经音乐时钟取整数刻。
 * - 轮次传输控制、输入模拟器预设/自定义脚本、暂定/最终/待补/不可行状态表。
 * - 原演奏与量化并列试听、确认写入新声部、按轮次整轮撤销。
 */

import { useEffect, useMemo, useState } from 'react';
import { pitchInfo } from '../model/pitches';
import { SAMPLE_SCRIPTS } from '../model/recording';
import type { QuantizeMode, QuantizedNote, ScriptEvent } from '../model/recording';
import type { useRecording } from '../state/useRecording';

type Rec = ReturnType<typeof useRecording>;

/** 电脑键盘 -> 半音编号（C4=60 起两个八度） */
const KEY_MAP: Record<string, number> = {
  z: 60, s: 61, x: 62, d: 63, c: 64, v: 65, g: 66, b: 67, h: 68, n: 69, j: 70, m: 71,
  q: 72, '2': 73, w: 74, '3': 75, e: 76, r: 77, '5': 78, t: 79, '6': 80, y: 81, '7': 82, u: 83, i: 84,
};
const BLACK_OFFSETS = new Set([1, 3, 6, 8, 10]);

function isBlack(midi: number): boolean {
  return BLACK_OFFSETS.has(((midi % 12) + 12) % 12);
}

const STATUS_TEXT: Record<QuantizedNote['status'], string> = {
  tentative: '暂定音：起点已锁，待松键定终点',
  open: '等待松键后联合定谱',
  'pending-end': '缺抬起：待人工补终点',
  infeasible: '容差内无可行结果，留待调整',
  final: '最终音',
};

export function KeyboardPanel({ rec }: { rec: Rec }) {
  const [endTickInput, setEndTickInput] = useState<Record<string, string>>({});
  const [customScript, setCustomScript] = useState(() => JSON.stringify(SAMPLE_SCRIPTS[0].events, null, 0));
  const [showRaw, setShowRaw] = useState(false);
  // 音乐刻订阅：仅本面板随 RAF 重渲染，App 其他区域不被录制时钟牵动
  const [clockTick, setClockTick] = useState(0);
  useEffect(() => rec.subscribeTick(setClockTick), [rec.subscribeTick]);

  const canPlay = rec.phase === 'recording' || rec.phase === 'paused';
  const currentSummary = rec.history.find((t) => t.id === rec.current?.id);
  const alreadyCommitted = currentSummary?.committed ?? false;
  const activeMidis = useMemo(
    () => new Set((rec.current?.notes ?? []).filter((n) => n.rawEnd === null).map((n) => n.midi)),
    [rec.current, rec.quantized],
  );

  // 电脑键盘路由：忽略系统自动重复；重复按下同一未抬起键由模型再兜一层
  useEffect(() => {
    const editable = (t: EventTarget | null): boolean => {
      const tag = (t as HTMLElement | null)?.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    };
    const down = (e: KeyboardEvent) => {
      if (!canPlay || editable(e.target)) return;
      const midi = KEY_MAP[e.key.toLowerCase()];
      if (midi === undefined) return;
      e.preventDefault();
      if (e.repeat) return;
      rec.pressKey(`kb:${e.key.toLowerCase()}`, midi);
    };
    const up = (e: KeyboardEvent) => {
      if (!canPlay || editable(e.target)) return;
      const midi = KEY_MAP[e.key.toLowerCase()];
      if (midi === undefined) return;
      e.preventDefault();
      rec.releaseKey(`kb:${e.key.toLowerCase()}`);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, [canPlay, rec]);

  const runCustom = () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(customScript);
    } catch {
      return;
    }
    if (!Array.isArray(parsed)) return;
    const script: ScriptEvent[] = [];
    for (const item of parsed as Array<Record<string, unknown>>) {
      const atMs = Number(item.atMs);
      const type = String(item.type);
      if (!Number.isFinite(atMs) || atMs < 0) return;
      if (type === 'pause' || type === 'resume') {
        script.push({ atMs, type });
      } else if (type === 'press' || type === 'release') {
        const midi = Number(item.midi);
        const key = String(item.key ?? `cus:${midi}`);
        if (!Number.isInteger(midi)) return;
        script.push({ atMs, type, key, midi });
      } else {
        return;
      }
    }
    if (script.length === 0) return;
    rec.runSimulation(rec.bpm, script.sort((a, b) => a.atMs - b.atMs));
  };

  const whites: number[] = [];
  const blacks: { midi: number; leftPct: number }[] = [];
  for (let midi = 60; midi <= 83; midi++) {
    if (isBlack(midi)) continue;
    whites.push(midi);
  }
  for (let midi = 60; midi <= 83; midi++) {
    if (!isBlack(midi)) continue;
    // 黑键位于前一白键右侧：用已出现白键数估算位置
    const priorWhites = whites.filter((w) => w < midi).length;
    blacks.push({ midi, leftPct: (priorWhites / whites.length) * 100 - 3.2 });
  }

  return (
    <div className="panel keyboard-panel" data-testid="keyboard-panel">
      <h3>屏幕键盘演奏录制</h3>

      <section>
        <div className="row">
          {rec.phase === 'idle' || rec.phase === 'finished' ? (
            <button type="button" data-testid="rec-start" onClick={() => rec.startTake(rec.bpm)}>
              ● 开录新一轮
            </button>
          ) : (
            <>
              {rec.phase === 'recording' ? (
                <button type="button" data-testid="rec-pause" onClick={rec.pauseTake}>
                  ⏸ 暂停（刻冻结）
                </button>
              ) : (
                <button type="button" data-testid="rec-resume" onClick={rec.resumeTake}>
                  ▶ 恢复
                </button>
              )}
              <button type="button" data-testid="rec-finish" onClick={rec.finishTake}>
                ■ 结束本轮
              </button>
              <button type="button" data-testid="rec-cancel" onClick={rec.cancelTake}>
                ✕ 取消整轮（不写谱）
              </button>
            </>
          )}
          <label>
            固定速度 BPM（开录时锁定）
            <input
              type="number"
              min={1}
              value={rec.bpm}
              disabled={canPlay || rec.simulating}
              onChange={(e) => rec.setBpm(Math.max(1, parseInt(e.target.value || '1', 10)))}
            />
          </label>
          <label>
            量化策略
            <select value={rec.mode} onChange={(e) => rec.setMode(e.target.value as QuantizeMode)} data-testid="quant-mode">
              <option value="start-priority">起点优先：按下锁起点，抬起选终点</option>
              <option value="joint">联合：松键后联合求起止</option>
            </select>
          </label>
        </div>
        <div className="muted small" data-testid="rec-clock">
          阶段：{phaseText(rec.phase)} · 音乐刻 {clockTick}（暂停不增长）· 轮次 {rec.current?.round ?? 0}
          {rec.simulating ? ' · 模拟器运行中（旧轮次迟到消息会被拒绝）' : ''}
        </div>
      </section>

      <section>
        <div className="piano" data-testid="piano">
          {whites.map((midi) => (
            <button
              key={midi}
              type="button"
              className={`white-key${activeMidis.has(midi) ? ' active' : ''}`}
              disabled={!canPlay}
              onPointerDown={(e) => {
                e.preventDefault();
                rec.pressKey(`scr:${midi}`, midi);
              }}
              onPointerUp={() => rec.releaseKey(`scr:${midi}`)}
              onPointerLeave={() => rec.releaseKey(`scr:${midi}`)}
              onPointerCancel={() => rec.releaseKey(`scr:${midi}`)}
            >
              <span>{pitchInfo(midi).sharpName}</span>
            </button>
          ))}
          {blacks.map((b) => (
            <button
              key={b.midi}
              type="button"
              className={`black-key${activeMidis.has(b.midi) ? ' active' : ''}`}
              style={{ left: `${b.leftPct}%` }}
              disabled={!canPlay}
              onPointerDown={(e) => {
                e.preventDefault();
                rec.pressKey(`scr:${b.midi}`, b.midi);
              }}
              onPointerUp={() => rec.releaseKey(`scr:${b.midi}`)}
              onPointerLeave={() => rec.releaseKey(`scr:${b.midi}`)}
              onPointerCancel={() => rec.releaseKey(`scr:${b.midi}`)}
            >
              <span>{pitchInfo(b.midi).sharpName}</span>
            </button>
          ))}
        </div>
        <div className="muted small">
          电脑键盘：Z X C V B N M（白键 C4–B4）、S D G H J（黑键）、Q W E R T Y U I 与 2 3 5 6 7（高八度）；按住时自动重复会被忽略。
        </div>
      </section>

      <section>
        <h4>本地输入模拟器（时刻由音乐时钟解释，不取回调到达时间）</h4>
        <div className="row">
          {SAMPLE_SCRIPTS.map((s) => (
            <button
              key={s.name}
              type="button"
              className="sim-btn"
              title={s.description}
              disabled={canPlay || rec.simulating}
              onClick={() => rec.runSimulation(rec.bpm, s.events)}
            >
              {s.name}
            </button>
          ))}
        </div>
        <div className="row">
          <textarea
            rows={3}
            value={customScript}
            onChange={(e) => setCustomScript(e.target.value)}
            aria-label="自定义模拟脚本 JSON"
            spellCheck={false}
          />
          <button type="button" disabled={canPlay || rec.simulating} onClick={runCustom}>
            运行自定义脚本
          </button>
        </div>
        <div className="muted small">
          脚本格式：JSON 数组，元素如 {'{"atMs":250,"type":"press","key":"k","midi":60}'}，另支持 {'{"atMs":300,"type":"pause"}'} / {'"resume"'}。
        </div>
      </section>

      {rec.current && (
        <section>
          <h4>
            本轮状态（{rec.current.name} · {rec.current.bpm} BPM）
            {rec.stats && (
              <span className="muted small">
                {' '}
                暂定 {rec.stats.tentative} · 待松键 {rec.stats.open} · 最终 {rec.stats.final} · 待补终点 {rec.stats.pendingEnd} · 不可行 {rec.stats.infeasible}
              </span>
            )}
          </h4>
          <div className="rec-table-wrap">
            <table className="rec-table" data-testid="rec-table">
              <thead>
                <tr>
                  <th>轮次</th><th>按键</th><th>音高</th><th>原起刻</th><th>原终刻</th>
                  <th>暂定出现@</th><th>最终出现@</th><th>量化状态</th><th>量化起→终</th><th>人工补终点</th>
                </tr>
              </thead>
              <tbody>
                {rec.current.notes.map((n) => {
                  const q = rec.quantized.find((x) => x.noteId === n.id);
                  return (
                    <tr key={n.id} data-status={q?.status} data-noteid={n.id}>
                      <td>{n.round}</td>
                      <td>{n.key}</td>
                      <td>{pitchInfo(n.midi).sharpName}</td>
                      <td>{n.rawStart}</td>
                      <td>{n.rawEnd ?? '—'}{n.endpointEdited ? '（已补）' : ''}</td>
                      <td>{n.tentativeAt}</td>
                      <td>{n.finalAt ?? '—'}</td>
                      <td>{q ? STATUS_TEXT[q.status] : '—'}</td>
                      <td>{q && q.start !== null && q.end !== null ? `${q.start} → ${q.end}（${q.end - q.start}刻）` : '—'}</td>
                      <td>
                        <input
                          type="number"
                          aria-label="补终点刻"
                          value={endTickInput[n.id] ?? ''}
                          onChange={(e) => setEndTickInput((m) => ({ ...m, [n.id]: e.target.value }))}
                        />
                        <button
                          type="button"
                          disabled={q?.status !== 'pending-end' && q?.status !== 'infeasible'}
                          onClick={() => {
                            const v = parseInt(endTickInput[n.id] ?? '', 10);
                            if (!Number.isInteger(v)) return;
                            const r = rec.setEnd(n.id, v);
                            if (r.ok) setEndTickInput((m) => ({ ...m, [n.id]: '' }));
                          }}
                        >
                          补终点
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {qReason(rec.quantized) && <div className="muted small">不可行原因：{qReason(rec.quantized)}</div>}
        </section>
      )}

      {rec.current && (
        <section>
          <div className="row">
            <button type="button" data-testid="preview-original" onClick={rec.previewOriginal}>
              试听原演奏（原始整数刻）
            </button>
            <button type="button" data-testid="preview-quantized" onClick={rec.previewQuantized}>
              试听量化结果（{rec.mode === 'start-priority' ? '起点优先' : '联合'}）
            </button>
            <button
              type="button"
              data-testid="rec-commit"
              disabled={rec.phase !== 'finished' || (rec.stats?.final ?? 0) === 0 || alreadyCommitted}
              title={alreadyCommitted ? '该轮已确认写入；如需重写请先撤销本轮生成事件' : undefined}
              onClick={rec.commit}
            >
              确认写入新声部
            </button>
            <button type="button" onClick={() => setShowRaw((v) => !v)}>
              {showRaw ? '收起' : '查看'}原始按键事件流（{rec.rawEvents.length}）
            </button>
          </div>
          {showRaw && (
            <div className="raw-list" data-testid="raw-list">
              {rec.rawEvents.map((e, i) => (
                <div key={i} className="raw-row">
                  #{i + 1} 轮次{e.round} · {e.type === 'press' ? '按下' : '抬起'} · {e.key}
                  {e.type === 'press' ? `（${pitchInfo(e.midi).sharpName}）` : ''} · 刻{e.tick}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      <section>
        <h4>历史轮次与整轮撤销</h4>
        {rec.history.length === 0 && <div className="muted small">暂无录制轮次</div>}
        {rec.history.map((t) => (
          <div key={t.id} className="take-row" data-takeid={t.id}>
            <span>
              {t.name} · {t.bpm}BPM · {t.noteCount} 音 / {t.eventCount} 事件 · {t.state === 'finished' ? '已结束' : t.state === 'cancelled' ? '已取消' : '进行中'}
            </span>
            <span className="row">
              {t.state === 'finished' && (
                <button type="button" onClick={() => rec.selectTake(t.id)} disabled={rec.phase === 'recording' || rec.phase === 'paused'}>
                  查看原录制
                </button>
              )}
              {t.committed && (
                <button type="button" data-testid={`undo-take-${t.id}`} onClick={() => rec.undoTake(t.id)}>
                  撤销本轮生成事件
                </button>
              )}
            </span>
          </div>
        ))}
      </section>
    </div>
  );
}

function phaseText(phase: ReturnType<typeof useRecording>['phase']): string {
  return phase === 'idle' ? '空闲' : phase === 'recording' ? '录制中' : phase === 'paused' ? '已暂停' : '已结束';
}

function qReason(qs: QuantizedNote[]): string | null {
  const bad = qs.find((q) => q.status === 'infeasible' || q.status === 'pending-end');
  return bad ? `${bad.reason ?? STATUS_TEXT[bad.status]}（轮次 ${bad.round}）` : null;
}

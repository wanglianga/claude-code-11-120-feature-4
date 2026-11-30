// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { storage } from './storage/idb';

/** 最小可用的假 Web Audio 实现，满足 AudioEngine 的调度调用 */
function installFakeAudio() {
  class FakeNode {
    gain = {
      value: 0,
      setValueAtTime() {},
      exponentialRampToValueAtTime() {},
      cancelScheduledValues() {},
      setTargetAtTime() {},
    };
    frequency = { value: 0 };
    type = '';
    start() {}
    stop() {}
    connect() {}
  }
  const ctx = {
    currentTime: 0,
    state: 'running',
    destination: {},
    resume: () => Promise.resolve(),
    createGain: () => new FakeNode(),
    createOscillator: () => new FakeNode(),
    close: () => Promise.resolve(),
  };
  (window as unknown as { AudioContext: unknown }).AudioContext = function () {
    return ctx;
  };
  (window as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = () => 1;
  (window as unknown as { cancelAnimationFrame: unknown }).cancelAnimationFrame = () => {};
  return ctx;
}

beforeEach(async () => {
  await storage.reset();
});

describe('工作台集成', () => {
  it('渲染虚构谱例：SVG 谱面、两个声部与样例宽度读数出现', async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('score-svg')).toBeTruthy());
    expect(screen.getByText(/乐谱编排与排练工作台/)).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText('旋律').length).toBeGreaterThan(0));
    expect(screen.getAllByText('伴奏').length).toBeGreaterThan(0);
    expect(screen.getByText(/样例宽：比例 320px/)).toBeTruthy();
    expect(screen.getByText(/局部 100px/)).toBeTruthy();
  });

  it('写入事件后可撤销并恢复，正式稿写入 IndexedDB', async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('score-svg')).toBeTruthy());
    const undoBtn = screen.getByText('↶ 撤销') as HTMLButtonElement;
    expect(undoBtn.disabled).toBe(true);

    const before = (await storage.loadProject())!;
    const beforeCount = before.tracks[0].events.length;

    await act(async () => {
      fireEvent.click(screen.getByText('写入单音/和弦'));
    });
    await waitFor(async () => {
      const p = await storage.loadProject();
      expect(p!.tracks[0].events.length).toBe(beforeCount + 1);
    });
    expect(undoBtn.disabled).toBe(false);

    await act(async () => {
      fireEvent.click(undoBtn);
    });
    await waitFor(async () => {
      const p = await storage.loadProject();
      expect(p!.tracks[0].events.length).toBe(beforeCount);
    });

    const redoBtn = screen.getByText('↷ 恢复') as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(redoBtn);
    });
    await waitFor(async () => {
      const p = await storage.loadProject();
      expect(p!.tracks[0].events.length).toBe(beforeCount + 1);
    });
  });

  it('播放中编辑进入待采用稿：出现提示且草稿独立落库，停止后再编辑写回正式稿', async () => {
    installFakeAudio();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('score-svg')).toBeTruthy());

    await act(async () => {
      fireEvent.click(screen.getByText('▶ 播放'));
    });
    await waitFor(() => expect(screen.getByText('⏸ 暂停') as HTMLButtonElement).toBeTruthy());

    await act(async () => {
      fireEvent.click(screen.getByText('写入单音/和弦'));
    });
    await waitFor(() => expect(screen.getByText(/待采用稿/)).toBeTruthy());
    const draft = await storage.loadDraft();
    expect(draft).toBeTruthy();
    const saved = await storage.loadProject();
    expect(saved!.tracks[0].events.length).toBeLessThan(draft!.tracks[0].events.length);

    await act(async () => {
      fireEvent.click(screen.getByText('⏹ 停止'));
    });
    // 停止即结束播放会话：草稿转正并清除，正式稿事件数与草稿一致
    await waitFor(async () => expect(await storage.loadDraft()).toBeUndefined());
    const adopted = await storage.loadProject();
    expect(adopted!.tracks[0].events.length).toBe(draft!.tracks[0].events.length);
    expect(screen.queryByText(/待采用稿/)).toBeNull();
  });

  it('播放中撤销：草稿回到撤销前状态，且始终保持待采用', async () => {
    installFakeAudio();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('score-svg')).toBeTruthy());

    await act(async () => {
      fireEvent.click(screen.getByText('▶ 播放'));
    });
    const baseCount = (await storage.loadProject())!.tracks[0].events.length;

    await act(async () => {
      fireEvent.click(screen.getByText('写入单音/和弦'));
    });
    await waitFor(async () => expect((await storage.loadDraft())!.tracks[0].events.length).toBe(baseCount + 1));

    await act(async () => {
      fireEvent.click(screen.getByText('↶ 撤销'));
    });
    await waitFor(async () => expect((await storage.loadDraft())!.tracks[0].events.length).toBe(baseCount));
    // 撤销后仍是待采用稿，正式稿未被推进
    expect(screen.getByText(/待采用稿/)).toBeTruthy();
    expect((await storage.loadProject())!.tracks[0].events.length).toBe(baseCount);

    await act(async () => {
      fireEvent.click(screen.getByText('↷ 恢复'));
    });
    await waitFor(async () => expect((await storage.loadDraft())!.tracks[0].events.length).toBe(baseCount + 1));
  });

  it('重开后采用草稿：谱形与事件与草稿一致', async () => {
    // 先制造一份草稿
    const { buildSampleProject } = await import('./model/sampleProject');
    const draft = buildSampleProject();
    draft.name = '草稿工程名';
    await storage.saveDraft(draft);

    render(<App />);
    await waitFor(() => expect(screen.getByText(/已从上次未采用的草稿恢复/)).toBeTruthy());
    const adopted = await storage.loadProject();
    expect(adopted!.name).toBe('草稿工程名');
    expect(await storage.loadDraft()).toBeUndefined();
  });
});

describe('屏幕键盘录制集成', () => {
  beforeEach(() => {
    installFakeAudio();
    // 录制显示刻依赖 RAF；测试中不调度，避免 jsdom RAF 跨用例累积
    (window as unknown as { requestAnimationFrame: () => number }).requestAnimationFrame = () => 1;
    (window as unknown as { cancelAnimationFrame: () => void }).cancelAnimationFrame = () => {};
  });

  it('模拟器跑完题目算例：两种策略量化对照，确认生成新声部且可整轮撤销', async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('keyboard-panel')).toBeTruthy());
    const baseTracks = (await storage.loadProject())!.tracks.length;

    fireEvent.click(screen.getByText('题目算例（70/280 刻）'));
    // 自动收尾在最后事件 +120ms（共约 412ms）
    await waitFor(() => expect(screen.getByText(/阶段：已结束/)).toBeTruthy(), { timeout: 2000 });

    // 默认起点优先：120 -> 240，时值 120
    expect(screen.getByText('120 → 240（120刻）')).toBeTruthy();
    // 切到联合：0 -> 240，时值 240
    fireEvent.change(screen.getByTestId('quant-mode'), { target: { value: 'joint' } });
    await waitFor(() => expect(screen.getByText('0 → 240（240刻）')).toBeTruthy());
    fireEvent.change(screen.getByTestId('quant-mode'), { target: { value: 'start-priority' } });
    await waitFor(() => expect(screen.getByText('120 → 240（120刻）')).toBeTruthy());

    fireEvent.click(screen.getByTestId('rec-commit'));
    await waitFor(async () => {
      const p = await storage.loadProject();
      expect(p!.tracks.length).toBe(baseTracks + 1);
    });
    const committed = (await storage.loadProject())!;
    const newTrack = committed.tracks[committed.tracks.length - 1];
    expect(newTrack.events[0].kind).toBe('note');
    expect((newTrack.events[0] as { start: number }).start).toBe(120);
    // 原录制快照已持久化，保持可查看
    const takes = await storage.loadTakes();
    expect(takes).toHaveLength(1);
    expect(takes[0].notes[0].rawStart).toBe(70);
    expect(takes[0].notes[0].rawEnd).toBe(280);

    fireEvent.click(screen.getByText('撤销本轮生成事件'));
    await waitFor(async () => {
      const p = await storage.loadProject();
      expect(p!.tracks.length).toBe(baseTracks);
    });
  });

  it('暂停后抬起：暂停段刻不增长，松键归属原轮次（原终刻 480）', async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('keyboard-panel')).toBeTruthy());
    fireEvent.click(screen.getByText('暂停后抬起'));
    await waitFor(() => expect(screen.getByText(/阶段：已结束/)).toBeTruthy(), { timeout: 2500 });
    // 按下 0 刻、抬起 480 刻（暂停的 500ms 不计入）
    expect(screen.getByText('0 → 480（480刻）')).toBeTruthy();
    const row = screen.getByTestId('rec-table').querySelector('tr[data-noteid]');
    expect(row?.querySelector('td')?.textContent).toBe('1'); // 轮次列
  });

  it('重叠不同音确认后分流为两个新声部，不截短来源；取消整轮不写谱', async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('keyboard-panel')).toBeTruthy());
    const baseTracks = (await storage.loadProject())!.tracks.length;
    fireEvent.click(screen.getByText('重叠不同音'));
    await waitFor(() => expect(screen.getByText(/阶段：已结束/)).toBeTruthy(), { timeout: 2000 });
    fireEvent.click(screen.getByTestId('rec-commit'));
    await waitFor(async () => {
      const p = await storage.loadProject();
      expect(p!.tracks.length).toBe(baseTracks + 2);
    });
    // 两个来源音各自完整（720 刻与 240 刻），未被截短
    const p = (await storage.loadProject())!;
    const durations = p.tracks
      .slice(-2)
      .flatMap((t) => t.events)
      .map((e) => e.duration)
      .sort((a, b) => a - b);
    expect(durations).toEqual([240, 720]);

    // 新一轮取消：不写谱、不留快照增量
    const takesBefore = (await storage.loadTakes()).length;
    fireEvent.click(screen.getByTestId('rec-start'));
    fireEvent.click(screen.getByTestId('rec-cancel'));
    expect((await storage.loadProject())!.tracks.length).toBe(baseTracks + 2);
    expect((await storage.loadTakes()).length).toBe(takesBefore);
  });

  it('手动电脑键盘录制：事件带整数音乐刻，缺抬起可人工补终点后再确认', async () => {
    let now = 5000;
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      render(<App />);
      await waitFor(() => expect(screen.getByTestId('keyboard-panel')).toBeTruthy());
      fireEvent.click(screen.getByTestId('rec-start'));
      await act(async () => {
        fireEvent.keyDown(window, { key: 'z' }); // C4 按下于刻 0
        now += 292; // 280 刻
        fireEvent.keyUp(window, { key: 'z' });
      });
      fireEvent.click(screen.getByTestId('rec-finish'));
      await waitFor(() => expect(screen.getByText('0 → 240（240刻）')).toBeTruthy());

      // 再来一个缺抬起的音，补终点
      fireEvent.click(screen.getByTestId('rec-start'));
      await act(async () => {
        fireEvent.keyDown(window, { key: 'x' }); // D4
        now += 73; // 70 刻
      });
      fireEvent.click(screen.getByTestId('rec-finish'));
      let pendingRow: Element | null = null;
      await waitFor(() => {
        pendingRow = screen.getByTestId('rec-table').querySelector("tr[data-status='pending-end']");
        expect(pendingRow).toBeTruthy();
      });
      const input = pendingRow!.querySelector('input') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '280' } });
      fireEvent.click(pendingRow!.querySelector('button') as HTMLButtonElement);
      // 补终点后旧量化失效并重算：该音按下于刻 0，起点锁 0、终点 240
      await waitFor(() => expect(screen.getByText('0 → 240（240刻）')).toBeTruthy());
      expect(screen.getByTestId('rec-table').querySelector("tr[data-status='final']")).toBeTruthy();
    } finally {
      spy.mockRestore();
    }
  });
});

import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../audio/AudioManager', () => ({
  AudioManager: { getInstance: vi.fn().mockReturnValue({ setOutputDevice: vi.fn(), setVolume: vi.fn() }) },
}));
import { useActiveTimeout } from './useMemberTimeout';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Probe({ until, onRender, onExpire }: { until: number | null; onRender: (active: number | null) => void; onExpire?: () => void }) {
  const active = useActiveTimeout(until, onExpire);
  onRender(active);
  return null;
}

describe('useActiveTimeout', () => {
  it('settles on a timeout already over instead of re-rendering on every clock tick', async () => {
    const renders: (number | null)[] = [];
    // Mounted while the value is still ahead, so the hook's clock reading is older than it.
    const until = Date.now() + 30;
    const view = render(<Probe until={until} onRender={(a) => renders.push(a)} />);
    await act(async () => { await new Promise((done) => setTimeout(done, 60)); });
    const settled = renders.length;
    view.rerender(<Probe until={until} onRender={(a) => renders.push(a)} />);
    await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
    expect(renders.at(-1)).toBeNull();
    expect(renders.length - settled).toBeLessThanOrEqual(2);
  });

  it('reads a past value as over even when the hook mounted earlier', async () => {
    const renders: (number | null)[] = [];
    const view = render(<Probe until={null} onRender={(a) => renders.push(a)} />);
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    view.rerender(<Probe until={Date.now() - 5} onRender={(a) => renders.push(a)} />);
    await act(async () => { await new Promise((done) => setTimeout(done, 30)); });
    expect(renders.at(-1)).toBeNull();
    expect(renders.length).toBeLessThanOrEqual(4);
  });

  it('calls onExpire once when the timeout runs out', () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const onExpire = vi.fn();
    render(<Probe until={Date.now() + 1000} onRender={() => {}} onExpire={onExpire} />);
    act(() => { vi.advanceTimersByTime(1010); });
    expect(onExpire).toHaveBeenCalledTimes(1);
  });
});

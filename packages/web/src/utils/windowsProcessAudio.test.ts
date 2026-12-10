import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ getElectronAPI: vi.fn() }));
vi.mock('../platform/platform', () => platform);
vi.mock('../audio/worklets/processAudio.worklet.js?url&no-inline', () => ({ default: 'worklet.js' }));

import { canUseTrackGenerator, openWindowsProcessAudio } from './windowsProcessAudio';

interface FakeAudioDataInit { format: string; sampleRate: number; numberOfChannels: number; numberOfFrames: number; timestamp: number; data: Uint8Array }

class FakeAudioData {
  readonly init: FakeAudioDataInit;
  readonly copy: Uint8Array;
  closed = false;
  constructor(init: FakeAudioDataInit) { this.init = init; this.copy = new Uint8Array(init.data); }
  close(): void { this.closed = true; }
}

class FakeGenerator extends EventTarget {
  static last: FakeGenerator | null = null;
  readonly kind = 'audio';
  readyState: 'live' | 'ended' = 'live';
  readonly frames: FakeAudioData[] = [];
  closed = false;
  rejectWrites = false;
  readonly writable = {
    getWriter: () => ({
      write: (data: FakeAudioData) => (this.rejectWrites ? Promise.reject(new Error('closed')) : (this.frames.push(data), Promise.resolve())),
      close: () => { this.closed = true; return Promise.resolve(); },
    }),
  };
  constructor() { super(); FakeGenerator.last = this; }
  stop(): void { this.readyState = 'ended'; }
}

let deliver: ((bytes: Uint8Array) => void) | null = null;
let end: (() => void) | null = null;
const unsubscribe = vi.fn();

beforeEach(() => {
  vi.stubGlobal('MediaStreamTrackGenerator', FakeGenerator);
  vi.stubGlobal('AudioData', FakeAudioData);
  unsubscribe.mockReset();
  platform.getElectronAPI.mockReturnValue({
    onProcessAudio: (onData: (bytes: Uint8Array) => void, onEnded: () => void) => {
      deliver = onData; end = onEnded;
      return unsubscribe;
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  deliver = null; end = null;
});

describe('openWindowsProcessAudio through a track generator', () => {
  it('is chosen where the renderer has a track generator and AudioData', () => {
    expect(canUseTrackGenerator()).toBe(true);
    vi.stubGlobal('MediaStreamTrackGenerator', undefined);
    expect(canUseTrackGenerator()).toBe(false);
  });

  it('writes the PCM as s16 stereo frames stamped by the capture sample count, without touching the IPC buffer', async () => {
    const onStop = vi.fn();
    const track = await openWindowsProcessAudio(onStop);
    const generator = FakeGenerator.last!;
    expect(track).toBe(generator);

    const chunk = new Uint8Array(480 * 4).map((_, i) => i % 251);
    deliver!(chunk);
    deliver!(new Uint8Array(960 * 4));
    deliver!(new Uint8Array(3)); // less than one frame: nothing to write

    expect(chunk.byteLength).toBe(480 * 4); // not detached: other listeners get it too
    expect(generator.frames).toHaveLength(2);
    expect(generator.frames[0]!.init).toMatchObject({ format: 's16', sampleRate: 48000, numberOfChannels: 2, numberOfFrames: 480, timestamp: 0 });
    expect([...generator.frames[0]!.copy]).toEqual([...chunk]);
    expect(generator.frames[1]!.init).toMatchObject({ numberOfFrames: 960, timestamp: 10_000 });
  });

  it('stops once: unsubscribes, closes the writer and releases the shared capture', async () => {
    const onStop = vi.fn();
    const track = await openWindowsProcessAudio(onStop);
    track.stop();
    track.stop();
    expect(onStop).toHaveBeenCalledOnce();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(FakeGenerator.last!.closed).toBe(true);
    expect(FakeGenerator.last!.readyState).toBe('ended');
    deliver!(new Uint8Array(480 * 4));
    expect(FakeGenerator.last!.frames).toHaveLength(0);
  });

  it('ends the track when the helper ends', async () => {
    const onStop = vi.fn();
    const track = await openWindowsProcessAudio(onStop);
    const ended = vi.fn();
    track.addEventListener('ended', ended);
    end!();
    expect(onStop).toHaveBeenCalledOnce();
    expect(ended).toHaveBeenCalledOnce();
  });

  it('ends the track when the generator refuses audio', async () => {
    const onStop = vi.fn();
    await openWindowsProcessAudio(onStop);
    const generator = FakeGenerator.last!;
    generator.rejectWrites = true;
    deliver!(new Uint8Array(480 * 4));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onStop).toHaveBeenCalledOnce();
  });
});

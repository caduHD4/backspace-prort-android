import { getElectronAPI } from '../platform/platform';
import type { NativeCaptureOptions, NativeScreenCaptureTrack } from './nativeScreenCapture';

interface Generator extends MediaStreamTrack { writable: WritableStream<VideoFrame> }
declare const MediaStreamTrackGenerator: { new(options: { kind: 'video' }): Generator };

/** How long a resume attempt waits for the reopened session's first frame. */
const RESUME_FIRST_FRAME_MS = 3_000;
/** First wait before trying the shared-texture path again from the fallback. */
const RESUME_PROBE_MS = 5_000;
/** Longest wait between two resume attempts. */
const RESUME_PROBE_MAX_MS = 30_000;

export async function openSharedTextureCaptureTrack(
  options: NativeCaptureOptions,
  openFallback: (options: NativeCaptureOptions) => Promise<NativeScreenCaptureTrack | null>,
): Promise<NativeScreenCaptureTrack | null> {
  const api = getElectronAPI();
  if (api?.platform !== 'win32' || !api.startSharedTextureCapture || !api.stopNativeScreenCapture
      || !api.updateSharedTextureCapture || typeof MediaStreamTrackGenerator === 'undefined'
      || typeof VideoFrame === 'undefined' || options.encodingDevice === 'cpu') return null;
  let desired = { ...options };
  const generator = new MediaStreamTrackGenerator({ kind: 'video' });
  const track = generator as NativeScreenCaptureTrack;
  const writer = generator.writable.getWriter();
  const originalStop = generator.stop.bind(generator);
  let sessionId: string | undefined;
  let stopped = false, recovering = false, initial = true, busy = false, live = false;
  /** A resume attempt is waiting for the reopened session's first frame. */
  let probe: ((received: boolean) => void) | null = null;
  /** Added to every written timestamp so the track's timestamps never go back across a path switch. */
  let timestampOffset = 0;
  let fallback: NativeScreenCaptureTrack | null = null;
  let reader: ReadableStreamDefaultReader<VideoFrame> | undefined;
  let lastTimestamp = 0;
  const metrics = { transport: 'shared-texture', captureEncoder: 'none', delivered: 0, writerDrops: 0, poolDrops: 0, recoveries: 0, resumes: 0 };
  Object.assign(track, { captureMetrics: metrics });
  let firstFrame!: (value: boolean) => void;
  const ready = new Promise<boolean>(resolve => { firstFrame = resolve; });
  const firstTimer = setTimeout(() => firstFrame(false), 5000);

  const update = (values: Parameters<NonNullable<typeof api.updateSharedTextureCapture>>[1]): void => {
    if (sessionId && !stopped && !recovering) void api.updateSharedTextureCapture!(sessionId, values).catch(() => recover());
  };
  const stopSession = async (): Promise<void> => {
    const id = sessionId; sessionId = undefined;
    if (id) await api.stopNativeScreenCapture!(id).catch(() => undefined);
  };
  const stop = (): void => {
    if (stopped) return;
    stopped = true; clearTimeout(firstTimer); firstFrame(false); probe?.(false);
    window.removeEventListener('message', receive);
    void stopSession();
    void reader?.cancel().catch(() => undefined);
    fallback?.stop();
    if (live) void api.releaseScreenCaptureActivity?.().catch(() => undefined);
    void writer.abort().catch(() => undefined);
    originalStop();
  };
  /**
   * Reopen the shared-texture session and wait for its first frame. True when
   * it delivers one (the share is back on the fast path); false, with the
   * session closed again, when it fails or stays silent.
   */
  const tryResume = async (): Promise<boolean> => {
    if (stopped) return false;
    const session = await api.startSharedTextureCapture!(desired).catch(() => null);
    if (!session) return false;
    if (stopped) { await api.stopNativeScreenCapture!(session.id).catch(() => undefined); return false; }
    sessionId = session.id;
    const received = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => { probe = null; resolve(false); }, RESUME_FIRST_FRAME_MS);
      probe = (value) => { clearTimeout(timer); probe = null; resolve(value); };
    });
    if (!received) await stopSession();
    return received && !stopped;
  };
  /**
   * The shared-texture session failed (the display switched mode for an
   * exclusive-fullscreen game, the output was lost, a write was rejected).
   * The share must outlive that: keep taking frames from the DXGI/H.264
   * fallback and, whenever it too is unavailable or ends, try again with a
   * capped backoff for as long as the track is not stopped. Ending the track
   * here is what made the whole stream close the moment a game went
   * exclusive; only an explicit stop() ends it now.
   *
   * The fallback is the expensive path: ffmpeg captures and encodes H.264,
   * this renderer decodes it, and WebRTC encodes it again (about 1.1 cores
   * against 0.6 measured for a 720p60 share). It used to be permanent for the
   * rest of the share after a single failure, such as one fullscreen toggle in
   * a game. So while it runs, and between its attempts, the shared-texture
   * session is reopened every `RESUME_PROBE_MS` (backing off to
   * `RESUME_PROBE_MAX_MS`); as soon as it delivers a frame the fallback is
   * stopped and the share is back on the fast path. With no ffmpeg on the
   * machine the probes are the only way back.
   */
  const recover = async (): Promise<void> => {
    if (stopped || recovering) return;
    if (initial) { firstFrame(false); return; }
    recovering = true; metrics.recoveries++;
    await stopSession();
    let attempt = 0;
    let probeDelay = RESUME_PROBE_MS;
    const resumed = (): void => {
      metrics.transport = 'shared-texture';
      metrics.captureEncoder = 'none';
      metrics.resumes++;
    };
    try {
      while (!stopped) {
        let source: NativeScreenCaptureTrack | null = null;
        try { source = await openFallback(desired); } catch { source = null; }
        if (stopped) { source?.stop(); return; }
        if (source) {
          fallback = source;
          metrics.transport = 'dxgi-h264-fallback';
          metrics.captureEncoder = 'fallback';
          source.setLive?.(live);
          let pumpDone = false;
          const pumping = pumpFallback(source).finally(() => { pumpDone = true; });
          let back = false;
          while (!stopped && !pumpDone && !back) {
            await Promise.race([pumping, new Promise<void>(resolve => setTimeout(resolve, probeDelay))]);
            if (stopped || pumpDone) break;
            back = await tryResume();
            probeDelay = Math.min(probeDelay * 2, RESUME_PROBE_MAX_MS);
          }
          source.stop();
          if (fallback === source) fallback = null;
          const delivered = await pumping;
          if (stopped) return;
          if (back) { resumed(); return; }
          if (delivered > 0) attempt = 0;
        } else if (await tryResume()) {
          resumed();
          return;
        }
        const delay = Math.min(300 * (2 ** attempt), 4_000);
        attempt += 1;
        await new Promise<void>(resolve => setTimeout(resolve, delay));
      }
    } finally {
      recovering = false;
    }
  };
  /** Copy the fallback's frames into the published track until it ends; returns how many were written. */
  const pumpFallback = async (source: NativeScreenCaptureTrack): Promise<number> => {
    let written = 0;
    try {
      const Processor = (window as unknown as { MediaStreamTrackProcessor: new(options: { track: MediaStreamTrack }) => { readable: ReadableStream<VideoFrame> } }).MediaStreamTrackProcessor;
      reader = new Processor({ track: source }).readable.getReader();
      let fallbackOrigin: number | undefined;
      const fallbackBase = lastTimestamp + 1;
      while (!stopped) {
        const { done, value } = await reader.read();
        if (done) break;
        fallbackOrigin ??= value.timestamp;
        const rebased = new VideoFrame(value, { timestamp: Math.max(lastTimestamp + 1, fallbackBase + value.timestamp - fallbackOrigin) });
        try { await writer.write(rebased); written++; metrics.delivered++; lastTimestamp = rebased.timestamp; }
        finally { rebased.close(); value.close(); }
      }
    } catch (error) {
      if (!stopped) console.warn('[ScreenShare] Fallback capture failed, retrying:', error);
    }
    return written;
  };
  const receive = (event: MessageEvent): void => {
    const data = event.data;
    if (event.source !== window || !data || !sessionId || data.id !== sessionId) return;
    if (data.type === 'backspace:shared-texture-error') {
      if (probe) probe(false); else void recover();
      return;
    }
    if (data.type !== 'backspace:shared-texture-frame' || !(data.frame instanceof VideoFrame)) return;
    const source = data.frame as VideoFrame;
    const acknowledge = (): void => window.postMessage({ type: 'backspace:shared-texture-ack', id: data.id, sequence: data.sequence }, '*');
    // While recovering, only a resume attempt's frames are taken: they are
    // what tells that attempt the fast path is back.
    if (stopped || (recovering && !probe) || busy || (writer.desiredSize ?? 1) <= 0) {
      metrics.writerDrops++; source.close(); acknowledge(); return;
    }
    probe?.(true);
    busy = true;
    // Back from the fallback, the helper's clock may sit behind the rebased
    // timestamps already written; shift so they never go back.
    if (source.timestamp + timestampOffset < lastTimestamp) timestampOffset = lastTimestamp + 1 - source.timestamp;
    const frame = timestampOffset === 0 ? source : new VideoFrame(source, { timestamp: source.timestamp + timestampOffset });
    if (frame !== source) source.close();
    lastTimestamp = frame.timestamp;
    metrics.poolDrops = data.poolDrops;
    void writer.write(frame).then(() => {
      metrics.delivered++; firstFrame(true);
    }, () => { void recover(); }).finally(() => {
      busy = false; frame.close(); acknowledge();
    });
  };
  window.addEventListener('message', receive);
  track.stop = stop;
  track.setLive = value => {
    if (stopped || live === value) return;
    live = value;
    if (fallback) fallback.setLive?.(value);
    if (value) void api.holdScreenCaptureActivity?.().catch(() => undefined);
    else void api.releaseScreenCaptureActivity?.().catch(() => undefined);
  };
  track.setResolution = size => {
    desired = { ...desired, width: size?.width, height: size?.height };
    fallback?.setResolution?.(size);
    update({ width: size?.width ?? null, height: size?.height ?? null });
  };
  track.setFrameRate = frameRate => {
    if (!Number.isFinite(frameRate) || frameRate <= 0) return;
    desired.frameRate = frameRate;
    fallback?.setFrameRate?.(frameRate); update({ frameRate });
  };
  track.setBitrate = bitrateKbps => {
    desired.bitrateKbps = bitrateKbps;
    fallback?.setBitrate?.(bitrateKbps);
  };
  track.setCursorMode = cursorMode => {
    desired.cursorMode = cursorMode;
    fallback?.setCursorMode?.(cursorMode); update({ cursorMode });
  };
  try {
    const session = await api.startSharedTextureCapture(desired);
    if (session) sessionId = session.id;
    else { stop(); return null; }
    if (!(await ready)) { await stopSession(); stop(); return null; }
    initial = false;
    clearTimeout(firstTimer);
    return track;
  } catch { await stopSession(); stop(); return null; }
}

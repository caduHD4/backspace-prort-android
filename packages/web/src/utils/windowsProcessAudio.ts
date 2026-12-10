import workletUrl from '../audio/worklets/processAudio.worklet.js?url&no-inline';
import { getElectronAPI } from '../platform/platform';

/** What the desktop helper sends: interleaved stereo s16le at 48 kHz (`native/process-audio`). */
const SAMPLE_RATE = 48000;
const CHANNELS = 2;
const BYTES_PER_FRAME = 4;

interface AudioTrackGenerator extends MediaStreamTrack {
  readonly writable: WritableStream<AudioData>;
}
declare const MediaStreamTrackGenerator: {
  new (init: { kind: 'audio' }): AudioTrackGenerator;
} | undefined;

/**
 * Whether the share audio can be handed to WebRTC at the helper's own pace.
 * Through a track generator the audio carries one clock, the capture
 * endpoint's: WebRTC encodes the frames as they arrive and the receiver's
 * jitter buffer absorbs the difference to its own clock, which is what it is
 * built for. The fallback goes through an AudioContext, which is driven by
 * this machine's output device: a second crystal that drifts against the
 * capture one, and has to be compensated (processAudio.worklet.js).
 */
export function canUseTrackGenerator(): boolean {
  return typeof MediaStreamTrackGenerator === 'function' && typeof AudioData === 'function';
}

type Bridge = NonNullable<NonNullable<ReturnType<typeof getElectronAPI>>['onProcessAudio']>;

/** No local playback: the track is published to LiveKit only. */
export async function openWindowsProcessAudio(onStop: () => void): Promise<MediaStreamTrack> {
  const api = getElectronAPI();
  if (!api?.onProcessAudio) throw new Error('Process audio bridge unavailable');
  const bridge = api.onProcessAudio.bind(api);
  return canUseTrackGenerator() ? openGeneratorTrack(bridge, onStop) : openWorkletTrack(bridge, onStop);
}

function openGeneratorTrack(bridge: Bridge, onStop: () => void): MediaStreamTrack {
  const generator = new MediaStreamTrackGenerator!({ kind: 'audio' });
  const writer = generator.writable.getWriter();
  const originalStop = generator.stop.bind(generator);
  /** Frames handed over so far: the timestamps follow the capture's own sample count. */
  let written = 0;
  let stopped = false;
  // Assigned once the bridge is subscribed below; a stop before that has nothing to remove.
  const subscription: { remove?: () => void } = {};
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    subscription.remove?.();
    void writer.close().catch(() => undefined);
    originalStop();
    onStop();
  };
  generator.stop = stop;
  generator.addEventListener('ended', stop, { once: true });
  subscription.remove = bridge((bytes) => {
    if (stopped) return;
    const frames = Math.floor(bytes.byteLength / BYTES_PER_FRAME);
    if (!frames) return;
    let data: AudioData;
    try {
      // AudioData copies the samples, so the IPC buffer is left as it came:
      // every open track receives the same Uint8Array.
      data = new AudioData({
        format: 's16',
        sampleRate: SAMPLE_RATE,
        numberOfChannels: CHANNELS,
        numberOfFrames: frames,
        timestamp: Math.round((written * 1_000_000) / SAMPLE_RATE),
        data: new Uint8Array(bytes.buffer as ArrayBuffer, bytes.byteOffset, frames * BYTES_PER_FRAME),
      });
    } catch (error) {
      console.warn('[ScreenShare] Dropped a share-audio chunk the encoder could not take:', error);
      return;
    }
    written += frames;
    writer.write(data).catch((error: unknown) => {
      data.close();
      if (stopped) return;
      console.warn('[ScreenShare] The share-audio track stopped accepting audio:', error);
      stop();
      generator.dispatchEvent(new Event('ended'));
    });
  }, () => { stop(); generator.dispatchEvent(new Event('ended')); });
  return generator;
}

async function openWorkletTrack(bridge: Bridge, onStop: () => void): Promise<MediaStreamTrack> {
  const context = new AudioContext({ sampleRate: SAMPLE_RATE });
  let remove: (() => void) | undefined;
  try {
    await context.audioWorklet.addModule(workletUrl);
    const node = new AudioWorkletNode(context, 'backspace-process-audio', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [CHANNELS] });
    const destination = context.createMediaStreamDestination();
    node.connect(destination);
    const track = destination.stream.getAudioTracks()[0]!;
    const originalStop = track.stop.bind(track);
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true; remove?.(); node.disconnect(); originalStop();
      void context.close(); onStop();
    };
    track.stop = stop;
    track.addEventListener('ended', stop, { once: true });
    // Copied, never transferred: every open track listens to the same IPC
    // event and receives the same Uint8Array. Transferring detached it for
    // the listeners after the first, so a capture staged while an older one
    // was still open (the next tile in the setup screen, a live source switch)
    // got nothing. The copy is ~192 KB/s.
    remove = bridge((bytes) => {
      if (bytes.byteLength) node.port.postMessage(bytes);
    }, () => { stop(); track.dispatchEvent(new Event('ended')); });
    await context.resume();
    return track;
  } catch (error) { remove?.(); await context.close(); throw error; }
}

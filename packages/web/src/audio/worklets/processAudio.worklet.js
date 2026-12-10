// Drift-compensating jitter buffer between two audio clocks.
//
// Producer: native WASAPI capture, 48 kHz s16le stereo PCM, delivered through two
// non-realtime threads (Electron main IPC, then the renderer main thread), so packets
// are ~10 ms apart on average but arrive in bursts.
// Consumer: the AudioContext render clock, which runs on another crystal (20-300 ppm
// away) and pulls 128 frames per quantum.
//
// A plain FIFO walks to empty (underrun pops) or to its cap (constant crackle) within
// minutes. This processor instead:
//   - primes a ring buffer to TARGET_FRAMES before it starts playing ('buffering'),
//   - smooths the measured fill level and steers the read ratio with a slow PI
//     controller (dead zone, +/-500 ppm clamp, time constants of tens of seconds) so
//     the fill settles at the target while the pitch change stays inaudible,
//   - reads at a fractional position with linear interpolation,
//   - on a real underrun fades out over a few milliseconds, drops back to
//     'buffering' and fades in again when re-primed (never a hard step mid-waveform),
//   - on a stalled consumer discards the backlog down to TARGET_FRAMES in one jump,
//     crossfading from the old read position, and counts it.

// Wrapped in a function so the constants are closure slots, not (much slower) global lexical lookups.
(() => {
const floor = Math.floor;
const SOURCE_RATE = 48000;
// Ring capacity in frames (power of two, 2.7 s). A single message is capped at half of
// it, and the backlog is cut back to TARGET_FRAMES after every message that pushes it
// past MAX_FILL_FRAMES, so the oldest unread frame is never overwritten.
const RING_SIZE = 131072;
const RING_MASK = RING_SIZE - 1;
const MAX_MESSAGE_FRAMES = RING_SIZE / 2;
const TARGET_FRAMES = 2880; // 60 ms: 40 ms delivery bursts plus the dead zone and packet sawtooth still leave headroom
const MAX_FILL_FRAMES = 12000; // 250 ms: beyond this the consumer is stalled
const FADE_IN_FRAMES = 240; // 5 ms
const FADE_OUT_FRAMES = 128; // ~2.7 ms
// Underrun is declared this many frames before the quantum would actually run dry, so
// the fade-out always has real samples to ramp down over.
const FADE_RESERVE_FRAMES = 64;
const CROSSFADE_FRAMES = 128; // ~2.7 ms, used when jumping over a backlog
const DEADBAND_FRAMES = 240; // +/-5 ms around the target is left alone
const MAX_CORRECTION = 0.0005; // +/-500 ppm
const KP = 0.05; // correction per second of fill error
const KI = 0.0006; // correction per second of fill error, per second
const FILL_SMOOTHING_SECONDS = 0.5;
const STATS_INTERVAL_SECONDS = 5;
const STATE_BUFFERING = 'buffering';
const STATE_PLAYING = 'playing';

class ProcessAudio extends AudioWorkletProcessor {
  constructor() {
    super();
    this.left = new Float32Array(RING_SIZE);
    this.right = new Float32Array(RING_SIZE);
    // Absolute (monotonic) positions in source frames. readPos is fractional.
    this.write = 0;
    this.readPos = 0;
    this.state = STATE_BUFFERING;
    this.gain = 0;
    this.smoothedFill = 0;
    this.integral = 0;
    this.correction = 0;
    this.xfadeFrom = 0;
    this.xfadeLeft = 0;
    const contextRate = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : SOURCE_RATE;
    this.baseRatio = SOURCE_RATE / contextRate;
    this.contextRate = contextRate;
    this.statsInterval = Math.round(STATS_INTERVAL_SECONDS * contextRate);
    this.statsCountdown = this.statsInterval;
    this.smoothQuantum = 0;
    this.smoothAlpha = 0;
    this.stats = { underruns: 0, overflows: 0, fill: 0, ppm: 0 };
    this.port.onmessage = (event) => this.enqueue(event && event.data);
  }

  enqueue(data) {
    if (!data || !data.byteLength) return;
    const bytes = data.buffer ? data : new Uint8Array(data);
    const available = bytes.byteLength >>> 2;
    if (available === 0) return;
    const frames = available > MAX_MESSAGE_FRAMES ? MAX_MESSAGE_FRAMES : available;
    // An oversized message keeps its newest frames; the overflow check below counts it.
    let offset = (available - frames) * 4;
    const left = this.left, right = this.right;
    let write = this.write;
    for (let index = 0; index < frames; index++, offset += 4) {
      left[write & RING_MASK] = (((bytes[offset + 1] << 8) | bytes[offset]) << 16 >> 16) / 32768;
      right[write & RING_MASK] = (((bytes[offset + 3] << 8) | bytes[offset + 2]) << 16 >> 16) / 32768;
      write++;
    }
    this.write = write;
    if (write - this.readPos > MAX_FILL_FRAMES) this.discardBacklog();
  }

  discardBacklog() {
    this.stats.overflows++;
    if (this.state === STATE_PLAYING) {
      this.xfadeFrom = this.readPos;
      this.xfadeLeft = CROSSFADE_FRAMES;
    }
    this.readPos = this.write - TARGET_FRAMES;
    this.smoothedFill = TARGET_FRAMES;
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || !output[0] || !output[1]) return true;
    const outL = output[0], outR = output[1];
    const quantum = outL.length;
    let fill = this.write - this.readPos;

    if (this.state === STATE_BUFFERING) {
      if (fill < TARGET_FRAMES) {
        outL.fill(0);
        outR.fill(0);
        this.stats.fill = fill;
        this.tick(quantum);
        return true;
      }
      this.state = STATE_PLAYING;
      this.gain = 0;
      this.xfadeLeft = 0;
      this.smoothedFill = fill;
    }

    if (quantum !== this.smoothQuantum) {
      this.smoothQuantum = quantum;
      this.smoothAlpha = 1 - Math.exp(-quantum / (this.contextRate * FILL_SMOOTHING_SECONDS));
    }
    this.smoothedFill += this.smoothAlpha * (fill - this.smoothedFill);
    let error = this.smoothedFill - TARGET_FRAMES;
    if (error > DEADBAND_FRAMES) error -= DEADBAND_FRAMES;
    else if (error < -DEADBAND_FRAMES) error += DEADBAND_FRAMES;
    else error = 0;
    const errorSeconds = error / SOURCE_RATE;
    let integral = this.integral + KI * errorSeconds * (quantum / this.contextRate);
    if (integral > MAX_CORRECTION) integral = MAX_CORRECTION;
    else if (integral < -MAX_CORRECTION) integral = -MAX_CORRECTION;
    this.integral = integral;
    let correction = KP * errorSeconds + integral;
    if (correction > MAX_CORRECTION) correction = MAX_CORRECTION;
    else if (correction < -MAX_CORRECTION) correction = -MAX_CORRECTION;
    this.correction = correction;
    const ratio = this.baseRatio * (1 + correction);

    // How many output samples the buffered data can still produce (the interpolator
    // needs the frame after the one it reads).
    let count = quantum;
    let fadeStart = quantum + 1;
    let fadeLength = 1;
    const underrun = fill < (quantum + FADE_RESERVE_FRAMES) * ratio + 2;
    if (underrun) {
      const producible = fill >= 2 ? floor((fill - 2) / ratio) + 1 : 0;
      count = producible < quantum ? producible : quantum;
      fadeStart = count > FADE_OUT_FRAMES ? count - FADE_OUT_FRAMES : 0;
      fadeLength = count - fadeStart;
      this.xfadeLeft = 0;
    }

    const left = this.left, right = this.right;
    const fadeInStep = 1 / FADE_IN_FRAMES;
    let position = this.readPos;
    let oldPosition = this.xfadeFrom;
    let xfadeLeft = this.xfadeLeft;
    let gain = this.gain;
    let fadeOutGain = 0;
    for (let index = 0; index < count; index++) {
      const base = floor(position);
      const fraction = position - base;
      const a = base & RING_MASK, b = (base + 1) & RING_MASK;
      let l = left[a] + (left[b] - left[a]) * fraction;
      let r = right[a] + (right[b] - right[a]) * fraction;
      if (xfadeLeft > 0) {
        const oldBase = floor(oldPosition);
        const oldFraction = oldPosition - oldBase;
        const oa = oldBase & RING_MASK, ob = (oldBase + 1) & RING_MASK;
        const weight = xfadeLeft / CROSSFADE_FRAMES;
        l += (left[oa] + (left[ob] - left[oa]) * oldFraction - l) * weight;
        r += (right[oa] + (right[ob] - right[oa]) * oldFraction - r) * weight;
        oldPosition += ratio;
        xfadeLeft--;
      }
      if (index === fadeStart) fadeOutGain = gain;
      let applied = gain;
      if (index >= fadeStart) {
        applied = fadeOutGain * (count - index) / fadeLength;
      } else if (gain < 1) {
        gain += fadeInStep;
        if (gain > 1) gain = 1;
        applied = gain;
      }
      outL[index] = l * applied;
      outR[index] = r * applied;
      position += ratio;
    }
    for (let index = count; index < quantum; index++) { outL[index] = 0; outR[index] = 0; }

    if (underrun) {
      this.stats.underruns++;
      this.state = STATE_BUFFERING;
      this.gain = 0;
      // Whatever is left is older than the gap that is about to open; start clean.
      this.readPos = this.write;
      this.xfadeLeft = 0;
      fill = 0;
    } else {
      this.readPos = position;
      this.gain = gain;
      this.xfadeFrom = oldPosition;
      this.xfadeLeft = xfadeLeft;
      fill = this.write - position;
    }
    this.stats.fill = fill;
    this.stats.ppm = correction * 1e6;
    this.tick(quantum);
    return true;
  }

  // At most one small stats message every STATS_INTERVAL_SECONDS; the main thread may ignore it.
  tick(quantum) {
    this.statsCountdown -= quantum;
    if (this.statsCountdown > 0) return;
    this.statsCountdown = this.statsInterval;
    if (typeof this.port.postMessage !== 'function') return;
    const stats = this.stats;
    this.port.postMessage({ type: 'stats', fill: stats.fill, ppm: stats.ppm, underruns: stats.underruns, overflows: stats.overflows });
  }
}
registerProcessor('backspace-process-audio', ProcessAudio);
})();

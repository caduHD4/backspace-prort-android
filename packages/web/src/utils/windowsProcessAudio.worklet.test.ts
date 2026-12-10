import workletSource from '../audio/worklets/processAudio.worklet.js?raw';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const QUANTUM = 128;
const TARGET = 2880;

interface WorkletStats { underruns: number; overflows: number; fill: number; ppm: number }
interface ProcessorInstance {
  port: { onmessage: ((event: { data: Uint8Array }) => void) | null; postMessage?: (message: unknown) => void };
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
  stats: WorkletStats;
  state: string;
  smoothedFill: number;
  write: number;
  readPos: number;
}

function createProcessor(posted?: unknown[]): ProcessorInstance {
  let Processor!: new () => ProcessorInstance;
  runInNewContext(workletSource, {
    AudioWorkletProcessor: class {
      port = posted ? { onmessage: null, postMessage: (message: unknown) => { posted.push(message); } } : { onmessage: null };
    },
    registerProcessor: (name: string, ctor: new () => ProcessorInstance) => {
      expect(name).toBe('backspace-process-audio');
      Processor = ctor;
    },
  });
  return new Processor();
}

// Interleaved s16le stereo from a per-frame generator returning int16 values.
function pcm(frames: number, sample: (index: number) => [number, number]): Uint8Array {
  const bytes = new Uint8Array(frames * 4);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < frames; index++) {
    const [l, r] = sample(index);
    view.setInt16(index * 4, l, true);
    view.setInt16(index * 4 + 2, r, true);
  }
  return bytes;
}

function feed(processor: ProcessorInstance, data: Uint8Array): void {
  processor.port.onmessage!({ data });
}

function run(processor: ProcessorInstance, quanta: number): { left: Float32Array; right: Float32Array } {
  const left = new Float32Array(quanta * QUANTUM), right = new Float32Array(quanta * QUANTUM);
  const outL = new Float32Array(QUANTUM), outR = new Float32Array(QUANTUM);
  for (let q = 0; q < quanta; q++) {
    processor.process([], [[outL, outR]]);
    left.set(outL, q * QUANTUM);
    right.set(outR, q * QUANTUM);
  }
  return { left, right };
}

function maxStep(samples: Float32Array): number {
  let max = 0;
  for (let index = 1; index < samples.length; index++) max = Math.max(max, Math.abs(samples[index] - samples[index - 1]));
  return max;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sine = (index: number): [number, number] => {
  const value = Math.round(Math.sin(index * 2 * Math.PI * 440 / 48000) * 16000);
  return [value, -value];
};

describe('process audio worklet', () => {
  it('decodes signed little-endian stereo PCM exactly once primed at ratio 1', () => {
    const processor = createProcessor();
    const left = (index: number) => ((index * 37) % 20000) - 10000;
    feed(processor, pcm(TARGET, (index) => [left(index), -left(index)]));
    const { left: outL, right: outR } = run(processor, 12);
    expect(processor.state).toBe('playing');
    // The first 240 frames are the fade-in; after that the samples are bit exact.
    for (let index = 256; index < outL.length; index++) {
      expect(outL[index]).toBe(left(index) / 32768);
      expect(outR[index]).toBe(-left(index) / 32768);
    }
    const tiny = createProcessor();
    feed(tiny, pcm(TARGET, (index) => (index < 2 ? [16384, -16384] : [0, 0])));
    expect(tiny.write).toBe(TARGET);
    feed(tiny, pcm(TARGET, () => [0x7fff, -0x8000]));
    const out = run(tiny, 14);
    expect(out.left[out.left.length - 1]).toBeCloseTo(0, 5);
  });

  it('decodes from a view with a byte offset and tolerates empty or detached views', () => {
    const processor = createProcessor();
    const backing = new Uint8Array(8 + TARGET * 4);
    backing.set(pcm(TARGET, () => [16384, -16384]), 8);
    expect(() => feed(processor, new Uint8Array(0))).not.toThrow();
    const detached = new Uint8Array(16);
    structuredClone(detached.buffer, { transfer: [detached.buffer] });
    expect(() => feed(processor, detached)).not.toThrow();
    expect(processor.write).toBe(0);
    feed(processor, backing.subarray(8));
    const { left, right } = run(processor, 6);
    expect(left[600]).toBe(0.5);
    expect(right[600]).toBe(-0.5);
  });

  it('is silent while buffering and fades in without a step when playback starts', () => {
    const processor = createProcessor();
    feed(processor, pcm(1000, () => [16384, 16384]));
    const silent = run(processor, 5);
    expect(processor.state).toBe('buffering');
    expect(silent.left.every((value) => value === 0)).toBe(true);
    expect(silent.right.every((value) => value === 0)).toBe(true);
    feed(processor, pcm(TARGET, () => [16384, 16384]));
    const started = run(processor, 4);
    expect(processor.state).toBe('playing');
    expect(Math.abs(started.left[0])).toBeLessThan(0.005);
    expect(maxStep(started.left)).toBeLessThan(0.005);
    expect(started.left[started.left.length - 1]).toBe(0.5);
    expect(processor.stats.underruns).toBe(0);
  });

  it('fades out without a step on underrun, counts it once and resumes after re-priming', () => {
    const processor = createProcessor();
    feed(processor, pcm(TARGET, sine));
    run(processor, 5);
    // The producer stops: the buffer drains and the processor must fade, not cut.
    const drained = run(processor, 30);
    expect(processor.stats.underruns).toBe(1);
    expect(processor.state).toBe('buffering');
    expect(maxStep(drained.left)).toBeLessThan(0.05);
    expect(drained.left[drained.left.length - 1]).toBe(0);
    // Once the output has faded it stays silent.
    const tail = run(processor, 3);
    expect(tail.left.every((value) => value === 0)).toBe(true);
    expect(processor.stats.underruns).toBe(1);
    feed(processor, pcm(TARGET, sine));
    const resumed = run(processor, 6);
    expect(processor.state).toBe('playing');
    expect(maxStep(resumed.left)).toBeLessThan(0.05);
    expect(Math.max(...resumed.left)).toBeGreaterThan(0.3);
    expect(processor.stats.underruns).toBe(1);
  });

  it('discards a stalled backlog in one jump and counts a single overflow', () => {
    const processor = createProcessor();
    feed(processor, pcm(TARGET, sine));
    run(processor, 4);
    feed(processor, pcm(48000, (index) => sine(index + TARGET)));
    expect(processor.stats.overflows).toBe(1);
    expect(processor.write - processor.readPos).toBeGreaterThan(TARGET - 1);
    expect(processor.write - processor.readPos).toBeLessThan(TARGET + 1);
    const after = run(processor, 6);
    expect(maxStep(after.left)).toBeLessThan(0.1);
    expect(processor.stats.overflows).toBe(1);
    expect(processor.stats.underruns).toBe(0);
    expect(Math.abs(processor.stats.fill - TARGET)).toBeLessThan(QUANTUM * 8);
    // An absurdly large message is trimmed to the ring instead of corrupting it.
    feed(processor, pcm(200000, sine));
    expect(processor.stats.overflows).toBe(2);
    expect(Math.abs(processor.write - processor.readPos - TARGET)).toBeLessThan(1);
  });

  it('posts a small stats message at most every five seconds', () => {
    const posted: unknown[] = [];
    const processor = createProcessor(posted);
    run(processor, Math.ceil(48000 * 11 / QUANTUM));
    expect(posted.length).toBe(2);
    expect(posted[0]).toMatchObject({ type: 'stats', underruns: 0, overflows: 0 });
  });

  describe('clock drift between the capture and the render clock', () => {
    // 60 simulated minutes is ~1.35M quanta per case; the cases are independent and run
    // in a few seconds each because process() is allocation free.
    const MINUTES = 60;

    function simulate(ppm: number, seed: number) {
      const processor = createProcessor();
      const random = mulberry32(seed);
      const chunk = pcm(480, sine);
      const outL = new Float32Array(QUANTUM), outR = new Float32Array(QUANTUM);
      const chunkSeconds = 480 / (48000 * (1 + ppm * 1e-6));
      let chunkIndex = 0;
      let lastDelivery = 0;
      // Mostly on time, with a few-percent chance of a late chunk (up to 40 ms) that
      // releases everything queued behind it at once: a burst.
      const nextDelivery = () => {
        const late = random() < 0.03 ? random() * 0.04 : random() * 0.002;
        lastDelivery = Math.max(lastDelivery, chunkIndex * chunkSeconds + late);
        return lastDelivery;
      };
      let delivery = nextDelivery();
      const quanta = Math.round(MINUTES * 60 * 48000 / QUANTUM);
      let worstDeviation = 0;
      for (let q = 0; q < quanta; q++) {
        const now = (q * QUANTUM) / 48000;
        while (delivery <= now) {
          feed(processor, chunk);
          chunkIndex++;
          delivery = nextDelivery();
        }
        processor.process([], [[outL, outR]]);
        if (q > quanta / 6 && q % 512 === 0) worstDeviation = Math.max(worstDeviation, Math.abs(processor.smoothedFill - TARGET));
      }
      return { processor, worstDeviation };
    }

    for (const ppm of [300, -300, 50, -50]) {
      it(`stays glitch free for ${MINUTES} minutes at ${ppm > 0 ? '+' : ''}${ppm} ppm`, () => {
        const { processor, worstDeviation } = simulate(ppm, 1234 + ppm);
        expect(processor.stats.underruns).toBe(0);
        expect(processor.stats.overflows).toBe(0);
        expect(processor.state).toBe('playing');
        expect(Math.abs(processor.smoothedFill - TARGET)).toBeLessThan(480);
        expect(worstDeviation).toBeLessThan(480);
        expect(Math.abs(processor.stats.ppm - ppm)).toBeLessThan(80);
      }, 120_000);
    }
  });
});

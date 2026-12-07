/*
 * The "elaborate" avatar frames: illustrated, animated SVG scenes (wings,
 * crowns, storms...) drawn around the profile picture, as opposed to the
 * "classic" CSS rings in avatarFrames.css.
 *
 * Coordinate contract: every scene is drawn in viewBox 0 0 200 200 on an SVG
 * twice the avatar's size and centred on it, so the avatar is the circle at
 * (100,100) with radius 50. The overlay paints above the picture, so art stays
 * outside that circle (touching the rim at most): wings and horns start at the
 * rim and grow outwards.
 *
 * Motion is CSS only (avatarFrameArt.css): transform and opacity keyframes on
 * SVG groups, no filters, no script. Glows are radial gradients. Gradient ids
 * are namespaced with useId() so any number of instances can share a page.
 */
import { useId, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import type { AvatarFrame } from '@backspace/shared';
import './avatarFrameArt.css';

export const ART_FRAMES = [
  'angel', 'demon', 'thunder', 'storm', 'phoenix',
  'royal', 'neko', 'frost', 'cosmos', 'butterflies',
  'spirit', 'cyber', 'glitch', 'thorns', 'horns', 'pixel', 'blocks',
  'bluemaid', 'pinkmaid', 'bomb', 'chains', 'matrixrain',
  'bluegirl', 'redgirl',
] as const satisfies readonly AvatarFrame[];

export type ArtFrame = (typeof ART_FRAMES)[number];

export function isArtFrame(frame: AvatarFrame): frame is ArtFrame {
  return (ART_FRAMES as readonly string[]).includes(frame);
}

/** The colour of the plain ring an art frame falls back to on tiny avatars. */
export const ART_FRAME_ACCENTS: Record<ArtFrame, string> = {
  angel: '#fde68a',
  demon: '#dc2626',
  thunder: '#60a5fa',
  storm: '#94a3b8',
  phoenix: '#f97316',
  royal: '#fbbf24',
  neko: '#f9a8d4',
  frost: '#7dd3fc',
  cosmos: '#a78bfa',
  butterflies: '#c084fc',
  spirit: '#5eead4',
  cyber: '#22d3ee',
  thorns: '#e11d48',
  horns: '#ef4444',
  pixel: '#f472b6',
  glitch: '#ff2d6f',
  blocks: '#6abe30',
  bluemaid: '#60a5fa',
  pinkmaid: '#f9a8d4',
  bomb: '#fb923c',
  chains: '#b91c1c',
  matrixrain: '#00ff41',
  bluegirl: '#2dd4bf',
  redgirl: '#ef4444',
};

// ── Helpers ────────────────────────────────────────────────────────────────

interface Ids {
  /** A gradient/clip id unique to this instance. */
  id: (name: string) => string;
  /** `url(#…)` for `id(name)`. */
  url: (name: string) => string;
}

/** Placement and motion parameters, read by avatarFrameArt.css. */
interface Motion {
  x?: number;
  y?: number;
  r?: number;
  s?: number;
  d?: number;
  dl?: number;
  ang?: number;
  tx?: number;
  ty?: number;
  sc?: number;
  /** Rotation used instead of a `k-turn`/`k-counter` animation under reduced motion. */
  still?: number;
}

function m(o: Motion): CSSProperties {
  const v: Record<string, string> = {};
  if (o.x !== undefined) v['--x'] = `${o.x}px`;
  if (o.y !== undefined) v['--y'] = `${o.y}px`;
  if (o.r !== undefined) v['--r'] = `${o.r}deg`;
  if (o.s !== undefined) v['--s'] = String(o.s);
  if (o.d !== undefined) v['--d'] = `${o.d}s`;
  if (o.dl !== undefined) v['--dl'] = `${o.dl}s`;
  if (o.ang !== undefined) v['--ang'] = `${o.ang}deg`;
  if (o.tx !== undefined) v['--tx'] = `${o.tx}px`;
  if (o.ty !== undefined) v['--ty'] = `${o.ty}px`;
  if (o.sc !== undefined) v['--sc'] = String(o.sc);
  if (o.still !== undefined) v['--still'] = `${o.still}deg`;
  return v as CSSProperties;
}

type Pt = readonly [number, number];

const f = (v: number): number => Math.round(v * 100) / 100;
const rad = (deg: number): number => (deg * Math.PI) / 180;
const MIRROR = 'matrix(-1 0 0 1 200 0)';

/** The point at radius `r` and angle `deg` (0 = right, 90 = down) around the avatar's centre. */
function polar(r: number, deg: number): Pt {
  return [100 + r * Math.cos(rad(deg)), 100 + r * Math.sin(rad(deg))];
}

function rotatePt([x, y]: Pt, deg: number): Pt {
  const c = Math.cos(rad(deg));
  const s = Math.sin(rad(deg));
  return [x * c - y * s, x * s + y * c];
}

function polyline(pts: readonly Pt[]): string {
  return pts.map(([x, y], i) => `${i ? 'L' : 'M'}${f(x)} ${f(y)}`).join('');
}

/** `arr[i]`, for indices the drawing code computed itself (a miss is a bug in the art). */
function at<T>(arr: readonly T[], i: number): T {
  const v = arr[i < 0 ? arr.length + i : i];
  if (v === undefined) throw new RangeError(`avatarFrameArt: index ${i} outside ${arr.length}`);
  return v;
}

/** A smooth curve through `pts` (quadratic segments between midpoints). */
function smoothPath(pts: readonly Pt[]): string {
  const [x0, y0] = at(pts, 0);
  let d = `M${f(x0)} ${f(y0)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [x, y] = at(pts, i);
    const [nx, ny] = at(pts, i + 1);
    d += `Q${f(x)} ${f(y)} ${f((x + nx) / 2)} ${f((y + ny) / 2)}`;
  }
  const [lx, ly] = at(pts, -1);
  return `${d}L${f(lx)} ${f(ly)}`;
}

/** A feather pointing up (-y) from its quill at (0, -off), `L` long and `W` wide. */
function feather(L: number, W: number, off = 0): string {
  const h = W / 2;
  const b = -off;
  const y = (k: number): number => f(b - L * k);
  return `M0 ${b}C${f(h * 1.05)} ${y(0.22)} ${f(h * 1.1)} ${y(0.8)} ${f(h * 0.2)} ${y(1)}`
    + `C${f(-h * 0.7)} ${y(0.9)} ${f(-h * 1.05)} ${y(0.55)} ${f(-h * 0.95)} ${y(0.25)}`
    + `C${f(-h * 0.85)} ${y(0.08)} ${f(-h * 0.35)} ${b} 0 ${b}Z`;
}

/** A flame tongue pointing up (-y) from its base at (0, -off), with a curled tip. */
function flame(L: number, W: number, off = 0): string {
  const h = W / 2;
  const b = -off;
  const y = (k: number): number => f(b - L * k);
  return `M${f(-h * 0.7)} ${b}C${f(-h * 1.25)} ${y(0.3)} ${f(-h * 0.2)} ${y(0.55)} ${f(-h * 0.55)} ${y(0.78)}`
    + `C${f(-h * 0.7)} ${y(0.9)} ${f(-h * 0.1)} ${y(0.97)} ${f(h * 0.25)} ${y(1)}`
    + `C${f(h * 0.05)} ${y(0.88)} ${f(h * 0.75)} ${y(0.72)} ${f(h * 0.75)} ${y(0.5)}`
    + `C${f(h * 0.8)} ${y(0.3)} ${f(h * 1.1)} ${y(0.12)} ${f(h * 0.7)} ${b}`
    + `Q0 ${f(b + h * 0.35)} ${f(-h * 0.7)} ${b}Z`;
}

/** A four-pointed sparkle centred on the origin. */
function sparkle(s: number): string {
  const c = f(s * 0.16);
  return `M0 ${-s}Q${c} ${-c} ${s} 0Q${c} ${c} 0 ${s}Q${-c} ${c} ${-s} 0Q${-c} ${-c} 0 ${-s}Z`;
}

/** A heart centred on the origin, about 12 units wide. */
const HEART = 'M0 4C-6.5 -0.5 -6.5 -6.5 -2.8 -6.5C-1.4 -6.5 -0.4 -5.6 0 -4.5C0.4 -5.6 1.4 -6.5 2.8 -6.5C6.5 -6.5 6.5 -0.5 0 4Z';

/** A six-armed snowflake centred on the origin. */
function snowflake(R: number): string {
  let d = '';
  for (let k = 0; k < 6; k++) {
    const a = k * 60;
    const [ex, ey] = rotatePt([0, -R], a);
    d += `M0 0L${f(ex)} ${f(ey)}`;
    const [bx, by] = rotatePt([0, -R * 0.55], a);
    const [l1x, l1y] = rotatePt([-R * 0.28, -R * 0.82], a);
    const [l2x, l2y] = rotatePt([R * 0.28, -R * 0.82], a);
    d += `M${f(l1x)} ${f(l1y)}L${f(bx)} ${f(by)}L${f(l2x)} ${f(l2y)}`;
  }
  return d;
}

/** Pixel art: one rect run per row segment of `ch`, `cell` units square, centred on the origin. */
function pixels(rows: readonly string[], cell: number, ch = 'X'): string {
  const ox = -(at(rows, 0).length * cell) / 2;
  const oy = -(rows.length * cell) / 2;
  let d = '';
  rows.forEach((row, j) => {
    let i = 0;
    while (i < row.length) {
      if (row[i] !== ch) { i++; continue; }
      let k = i;
      while (k < row.length && row[k] === ch) k++;
      d += `M${f(ox + i * cell)} ${f(oy + j * cell)}h${f((k - i) * cell)}v${cell}h${f(-(k - i) * cell)}Z`;
      i = k;
    }
  });
  return d;
}

/**
 * A soft glow hugging the outside of the avatar's rim: a radial gradient that
 * is transparent over the picture and peaks just past the edge.
 */
function RimGlow({ ids, name, color, peak = 0.55, reach = 78, className = 'k-pulse', motion = { d: 2.4 }, opacity }: {
  ids: Ids;
  name: string;
  color: string;
  peak?: number;
  reach?: number;
  className?: string;
  motion?: Motion;
  opacity?: number;
}) {
  return (
    <>
      <defs>
        <radialGradient id={ids.id(name)} gradientUnits="userSpaceOnUse" cx="100" cy="100" r={reach}>
          <stop offset={f(48 / reach)} stopColor={color} stopOpacity="0" />
          <stop offset={f(52 / reach)} stopColor={color} stopOpacity={peak} />
          <stop offset={f((52 + (reach - 52) * 0.4) / reach)} stopColor={color} stopOpacity={f(peak * 0.3)} />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="100" cy="100" r={reach} fill={ids.url(name)} className={className} style={m(motion)} opacity={opacity} />
    </>
  );
}

function Sparkle({ x, y, size, color, d, dl }: { x: number; y: number; size: number; color: string; d: number; dl: number }) {
  return <path className="p k-twinkle" d={sparkle(size)} fill={color} style={m({ x, y, d, dl })} />;
}

// ── 1. Angel ───────────────────────────────────────────────────────────────

const ANGEL_PRIMARIES: ReadonlyArray<readonly [number, number]> = [
  [-4, 44], [-16, 56], [-28, 64], [-40, 66], [-52, 58], [-64, 52], [-76, 46], [-88, 42], [-100, 38], [-112, 33], [-124, 28], [-136, 23],
];
const ANGEL_SECONDARIES: ReadonlyArray<readonly [number, number]> = [
  [-10, 34], [-24, 42], [-38, 46], [-52, 42], [-66, 38], [-80, 33], [-94, 29], [-108, 25], [-122, 21],
];
const ANGEL_COVERTS: ReadonlyArray<readonly [number, number]> = [[-14, 20], [-36, 22], [-58, 21], [-80, 19], [-102, 17], [-124, 15]];
const ANGEL_SHAFTS = ANGEL_PRIMARIES.map(([a, L]) => {
  const [sx, sy] = rotatePt([0, -6], a);
  const [ex, ey] = rotatePt([0.6, -(4 + L * 0.86)], a);
  return `M${f(sx)} ${f(sy)}L${f(ex)} ${f(ey)}`;
}).join('');

function AngelWing({ url }: Ids) {
  return (
    <g className="p k-flap" style={m({ x: 52, y: 93, ang: -8, d: 3.6 })}>
      {ANGEL_PRIMARIES.map(([a, L]) => (
        <path key={a} d={feather(L, 12, 4)} transform={`rotate(${a})`} fill={url('fp')} stroke="#d8b65e" strokeWidth={0.7} strokeOpacity={0.75} />
      ))}
      <path d={ANGEL_SHAFTS} fill="none" stroke="#c9ac5c" strokeOpacity={0.45} strokeWidth={0.6} strokeLinecap="round" />
      {ANGEL_SECONDARIES.map(([a, L]) => (
        <path key={a} d={feather(L, 12, 4)} transform={`rotate(${a})`} fill={url('fs')} stroke="#dfe4f3" strokeWidth={0.6} />
      ))}
      {ANGEL_COVERTS.map(([a, L]) => (
        <path key={a} d={feather(L, 10, 3)} transform={`rotate(${a})`} fill={url('fs')} stroke="#d5dbef" strokeWidth={0.6} />
      ))}
    </g>
  );
}

function Angel(ids: Ids) {
  const { id, url } = ids;
  return (
    <>
      <defs>
        <linearGradient id={id('fp')} x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#b6c0e4" />
          <stop offset="0.5" stopColor="#e6eafa" />
          <stop offset="1" stopColor="#ffffff" />
        </linearGradient>
        <linearGradient id={id('fs')} x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#dde3f6" />
          <stop offset="1" stopColor="#ffffff" />
        </linearGradient>
        <linearGradient id={id('hr')} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#e2ad3a" />
          <stop offset="0.5" stopColor="#fff4c8" />
          <stop offset="1" stopColor="#e2ad3a" />
        </linearGradient>
        <radialGradient id={id('hg')}>
          <stop offset="0" stopColor="#ffe8a3" stopOpacity="0.7" />
          <stop offset="0.55" stopColor="#ffe8a3" stopOpacity="0.25" />
          <stop offset="1" stopColor="#ffe8a3" stopOpacity="0" />
        </radialGradient>
      </defs>
      <RimGlow ids={ids} name="glow" color="#fff1c1" peak={0.5} motion={{ d: 3.6 }} />
      <AngelWing {...ids} />
      <g transform={MIRROR}><AngelWing {...ids} /></g>
      <g className="p k-bob" style={m({ x: 100, y: 31, ty: -4, d: 2.4 })}>
        <ellipse rx="36" ry="13" fill={url('hg')} />
        <ellipse rx="23" ry="6.2" fill="none" stroke={url('hr')} strokeWidth={3.4} />
        <path d="M-21 -2.4A23 6.2 0 0 1 21 -2.4" fill="none" stroke="#fffdf2" strokeWidth={0.9} strokeOpacity={0.9} />
      </g>
      <g className="p k-fall" style={m({ x: 26, y: 120, tx: -6, ty: 44, ang: 80, d: 6.5, dl: -1.2 })}>
        <path d={feather(11, 6)} transform="rotate(-35)" fill="#ffffff" stroke="#d8b65e" strokeWidth={0.5} />
      </g>
      <g className="p k-fall" style={m({ x: 172, y: 112, tx: 8, ty: 48, ang: -70, d: 7.5, dl: -4.6 })}>
        <path d={feather(10, 5.5)} transform="rotate(30)" fill="#ffffff" stroke="#d8b65e" strokeWidth={0.5} />
      </g>
      <Sparkle x={22} y={34} size={5} color="#fff6cf" d={2.6} dl={-0.4} />
      <Sparkle x={178} y={30} size={4} color="#ffffff" d={3.1} dl={-1.9} />
      <Sparkle x={182} y={150} size={4.5} color="#fff6cf" d={2.8} dl={-1.1} />
      <Sparkle x={18} y={158} size={3.5} color="#ffffff" d={3.4} dl={-2.6} />
      <Sparkle x={138} y={24} size={3} color="#fff6cf" d={2.2} dl={-0.8} />
    </>
  );
}

// ── 2. Demon ───────────────────────────────────────────────────────────────

const BAT_MEMBRANE = 'M0 -2C-6 -16 -14 -26 -24 -30L-46 -40Q-35 -25 -47 -6Q-33 2 -40 18Q-25 14 -20 30Q-9 16 0 12Z';
const BAT_BONES = 'M0 4Q-13 -12 -24 -30M-24 -30Q-36 -36 -46 -40M-24 -30Q-36 -18 -47 -6M-24 -30Q-32 -6 -40 18M-24 -30Q-21 0 -20 30';
const BAT_VEINS = 'M-31 -27Q-36 -22 -41 -23M-33 -14Q-38 -10 -42 -6M-30 2Q-34 6 -37 12M-22 4Q-24 12 -26 20M-12 -4Q-10 6 -9 14';

function BatWing({ url }: Ids) {
  return (
    <g className="p k-flap" style={m({ x: 52, y: 88, ang: -14, d: 2.8 })}>
      <path d={BAT_MEMBRANE} fill={url('mem')} stroke="#12020a" strokeWidth={1} strokeLinejoin="round" />
      <path d={BAT_VEINS} fill="none" stroke="#f87171" strokeOpacity={0.35} strokeWidth={0.6} strokeLinecap="round" />
      <path d={BAT_BONES} fill="none" stroke="#2a0508" strokeWidth={1.7} strokeLinecap="round" />
      <path d="M-24 -30L-28 -38L-21 -31ZM-46 -40L-51 -44L-45 -37Z" fill="#1a0306" />
    </g>
  );
}

const DEMON_EMBERS: ReadonlyArray<readonly [number, number, number, number, number]> = [
  // x, y, drift, duration, delay
  [38, 150, -6, 3.2, -0.3], [58, 168, 4, 3.8, -2.1], [82, 178, -3, 3.4, -1.2], [118, 178, 5, 4.1, -3.0],
  [142, 166, -4, 3.6, -0.9], [162, 148, 6, 3.0, -1.7], [100, 186, 2, 4.4, -2.6],
];

function Demon(ids: Ids) {
  const { id, url } = ids;
  return (
    <>
      <defs>
        <radialGradient id={id('mem')} cx="0.95" cy="0.45" r="1">
          <stop offset="0" stopColor="#b91c1c" />
          <stop offset="0.45" stopColor="#7f1d1d" />
          <stop offset="0.85" stopColor="#3b0709" />
          <stop offset="1" stopColor="#1a0306" />
        </radialGradient>
        <radialGradient id={id('em')}>
          <stop offset="0" stopColor="#fff7d6" />
          <stop offset="0.35" stopColor="#ffb347" />
          <stop offset="0.7" stopColor="#ff4d1a" stopOpacity="0.8" />
          <stop offset="1" stopColor="#ff4d1a" stopOpacity="0" />
        </radialGradient>
      </defs>
      <RimGlow ids={ids} name="glow" color="#dc2626" peak={0.6} motion={{ d: 2.8 }} />
      <BatWing {...ids} />
      <g transform={MIRROR}><BatWing {...ids} /></g>
      {DEMON_EMBERS.map(([x, y, tx, d, dl]) => (
        <circle key={`${x}-${y}`} className="p k-rise" r={3} fill={url('em')} style={m({ x, y, tx, ty: -42, sc: 0.3, d, dl })} />
      ))}
    </>
  );
}

// ── 3. Thunder ─────────────────────────────────────────────────────────────

/** A jagged line from `start` heading `deg` for `len`, kinked sideways by `jitter`. */
function zig(start: Pt, deg: number, len: number, jitter: readonly number[]): Pt[] {
  const n = jitter.length - 1;
  const [dx, dy] = [Math.cos(rad(deg)), Math.sin(rad(deg))];
  return jitter.map((j, i) => [start[0] + dx * len * (i / n) - dy * j, start[1] + dy * len * (i / n) + dx * j] as const);
}

/** A jagged arc around the avatar from `d0` to `d1` degrees at radius `r`. */
function arcZig(d0: number, d1: number, r: number, jitter: readonly number[]): Pt[] {
  const n = jitter.length - 1;
  return jitter.map((j, i) => polar(r + j, d0 + (d1 - d0) * (i / n)));
}

/** One lightning strike: a forked bolt from outside down onto the rim, with a burst where it lands. */
interface Strike { main: string; forks: string; impact: Pt; d: number; dl: number; still: boolean }

function strike(deg: number, trunkJitter: readonly number[], forkA: readonly number[], forkB: readonly number[], d: number, dl: number, still: boolean): Strike {
  const inward = deg + 180;
  const trunk = zig(polar(97, deg), inward, 44, trunkJitter);
  const a = zig(at(trunk, 2), inward + 40, 20, forkA);
  const b = zig(at(trunk, 4), inward - 44, 13, forkB);
  const c = zig(at(a, 2), inward + 80, 8, [0, 1.5, 0]);
  const e = zig(at(trunk, 1), inward - 70, 9, [0, -1.5, 0]);
  return { main: polyline(trunk), forks: polyline(a) + polyline(b) + polyline(c) + polyline(e), impact: at(trunk, -1), d, dl, still };
}

/**
 * Three big strikes on one shared 1.8 s cycle, a third of a cycle apart; each
 * stays lit for half the cycle (`k-bolt`), so one is almost always visible.
 */
const THUNDER_STRIKES: readonly Strike[] = [
  strike(-128, [0, 4, 9, 3, -5, -2, 2, 0], [0, 2.5, -2, 2, 0], [0, -2, 1.5, 0], 1.8, 0, true),
  strike(-40, [0, -5, -9, -2, 5, 1, -3, 0], [0, -2, 2.5, -1.5, 0], [0, 2, -1.5, 0], 1.8, -0.6, true),
  strike(150, [0, 6, 1, -6, -8, -1, 3, 0], [0, 2, -2.5, 2, 0], [0, -2, 2, 0], 1.8, -1.2, false),
];

/** Electricity crawling along the rim: two jitter shapes of each arc, shown alternately, never off. */
const THUNDER_ARCS = ([
  [-168, -134, [0, 1.6, 3.2, 0.4, -2.2, -0.6, 2.4, 0], [0, -2.4, -0.8, 2.6, 1, -1.8, 1.2, 0]],
  [-100, -66, [0, -2, 1.2, 3, 0.2, -2.6, -0.4, 0], [0, 2.2, 0.6, -1.6, -3, 0.8, 2, 0]],
  [-28, 6, [0, 2.4, -0.6, -2.8, -0.4, 2.2, 0.6, 0], [0, -1.4, 1.8, 3, 0.4, -2.4, -1, 0]],
  [70, 104, [0, -1.8, 2.6, 0.2, -2.8, 1.4, -0.6, 0], [0, 2, -1.2, -2.6, 1.8, 2.4, -1, 0]],
  [126, 160, [0, 2.2, -1.4, 2.8, -0.8, -2.4, 1.2, 0], [0, -2.6, 1, 2.2, -2, 0.6, 2.2, 0]],
] as const).map(([a0, a1, ja, jb], i) => ({
  key: a0,
  a: polyline(arcZig(a0, a1, 56, ja)),
  b: polyline(arcZig(a0 + 4, a1 - 2, 56.5, jb)),
  d: 0.22 + (i % 3) * 0.06,
}));

function Thunder(ids: Ids) {
  const { id, url } = ids;
  return (
    <>
      <defs>
        <radialGradient id={id('imp')}>
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="0.25" stopColor="#e0e7ff" stopOpacity="0.95" />
          <stop offset="0.6" stopColor="#6366f1" stopOpacity="0.45" />
          <stop offset="1" stopColor="#4f46e5" stopOpacity="0" />
        </radialGradient>
      </defs>
      <RimGlow ids={ids} name="storm" color="#4f46e5" peak={0.5} reach={84} motion={{ d: 2.2 }} />
      <RimGlow ids={ids} name="glow" color="#38bdf8" peak={0.55} reach={68} motion={{ d: 0.9, dl: -0.3 }} />
      <circle cx="100" cy="100" r="52.5" fill="none" stroke="#a5b4fc" strokeOpacity={0.7} strokeWidth={1.4} />
      {THUNDER_ARCS.map((arc) => (
        <g key={arc.key}>
          <g className="k-crackle" style={m({ d: arc.d })}>
            <path d={arc.a} fill="none" stroke="#6366f1" strokeOpacity={0.6} strokeWidth={4.5} strokeLinejoin="round" strokeLinecap="round" />
            <path d={arc.a} fill="none" stroke="#ffffff" strokeWidth={1.2} strokeLinecap="round" />
          </g>
          <g className="k-crackle" style={m({ d: arc.d, dl: -arc.d / 2 })} opacity={0}>
            <path d={arc.b} fill="none" stroke="#38bdf8" strokeOpacity={0.6} strokeWidth={4.5} strokeLinejoin="round" strokeLinecap="round" />
            <path d={arc.b} fill="none" stroke="#ffffff" strokeWidth={1.2} strokeLinecap="round" />
          </g>
        </g>
      ))}
      {THUNDER_STRIKES.map((s) => (
        <g key={s.main} className="k-bolt" style={m({ d: s.d, dl: s.dl })} opacity={s.still ? 1 : 0}>
          <circle cx={f(s.impact[0])} cy={f(s.impact[1])} r={15} fill={url('imp')} />
          <path d={s.main} fill="none" stroke="#7c3aed" strokeOpacity={0.35} strokeWidth={12} strokeLinejoin="round" strokeLinecap="round" />
          <path d={s.forks} fill="none" stroke="#6366f1" strokeOpacity={0.45} strokeWidth={5} strokeLinejoin="round" strokeLinecap="round" />
          <path d={s.main} fill="none" stroke="#3b82f6" strokeOpacity={0.85} strokeWidth={6.5} strokeLinejoin="round" strokeLinecap="round" />
          <path d={s.main} fill="none" stroke="#bfdbfe" strokeWidth={3.6} strokeLinejoin="round" strokeLinecap="round" />
          <path d={s.forks} fill="none" stroke="#ffffff" strokeWidth={1.3} strokeLinejoin="round" strokeLinecap="round" />
          <path d={s.main} fill="none" stroke="#ffffff" strokeWidth={1.9} strokeLinejoin="round" strokeLinecap="round" />
        </g>
      ))}
      <RimGlow ids={ids} name="flash" color="#e0e7ff" peak={0.8} reach={92} className="k-strike" motion={{ d: 1.8, dl: 0 }} opacity={0} />
    </>
  );
}

// ── 4. Storm ───────────────────────────────────────────────────────────────

const STORM_PUFFS: ReadonlyArray<readonly [number, number, number]> = [
  [48, 58, 10], [66, 44, 12], [84, 32, 17], [106, 26, 20], [128, 34, 16], [144, 46, 11], [154, 60, 10],
];
const STORM_DROPS: ReadonlyArray<readonly [number, number, number, number]> = [
  // x, y, duration, delay
  [34, 70, 0.95, -0.1], [42, 80, 1.1, -0.6], [28, 88, 1.0, -0.35], [46, 66, 1.2, -0.85], [22, 76, 1.05, -0.5],
  [164, 72, 1.0, -0.25], [172, 82, 1.15, -0.7], [160, 90, 0.9, -0.45], [178, 70, 1.1, -0.95], [168, 64, 1.25, -0.15],
];

function Storm(ids: Ids) {
  const { id, url } = ids;
  return (
    <>
      <defs>
        <linearGradient id={id('cl')} gradientUnits="userSpaceOnUse" x1="0" y1="6" x2="0" y2="70">
          <stop offset="0" stopColor="#94a3b8" />
          <stop offset="0.45" stopColor="#475569" />
          <stop offset="1" stopColor="#1e293b" />
        </linearGradient>
        <radialGradient id={id('fl')}>
          <stop offset="0" stopColor="#f0f9ff" stopOpacity="0.95" />
          <stop offset="0.5" stopColor="#bae6fd" stopOpacity="0.5" />
          <stop offset="1" stopColor="#bae6fd" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={id('rn')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#bae6fd" stopOpacity="0" />
          <stop offset="1" stopColor="#bae6fd" />
        </linearGradient>
      </defs>
      <RimGlow ids={ids} name="glow" color="#64748b" peak={0.45} motion={{ d: 3 }} />
      {STORM_DROPS.map(([x, y, d, dl]) => (
        <path key={`${x}-${y}`} className="p k-rain" d="M0 0L-2.4 12" stroke={url('rn')} strokeWidth={1.6} strokeLinecap="round" style={m({ x, y, tx: -7, ty: 42, ang: 0, d, dl })} />
      ))}
      <g className="k-flash" style={m({ d: 3.4, dl: -0.2 })}>
        <path d="M154 48L148 64L156 64L152 82L167 59L159 59L165 48Z" fill="#fef9c3" stroke="#fde047" strokeWidth={0.8} strokeLinejoin="round" />
      </g>
      <g>
        {STORM_PUFFS.map(([x, y, r]) => <circle key={`${x}-${y}`} cx={x} cy={y} r={r} fill={url('cl')} />)}
        <path d="M74 36Q80 22 96 22M100 16Q112 8 124 18" fill="none" stroke="#cbd5e1" strokeOpacity={0.55} strokeWidth={1.4} strokeLinecap="round" />
      </g>
      <ellipse className="k-flash" cx="104" cy="36" rx="40" ry="20" fill={url('fl')} style={m({ d: 3.4, dl: -0.2 })} opacity={0} />
      <ellipse className="k-flash" cx="70" cy="46" rx="20" ry="12" fill={url('fl')} style={m({ d: 4.7, dl: -2.9 })} opacity={0} />
    </>
  );
}

// ── 5. Phoenix ─────────────────────────────────────────────────────────────

const PHOENIX_BACK: ReadonlyArray<readonly [number, number]> = [[-10, 50], [-34, 64], [-58, 54], [-82, 44], [-106, 34]];
const PHOENIX_OUTER: ReadonlyArray<readonly [number, number]> = [
  [-4, 44], [-16, 56], [-28, 62], [-40, 62], [-52, 56], [-64, 50], [-76, 44], [-88, 38], [-100, 32], [-112, 26],
];
const PHOENIX_INNER: ReadonlyArray<readonly [number, number]> = [[-10, 30], [-26, 38], [-42, 40], [-58, 36], [-74, 31], [-90, 26], [-106, 20]];

function PhoenixWing({ url, phase }: Ids & { phase: number }) {
  return (
    <g className="p k-flap" style={m({ x: 52, y: 94, ang: -9, d: 2.4 })}>
      <ellipse cx="-10" cy="-6" rx="20" ry="26" fill={url('root')} className="k-pulse" style={m({ d: 0.8, dl: -phase })} />
      {PHOENIX_BACK.map(([a, L], i) => (
        <path key={a} className="p k-flicker" d={flame(L, 20, 3)} fill={url('pb')} opacity={0.75} style={m({ r: a, d: 1.3 + (i % 2) * 0.3, dl: -(i * 0.41 + phase) })} />
      ))}
      {PHOENIX_OUTER.map(([a, L], i) => (
        <path key={a} className="p k-flicker" d={flame(L, 14, 4)} fill={url('po')} style={m({ r: a, d: 0.9 + (i % 3) * 0.17, dl: -(i * 0.23 + phase) })} />
      ))}
      {PHOENIX_INNER.map(([a, L], i) => (
        <path key={a} className="p k-flicker" d={flame(L, 11, 4)} fill={url('pi')} style={m({ r: a, d: 0.75 + (i % 2) * 0.2, dl: -(i * 0.31 + phase) })} />
      ))}
    </g>
  );
}

const PHOENIX_EMBERS: ReadonlyArray<readonly [number, number, number, number, number]> = [
  [30, 140, -4, 2.6, -0.4], [52, 160, 5, 3.1, -1.8], [150, 162, -5, 2.8, -1.1], [172, 136, 4, 3.3, -2.4],
  [18, 70, 3, 2.9, -0.9], [182, 66, -3, 3.4, -2.0], [80, 178, -2, 2.5, -1.4], [122, 180, 3, 3.0, -0.2],
];

function Phoenix(ids: Ids) {
  const { id, url } = ids;
  return (
    <>
      <defs>
        <linearGradient id={id('pb')} x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#f97316" />
          <stop offset="0.5" stopColor="#dc2626" />
          <stop offset="1" stopColor="#7f1d1d" stopOpacity="0.3" />
        </linearGradient>
        <linearGradient id={id('po')} x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#fde047" />
          <stop offset="0.4" stopColor="#fb923c" />
          <stop offset="0.78" stopColor="#ef4444" />
          <stop offset="1" stopColor="#b91c1c" stopOpacity="0.85" />
        </linearGradient>
        <linearGradient id={id('pi')} x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#fffbe6" />
          <stop offset="0.45" stopColor="#fde047" />
          <stop offset="1" stopColor="#f97316" />
        </linearGradient>
        <radialGradient id={id('root')}>
          <stop offset="0" stopColor="#fff7d6" stopOpacity="0.85" />
          <stop offset="0.45" stopColor="#fbbf24" stopOpacity="0.45" />
          <stop offset="1" stopColor="#f97316" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={id('em')}>
          <stop offset="0" stopColor="#fffbe6" />
          <stop offset="0.4" stopColor="#fde047" />
          <stop offset="0.75" stopColor="#f97316" stopOpacity="0.7" />
          <stop offset="1" stopColor="#f97316" stopOpacity="0" />
        </radialGradient>
      </defs>
      <RimGlow ids={ids} name="glow" color="#fb923c" peak={0.65} reach={84} motion={{ d: 1.6 }} />
      <PhoenixWing {...ids} phase={0} />
      <g transform={MIRROR}><PhoenixWing {...ids} phase={0.4} /></g>
      {([[-34, 24, 0.9, 'po'], [-14, 36, 0.8, 'po'], [0, 42, 0.95, 'po'], [14, 36, 0.85, 'po'], [34, 24, 0.9, 'po'], [-8, 24, 0.7, 'pi'], [8, 24, 0.75, 'pi']] as const).map(([a, L, d, g], i) => (
        <path key={`t${a}-${g}`} className="p k-flicker" d={flame(L, g === 'pi' ? 9 : 12, 2)} fill={url(g)} style={m({ x: 100, y: 148, r: 180 + a, d, dl: -i * 0.27 })} />
      ))}
      {([[-24, 15, 0.7], [0, 22, 0.8], [24, 15, 0.75]] as const).map(([a, L, d], i) => (
        <path key={`c${a}`} className="p k-flicker" d={flame(L, 8, 1)} fill={url('pi')} style={m({ x: 100, y: 51, r: a, d, dl: -i * 0.25 })} />
      ))}
      {PHOENIX_EMBERS.map(([x, y, tx, d, dl]) => (
        <circle key={`${x}-${y}`} className="p k-rise" r={3.4} fill={url('em')} style={m({ x, y, tx, ty: -40, sc: 0.3, d, dl })} />
      ))}
    </>
  );
}

// ── 6. Royal ───────────────────────────────────────────────────────────────

const CROWN = 'M68 54Q100 42 132 54L132 45L130 26L122.5 37L115 20L107.5 33L100 12L92.5 33L85 20L77.5 37L70 26L68 45Z';
const CROWN_BAND = 'M68 54Q100 42 132 54L132 46Q100 34 68 46Z';

function Royal(ids: Ids) {
  const { id, url } = ids;
  return (
    <>
      <defs>
        <linearGradient id={id('gd')} gradientUnits="userSpaceOnUse" x1="0" y1="10" x2="0" y2="56">
          <stop offset="0" stopColor="#fff7c2" />
          <stop offset="0.35" stopColor="#fcd34d" />
          <stop offset="0.72" stopColor="#f59e0b" />
          <stop offset="1" stopColor="#b45309" />
        </linearGradient>
        <linearGradient id={id('bd')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fde68a" />
          <stop offset="1" stopColor="#a16207" />
        </linearGradient>
        <linearGradient id={id('rg')} gradientUnits="userSpaceOnUse" x1="50" y1="50" x2="150" y2="150">
          <stop offset="0" stopColor="#fff3b0" />
          <stop offset="0.35" stopColor="#f59e0b" />
          <stop offset="0.6" stopColor="#fde68a" />
          <stop offset="1" stopColor="#b45309" />
        </linearGradient>
        <radialGradient id={id('ruby')} cx="0.35" cy="0.35">
          <stop offset="0" stopColor="#fecaca" />
          <stop offset="0.45" stopColor="#dc2626" />
          <stop offset="1" stopColor="#7f1d1d" />
        </radialGradient>
        <radialGradient id={id('saph')} cx="0.35" cy="0.35">
          <stop offset="0" stopColor="#dbeafe" />
          <stop offset="0.5" stopColor="#2563eb" />
          <stop offset="1" stopColor="#1e3a8a" />
        </radialGradient>
        <radialGradient id={id('pearl')} cx="0.35" cy="0.35">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="1" stopColor="#d6d3d1" />
        </radialGradient>
        <linearGradient id={id('dia')} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#f0f9ff" />
          <stop offset="0.5" stopColor="#7dd3fc" />
          <stop offset="1" stopColor="#e0f2fe" />
        </linearGradient>
        <clipPath id={id('cc')}><path d={CROWN} /></clipPath>
      </defs>
      <RimGlow ids={ids} name="glow" color="#fbbf24" peak={0.4} motion={{ d: 3.2 }} />
      <circle cx="100" cy="100" r="52.5" fill="none" stroke={url('rg')} strokeWidth={2.2} />
      <circle cx="100" cy="100" r="55.5" fill="none" stroke="#fcd34d" strokeOpacity={0.55} strokeWidth={0.6} strokeDasharray="1 3" />
      <g className="p k-bob" style={m({ ty: -2, d: 3 })}>
        <path d={CROWN} fill={url('gd')} stroke="#78350f" strokeWidth={0.8} strokeLinejoin="round" />
        <path d={CROWN_BAND} fill={url('bd')} stroke="#78350f" strokeWidth={0.6} />
        <g clipPath={url('cc')}>
          <rect className="p k-glint" x="-4" y="-6" width="8" height="70" fill="#ffffff" opacity={0.65} style={m({ x: 50, y: 0, r: 20, tx: 110, d: 3.8, dl: -1 })} />
        </g>
        <ellipse cx="100" cy="44.5" rx="4.2" ry="3.3" fill={url('ruby')} stroke="#450a0a" strokeWidth={0.5} />
        <circle cx="84" cy="47.3" r="2.6" fill={url('saph')} stroke="#172554" strokeWidth={0.4} />
        <circle cx="116" cy="47.3" r="2.6" fill={url('saph')} stroke="#172554" strokeWidth={0.4} />
        <circle cx="74" cy="50" r="1.4" fill={url('pearl')} />
        <circle cx="126" cy="50" r="1.4" fill={url('pearl')} />
        <circle cx="70" cy="25" r="2.6" fill={url('pearl')} />
        <circle cx="85" cy="19" r="2.6" fill={url('pearl')} />
        <circle cx="115" cy="19" r="2.6" fill={url('pearl')} />
        <circle cx="130" cy="25" r="2.6" fill={url('pearl')} />
        <path d="M100 3L104.5 10L100 17L95.5 10Z" fill={url('dia')} stroke="#0c4a6e" strokeWidth={0.5} />
        <Sparkle x={103} y={6} size={4} color="#ffffff" d={1.9} dl={-0.6} />
      </g>
      <Sparkle x={36} y={56} size={4.5} color="#fff3b0" d={2.4} dl={-0.2} />
      <Sparkle x={166} y={68} size={4} color="#fde68a" d={2.9} dl={-1.5} />
      <Sparkle x={28} y={132} size={3.5} color="#fff3b0" d={3.1} dl={-2.2} />
      <Sparkle x={172} y={142} size={4.5} color="#fde68a" d={2.6} dl={-0.9} />
      <Sparkle x={70} y={172} size={3} color="#fff3b0" d={3.4} dl={-1.3} />
    </>
  );
}

// ── 7. Neko ────────────────────────────────────────────────────────────────

function NekoEar({ url, d, dl }: Ids & { d: number; dl: number }) {
  return (
    <g className="p k-twitch" style={m({ x: 71.3, y: 59, r: -35, ang: -12, d, dl })}>
      <path d="M-17 3.5C-15.5 -10 -10 -25 -4 -35C-2 -38.5 1.5 -38 3.5 -35C9.5 -24 15 -10 17 3.5Q0 -2.5 -17 3.5Z" fill={url('ear')} stroke="#f472b6" strokeWidth={1.3} strokeLinejoin="round" />
      <path d="M-10 0.5C-8.5 -9 -5.5 -19 -1.5 -26.5C2.5 -19 6.5 -9.5 9.5 0.5Q0 -2.5 -10 0.5Z" fill={url('earIn')} />
      <path d="M-5 -0.5L-3.2 -8M0 -1.5L0.4 -10M5 -0.5L3.8 -8" fill="none" stroke="#ffffff" strokeOpacity={0.9} strokeWidth={1.1} strokeLinecap="round" />
    </g>
  );
}

function Whiskers({ d, dl }: { d: number; dl: number }) {
  return (
    <path className="p k-swing" d="M0.8 -6.5Q-6 -8.5 -13 -12M1.6 0Q-6 -0.6 -14 0.4M2.6 6.5Q-5 8.5 -12 12" fill="none" stroke="#f9a8d4" strokeWidth={1.4} strokeLinecap="round" style={m({ x: 52, y: 112, ang: 5, d, dl })} />
  );
}

function Neko(ids: Ids) {
  const { id } = ids;
  return (
    <>
      <defs>
        <linearGradient id={id('ear')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff7fb" />
          <stop offset="1" stopColor="#fbcfe8" />
        </linearGradient>
        <linearGradient id={id('earIn')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#f472b6" />
          <stop offset="1" stopColor="#f9a8d4" />
        </linearGradient>
      </defs>
      <RimGlow ids={ids} name="glow" color="#f9a8d4" peak={0.4} motion={{ d: 3 }} />
      <NekoEar {...ids} d={4.2} dl={-0.6} />
      <g transform={MIRROR}><NekoEar {...ids} d={5.6} dl={-3.1} /></g>
      <g transform="translate(147 63) rotate(24)">
        <path d="M0 0C-4 -6.5 -10.5 -5.5 -9.5 0C-10.5 5.5 -4 6.5 0 0ZM0 0C4 -6.5 10.5 -5.5 9.5 0C10.5 5.5 4 6.5 0 0Z" fill="#f9a8d4" stroke="#ec4899" strokeWidth={0.9} strokeLinejoin="round" />
        <path d="M-1 1.5L-3.5 8M1 1.5L3.5 8" fill="none" stroke="#ec4899" strokeWidth={1.3} strokeLinecap="round" />
        <circle r="2.3" fill="#f472b6" stroke="#ec4899" strokeWidth={0.6} />
      </g>
      <Whiskers d={2.2} dl={-0.4} />
      <g transform={MIRROR}><Whiskers d={2.6} dl={-1.5} /></g>
      <g className="p k-bob" style={m({ x: 34, y: 152, r: -18, ty: -3, d: 1.8 })}>
        <ellipse cy="2.5" rx="4.8" ry="3.9" fill="#f9a8d4" />
        <path d="M-7 -3a1.9 1.9 0 1 0 3.8 0a1.9 1.9 0 1 0 -3.8 0M-3.8 -6.6a1.9 1.9 0 1 0 3.8 0a1.9 1.9 0 1 0 -3.8 0M0 -6.6a1.9 1.9 0 1 0 3.8 0a1.9 1.9 0 1 0 -3.8 0M3.2 -3a1.9 1.9 0 1 0 3.8 0a1.9 1.9 0 1 0 -3.8 0" fill="#f9a8d4" />
      </g>
      <path className="p k-rise" d={HEART} fill="#f472b6" style={m({ x: 170, y: 46, tx: 5, ty: -20, sc: 0.6, d: 3.4, dl: -0.8 })} />
      <path className="p k-rise" d={HEART} fill="#fbcfe8" style={m({ x: 26, y: 70, s: 0.7, tx: -4, ty: -18, sc: 0.5, d: 3.9, dl: -2.5 })} />
      <Sparkle x={168} y={150} size={3.5} color="#fbcfe8" d={2.4} dl={-1.1} />
      <Sparkle x={20} y={100} size={3} color="#ffffff" d={2.9} dl={-0.3} />
    </>
  );
}

// ── 8. Frost ───────────────────────────────────────────────────────────────

const FROST_CRYSTALS: ReadonlyArray<readonly [number, number, number, number]> = [
  // angle, length, duration, delay
  [128, 22, 3.6, -0.4], [142, 32, 4.2, -2.0], [156, 20, 3.3, -1.1],
  [-36, 28, 4.0, -1.6], [-50, 20, 3.5, -0.2], [-24, 16, 3.1, -2.4],
  [-120, 16, 3.8, -0.9], [-134, 22, 4.4, -3.0], [-148, 13, 3.2, -1.4],
  [8, 14, 3.4, -2.7], [20, 20, 4.1, -0.6], [98, 12, 3.7, -1.9],
];
const FROST_FLAKES: ReadonlyArray<readonly [number, number, number, number, number]> = [
  // x, y, size, duration, delay
  [30, 40, 4.5, 5.2, -0.5], [170, 30, 4, 6.0, -3.1], [178, 118, 3.5, 5.6, -1.8], [22, 108, 4, 6.4, -4.2], [56, 162, 3, 5.0, -2.6],
];

function Frost(ids: Ids) {
  const { id, url } = ids;
  return (
    <>
      <defs>
        <linearGradient id={id('ci')} x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#0369a1" stopOpacity="0.9" />
          <stop offset="0.55" stopColor="#7dd3fc" />
          <stop offset="1" stopColor="#f0f9ff" />
        </linearGradient>
      </defs>
      <RimGlow ids={ids} name="glow" color="#7dd3fc" peak={0.55} motion={{ d: 3.4 }} />
      <circle cx="100" cy="100" r="51.5" fill="none" stroke="#e0f2fe" strokeOpacity={0.75} strokeWidth={1.5} strokeDasharray="0.4 4" strokeLinecap="round" />
      {FROST_CRYSTALS.map(([a, L, d, dl]) => {
        const [x, y] = polar(49, a);
        const w = f(2 + L * 0.13);
        return (
          <g key={a} className="p k-bloom" style={m({ x: f(x), y: f(y), r: a + 90, sc: 0.84, d, dl })}>
            <path d={`M${-w} 0L${-w} ${f(-L * 0.78)}L0 ${-L}L${w} ${f(-L * 0.78)}L${w} 0Z`} fill={url('ci')} stroke="#e0f2fe" strokeOpacity={0.85} strokeWidth={0.6} strokeLinejoin="round" />
            <path d={`M0 0L0 ${-L}L${w} ${f(-L * 0.78)}L${w} 0Z`} fill="#ffffff" opacity={0.35} />
          </g>
        );
      })}
      {FROST_FLAKES.map(([x, y, s, d, dl]) => (
        <path key={`${x}-${y}`} className="p k-fall" d={snowflake(s)} fill="none" stroke="#ffffff" strokeWidth={0.9} strokeLinecap="round" style={m({ x, y, tx: -4, ty: 34, ang: 120, d, dl })} />
      ))}
      {([[142, 32], [-36, 28], [-134, 22]] as const).map(([a, L], i) => {
        const [x, y] = polar(49 + L, a);
        return <Sparkle key={a} x={f(x)} y={f(y)} size={4} color="#ffffff" d={2.2 + i * 0.5} dl={-i * 0.9} />;
      })}
    </>
  );
}

// ── 9. Cosmos ──────────────────────────────────────────────────────────────

/** A body on an elliptical orbit (rx, k·rx) tilted by `tilt`, kept upright, nearer when below. */
function Orbiter({ rx, k, tilt, d, dl, children }: { rx: number; k: number; tilt: number; d: number; dl: number; children: ReactNode }) {
  const still = f(((-dl / d) * 360) % 360);
  return (
    <g transform={`translate(100 100) rotate(${tilt}) scale(1 ${k})`}>
      <g className="p k-turn" style={m({ ang: 360, d, dl, still })}>
        <g transform={`translate(${rx} 0)`}>
          <g className="p k-counter" style={m({ d, dl, still })}>
            <g transform={`scale(1 ${f(1 / k)}) rotate(${-tilt})`}>{children}</g>
          </g>
        </g>
      </g>
    </g>
  );
}

/** The planets' orbital plane is tilted; the avatar is the sun at its centre. */
const SOLAR_TILT = -12;

interface PlanetOrbit { name: string; rx: number; ry: number; d: number; phase: number }

/**
 * Mercury to Neptune, innermost first; inner planets are quicker. Every orbit
 * stays outside the picture (ry > 50), so depth is shown by size and
 * brightness: a planet is largest in front (below) and small and dim behind.
 */
const SOLAR_ORBITS: readonly PlanetOrbit[] = [
  { name: 'mercury', rx: 59, ry: 56, d: 6, phase: 0.1 },
  { name: 'venus', rx: 65, ry: 58.5, d: 8.5, phase: 0.55 },
  { name: 'earth', rx: 71, ry: 61, d: 11.5, phase: 0.3 },
  { name: 'mars', rx: 77, ry: 63.5, d: 15, phase: 0.8 },
  { name: 'jupiter', rx: 83, ry: 66, d: 24, phase: 0.42 },
  { name: 'saturn', rx: 89, ry: 69, d: 31, phase: 0.08 },
  { name: 'uranus', rx: 94, ry: 71.5, d: 40, phase: 0.66 },
  { name: 'neptune', rx: 98, ry: 74, d: 50, phase: 0.93 },
];

const SOLAR_ORBIT_PATH = SOLAR_ORBITS.map(({ rx, ry }) => `M${100 - rx} 100A${rx} ${ry} 0 1 0 ${100 + rx} 100A${rx} ${ry} 0 1 0 ${100 - rx} 100`).join('');

/** Body colours, light to dark, for each planet's shaded sphere. */
const PLANET_SHADES: Record<string, readonly [string, string, string]> = {
  mercury: ['#f5f5f4', '#a8a29e', '#44403c'],
  venus: ['#fff7d6', '#f5b942', '#92400e'],
  earth: ['#dbeafe', '#2f7cf6', '#1e3a8a'],
  mars: ['#fed7aa', '#e0482a', '#7f1d1d'],
  jupiter: ['#fff4dc', '#d9a066', '#7c3a12'],
  saturn: ['#fffbe0', '#e8c25a', '#8a6111'],
  uranus: ['#e0fbff', '#4fd8ea', '#0e7490'],
  neptune: ['#dbeafe', '#3b6cf6', '#1e2a78'],
};

function PlanetBody({ name, url }: { name: string; url: (n: string) => string }) {
  const fill = url(`pl-${name}`);
  switch (name) {
    case 'mercury':
      return <circle r="3.2" fill={fill} />;
    case 'venus':
      return <circle r="4.4" fill={fill} />;
    case 'earth':
      return (
        <>
          <circle r="5" fill={fill} />
          <path d="M-3 -2C-1.6 -3.4 0.8 -3 1.4 -1.6C1.8 0 0 0.3 -0.3 1.8C-1.4 1.5 -3.6 0 -3 -2ZM1.8 2.1C2.7 1.5 3.9 1.8 3.6 2.8C3 3.6 2.1 3.4 1.8 2.1Z" fill="#4ade80" opacity={0.9} />
          <ellipse rx="10" ry="4.4" fill="none" stroke="#e2e8f0" strokeOpacity={0.45} strokeWidth={0.5} strokeDasharray="1 1.5" />
          <g transform="scale(1 0.44)">
            <g className="p k-turn" style={m({ ang: 360, d: 2.6 })}>
              <circle className="k-occlude" cx="10" r="1.9" fill="#e5e7eb" style={m({ d: 2.6 })} />
            </g>
          </g>
        </>
      );
    case 'mars':
      return <circle r="3.8" fill={fill} />;
    case 'jupiter':
      return (
        <>
          <circle r="8.4" fill={fill} />
          <path d="M-7.4 -3.6H7.4M-8.2 0.2H8.2M-7.2 4H7.2" fill="none" stroke="#9a3412" strokeOpacity={0.5} strokeWidth={1.2} />
          <ellipse cx="3" cy="2.2" rx="1.8" ry="1" fill="#b91c1c" opacity={0.85} />
        </>
      );
    case 'saturn':
      return (
        <g transform="rotate(-18)">
          <path d="M-14 0A14 4 0 0 1 14 0" fill="none" stroke="#fde68a" strokeOpacity={0.75} strokeWidth={2.2} />
          <circle r="6" fill={fill} />
          <path d="M14 0A14 4 0 0 1 -14 0" fill="none" stroke="#fff3c4" strokeWidth={2.2} />
          <path d="M11 0A11 3 0 0 1 -11 0" fill="none" stroke="#b08a2a" strokeOpacity={0.6} strokeWidth={0.6} />
        </g>
      );
    case 'uranus':
      return (
        <>
          <circle r="5" fill={fill} />
          <ellipse rx="1.6" ry="8" fill="none" stroke="#a5f3fc" strokeOpacity={0.75} strokeWidth={0.8} />
        </>
      );
    default:
      return <circle r="5" fill={fill} />;
  }
}

const COSMOS_STARS: ReadonlyArray<readonly [number, number, number, number, number]> = [
  [12, 16, 5, 2.3, -0.2], [188, 12, 4.5, 2.9, -1.6], [192, 188, 4.5, 3.3, -0.7], [8, 188, 5, 2.6, -2.1], [60, 6, 3.5, 3.0, -1.2], [146, 194, 3.5, 2.5, -2.6],
];

function Cosmos(ids: Ids) {
  const { id, url } = ids;
  return (
    <>
      <defs>
        {SOLAR_ORBITS.map(({ name }) => {
          const [hi, mid, lo] = PLANET_SHADES[name] ?? ['#ffffff', '#a78bfa', '#4c1d95'];
          return (
            <radialGradient key={name} id={id(`pl-${name}`)} cx="0.35" cy="0.32" r="0.75">
              <stop offset="0" stopColor={hi} />
              <stop offset="0.5" stopColor={mid} />
              <stop offset="1" stopColor={lo} />
            </radialGradient>
          );
        })}
        <linearGradient id={id('shoot')} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0" />
          <stop offset="1" stopColor="#ffffff" />
        </linearGradient>
      </defs>
      <RimGlow ids={ids} name="sun" color="#fbbf24" peak={0.75} reach={72} motion={{ d: 2.6 }} />
      <RimGlow ids={ids} name="corona" color="#f97316" peak={0.35} reach={60} motion={{ d: 1.7, dl: -0.8 }} />
      <RimGlow ids={ids} name="glow" color="#8b5cf6" peak={0.22} reach={90} motion={{ d: 3.8, dl: -1.4 }} />
      <path d={SOLAR_ORBIT_PATH} transform={`rotate(${SOLAR_TILT} 100 100)`} fill="none" stroke="#c4b5fd" strokeOpacity={0.42} strokeWidth={0.7} strokeDasharray="2 2.5" />
      {COSMOS_STARS.map(([x, y, s, d, dl]) => <Sparkle key={`${x}-${y}`} x={x} y={y} size={s} color="#ffffff" d={d} dl={dl} />)}
      <path className="p k-shoot" d="M-18 -4L0 0" stroke={url('shoot')} strokeWidth={1.4} strokeLinecap="round" style={m({ x: 22, y: 24, tx: 56, ty: 12, d: 4.5, dl: -1 })} opacity={0} />
      {SOLAR_ORBITS.map(({ name, rx, ry, d, phase }) => (
        <Orbiter key={name} rx={rx} k={f(ry / rx)} tilt={SOLAR_TILT} d={d} dl={f(-d * phase)}>
          <PlanetBody name={name} url={url} />
        </Orbiter>
      ))}
    </>
  );
}

// ── 10. Butterflies ────────────────────────────────────────────────────────

const WING_UPPER = 'M0 -1C-4 -12 -15 -17 -18.5 -10.5C-21 -5.5 -16 0 -9 1.2C-5 1.8 -2 1.4 0 1Z';
const WING_LOWER = 'M0 1C-5 2 -12.5 5.5 -12 11C-11.5 15.5 -6 15 -3 10.5C-1.4 8 -0.4 5 0 3Z';
const WING_VEINS = 'M0 -0.5Q-8 -6 -16 -11M0 0Q-9 -3 -18 -5M0 0.5Q-6 -0.5 -12 0.4M0 2Q-6 6 -10 12M0 2.5Q-3 7 -5 12';
const WING_SPOTS = 'M-15.6 -9a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0 -3.2 0M-17.2 -4.6a1 1 0 1 0 2 0a1 1 0 1 0 -2 0M-10.2 10.5a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0 -2.6 0';

function ButterflyWings({ fill, sheen, d, dl }: { fill: string; sheen: string; d: number; dl: number }) {
  return (
    <g className="p k-flutter" style={m({ d, dl })}>
      <path d={WING_LOWER} fill={fill} stroke="#1e1b4b" strokeWidth={0.8} strokeLinejoin="round" />
      <path d={WING_UPPER} fill={fill} stroke="#1e1b4b" strokeWidth={0.8} strokeLinejoin="round" />
      <path d={WING_UPPER} fill={sheen} />
      <path d={WING_VEINS} fill="none" stroke="#1e1b4b" strokeOpacity={0.4} strokeWidth={0.5} strokeLinecap="round" />
      <path d={WING_SPOTS} fill="#ffffff" opacity={0.85} />
    </g>
  );
}

/**
 * A butterfly flying a loop around the picture: it circles (head along its
 * path), swings in and out as it goes, and leaves a short trail of sparkles.
 */
function Butterfly({ fill, sheen, radius, d, dl, ccw, flap, scale, trail }: { fill: string; sheen: string; radius: number; d: number; dl: number; ccw: boolean; flap: number; scale: number; trail: string }) {
  const behind = ccw ? 1 : -1;
  return (
    <g transform="translate(100 100)">
      <g className="p k-turn" style={m({ ang: ccw ? -360 : 360, d, dl, still: f((((ccw ? 360 : -360) * dl) / d) % 360) })}>
        {[10, 18, 26].map((a, i) => {
          const [x, y] = rotatePt([radius, 0], behind * a);
          return <path key={a} className="p k-twinkle" d={sparkle(3.2 - i * 0.8)} fill={trail} style={m({ x: f(x), y: f(y), d: 0.9, dl: -i * 0.3 })} />;
        })}
        <g className="p k-bob" style={m({ x: radius, tx: 9, d: 1.6, dl: dl * 0.37 })}>
          <g transform={`rotate(${ccw ? 0 : 180}) scale(${scale})`}>
            <ButterflyWings fill={fill} sheen={sheen} d={flap} dl={dl * 0.11} />
            <g transform="scale(-1 1)"><ButterflyWings fill={fill} sheen={sheen} d={flap} dl={dl * 0.11} /></g>
            <ellipse rx="1.5" ry="7" fill="#2e1065" />
            <circle cy="-7.4" r="1.7" fill="#2e1065" />
            <path d="M0 -8Q-2.5 -13 -5.5 -14.5M0 -8Q2.5 -13 5.5 -14.5" fill="none" stroke="#2e1065" strokeWidth={0.7} strokeLinecap="round" />
          </g>
        </g>
      </g>
    </g>
  );
}

function flower(petal: number, dist: number): string {
  let d = '';
  for (let k = 0; k < 5; k++) {
    const [x, y] = rotatePt([0, -dist], k * 72);
    d += `M${f(x - petal)} ${f(y)}a${petal} ${petal} 0 1 0 ${f(petal * 2)} 0a${petal} ${petal} 0 1 0 ${f(-petal * 2)} 0`;
  }
  return d;
}
const FLOWER = flower(3.1, 3.4);

function Butterflies(ids: Ids) {
  const { id, url } = ids;
  return (
    <>
      <defs>
        <linearGradient id={id('w1')} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#f472b6" />
          <stop offset="0.45" stopColor="#a78bfa" />
          <stop offset="1" stopColor="#22d3ee" />
        </linearGradient>
        <linearGradient id={id('w2')} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#f472b6" />
          <stop offset="0.5" stopColor="#fb923c" />
          <stop offset="1" stopColor="#fde68a" />
        </linearGradient>
        <linearGradient id={id('sheen')} x1="1" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0" />
          <stop offset="0.55" stopColor="#ffffff" stopOpacity="0.05" />
          <stop offset="0.8" stopColor="#ffffff" stopOpacity="0.45" />
          <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <RimGlow ids={ids} name="glow" color="#c084fc" peak={0.4} motion={{ d: 3.6 }} />
      <g className="p k-swing" style={m({ x: 36, y: 160, r: -6, ang: 12, d: 2.6 })}>
        <path d={FLOWER} fill="#fbcfe8" />
        <circle r="2.2" fill="#fde047" />
      </g>
      <g className="p k-swing" style={m({ x: 50, y: 172, r: 10, ang: -10, s: 0.7, d: 2.2, dl: -0.7 })}>
        <path d={FLOWER} fill="#f9a8d4" />
        <circle r="2.2" fill="#fde047" />
      </g>
      <g className="p k-swing" style={m({ x: 166, y: 36, r: 8, ang: -12, s: 0.85, d: 3.1, dl: -1.2 })}>
        <path d={FLOWER} fill="#ddd6fe" />
        <circle r="2.2" fill="#fde047" />
      </g>
      <ellipse className="p k-fall" rx="2.6" ry="1.5" fill="#fbcfe8" style={m({ x: 44, y: 150, tx: -10, ty: 30, ang: 200, d: 4.6, dl: -1.5 })} />
      <ellipse className="p k-fall" rx="2.4" ry="1.4" fill="#ddd6fe" style={m({ x: 172, y: 48, tx: 10, ty: 32, ang: -180, d: 5.2, dl: -3.4 })} />
      <Butterfly fill={url('w1')} sheen={url('sheen')} radius={74} d={15} dl={-2} ccw={false} flap={0.42} scale={1.3} trail="#e9d5ff" />
      <Butterfly fill={url('w2')} sheen={url('sheen')} radius={70} d={19} dl={-11} ccw flap={0.38} scale={1.1} trail="#fde68a" />
    </>
  );
}

// ── 11. Spirit ─────────────────────────────────────────────────────────────

/** A wispy flame: rounded base at (0, -off), tip `L` above it, bent sideways by `bend`. */
function wisp(L: number, W: number, bend: number, off = 0): string {
  const b = -off;
  const y = (k: number): number => f(b - L * k);
  return `M0 ${b}C${f(-W * 0.75)} ${b} ${f(-W * 0.7)} ${y(0.22)} ${f(-W * 0.4 + bend * 0.15)} ${y(0.4)}`
    + `C${f(-W * 0.15 + bend * 0.4)} ${y(0.58)} ${f(bend * 0.4)} ${y(0.8)} ${f(bend)} ${y(1)}`
    + `C${f(bend * 0.55 + W * 0.12)} ${y(0.8)} ${f(W * 0.3 + bend * 0.25)} ${y(0.6)} ${f(W * 0.42)} ${y(0.36)}`
    + `C${f(W * 0.6)} ${y(0.18)} ${f(W * 0.75)} ${b} 0 ${b}Z`;
}

/** Right side and left side (as right-side equivalents, drawn mirrored): rim angle, lean, length, bend. */
const SPIRIT_RIGHT: ReadonlyArray<readonly [number, number, number, number]> = [
  [-36, -16, 36, 7], [-10, 8, 60, -9], [18, 34, 44, 8], [44, 58, 32, -6], [68, 86, 18, 4],
];
const SPIRIT_LEFT: ReadonlyArray<readonly [number, number, number, number]> = [
  [-28, -10, 52, -8], [-2, 16, 36, 9], [24, 40, 62, -10], [52, 66, 26, 6], [76, 94, 14, -3],
];

function SpiritSide({ url, flames, phase }: Ids & { flames: ReadonlyArray<readonly [number, number, number, number]>; phase: number }) {
  return (
    <>
      {flames.map(([a, lean, L, bend], i) => {
        const [x, y] = polar(51, a);
        return (
          <path key={a} className="p k-waver" d={wisp(L, 10, bend, 3)} fill={url('sp')} style={m({ x: f(x), y: f(y), r: lean, d: 1.6 + (i % 3) * 0.37, dl: -(i * 0.53 + phase) })} />
        );
      })}
      {flames.map(([a, lean, L, bend], i) => {
        const [x, y] = polar(52, a + 2);
        return (
          <path key={`c${a}`} className="p k-waver" d={wisp(L * 0.5, 5, bend * 0.6, 4)} fill={url('core')} style={m({ x: f(x), y: f(y), r: lean - 3, d: 1.2 + (i % 2) * 0.31, dl: -(i * 0.41 + phase + 0.2) })} />
        );
      })}
    </>
  );
}

/** A soul: round head, tapering tail trailing below it. */
const SOUL = 'M0 -6C4 -6 5.2 -1.6 3.4 2.6C2 5.6 0.6 9 -0.6 15C-1 9.6 -2.6 6 -3.8 2.8C-5.4 -1.4 -4 -6 0 -6Z';

function Spirit(ids: Ids) {
  const { id, url } = ids;
  return (
    <>
      <defs>
        <linearGradient id={id('sp')} x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#0f766e" stopOpacity="0.45" />
          <stop offset="0.35" stopColor="#2dd4bf" stopOpacity="0.75" />
          <stop offset="0.75" stopColor="#a78bfa" stopOpacity="0.5" />
          <stop offset="1" stopColor="#c4b5fd" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={id('core')} x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.5" />
          <stop offset="0.45" stopColor="#ecfeff" stopOpacity="0.95" />
          <stop offset="1" stopColor="#99f6e4" stopOpacity="0" />
        </linearGradient>
        <radialGradient id={id('soul')} cx="0.5" cy="0.25" r="0.7">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="0.35" stopColor="#99f6e4" stopOpacity="0.9" />
          <stop offset="0.8" stopColor="#8b5cf6" stopOpacity="0.35" />
          <stop offset="1" stopColor="#8b5cf6" stopOpacity="0" />
        </radialGradient>
      </defs>
      <RimGlow ids={ids} name="glow" color="#2dd4bf" peak={0.55} motion={{ d: 2.2 }} />
      <RimGlow ids={ids} name="violet" color="#8b5cf6" peak={0.3} reach={88} motion={{ d: 3.1, dl: -1.2 }} />
      <SpiritSide {...ids} flames={SPIRIT_RIGHT} phase={0} />
      <g transform={MIRROR}><SpiritSide {...ids} flames={SPIRIT_LEFT} phase={0.7} /></g>
      {([[26, 96, 8, 5.2, -0.6, 1], [176, 128, -7, 6.1, -3.4, 0.85], [150, 44, 6, 5.6, -2.0, 0.7]] as const).map(([x, y, tx, d, dl, s]) => (
        <g key={`${x}-${y}`} className="p k-rise" style={m({ x, y, s, tx, ty: -40, sc: 0.6, d, dl })}>
          <path className="p k-swing" d={SOUL} fill={url('soul')} style={m({ r: -8, ang: 16, d: 1.3, dl })} />
        </g>
      ))}
      <Sparkle x={34} y={56} size={3} color="#c4b5fd" d={2.6} dl={-0.9} />
      <Sparkle x={172} y={170} size={3} color="#99f6e4" d={3.1} dl={-2.1} />
    </>
  );
}

// ── 12. Cyber ──────────────────────────────────────────────────────────────

const CYBER_TICKS = (() => {
  let d = '';
  for (let a = 0; a < 360; a += 7.5) {
    const major = a % 45 === 0;
    const [x1, y1] = polar(major ? 55.5 : 57, a);
    const [x2, y2] = polar(major ? 63 : 60, a);
    d += `M${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}`;
  }
  return d;
})();
const CYBER_CARETS = ([[100, 27, 0], [173, 100, 90], [100, 173, 180], [27, 100, 270]] as const).map(([x, y, a]) => {
  const pts = ([[-4, -1], [4, -1], [0, 5]] as const).map((p) => rotatePt(p, a));
  return `M${pts.map(([px, py]) => `${f(x + px)} ${f(y + py)}`).join('L')}Z`;
}).join('');
const CYBER_GHOST = 'M36 56V36H56M144 36H164V56M164 144V164H144M56 164H36V144';
const CYBER_SCAN = (() => {
  const [sx, sy] = rotatePt([67, 0], -42);
  return `M${f(sx)} ${f(sy)}A67 67 0 0 1 67 0`;
})();

function Cyber(ids: Ids) {
  const { id, url } = ids;
  return (
    <>
      <defs>
        <linearGradient id={id('scan')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#22d3ee" stopOpacity="0" />
          <stop offset="1" stopColor="#67e8f9" />
        </linearGradient>
      </defs>
      <RimGlow ids={ids} name="glow" color="#06b6d4" peak={0.45} motion={{ d: 1.8 }} />
      <g className="k-dropout" style={m({ d: 4.3 })}>
        <circle cx="100" cy="100" r="67" fill="none" stroke="#22d3ee" strokeOpacity={0.18} strokeWidth={0.8} />
        <circle cx="100" cy="100" r="73" fill="none" stroke="#f0abfc" strokeOpacity={0.35} strokeWidth={0.7} strokeDasharray="2 6" />
        <path d={CYBER_TICKS} fill="none" stroke="#67e8f9" strokeOpacity={0.6} strokeWidth={0.9} />
        <path d={CYBER_CARETS} fill="#22d3ee" opacity={0.85} />
        <g className="p k-turn" style={m({ x: 100, y: 100, ang: 360, d: 3.2 })}>
          <path d={CYBER_SCAN} fill="none" stroke={url('scan')} strokeWidth={3} strokeLinecap="round" />
          <circle cx="67" cy="0" r="2" fill="#ecfeff" />
        </g>
        {([[36, 36, 0], [164, 36, 90], [164, 164, 180], [36, 164, 270]] as const).map(([x, y, r], i) => (
          <g key={r} className="p k-bob" style={m({ x, y, r, tx: -2.5, ty: -2.5, d: 1.6, dl: -i * 0.4 })}>
            <path d="M0 20V0H20" fill="none" stroke="#22d3ee" strokeWidth={2.6} strokeLinecap="square" />
            <path d="M5 13V5H13" fill="none" stroke="#f472b6" strokeOpacity={0.85} strokeWidth={1.1} />
          </g>
        ))}
        {([[172, 86, 18, 1.3, -0.2, '#22d3ee'], [172, 92, 11, 0.9, -0.7, '#67e8f9'], [172, 98, 15, 1.6, -1.1, '#f0abfc'], [172, 104, 7, 1.1, -0.4, '#22d3ee'], [10, 92, 12, 1.4, -0.9, '#67e8f9'], [10, 98, 17, 1.0, -0.3, '#22d3ee'], [10, 104, 9, 1.7, -1.4, '#f0abfc']] as const).map(([x, y, w, d, dl, c]) => (
          <rect key={`${x}-${y}`} className="p k-bar" width={w} height={2.6} fill={c} opacity={0.85} style={m({ x, y, d, dl })} />
        ))}
        {([[-112, 84, 0.9, -0.1, '#f472b6'], [-60, 88, 1.3, -0.6, '#22d3ee'], [18, 86, 1.1, -0.3, '#f472b6'], [128, 82, 0.8, -0.5, '#22d3ee'], [160, 88, 1.5, -1.0, '#f472b6'], [-150, 80, 1.2, -0.8, '#67e8f9']] as const).map(([a, r, d, dl, c]) => {
          const [x, y] = polar(r, a);
          return <rect key={a} className="k-blink" x={f(x - 1.5)} y={f(y - 1.5)} width={3} height={3} fill={c} style={m({ d, dl })} />;
        })}
      </g>
      <path className="p k-glitch" d={CYBER_GHOST} fill="none" stroke="#f472b6" strokeWidth={1.6} opacity={0} style={m({ d: 2.7, dl: -0.8 })} />
    </>
  );
}

// ── 13. Thorns ─────────────────────────────────────────────────────────────

const VINE_FROM = -70;
const VINE_TO = 235;
const vineRadius = (t: number, phase: number): number => 57 + 3.2 * Math.sin(rad(t * 4) + phase);
function vinePath(phase: number): string {
  const pts: Pt[] = [];
  for (let t = VINE_FROM; t <= VINE_TO; t += 8) pts.push(polar(vineRadius(t, phase), t));
  return smoothPath(pts);
}
const VINE_A = vinePath(0.5);
const VINE_B = vinePath(0.5 + Math.PI);
const VINE_THORNS = (() => {
  let d = '';
  for (let t = VINE_FROM + 12; t < VINE_TO - 6; t += 17) {
    const r = vineRadius(t, 0.5);
    const tan = rad(t + 90);
    const [px, py] = polar(r + 0.8, t);
    const [ax, ay] = [px + Math.cos(tan) * 2.3, py + Math.sin(tan) * 2.3];
    const [bx, by] = [px - Math.cos(tan) * 2.3, py - Math.sin(tan) * 2.3];
    const [tx, ty] = polar(r + 8, t - 5);
    d += `M${f(ax)} ${f(ay)}L${f(tx)} ${f(ty)}L${f(bx)} ${f(by)}Z`;
  }
  return d;
})();
const VINE_LEAVES = ([[20, 30], [75, -40], [160, 35], [-30, -35], [198, 30]] as const).map(([t, tilt]) => {
  const [x, y] = polar(vineRadius(t, 0.5) + 1, t);
  return { key: t, transform: `translate(${f(x)} ${f(y)}) rotate(${t + tilt})` };
});

function Rose({ url, x, y, s, d, dl }: Ids & { x: number; y: number; s: number; d: number; dl: number }) {
  return (
    <g className="p k-bloom" style={m({ x, y, s, sc: 0.84, d, dl })}>
      <circle r="9" fill={url('ro')} />
      <path d="M-7 1C-4 7.5 4 8.5 7.5 2C3 4.5 -2 4.5 -7 1Z" fill="#f43f5e" />
      <path d="M-6.5 -1C-6 -6.5 1 -8 5 -5C7.5 -3 7 2 4.5 4C3 2 -1 1 -6.5 -1Z" fill="#e11d48" />
      <path d="M-2.5 -0.5C-2.5 -4 3 -4 3 -1C3 1.2 0 2 -1 0" fill="none" stroke="#fda4af" strokeWidth={1} strokeLinecap="round" />
    </g>
  );
}

function Thorns(ids: Ids) {
  const { id, url } = ids;
  return (
    <>
      <defs>
        <linearGradient id={id('vn')} gradientUnits="userSpaceOnUse" x1="40" y1="40" x2="160" y2="160">
          <stop offset="0" stopColor="#3f6212" />
          <stop offset="1" stopColor="#14230d" />
        </linearGradient>
        <radialGradient id={id('ro')} cx="0.4" cy="0.35">
          <stop offset="0" stopColor="#be123c" />
          <stop offset="0.6" stopColor="#881337" />
          <stop offset="1" stopColor="#4c0519" />
        </radialGradient>
      </defs>
      <RimGlow ids={ids} name="glow" color="#be123c" peak={0.4} motion={{ d: 3.4 }} />
      <path d={VINE_B} fill="none" stroke="#1a2e12" strokeWidth={2.6} strokeLinecap="round" />
      <path d={VINE_A} fill="none" stroke={url('vn')} strokeWidth={3.6} strokeLinecap="round" />
      <path d={VINE_A} fill="none" stroke="#65a30d" strokeOpacity={0.45} strokeWidth={0.8} strokeLinecap="round" transform="translate(-0.6 -0.6)" />
      <path d={VINE_THORNS} fill="#1a2e12" stroke="#0f1a0a" strokeWidth={0.4} strokeLinejoin="round" />
      {VINE_LEAVES.map((leaf) => (
        <g key={leaf.key} transform={leaf.transform}>
          <path d="M0 0C3 -3.6 9 -3.6 12.5 0C9 3.6 3 3.6 0 0Z" fill="#4d7c0f" />
          <path d="M0.5 0L11 0" stroke="#a3e635" strokeOpacity={0.5} strokeWidth={0.5} />
        </g>
      ))}
      <Rose {...ids} x={f(polar(57, VINE_FROM)[0])} y={f(polar(57, VINE_FROM)[1])} s={1.15} d={3.8} dl={-0.7} />
      <Rose {...ids} x={f(polar(57, VINE_TO)[0])} y={f(polar(57, VINE_TO)[1])} s={1.2} d={4.4} dl={-2.6} />
      <Rose {...ids} x={f(polar(62, 128)[0])} y={f(polar(62, 128)[1])} s={1.5} d={4.1} dl={-1.5} />
      <ellipse className="p k-fall" rx="2.6" ry="1.6" fill="#e11d48" style={m({ x: 136, y: 52, tx: 24, ty: 28, ang: 220, d: 4.8, dl: -0.9 })} />
      <ellipse className="p k-fall" rx="2.4" ry="1.5" fill="#f43f5e" style={m({ x: 62, y: 52, tx: -24, ty: 28, ang: -200, d: 5.4, dl: -3.1 })} />
      <ellipse className="p k-fall" rx="2.8" ry="1.7" fill="#be123c" style={m({ x: 66, y: 160, tx: -8, ty: 28, ang: 180, d: 4.4, dl: -2.2 })} />
    </>
  );
}

// ── 14. Horns ──────────────────────────────────────────────────────────────

function Horn({ url, d, dl }: Ids & { d: number; dl: number }) {
  return (
    <g className="p k-bloom" style={m({ x: 76.5, y: 55.9, r: -28, sc: 0.97, d, dl })}>
      <ellipse cx="-7" cy="-22" rx="15" ry="25" fill={url('hglow')} className="k-pulse" style={m({ d: 1.4, dl })} />
      <path d="M-10.5 3C-18 -10 -22 -28 -9 -45C-10 -31 -2 -15 10.5 3Q0 -1 -10.5 3Z" fill={url('horn')} stroke="#2a0505" strokeWidth={0.8} strokeLinejoin="round" />
      <path d="M-11.5 -5Q-2 -8.5 6 -4M-14 -15Q-7.5 -18 -1 -15.5M-14.5 -25Q-10.5 -27.5 -6.5 -26.5M-13 -34Q-11 -35.5 -9 -35.5" fill="none" stroke="#450a0a" strokeOpacity={0.5} strokeWidth={0.8} strokeLinecap="round" />
      <path d="M-4 -2C-10 -12 -12 -26 -9.5 -38" fill="none" stroke="#ffffff" strokeOpacity={0.55} strokeWidth={1.3} strokeLinecap="round" />
      <path className="p k-flicker" d={flame(10, 6)} fill={url('hf')} style={m({ x: -9, y: -44, r: 14, d: 0.7, dl })} />
    </g>
  );
}

function Horns(ids: Ids) {
  const { id, url } = ids;
  const [ax, ay] = polar(57, 35);
  const [bx, by] = polar(57, 145);
  const glowArc = `M${f(ax)} ${f(ay)}A57 57 0 0 1 ${f(bx)} ${f(by)}`;
  return (
    <>
      <defs>
        <linearGradient id={id('horn')} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#450a0a" />
          <stop offset="0.35" stopColor="#b91c1c" />
          <stop offset="0.62" stopColor="#ef4444" />
          <stop offset="0.8" stopColor="#fca5a5" />
          <stop offset="1" stopColor="#7f1d1d" />
        </linearGradient>
        <radialGradient id={id('hglow')}>
          <stop offset="0" stopColor="#ef4444" stopOpacity="0.55" />
          <stop offset="1" stopColor="#ef4444" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={id('hf')} x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#fde047" />
          <stop offset="0.5" stopColor="#f97316" />
          <stop offset="1" stopColor="#dc2626" stopOpacity="0.8" />
        </linearGradient>
      </defs>
      <RimGlow ids={ids} name="glow" color="#dc2626" peak={0.45} motion={{ d: 2.6 }} />
      <path className="k-pulse" d={glowArc} fill="none" stroke="#ef4444" strokeOpacity={0.3} strokeWidth={8} strokeLinecap="round" style={m({ d: 1.8 })} />
      <path d={glowArc} fill="none" stroke="#f87171" strokeOpacity={0.6} strokeWidth={1.4} strokeLinecap="round" transform="translate(100 100) scale(0.95) translate(-100 -100)" />
      <g className="p k-swing" style={m({ x: 72, y: 141, ang: 12, d: 2.2 })}>
        <path d="M0 0C-4 12 -18 20 -28 16C-36 12 -34 2 -40 -2" fill="none" stroke="#991b1b" strokeWidth={2.8} strokeLinecap="round" />
        <path d="M0 0C-4 12 -18 20 -28 16C-36 12 -34 2 -40 -2" fill="none" stroke="#f87171" strokeOpacity={0.6} strokeWidth={0.8} strokeLinecap="round" />
        <path d="M0 -7.5C3.5 -3.5 6.5 0 3.2 2.2C1.6 3.2 0.5 2.2 0 1.2C-0.5 2.2 -1.6 3.2 -3.2 2.2C-6.5 0 -3.5 -3.5 0 -7.5Z" transform="translate(-40 -2) rotate(-56)" fill={url('horn')} stroke="#2a0505" strokeWidth={0.6} />
      </g>
      <Horn {...ids} d={1.7} dl={-0.3} />
      <g transform={MIRROR}><Horn {...ids} d={1.9} dl={-1.1} /></g>
    </>
  );
}

// ── 15. Pixel ──────────────────────────────────────────────────────────────

const PX = 5;
interface Cell { x: number; y: number; tone: 'light' | 'mid' | 'dark'; angle: number }
const PIXEL_RING: readonly Cell[] = (() => {
  const cells: Cell[] = [];
  for (let x = 40; x < 160; x += PX) {
    for (let y = 40; y < 160; y += PX) {
      const dx = x + PX / 2 - 100;
      const dy = y + PX / 2 - 100;
      const dist = Math.hypot(dx, dy);
      if (dist < 52.5 || dist >= 57.5) continue;
      const shade = -(dx + dy) / (dist * Math.SQRT2);
      cells.push({ x, y, tone: shade > 0.35 ? 'light' : shade < -0.35 ? 'dark' : 'mid', angle: (Math.atan2(dy, dx) * 180) / Math.PI });
    }
  }
  return cells;
})();
const ringTone = (tone: Cell['tone']): string => PIXEL_RING.filter((c) => c.tone === tone).map((c) => `M${c.x} ${c.y}h${PX}v${PX}h${-PX}Z`).join('');
const PIXEL_RING_PATHS = { light: ringTone('light'), mid: ringTone('mid'), dark: ringTone('dark') };
const PIXEL_CHASE: readonly Cell[] = [0, 45, 90, 135, 180, 225, 270, 315].map((target) => {
  const norm = (a: number): number => Math.abs(((a - target + 540) % 360) - 180);
  return PIXEL_RING.reduce((best, c) => (norm(c.angle) < norm(best.angle) ? c : best));
});

const SPRITE_HEART = ['.XX.XX.', 'XXXXXXX', 'XXXXXXX', '.XXXXX.', '..XXX..', '...X...'];
const SPRITE_HEART_SHINE = ['.......', '.X.....', '.......', '.......', '.......', '.......'];
const SPRITE_STAR = ['...X...', '...X...', 'XXXXXXX', '.XXXXX.', '..XXX..', '.XX.XX.', 'XX...XX'];
const SPRITE_COIN = ['.XX.', 'XYXX', 'XYXX', 'XYXX', 'XYXX', '.XX.'];
const SPRITE_PLUS = ['.X.', 'XXX', '.X.'];

function Pixel(ids: Ids) {
  return (
    <g shapeRendering="crispEdges">
      <RimGlow ids={ids} name="glow" color="#f472b6" peak={0.35} motion={{ d: 1.2 }} className="k-blink" />
      <path d={PIXEL_RING_PATHS.dark} fill="#9d174d" />
      <path d={PIXEL_RING_PATHS.mid} fill="#ec4899" />
      <path d={PIXEL_RING_PATHS.light} fill="#fbcfe8" />
      {PIXEL_CHASE.map((c, i) => (
        <rect key={`${c.x}-${c.y}`} className="k-blink" x={c.x} y={c.y} width={PX} height={PX} fill="#ffffff" style={m({ d: 1.6, dl: -i * 0.2 })} />
      ))}
      <g className="p k-hop" style={m({ x: 28, y: 30, ty: -6, d: 1.2 })}>
        <path d={pixels(SPRITE_HEART, 3)} fill="#ef4444" />
        <path d={pixels(SPRITE_HEART_SHINE, 3)} fill="#ffffff" />
      </g>
      <g className="p k-hop" style={m({ x: 170, y: 30, ty: -6, d: 1.5, dl: -0.6 })}>
        <path d={pixels(SPRITE_STAR, 2.6)} fill="#facc15" />
      </g>
      <g className="p k-coin" style={m({ x: 178, y: 140, d: 1.1 })}>
        <path d={pixels(SPRITE_COIN, 2.6)} fill="#f59e0b" />
        <path d={pixels(SPRITE_COIN, 2.6, 'Y')} fill="#fef3c7" />
      </g>
      <g className="p k-hop" style={m({ x: 24, y: 160, ty: -5, d: 1.3, dl: -0.4 })}>
        <path d={pixels(SPRITE_HEART, 2.2)} fill="#f472b6" />
      </g>
      {([[60, 16, 0.9, -0.2, '#a5f3fc'], [188, 78, 1.3, -0.7, '#fde047'], [12, 100, 1.1, -0.5, '#a5f3fc'], [150, 184, 1.0, -0.1, '#fde047'], [100, 186, 1.4, -0.9, '#f9a8d4']] as const).map(([x, y, d, dl, c]) => (
        <path key={`${x}-${y}`} className="p k-blink" d={pixels(SPRITE_PLUS, 2.4)} fill={c} style={m({ x, y, d, dl })} />
      ))}
    </g>
  );
}

// ── 16. Glitch ─────────────────────────────────────────────────────────────

/** An arc of the ring at radius `r`, clockwise from `a0` to `a1` degrees. */
function arcPath(r: number, a0: number, a1: number): string {
  const [x0, y0] = polar(r, a0);
  const [x1, y1] = polar(r, a1);
  return `M${f(x0)} ${f(y0)}A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${f(x1)} ${f(y1)}`;
}

/**
 * Horizontal tears: a thin band of the picture's edge slipping sideways. Each
 * band is the pair of ring arcs at one height (left and right side), plus a
 * scrap of signal trailing off it.
 */
const GLITCH_TEARS = ([
  // centre angle on the right side, half-span, duration, delay, colour
  [-34, 8, 2.3, -0.4, '#00fff0'],
  [22, 6, 3.1, -1.7, '#ff2d6f'],
  [-6, 5, 2.7, -2.2, '#f8fafc'],
] as const).map(([a, span, d, dl, color]) => ({
  key: a,
  d: arcPath(53, a - span, a + span) + arcPath(53, 180 - a - span, 180 - a + span),
  bar: (() => {
    const [, y] = polar(53, a);
    return { y: f(y - 1.5) };
  })(),
  dur: d,
  dl,
  color,
}));

const GLITCH_SLICES: ReadonlyArray<readonly [number, number, number, number, number, number, string]> = [
  // x, y, width, height, duration, delay, colour
  [10, 76, 34, 2.5, 1.3, -0.3, '#00fff0'],
  [156, 126, 36, 3.5, 1.6, -1.1, '#ff2d6f'],
  [140, 58, 28, 2, 1.9, -0.7, '#f8fafc'],
  [22, 138, 24, 3, 1.4, -0.9, '#ff2d6f'],
  [62, 22, 40, 2, 2.2, -0.8, '#00fff0'],
  [96, 176, 30, 2.5, 1.7, -1.2, '#f8fafc'],
  [166, 92, 22, 1.5, 1.2, -0.4, '#00fff0'],
  [14, 108, 18, 1.5, 1.5, -0.2, '#f8fafc'],
];

/** Blocks of corrupted pixels hugging the ring, each flipping between two states. */
const GLITCH_CORRUPTION = ([[-48, 60], [176, 60], [112, 60]] as const).map(([a, r], i) => {
  const [cx, cy] = polar(r, a);
  const cell = (dx: number, dy: number, w = 3, h = 3): string => `M${f(cx + dx)} ${f(cy + dy)}h${w}v${h}h${-w}Z`;
  return {
    key: a,
    cyanA: cell(-6, -3) + cell(0, 3, 6, 2) + cell(3, -6),
    redA: cell(-3, 0) + cell(3, 0, 3, 2),
    cyanB: cell(-3, -6, 6, 2) + cell(3, 3),
    redB: cell(-6, 0, 3, 5) + cell(0, -3),
    d: 0.34 + i * 0.09,
  };
});

const GLITCH_NOISE: ReadonlyArray<readonly [number, number, number, number, number, string]> = [
  // angle, radius, size, duration, delay, colour
  [-120, 64, 3, 0.45, -0.1, '#00fff0'], [-112, 70, 2, 0.7, -0.3, '#ff2d6f'], [-60, 66, 4, 0.55, -0.2, '#f8fafc'],
  [-52, 74, 2, 0.9, -0.6, '#00fff0'], [10, 68, 3, 0.6, -0.4, '#ff2d6f'], [100, 66, 3, 0.8, -0.5, '#00fff0'],
  [150, 70, 4, 0.5, -0.25, '#f8fafc'], [158, 78, 2, 0.65, -0.1, '#ff2d6f'], [-170, 76, 3, 0.75, -0.55, '#00fff0'],
];

function Glitch(ids: Ids) {
  return (
    <g shapeRendering="crispEdges">
      <RimGlow ids={ids} name="glowc" color="#00fff0" peak={0.3} motion={{ d: 1.1 }} />
      <RimGlow ids={ids} name="glowm" color="#ff2d6f" peak={0.25} reach={70} motion={{ d: 1.4, dl: -0.6 }} />
      <g className="k-dropout" style={m({ d: 3.3 })}>
        <circle className="p k-rgb-a" r="53" fill="none" stroke="#00fff0" strokeWidth={2.6} style={m({ x: 98.4, y: 100, d: 2.1 })} shapeRendering="geometricPrecision" />
        <circle className="p k-rgb-b" r="53" fill="none" stroke="#ff2d6f" strokeWidth={2.6} style={m({ x: 101.6, y: 100, d: 2.6, dl: -0.9 })} shapeRendering="geometricPrecision" />
        <circle cx="100" cy="100" r="53" fill="none" stroke="#f8fafc" strokeWidth={1.3} shapeRendering="geometricPrecision" />
        {GLITCH_TEARS.map((t) => (
          <g key={t.key} className="k-tear" style={m({ d: t.dur, dl: t.dl })} opacity={0}>
            <path d={t.d} fill="none" stroke={t.color} strokeWidth={3.4} shapeRendering="geometricPrecision" />
            <rect x="148" y={t.bar.y} width="26" height="3" fill={t.color} opacity={0.75} />
            <rect x="26" y={t.bar.y} width="26" height="3" fill={t.color} opacity={0.75} />
          </g>
        ))}
        {GLITCH_SLICES.map(([x, y, w, h, d, dl, c], i) => (
          <rect key={`${x}-${y}`} className="p k-glitch" width={w} height={h} fill={c} opacity={i < 2 ? 0.8 : 0} style={m({ x, y, d, dl })} />
        ))}
        {GLITCH_CORRUPTION.map((c) => (
          <g key={c.key}>
            <g className="k-crackle" style={m({ d: c.d })}>
              <path d={c.cyanA} fill="#00fff0" />
              <path d={c.redA} fill="#ff2d6f" />
            </g>
            <g className="k-crackle" style={m({ d: c.d, dl: -c.d / 2 })} opacity={0}>
              <path d={c.cyanB} fill="#00fff0" />
              <path d={c.redB} fill="#ff2d6f" />
            </g>
          </g>
        ))}
        {GLITCH_NOISE.map(([a, r, size, d, dl, c]) => {
          const [x, y] = polar(r, a);
          return <rect key={a} className="k-blink" x={f(x - size / 2)} y={f(y - size / 2)} width={size} height={size} fill={c} style={m({ d, dl })} />;
        })}
      </g>
    </g>
  );
}

// ── 17. Blocks ─────────────────────────────────────────────────────────────
//
// A voxel-game floating island under the picture, in original 16×16 pixel
// art: grass, dirt, stone and diamond-ore blocks, a torch, a health bar of
// hearts, a diamond and a diamond pickaxe, and XP orbs drifting up.

const DIRT_ROWS = [
  'DDdDDDDLDdDDDDDd',
  'dDDLDdDDDDDeDLDD',
  'DDDDDDdDLDDDDDdD',
  'DeDDdDDDDDdDDDDD',
  'DDDLDDDeDDDDLDDe',
  'DdDDDDDDDdDDDDDD',
  'DDDDeDLDDDDDdDLD',
  'LDdDDDDDDeDDDDDD',
  'DDDDDLDdDDDDLDdD',
  'DeDDDDDDDDdDDDDD',
  'DDDdDDeDDDDDDeDD',
  'DDLDDDDDdDDLDDDD',
];
const GRASS_ROWS = [
  'GAGGgGAGGGgGAGGG',
  'GGgAGGGgAGGGGgAG',
  'gGGGGAGGGGgGAGGg',
  'GgDGgGGdGGGgGDGG',
  'DGDdGDgDDGDGgDdG',
  ...DIRT_ROWS.slice(0, 11),
];
const DIRT_BLOCK = [...DIRT_ROWS, ...DIRT_ROWS.slice(0, 4)];
const EARTH_COLOURS: Record<string, string> = {
  A: '#91d653', G: '#6cae3a', g: '#4f8a2b', D: '#8f6646', d: '#79553a', e: '#5c3f2b', L: '#ad8260',
};
const STONE_BLOCK = [
  'SSSsSSwSSSSsSSSS',
  'SsSSSSSSsSStSSwS',
  'SSStSSSSSSSSSSSS',
  'wSSSSsSSStSSsSSS',
  'SSsSSSSwSSSSSSSt',
  'SSSSStSSSSsSSSSS',
  'SsSSSSSSSSSSwSsS',
  'SSSwSSsSStSSSSSS',
  'tSSSSSSSSSSsSSSS',
  'SSSSsSSwSSSSSStS',
  'SsSSSSSSSsSSSSSS',
  'SSStSSSSSSSwSsSS',
  'SSSSSSsSSSSSSSSS',
  'wSSsSSSStSSSsSSw',
  'SSSSSwSSSSSSSSSS',
  'SsSSSSSSsSStSSSS',
];
const ORE_BLOCK = [
  'SSSsSSwSSSSsSSSS',
  'SsSOOSSSsSStSSwS',
  'SSOLCOSSSSSSSSSS',
  'wSOCcOsSStSOOSSS',
  'SSsOOSSwSSOLCOSt',
  'SSSSStSSSSOCcOSS',
  'SsSSSSSSSSSOOwsS',
  'SSSwSSsSStSSSSSS',
  'tSSSSOOSSSSsSSSS',
  'SSSSOLCOwSSSSStS',
  'SsSSOCcOSsSSOOSS',
  'SSStSOOSSSSOLCOS',
  'SSSSSSsSSSSOCcOS',
  'wSSsSSSStSSSOOSw',
  'SSSSSwSSSSSSSSSS',
  'SsSSSSSSsSStSSSS',
];
const STONE_COLOURS: Record<string, string> = {
  S: '#8c8c8c', s: '#7b7b7b', t: '#696969', w: '#a3a3a3', O: '#22504c', L: '#d5fffb', C: '#4aedd9', c: '#1aa39a',
};
const HEART_FULL = SPRITE_HEART.map((row, j) => (j === 1 ? `X${'W'}${row.slice(2)}` : row));
const HEART_HALF = HEART_FULL.map((row) => `${row.slice(0, 4)}${row.slice(4).replace(/X/g, 'E')}`);
const HEART_COLOURS: Record<string, string> = { X: '#ef4444', W: '#ffffff', E: '#4b4b4b' };
const DIAMOND = [
  '....OOOO....',
  '...OLLCCO...',
  '..OLWLCCDO..',
  '.OLWLCCCCDO.',
  'OLLLCCCCCCDO',
  'OCCCCCCCCDDO',
  '.OCCCCCCDDO.',
  '..OCCCCDDO..',
  '...OCCDDO...',
  '....ODDO....',
  '.....OO.....',
];
const PICKAXE = [
  '....OOOOO.......',
  '...OLLLCCOO.....',
  '....OOCCCCDO....',
  '........OCCDO...',
  '.........OCDDO..',
  '........kOOCDO..',
  '.......khk.OCDO.',
  '......khk..OCDO.',
  '.....khk...OCDO.',
  '....khk.....OCO.',
  '...khk......OCO.',
  '..khk........O..',
  '.khk............',
  'khk.............',
  'kk..............',
];
const GEM_COLOURS: Record<string, string> = {
  O: '#0b3d3a', L: '#a1fbe8', W: '#ffffff', C: '#4aedd9', D: '#1aa39a', k: '#2b1a0b', h: '#8b5a2b',
};
const TORCH_STICK = ['Hh', 'hH', 'Hh', 'hH', 'Hh', 'hH'];
const TORCH_COLOURS: Record<string, string> = { H: '#9c6b34', h: '#6b4521' };
const TORCH_FLAME_A = ['.YY.', 'YWWY', '.OO.'];
const TORCH_FLAME_B = ['..Y.', '.YWY', 'YOO.'];
const FLAME_COLOURS: Record<string, string> = { Y: '#ffd83d', W: '#fffbe0', O: '#ff9a1f' };
const XP_ORB = ['.GGG.', 'GYLYG', 'GLWLG', 'GYLYG', '.GGG.'];
const XP_COLOURS: Record<string, string> = { G: '#3f8f0c', Y: '#7fd320', L: '#b8ff3a', W: '#f4ffb0' };

/** Pixel art in several colours: one path per colour key. */
function Sprite({ rows, colours, cell }: { rows: readonly string[]; colours: Record<string, string>; cell: number }) {
  return (
    <>
      {Object.entries(colours).map(([ch, fill]) => {
        const d = pixels(rows, cell, ch);
        return d ? <path key={ch} d={d} fill={fill} /> : null;
      })}
    </>
  );
}

type BlockKind = 'grass' | 'dirt' | 'stone' | 'ore';
/** The island, as block centres (16 units per block), top layer first. */
const ISLAND: ReadonlyArray<readonly [BlockKind, number, number]> = [
  ['grass', 52, 143], ['grass', 148, 143],
  ['dirt', 52, 159], ['grass', 68, 159], ['grass', 84, 159], ['grass', 100, 159], ['grass', 116, 159], ['grass', 132, 159], ['dirt', 148, 159],
  ['stone', 68, 175], ['dirt', 84, 175], ['dirt', 100, 175], ['dirt', 116, 175], ['stone', 132, 175],
  ['stone', 84, 191], ['ore', 100, 191], ['stone', 116, 191],
];
/** Lower rows are shaded darker, as the underside of the island. */
const ISLAND_SHADE = ([[175, 0.16], [191, 0.32]] as const).map(([y, op]) => ({
  y,
  op,
  d: ISLAND.filter(([, , by]) => by === y).map(([, x]) => `M${x - 8} ${y - 8}h16v16h-16Z`).join(''),
}));

function Blocks(ids: Ids) {
  const { id, url } = ids;
  const ref = (name: string): string => `#${id(name)}`;
  return (
    <g shapeRendering="crispEdges">
      <defs>
        <g id={id('grass')}><Sprite rows={GRASS_ROWS} colours={EARTH_COLOURS} cell={1} /></g>
        <g id={id('dirt')}><Sprite rows={DIRT_BLOCK} colours={EARTH_COLOURS} cell={1} /></g>
        <g id={id('stone')}><Sprite rows={STONE_BLOCK} colours={STONE_COLOURS} cell={1} /></g>
        <g id={id('ore')}><Sprite rows={ORE_BLOCK} colours={STONE_COLOURS} cell={1} /></g>
        <g id={id('heart')}><Sprite rows={HEART_FULL} colours={HEART_COLOURS} cell={1.6} /></g>
        <g id={id('half')}><Sprite rows={HEART_HALF} colours={HEART_COLOURS} cell={1.6} /></g>
        <g id={id('xp')}><Sprite rows={XP_ORB} colours={XP_COLOURS} cell={1.3} /></g>
        <radialGradient id={id('torch')}>
          <stop offset="0" stopColor="#ffd83d" stopOpacity="0.6" />
          <stop offset="1" stopColor="#ff9a1f" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={id('xpglow')}>
          <stop offset="0" stopColor="#b8ff3a" stopOpacity="0.6" />
          <stop offset="1" stopColor="#b8ff3a" stopOpacity="0" />
        </radialGradient>
      </defs>
      <RimGlow ids={ids} name="glow" color="#6cae3a" peak={0.3} motion={{ d: 3 }} />
      {ISLAND.map(([kind, x, y]) => <use key={`${x}-${y}`} href={ref(kind)} x={x} y={y} />)}
      {ISLAND_SHADE.map((s) => <path key={s.y} d={s.d} fill="#000000" opacity={s.op} />)}
      <circle className="k-pulse" cx="52" cy="122" r="18" fill={url('torch')} style={m({ d: 0.9 })} />
      <g transform="translate(52 130.2)">
        <Sprite rows={TORCH_STICK} colours={TORCH_COLOURS} cell={1.6} />
        <g className="k-crackle" style={m({ d: 0.6 })} transform="translate(0 -7.2)"><Sprite rows={TORCH_FLAME_A} colours={FLAME_COLOURS} cell={1.6} /></g>
        <g className="k-crackle" style={m({ d: 0.6, dl: -0.3 })} transform="translate(0 -7.2)" opacity={0}><Sprite rows={TORCH_FLAME_B} colours={FLAME_COLOURS} cell={1.6} /></g>
      </g>
      {[74, 87, 100, 113].map((x, i) => (
        <use key={x} href={ref('heart')} className="p k-hop" style={m({ x, y: 34, ty: -1.4, d: 0.9, dl: -i * 0.15 })} />
      ))}
      <use href={ref('half')} className="p k-blink" style={m({ x: 126, y: 34, d: 0.8 })} />
      <g className="p k-bob" style={m({ x: 30, y: 52, ty: -4, d: 1.8 })}>
        <Sprite rows={DIAMOND} colours={GEM_COLOURS} cell={1.4} />
      </g>
      <Sparkle x={36} y={42} size={3} color="#ffffff" d={1.6} dl={-0.5} />
      <g className="p k-swing" style={m({ x: 168, y: 52, r: -8, ang: 16, d: 1.4 })}>
        <Sprite rows={PICKAXE} colours={GEM_COLOURS} cell={1.3} />
      </g>
      {([[40, 118, 3, 2.6, -0.3], [160, 120, -3, 2.9, -1.4], [28, 96, 2, 3.2, -2.2], [172, 98, -2, 2.4, -1.0]] as const).map(([x, y, tx, d, dl]) => (
        <g key={x} className="p k-rise" style={m({ x, y, tx, ty: -26, sc: 0.6, d, dl })}>
          <circle r="6" fill={url('xpglow')} />
          <use href={ref('xp')} />
        </g>
      ))}
    </g>
  );
}

// ── 18–19. Maid headdresses (blue, pink) ───────────────────────────────────
//
// A frilled lace headband over the top of the picture with a ribbon woven
// through it and a bow at one end. The blue one carries a spiked flail and
// falling droplets; the pink one is blown by gusts of wind.

const HEAD_FROM = -160;
const HEAD_TO = -20;
const HEAD_STEPS = 18;
const HEADBAND = (() => {
  const step = (HEAD_TO - HEAD_FROM) / HEAD_STEPS;
  const [ox, oy] = polar(58, HEAD_FROM);
  const chord = 2 * 58 * Math.sin(rad(step / 2));
  let lace = `M${f(ox)} ${f(oy)}`;
  for (let i = 1; i <= HEAD_STEPS; i++) {
    const [x, y] = polar(58, HEAD_FROM + step * i);
    lace += `A${f(chord / 2)} ${f(chord / 2)} 0 0 1 ${f(x)} ${f(y)}`;
  }
  const [ix, iy] = polar(54, HEAD_TO);
  const [jx, jy] = polar(54, HEAD_FROM);
  lace += `L${f(ix)} ${f(iy)}A54 54 0 0 0 ${f(jx)} ${f(jy)}Z`;
  const [a1x, a1y] = polar(57.5, HEAD_FROM);
  const [a2x, a2y] = polar(57.5, HEAD_TO);
  const [b1x, b1y] = polar(50.5, HEAD_TO);
  const [b2x, b2y] = polar(50.5, HEAD_FROM);
  const band = `M${f(a1x)} ${f(a1y)}A57.5 57.5 0 0 1 ${f(a2x)} ${f(a2y)}L${f(b1x)} ${f(b1y)}A50.5 50.5 0 0 0 ${f(b2x)} ${f(b2y)}Z`;
  let eyelets = '';
  for (let i = 1; i < HEAD_STEPS; i += 2) {
    const [x, y] = polar(61.2, HEAD_FROM + step * i);
    eyelets += `M${f(x - 0.9)} ${f(y)}a0.9 0.9 0 1 0 1.8 0a0.9 0.9 0 1 0 -1.8 0`;
  }
  return { lace, band, eyelets, weave: arcPath(54, HEAD_FROM + 3, HEAD_TO - 3) };
})();

const BOW_LOOPS = 'M0 0C-3 -7 -11 -8 -11.5 -1.5C-12 4 -4.5 4.5 0 0ZM0 0C3 -7 11 -8 11.5 -1.5C12 4 4.5 4.5 0 0Z';
const BOW_TAILS = 'M-1 1C-3 6 -5.5 10.5 -8 14L-4.2 13.4C-2.6 9.5 -1.2 5.5 1 2ZM1 1C3 6 5.5 10.5 8 14L4.2 13.4C2.6 9.5 1.2 5.5 -1 2Z';

function MaidHeaddress({ url, ribbon, dark }: Ids & { ribbon: string; dark: string }) {
  const [bx, by] = polar(57, HEAD_FROM - 2);
  return (
    <>
      <path d={HEADBAND.lace} fill="#ffffff" stroke="#cbd5e1" strokeWidth={0.6} />
      <path d={HEADBAND.eyelets} fill={dark} opacity={0.55} />
      <path d={HEADBAND.band} fill={url('band')} stroke={dark} strokeWidth={0.7} />
      <path d={HEADBAND.weave} fill="none" stroke={ribbon} strokeWidth={2.4} strokeDasharray="4.5 3.5" />
      <g transform={`translate(${f(bx)} ${f(by)}) rotate(-62) scale(1.35)`}>
        <path className="p k-swing" d={BOW_TAILS} fill={url('rib')} stroke={dark} strokeWidth={0.6} strokeLinejoin="round" style={m({ ang: 9, d: 1.9 })} />
        <path d={BOW_LOOPS} fill={url('rib')} stroke={dark} strokeWidth={0.7} strokeLinejoin="round" />
        <path d="M-6 -2.5Q-8.5 -4.5 -9.5 -1.5M6 -2.5Q8.5 -4.5 9.5 -1.5" fill="none" stroke="#ffffff" strokeOpacity={0.6} strokeWidth={0.8} strokeLinecap="round" />
        <circle r="2.3" fill={ribbon} stroke={dark} strokeWidth={0.6} />
      </g>
    </>
  );
}

function MaidDefs({ id, light, ribbon, dark }: Ids & { light: string; ribbon: string; dark: string }) {
  return (
    <defs>
      <linearGradient id={id('band')} gradientUnits="userSpaceOnUse" x1="0" y1="40" x2="0" y2="80">
        <stop offset="0" stopColor="#ffffff" />
        <stop offset="1" stopColor="#e2e8f0" />
      </linearGradient>
      <linearGradient id={id('rib')} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor={light} />
        <stop offset="0.55" stopColor={ribbon} />
        <stop offset="1" stopColor={dark} />
      </linearGradient>
    </defs>
  );
}

const FLAIL_SPIKES = (() => {
  let d = '';
  for (let k = 0; k < 10; k++) {
    const a = k * 36;
    const [l1, l2] = [rotatePt([-2.4, -7], a), rotatePt([2.4, -7], a)];
    const tip = rotatePt([0, -12.5], a);
    d += `M${f(l1[0])} ${f(l1[1])}L${f(tip[0])} ${f(tip[1])}L${f(l2[0])} ${f(l2[1])}Z`;
  }
  return d;
})();
const FLAIL_CHAIN_OVALS = [6, 16, 26].map((y) => `M-1.9 ${y}a1.9 3 0 1 0 3.8 0a1.9 3 0 1 0 -3.8 0`).join('');
const FLAIL_CHAIN_EDGES = [11, 21, 31].map((y) => `M0 ${y - 3}V${y + 3}`).join('');

function BlueMaid(ids: Ids) {
  const { id, url } = ids;
  return (
    <>
      <MaidDefs {...ids} light="#dbeafe" ribbon="#4f7df0" dark="#1e3a8a" />
      <defs>
        <radialGradient id={id('steel')} cx="0.35" cy="0.32">
          <stop offset="0" stopColor="#f1f5f9" />
          <stop offset="0.5" stopColor="#94a3b8" />
          <stop offset="1" stopColor="#1e293b" />
        </radialGradient>
        <linearGradient id={id('drop')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#e0f2fe" />
          <stop offset="1" stopColor="#3b82f6" />
        </linearGradient>
      </defs>
      <RimGlow ids={ids} name="glow" color="#3b82f6" peak={0.45} motion={{ d: 3 }} />
      <g className="p k-swing" style={m({ x: 147, y: 122, r: -18, ang: 26, d: 2.6 })}>
        <path d={FLAIL_CHAIN_OVALS} fill="none" stroke="#cbd5e1" strokeWidth={1.1} />
        <path d={FLAIL_CHAIN_EDGES} fill="none" stroke="#94a3b8" strokeWidth={1.6} strokeLinecap="round" />
        <g transform="translate(0 44)">
          <g className="p k-turn" style={m({ ang: 360, d: 7 })}>
            <path d={FLAIL_SPIKES} fill="#e2e8f0" stroke="#334155" strokeWidth={0.6} strokeLinejoin="round" />
            <circle r="8" fill={url('steel')} stroke="#0f172a" strokeWidth={0.6} />
            <circle cx="-2.6" cy="-2.8" r="1.8" fill="#ffffff" opacity={0.7} />
          </g>
        </g>
      </g>
      <MaidHeaddress {...ids} ribbon="#4f7df0" dark="#1e3a8a" />
      {([[32, 112, 4.6, -0.6], [22, 140, 5.2, -2.8], [176, 70, 4.9, -1.7], [44, 166, 5.6, -3.6]] as const).map(([x, y, d, dl]) => (
        <path key={`${x}-${y}`} className="p k-fall" d="M0 -3.5C1.6 -1 2.4 0.6 2.4 1.6A2.4 2.4 0 0 1 -2.4 1.6C-2.4 0.6 -1.6 -1 0 -3.5Z" fill={url('drop')} style={m({ x, y, tx: 0, ty: 26, ang: 0, d, dl })} />
      ))}
      <Sparkle x={26} y={50} size={4} color="#dbeafe" d={2.4} dl={-0.3} />
      <Sparkle x={182} y={110} size={3.5} color="#ffffff" d={2.9} dl={-1.4} />
      <Sparkle x={150} y={182} size={3} color="#bfdbfe" d={2.6} dl={-2.0} />
    </>
  );
}

const GUST = 'M0 0C9 -5 21 -5 27 0C31 3.5 28 9 23 7.5C19.5 6.3 20.5 2 24 2.5';

function PinkMaid(ids: Ids) {
  const { id, url } = ids;
  return (
    <>
      <MaidDefs {...ids} light="#fce7f3" ribbon="#f472b6" dark="#9d174d" />
      <defs>
        <linearGradient id={id('gust')} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#fbcfe8" stopOpacity="0" />
          <stop offset="0.6" stopColor="#fbcfe8" />
          <stop offset="1" stopColor="#ffffff" />
        </linearGradient>
      </defs>
      <RimGlow ids={ids} name="glow" color="#f472b6" peak={0.45} motion={{ d: 2.8 }} />
      {([[12, 104, 1, 12, -6, 2.6, -0.2], [22, 136, 1, 10, -4, 3.1, -1.4], [188, 90, -1, 12, 5, 2.8, -0.9], [180, 128, -1, 10, 6, 3.3, -2.2], [150, 176, -1, 12, 4, 2.9, -1.8], [30, 70, 1, 10, -5, 3.4, -2.7]] as const).map(([x, y, dir, tx, ty, d, dl]) => (
        <path key={`${x}-${y}`} className="p k-gust" d={GUST} fill="none" stroke={url('gust')} strokeWidth={1.6} strokeLinecap="round" style={m({ x, y, s: dir === 1 ? 1 : -1, tx, ty, d, dl })} />
      ))}
      <g transform={MIRROR}><MaidHeaddress {...ids} ribbon="#f472b6" dark="#9d174d" /></g>
      {([[40, 60, 22, 18, 4.2, -0.5], [164, 150, -20, 16, 4.8, -2.4], [176, 52, -18, 22, 5.1, -1.3], [26, 150, 18, 20, 4.5, -3.3]] as const).map(([x, y, tx, ty, d, dl]) => (
        <ellipse key={`${x}-${y}`} className="p k-fall" rx="2.8" ry="1.5" fill="#f9a8d4" style={m({ x, y, tx, ty, ang: 240, d, dl })} />
      ))}
      <Sparkle x={170} y={30} size={3.5} color="#fce7f3" d={2.5} dl={-0.8} />
      <Sparkle x={28} y={176} size={3} color="#ffffff" d={3.0} dl={-1.9} />
    </>
  );
}

// ── 20. Bomb ───────────────────────────────────────────────────────────────
//
// A ring of little cartoon bombs around the picture, each with a burning fuse
// and a blinking red light; blasts (flash, smoke, debris) going off in turn
// between them; a lit main fuse, a grenade pin dangling, and a black choker.

const FUSE = 'M130 58C136 50 132 42 140 37C148 32 152 40 158 33C163 27 160 22 166 18';
const STARBURST = (() => {
  let d = '';
  for (let k = 0; k < 16; k++) {
    const r = k % 2 === 0 ? 1 : k % 4 === 1 ? 0.42 : 0.55;
    const [x, y] = rotatePt([0, -r], k * 22.5);
    d += `${k ? 'L' : 'M'}${f(x * 10)} ${f(y * 10)}`;
  }
  return `${d}Z`;
})();

/** The little bombs: rim angle, distance, tilt, wobble period. */
const MINI_BOMBS: ReadonlyArray<readonly [number, number, number, number]> = [
  [-150, 66, -20, 1.5], [-96, 66, 8, 1.8], [-20, 68, 22, 1.6], [112, 67, -12, 1.9], [166, 67, -28, 1.7],
];

/** Blasts, one after another on a shared cycle: x, y, size, delay, shown when still. */
const BOMB_BLASTS: ReadonlyArray<readonly [number, number, number, number, boolean]> = [
  [30, 62, 1.6, 0, true], [174, 108, 1.4, -0.8, false], [40, 166, 1.3, -1.6, false],
];
const BLAST_CYCLE = 2.4;
const BLAST_DEBRIS: ReadonlyArray<readonly [number, number]> = [[-16, -12], [15, -10], [-4, 16], [14, 10]];

/** A black choker band along the bottom of the rim, with a sheen line and a small ring. */
const CHOKER = (() => {
  const [o1x, o1y] = polar(57, 38);
  const [o2x, o2y] = polar(57, 142);
  const [i1x, i1y] = polar(51, 142);
  const [i2x, i2y] = polar(51, 38);
  return {
    band: `M${f(o1x)} ${f(o1y)}A57 57 0 0 1 ${f(o2x)} ${f(o2y)}L${f(i1x)} ${f(i1y)}A51 51 0 0 0 ${f(i2x)} ${f(i2y)}Z`,
    sheen: arcPath(55.2, 48, 132),
  };
})();

function MiniBomb({ url, x, y, tilt, d, dl }: { url: (n: string) => string; x: number; y: number; tilt: number; d: number; dl: number }) {
  return (
    <g className="p k-swing" style={m({ x, y, r: tilt - 6, ang: 12, d, dl })}>
      <path d="M1.5 -7.5Q4 -12 8 -11.5" fill="none" stroke="#7c4a1e" strokeWidth={1.2} strokeLinecap="round" />
      <rect x="-2.6" y="-9" width="5.2" height="3.4" rx="0.8" fill="#475569" stroke="#0f172a" strokeWidth={0.5} />
      <circle r="7" fill={url('shell')} stroke="#020617" strokeWidth={0.7} />
      <ellipse cx="-2.6" cy="-2.8" rx="2.2" ry="1.4" transform="rotate(-35 -2.6 -2.8)" fill="#ffffff" opacity={0.55} />
      <circle className="k-blink" cx="2.6" cy="2.4" r="1.5" fill="#ef4444" style={m({ d: 0.7, dl: dl * 0.5 })} />
      <path className="p k-twinkle" d={sparkle(2.8)} fill="#fde047" style={m({ x: 8, y: -11.5, d: 0.3, dl })} />
    </g>
  );
}

function Bomb(ids: Ids) {
  const { id, url } = ids;
  return (
    <>
      <defs>
        <radialGradient id={id('blast')}>
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="0.3" stopColor="#fde047" />
          <stop offset="0.65" stopColor="#f97316" />
          <stop offset="1" stopColor="#b91c1c" />
        </radialGradient>
        <radialGradient id={id('smoke')}>
          <stop offset="0" stopColor="#a8a29e" stopOpacity="0.85" />
          <stop offset="1" stopColor="#57534e" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={id('spark')}>
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="0.4" stopColor="#fde047" stopOpacity="0.9" />
          <stop offset="1" stopColor="#f97316" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={id('shell')} cx="0.35" cy="0.3" r="0.8">
          <stop offset="0" stopColor="#6b7280" />
          <stop offset="0.5" stopColor="#1f2937" />
          <stop offset="1" stopColor="#030712" />
        </radialGradient>
        <linearGradient id={id('pin')} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#f1f5f9" />
          <stop offset="1" stopColor="#64748b" />
        </linearGradient>
      </defs>
      <RimGlow ids={ids} name="glow" color="#a855f7" peak={0.4} motion={{ d: 2.4 }} />
      <RimGlow ids={ids} name="heat" color="#f97316" peak={0.45} reach={70} motion={{ d: 0.9, dl: -0.4 }} />
      {BOMB_BLASTS.map(([x, y, s, dl, still]) => (
        <g key={`${x}-${y}`}>
          <circle className="p k-smoke" r="12" fill={url('smoke')} opacity={0} style={m({ x: x - 6, y: y - 4, s, d: BLAST_CYCLE, dl })} />
          <circle className="p k-smoke" r="10" fill={url('smoke')} opacity={0} style={m({ x: x + 7, y: y - 6, s, d: BLAST_CYCLE, dl: dl - 0.15 })} />
          <path className="p k-blast" d={STARBURST} fill={url('blast')} opacity={still ? 0.95 : 0} style={m({ x, y, s, r: 10, d: BLAST_CYCLE, dl })} />
          <path className="p k-blast" d={STARBURST} fill="#fffbe6" opacity={still ? 0.9 : 0} style={m({ x, y, s: f(s * 0.45), r: 30, d: BLAST_CYCLE, dl: dl - 0.05 })} />
          {BLAST_DEBRIS.map(([tx, ty]) => (
            <rect key={`${tx}-${ty}`} className="p k-debris" x="-1.2" y="-1.2" width="2.4" height="2.4" fill="#fb923c" opacity={0} style={m({ x, y, tx: f(tx * s), ty: f(ty * s), ang: 200, d: BLAST_CYCLE, dl })} />
          ))}
        </g>
      ))}
      {MINI_BOMBS.map(([a, r, tilt, d], i) => {
        const [x, y] = polar(r, a);
        return <MiniBomb key={a} url={url} x={f(x)} y={f(y)} tilt={tilt} d={d} dl={-i * 0.37} />;
      })}
      <path d={CHOKER.band} fill="#0b0b0f" stroke="#000000" strokeWidth={0.6} />
      <path d={CHOKER.sheen} fill="none" stroke="#6b7280" strokeOpacity={0.55} strokeWidth={0.7} strokeLinecap="round" />
      <circle cx="100" cy="160.5" r="3.2" fill="none" stroke={url('pin')} strokeWidth={1.4} />
      <path d={FUSE} fill="none" stroke="#3f2a1d" strokeWidth={2.6} strokeLinecap="round" />
      <path d={FUSE} fill="none" stroke="#a16207" strokeWidth={1} strokeDasharray="1.5 2" strokeLinecap="round" />
      <circle className="p k-pulse" r="8" fill={url('spark')} style={m({ x: 166, y: 18, d: 0.3 })} />
      <path className="p k-twinkle" d={sparkle(6)} fill="#fffbe6" style={m({ x: 166, y: 18, d: 0.35 })} />
      {([[8, -10, 0.9, -0.1], [-6, -12, 1.1, -0.5], [12, 2, 0.8, -0.3], [-10, -2, 1.0, -0.7]] as const).map(([tx, ty, d, dl]) => (
        <circle key={`${tx}-${ty}`} className="p k-rise" r="1.3" fill="#fde047" style={m({ x: 166, y: 18, tx, ty, sc: 0.3, d, dl })} />
      ))}
      <g className="p k-swing" style={m({ x: 64, y: 136, r: 18, ang: -16, d: 1.7 })}>
        <rect x="-1.1" y="0" width="2.2" height="14" rx="1" fill={url('pin')} stroke="#334155" strokeWidth={0.4} />
        <circle cy="21" r="7" fill="none" stroke={url('pin')} strokeWidth={2} />
        <circle cy="21" r="7" fill="none" stroke="#334155" strokeOpacity={0.6} strokeWidth={0.5} />
      </g>
    </>
  );
}

// ── 21. Chains ─────────────────────────────────────────────────────────────
//
// Heavy chains: one draped under the picture with a tag hanging from it, one
// pulled taut away to the top right like a leash, and a slow ripple of
// crimson spreading out from the rim.

const CHAIN_DRAPE = (() => {
  const pts: Pt[] = [];
  for (let t = 200; t >= -20; t -= 10) pts.push(polar(61 + 4 * Math.sin(rad((t - 200) * (180 / 220))), t));
  return smoothPath(pts);
})();
const CHAIN_LEASH = 'M141 66Q166 44 194 8';

function Chain({ d }: { d: string }) {
  return (
    <>
      <path d={d} fill="none" stroke="#1c1917" strokeWidth={4.6} strokeDasharray="7 3" strokeLinecap="round" />
      <path d={d} fill="none" stroke={'#a8a29e'} strokeWidth={3.4} strokeDasharray="7 3" strokeLinecap="round" />
      <path d={d} fill="none" stroke="#292524" strokeWidth={1.3} strokeDasharray="4 6" strokeDashoffset={-1.5} strokeLinecap="round" />
      <path d={d} fill="none" stroke="#e7e5e4" strokeWidth={0.6} strokeDasharray="3 7" strokeDashoffset={-2} strokeOpacity={0.6} />
    </>
  );
}

function Chains(ids: Ids) {
  const { id, url } = ids;
  return (
    <>
      <defs>
        <linearGradient id={id('tag')} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fef3c7" />
          <stop offset="0.5" stopColor="#d4a017" />
          <stop offset="1" stopColor="#7c5a06" />
        </linearGradient>
      </defs>
      <RimGlow ids={ids} name="glow" color="#b91c1c" peak={0.6} motion={{ d: 2.8 }} />
      {[0, 1].map((i) => (
        <circle key={i} className="p k-ripple" r="54" fill="none" stroke={i ? '#fbbf24' : '#dc2626'} strokeWidth={1.2} style={m({ x: 100, y: 100, sc: 1.45, d: 4, dl: -i * 2 })} opacity={0} />
      ))}
      <g className="p k-swing" style={m({ x: 100, y: 100, r: -2, ang: 4, d: 3.2 })}>
        <g transform="translate(-100 -100)">
          <Chain d={CHAIN_DRAPE} />
          <g className="p k-swing" style={m({ x: 100, y: 165, r: -10, ang: 20, d: 1.6 })}>
            <circle cy="2.5" r="2.6" fill="none" stroke="#d4a017" strokeWidth={1.2} />
            <path d="M-5.5 5H5.5Q7 5 7 6.5V16Q7 21 0 22Q-7 21 -7 16V6.5Q-7 5 -5.5 5Z" fill={url('tag')} stroke="#5b4204" strokeWidth={0.6} />
            <path d="M-3.5 10H3.5M-3.5 13.5H2M-2.5 17H2.5" stroke="#5b4204" strokeOpacity={0.7} strokeWidth={0.7} strokeLinecap="round" />
          </g>
        </g>
      </g>
      <Chain d={CHAIN_LEASH} />
      <circle cx="141" cy="66" r="3.4" fill="none" stroke="#d4a017" strokeWidth={1.6} />
      {([[30, 50, 2.7, -0.6], [176, 128, 3.2, -1.9], [50, 176, 2.9, -1.2]] as const).map(([x, y, d, dl]) => (
        <Sparkle key={`${x}-${y}`} x={x} y={y} size={3.5} color="#fbbf24" d={d} dl={dl} />
      ))}
      {([[60, 46, -14, 30, 5.2, -0.4], [150, 160, 12, 26, 4.6, -2.6]] as const).map(([x, y, tx, ty, d, dl]) => (
        <ellipse key={`${x}-${y}`} className="p k-fall" rx="2.8" ry="1.6" fill="#b91c1c" style={m({ x, y, tx, ty, ang: 200, d, dl })} />
      ))}
    </>
  );
}

// ── Matrix rain ────────────────────────────────────────────────────────────

/**
 * The film's glyphs: half-width katakana, numerals and a few symbols, drawn as
 * strokes in a 6 x 8 box and mirrored when used, as in the original code. They
 * are paths rather than text so they look the same on every system, with no
 * font to ship or license.
 */
const MATRIX_GLYPHS: readonly string[] = [
  'M0.5 1.5H5.5M4.5 1.5Q4.5 4.5 1 7.5M2 4.5H5.5',
  'M5 1Q3.5 4.5 0.5 6.5M3.5 3.5V7.5',
  'M3 0.5V2M0.5 2.5H5.5V4.5Q5.5 6.5 1.5 7.5',
  'M1 2H5M3 2V6.5M0.5 7H5.5',
  'M0.5 3H5.5M3.5 0.5V7.5M1 5.5L2.5 4.5',
  'M0.5 2.5H5.5V6Q5.5 7.5 4.5 7.5M2.5 0.5Q2.5 5.5 0.5 7.5',
  'M0.5 2.5H5.5M0.5 5H5.5M3 0.5V7.5',
  'M3 0.5Q2 3 0.5 4M2.5 2.5H5.5Q5.5 5.5 1.5 7.5',
  'M3 0.5Q2 2.5 0.5 3.5M2.5 2.5H5.5M3.5 2.5Q3.5 5.5 1 7.5',
  'M0.5 1.5H5.5V6.5H0.5',
  'M0.5 3H5.5M2 0.5V4.5M4.5 0.5V4.5Q4.5 6.5 2 7.5',
  'M1 1.5L2 2.5M0.5 4.5L1.5 5.5M1 7.5Q4.5 6 5.5 1.5',
  'M0.5 1.5H5.5Q5 5 1 7.5M2.5 4.5Q3.5 6 5.5 7.5',
  'M0.5 3H5.5V5.5Q5.5 7.5 4.5 7.5M3 0.5V6.5Q3 7.5 4.5 7.5',
  'M1.5 1.5L2.5 3M5 0.5Q4.5 5.5 1 7.5',
  'M0.5 3H5.5M3 0.5Q3 5.5 0.5 7.5',
  'M0.5 2.5H5.5M3 0.5V7.5M1.5 4.5L0.5 7M4.5 4.5L5.5 7',
  'M1 1.5L5 0.5M1 4L5 3M1 6.5L5 5.5',
  'M0.5 1H5.5V7H0.5M0.5 4H5.5',
  'M1.5 1H4.5M0.5 3.5H5.5Q5.5 6 1.5 7.5',
  'M1.5 0.5V4M4.5 0.5V5Q4.5 7 2.5 7.5',
  'M1 1.5L2 2.5M1 7Q4.5 6 5.5 3',
  'M3 0.5V7.5M1.5 2L3 0.5',
  'M0.5 1.5H5.5L1 7.5H5.5',
  'M0.5 1H5.5M3 1V7.5',
  'M1 1.5Q3 0.5 5 1.5L1 7.5H5.5',
  'M1 0.5H5V4H1M1 4H5V7.5H1',
  'M5 1H1.5V3.5H4.5V5.5M1 7.5H5',
  'M3 1V7M0.5 4H5.5M1.2 2L4.8 6M4.8 2L1.2 6',
];

const MATRIX_TRAIL: ReadonlyArray<readonly [string, number, number]> = [
  ['#eafff0', 1, 1.4],
  ['#a6ffb5', 0.95, 1.1],
  ['#3dff6e', 0.88, 1.05],
  ['#00e63c', 0.78, 1],
  ['#00cc36', 0.66, 1],
  ['#00a82c', 0.54, 1],
  ['#008a24', 0.42, 1],
  ['#00701c', 0.3, 1],
];

const MATRIX_PITCH = 12.5;
/** Glyph size relative to its 6 x 8 box. */
const MATRIX_SCALE = 1.2;
/** The trail cells whose glyph keeps changing, and how long each glyph stays. */
const MATRIX_SWAP_CELLS: readonly number[] = [1, 3];
const MATRIX_SWAP_SECONDS = 0.3;

interface MatrixColumn {
  x: number;
  cells: readonly number[];
  /** The glyph each changing cell turns into (see MATRIX_SWAP_CELLS). */
  swap: readonly number[];
  d: number;
  dl: number;
}

/** A fixed pseudo-random stream, so the rain is the same on every render and instance. */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MATRIX_COLUMNS: readonly MatrixColumn[] = (() => {
  const rnd = seeded(1999);
  const pick = (): number => Math.floor(rnd() * MATRIX_GLYPHS.length);
  return Array.from({ length: 12 }, (_, i) => {
    const d = f(2.4 + rnd() * 2.4);
    return {
      x: f(16 + i * 15.2),
      cells: MATRIX_TRAIL.map(pick),
      swap: MATRIX_SWAP_CELLS.map(pick),
      d,
      dl: f(-rnd() * d),
    };
  });
})();

function Matrix(ids: Ids) {
  const { id, url } = ids;
  return (
    <>
      <defs>
        <clipPath id={id('ring')}>
          <path clipRule="evenodd" d="M100 5A95 95 0 1 1 99.99 5ZM100 52A48 48 0 1 0 100.01 52Z" />
        </clipPath>
        {MATRIX_GLYPHS.map((d, i) => (
          <path key={i} id={id(`g${i}`)} d={d} transform={`matrix(${-MATRIX_SCALE} 0 0 ${MATRIX_SCALE} ${f(6 * MATRIX_SCALE)} 0)`} fill="none" strokeLinecap="round" strokeLinejoin="round" />
        ))}
      </defs>
      <RimGlow ids={ids} name="glow" color="#00ff41" peak={0.5} reach={72} motion={{ d: 2.6 }} />
      <g clipPath={url('ring')}>
        {MATRIX_COLUMNS.map((col) => (
          <g key={col.x} className="p k-drip" style={m({ x: col.x, y: -6, ty: 214, d: col.d, dl: col.dl })}>
            {MATRIX_TRAIL.map(([color, opacity, width], k) => {
              const y = -(k + 1) * MATRIX_PITCH;
              const glyph = at(col.cells, k);
              const swapAt = MATRIX_SWAP_CELLS.indexOf(k);
              if (swapAt < 0) {
                return <use key={k} href={`#${id(`g${glyph}`)}`} y={y} stroke={color} strokeWidth={width} opacity={opacity} />;
              }
              // Two copies take turns; each cell runs a little off the others.
              const d = f(MATRIX_SWAP_SECONDS * 2);
              const dl = f(-(col.d / 7) * (swapAt + 1));
              return (
                <g key={k}>
                  <use href={`#${id(`g${glyph}`)}`} y={y} stroke={color} strokeWidth={width} opacity={opacity} className="k-glyph" style={m({ d, dl })} />
                  <use href={`#${id(`g${at(col.swap, swapAt)}`)}`} y={y} stroke={color} strokeWidth={width} opacity={0} className="k-glyph" style={m({ d, dl: f(dl - MATRIX_SWAP_SECONDS) })} />
                </g>
              );
            })}
          </g>
        ))}
      </g>
      <circle cx="100" cy="100" r="51.5" fill="none" stroke="#00ff41" strokeWidth={1.2} strokeOpacity={0.75} className="k-pulse" style={m({ d: 1.8 })} />
    </>
  );
}

// ── 22. BlueGirl & RedGirl ─────────────────────────────────────────────────
//
// Two original character frames. BlueGirl: long teal twin tails streaming down
// either side of the picture, tied with ribbons, and a teal necktie over a grey
// collar below it. RedGirl: a red fringe along the top, an ahoge curling up
// from it, two funnel-shaped curls (drills) hanging at the sides and a nervous sweat drop.

/** One twin tail, drawn for the left side relative to its tie at (66,56). */
const TWIN_TAIL = 'M66 54C44 56 22 90 24 132C26 160 30 180 34 196C44 188 50 165 49 140C48 118 46 98 50 80C54 70 60 64 66 56Z';
const TWIN_TAIL_STRANDS = 'M52 70C38 92 36 122 40 152M44 80C32 104 32 132 33 168M58 64C48 84 44 104 46 126';
const TWIN_TAIL_SHINE = 'M40 84C32 106 31 132 34 158';

function BlueGirlTail({ url, mirror, d, dl }: Ids & { mirror: boolean; d: number; dl: number }) {
  const tail = (
    <g className="p k-swing" style={m({ x: 66, y: 56, ang: mirror ? -5 : 5, d, dl })}>
      <g transform="translate(-66 -56)">
        <path d={TWIN_TAIL} fill={url('hair')} stroke="#0f766e" strokeWidth={0.8} strokeLinejoin="round" />
        <path d={TWIN_TAIL_STRANDS} fill="none" stroke="#0d9488" strokeOpacity={0.55} strokeWidth={0.9} strokeLinecap="round" />
        <path d={TWIN_TAIL_SHINE} fill="none" stroke="#ffffff" strokeOpacity={0.55} strokeWidth={1.6} strokeLinecap="round" />
        <rect x="58" y="49" width="16" height="9" rx="4.5" transform="rotate(-38 66 53)" fill="#475569" stroke="#0f172a" strokeWidth={0.6} />
        <circle cx="66" cy="53" r="2" fill="#ef4444" />
      </g>
    </g>
  );
  return mirror ? <g transform={MIRROR}>{tail}</g> : tail;
}

function BlueGirl(ids: Ids) {
  const { id, url } = ids;
  return (
    <>
      <defs>
        <linearGradient id={id('hair')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#5eead4" />
          <stop offset="0.55" stopColor="#2dd4bf" />
          <stop offset="1" stopColor="#0891b2" />
        </linearGradient>
        <linearGradient id={id('tie')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#5eead4" />
          <stop offset="1" stopColor="#0d9488" />
        </linearGradient>
      </defs>
      <RimGlow ids={ids} name="glow" color="#2dd4bf" peak={0.4} motion={{ d: 3 }} />
      <BlueGirlTail {...ids} mirror={false} d={3.2} dl={-0.4} />
      <BlueGirlTail {...ids} mirror d={3.6} dl={-1.8} />
      <g className="p k-swing" style={m({ x: 100, y: 156, ang: 3, d: 2.8, dl: -0.6 })}>
        <path d="M-24 -6L-2 -1L-8 12Z" fill="#cbd5e1" stroke="#64748b" strokeWidth={0.7} strokeLinejoin="round" />
        <path d="M24 -6L2 -1L8 12Z" fill="#e2e8f0" stroke="#64748b" strokeWidth={0.7} strokeLinejoin="round" />
        <path d="M-4 -1H4L6 7H-6Z" fill={url('tie')} stroke="#0f766e" strokeWidth={0.7} strokeLinejoin="round" />
        <path d="M-6 7H6L11 30L0 40L-11 30Z" fill={url('tie')} stroke="#0f766e" strokeWidth={0.7} strokeLinejoin="round" />
        <path d="M-2 10L-5 28" fill="none" stroke="#ffffff" strokeOpacity={0.5} strokeWidth={1.3} strokeLinecap="round" />
        <path d="M-7.6 16.5H7.6M-8.8 21.5H8.8" fill="none" stroke="#0f172a" strokeWidth={1.7} strokeLinecap="round" />
      </g>
      <Sparkle x={22} y={40} size={4} color="#ccfbf1" d={2.4} dl={-0.3} />
      <Sparkle x={182} y={72} size={3.5} color="#ffffff" d={2.9} dl={-1.4} />
      <Sparkle x={168} y={170} size={3} color="#99f6e4" d={2.6} dl={-2.0} />
    </>
  );
}

/** The red fringe: a crescent hugging the top of the rim, thickest at the crown. */
const RED_FRINGE = (() => {
  const pts: Pt[] = [];
  for (let a = -168; a <= -12; a += 12) {
    pts.push(polar(49 + 11 * Math.sin((Math.PI * (a + 168)) / 156), a));
  }
  const [bx, by] = polar(49, -168);
  return `${smoothPath(pts)}A49 49 0 0 0 ${f(bx)} ${f(by)}Z`;
})();
const RED_FRINGE_SHINE = (() => {
  const pts: Pt[] = [];
  for (let a = -150; a <= -85; a += 13) pts.push(polar(55.5, a));
  return smoothPath(pts);
})();
const AHOGE = 'M100 50C98 40 106 36 104 28C103 22 109 20 112 24C115 28 110 31 107 29';
/** A funnel-shaped curl hanging from its root at the origin: wide at the top, tapering to a hooked tip. */
const DRILL_CONE = 'M-15 0C-15 -13 15 -13 15 0C14 20 8 44 2 60C0 63 -4 62 -3 58C-8 44 -14 20 -15 0Z';
/** Spiral bands winding down the funnel (each a slanted arc, narrowing with it). */
const DRILL_BANDS = [8, 19, 30, 41, 51].map((y) => {
  const w = 15 * (1 - y / 62);
  return `M${f(-w)} ${y}Q0 ${f(y + 8)} ${f(w)} ${f(y - 5)}`;
}).join('');
const DRILL_SHINE = 'M-10 -4C-12 8 -9 24 -4 40';

function RedDrill({ url, mirror, d, dl }: Ids & { mirror: boolean; d: number; dl: number }) {
  const curl = (
    <g className="p k-swing" style={m({ x: 42, y: 64, r: 20, s: 1.4, ang: mirror ? -6 : 6, d, dl })}>
      <path d={DRILL_CONE} fill={url('hair')} stroke="#7f1d1d" strokeWidth={0.8} strokeLinejoin="round" />
      <path d={DRILL_BANDS} fill="none" stroke="#991b1b" strokeOpacity={0.7} strokeWidth={1.3} strokeLinecap="round" />
      <path d={DRILL_SHINE} fill="none" stroke="#ffffff" strokeOpacity={0.5} strokeWidth={1.6} strokeLinecap="round" />
      <circle cx="12" cy="-6" r="2.3" fill="#1e293b" stroke="#0f172a" strokeWidth={0.4} />
    </g>
  );
  return mirror ? <g transform={MIRROR}>{curl}</g> : curl;
}

function RedGirl(ids: Ids) {
  const { id, url } = ids;
  return (
    <>
      <defs>
        <radialGradient id={id('hair')} cx="0.35" cy="0.3" r="0.8">
          <stop offset="0" stopColor="#fb7185" />
          <stop offset="0.55" stopColor="#ef4444" />
          <stop offset="1" stopColor="#b91c1c" />
        </radialGradient>
        <linearGradient id={id('fringe')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#f87171" />
          <stop offset="1" stopColor="#dc2626" />
        </linearGradient>
        <linearGradient id={id('drop')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#e0f2fe" />
          <stop offset="1" stopColor="#60a5fa" />
        </linearGradient>
      </defs>
      <RimGlow ids={ids} name="glow" color="#ef4444" peak={0.4} motion={{ d: 2.8 }} />
      <RedDrill {...ids} mirror={false} d={2.9} dl={-0.5} />
      <RedDrill {...ids} mirror d={3.3} dl={-1.7} />
      <path d={RED_FRINGE} fill={url('fringe')} stroke="#7f1d1d" strokeWidth={0.8} strokeLinejoin="round" />
      <path d={RED_FRINGE_SHINE} fill="none" stroke="#ffffff" strokeOpacity={0.5} strokeWidth={1.4} strokeLinecap="round" />
      <g className="p k-swing" style={m({ x: 100, y: 50, ang: 10, d: 2.2, dl: -0.9 })}>
        <path d={AHOGE} transform="translate(-100 -50)" fill="none" stroke="#7f1d1d" strokeWidth={4.6} strokeLinecap="round" />
        <path d={AHOGE} transform="translate(-100 -50)" fill="none" stroke="#ef4444" strokeWidth={3} strokeLinecap="round" />
      </g>
      <path className="p k-fall" d="M0 -3.5C1.6 -1 2.4 0.6 2.4 1.6A2.4 2.4 0 0 1 -2.4 1.6C-2.4 0.6 -1.6 -1 0 -3.5Z" fill={url('drop')} style={m({ x: 146, y: 64, tx: 2, ty: 22, ang: 0, d: 3.4, dl: -0.8 })} />
      <Sparkle x={24} y={128} size={4} color="#fecaca" d={2.5} dl={-0.6} />
      <Sparkle x={178} y={116} size={3.5} color="#ffffff" d={2.9} dl={-1.5} />
      <Sparkle x={150} y={176} size={3} color="#fca5a5" d={2.7} dl={-2.1} />
    </>
  );
}

// ── Registry ───────────────────────────────────────────────────────────────

const ART: Record<ArtFrame, (ids: Ids) => ReactElement> = {
  angel: Angel,
  demon: Demon,
  thunder: Thunder,
  storm: Storm,
  phoenix: Phoenix,
  royal: Royal,
  neko: Neko,
  frost: Frost,
  cosmos: Cosmos,
  butterflies: Butterflies,
  spirit: Spirit,
  cyber: Cyber,
  thorns: Thorns,
  horns: Horns,
  pixel: Pixel,
  glitch: Glitch,
  blocks: Blocks,
  bluemaid: BlueMaid,
  pinkmaid: PinkMaid,
  bomb: Bomb,
  chains: Chains,
  matrixrain: Matrix,
  bluegirl: BlueGirl,
  redgirl: RedGirl,
};

/**
 * One elaborate frame. Absolutely positioned at twice the size of its
 * (relatively positioned) parent and centred on it, so it never affects layout.
 */
export function AvatarFrameArt({ frame, motion = 'always' }: { frame: ArtFrame; motion?: 'always' | 'hover' }) {
  const uid = `afa${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const ids: Ids = {
    id: (name) => `${uid}-${name}`,
    url: (name) => `url(#${uid}-${name})`,
  };
  const Scene = ART[frame];
  return (
    <svg className="afa" data-frame={frame} data-motion={motion} viewBox="0 0 200 200" aria-hidden="true" focusable="false">
      <Scene {...ids} />
    </svg>
  );
}

// Turns ten seconds of measurements into a score. Pure: no DOM, testable in Node.
import { median, mean, sd } from './signals.js';

export const WINDOW = 10000;     // measured after each answer
export const PRE = 8000;         // calm reference just before it
export const CHANNELS = {
  // floor: smallest spread treated as meaningful. rel: same, as a share of the average.
  hr:    { label: 'Heart rate',     floor: 2,     rel: 0,   board: .25, webcam: .16 },
  amp:   { label: 'Pulse strength', floor: .08,   rel: 0,   board: .25, webcam: 0 },
  blink: { label: 'Blinking',       floor: 5,     rel: .2,  board: .10, webcam: .17 },
  eyes:  { label: 'Eye movement',   floor: .008,  rel: .25, board: .10, webcam: .17 },
  brow:  { label: 'Brows',          floor: .006,  rel: .25, board: .10, webcam: .17 },
  mouth: { label: 'Mouth',          floor: .010,  rel: .25, board: .10, webcam: .17 },
  head:  { label: 'Head movement',  floor: .015,  rel: .25, board: .10, webcam: .16 },
};
const MAX_Z = 5;

const between = (a, t0, t1) => a.filter(x => x.t >= t0 && x.t < t1);
const smooth = (a, n) => a.map((_, i) => median(a.slice(Math.max(0, i - n), i + n + 1)));
const spread = a => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length * .9)] - s[Math.floor(s.length * .1)];
};

export function countBlinks(frames) {
  const open = median(frames.map(f => f.ear)), cut = open * .72;
  let n = 0, since = null;
  for (const f of frames) {
    if (f.ear < cut) since ??= f.t;
    else if (since !== null) { if (f.t - since < 700) n++; since = null; }
  }
  return n;
}

// data: {frames, hr:[{t,bpm}], beats:[{t,amp}]}
// Returns {values, coverage}. A value is null when that channel had no signal.
export function measure(data, t0, t1 = t0 + WINDOW) {
  const secs = (t1 - t0) / 1000;
  const f = between(data.frames, t0, t1).filter(x => x.ok);
  // Share of the window, in quarter-second slots, with a usable face.
  const slots = new Set(f.map(x => Math.floor((x.t - t0) / 250)));
  const coverage = slots.size / Math.ceil((t1 - t0) / 250);
  const v = Object.fromEntries(Object.keys(CHANNELS).map(k => [k, null]));

  if (coverage >= .7 && f.length >= 40) {
    v.blink = countBlinks(f) * 60 / secs;
    const cut = median(f.map(x => x.ear)) * .8, open = f.filter(x => x.ear > cut);
    if (open.length > 20) v.eyes = sd(smooth(open.map(x => x.gx), 2)) + sd(smooth(open.map(x => x.gy), 2));
    v.brow = spread(smooth(f.map(x => x.brow), 3)) + spread(smooth(f.map(x => x.furrow), 3));
    v.mouth = spread(smooth(f.map(x => x.lip), 3)) + spread(smooth(f.map(x => x.mouthW), 3));
    const nx = smooth(f.map(x => x.nx), 3), ny = smooth(f.map(x => x.ny), 3);
    let path = 0;
    for (let i = 3; i < nx.length; i += 3) path += Math.hypot(nx[i] - nx[i - 3], ny[i] - ny[i - 3]);
    v.head = path / secs;
  }
  const h1 = between(data.hr, t0, t1), h0 = between(data.hr, t0 - PRE, t0);
  if (h1.length >= 3 && h0.length >= 3) v.hr = mean(h1.map(x => x.bpm)) - mean(h0.map(x => x.bpm));
  const a1 = between(data.beats, t0, t1), a0 = between(data.beats, t0 - PRE, t0);
  if (a1.length >= 4 && a0.length >= 4) v.amp = median(a1.map(x => x.amp)) / median(a0.map(x => x.amp)) - 1;
  return { values: v, coverage };
}

// Overlapping windows across the calm period give each channel's usual range.
export function buildBaseline(data, start, end) {
  const wins = [];
  for (let t = start + PRE; t + WINDOW <= end; t += 2000) wins.push(measure(data, t).values);
  const base = {};
  for (const [k, c] of Object.entries(CHANNELS)) {
    const x = wins.map(w => w[k]).filter(Number.isFinite);
    if (x.length < 3) continue;
    const m = mean(x);
    base[k] = { mean: m, sd: Math.max(sd(x), c.floor, Math.abs(m) * c.rel) };
  }
  return base;
}

// How far one answer sits from calm. Both directions count, because people differ:
// some blink more under pressure, some freeze. A stronger pulse is not counted.
export function reaction(m, base, mode) {
  let sum = 0, weight = 0;
  const parts = [];
  for (const [k, c] of Object.entries(CHANNELS)) {
    const x = m.values[k];
    if (!c[mode] || !base[k] || !Number.isFinite(x)) continue;
    const dev = (x - base[k].mean) / base[k].sd;
    const z = Math.min(MAX_Z, k === 'amp' ? Math.max(0, -dev) : Math.abs(dev));
    parts.push({ key: k, label: c.label, z, dev, value: x, usual: base[k].mean });
    sum += z * c[mode]; weight += c[mode];
  }
  parts.sort((a, b) => b.z * CHANNELS[b.key][mode] - a.z * CHANNELS[a.key][mode]);
  // Below half the total weight there is too little signal to say anything.
  return { score: weight >= .5 ? sum / weight : null, parts };
}

// Compares practice truths with practice lies.
export function calibrate(truths, lies) {
  const t = truths.filter(Number.isFinite), l = lies.filter(Number.isFinite);
  if (t.length < 2 || l.length < 2) return { ok: false, reason: 'signal' };
  const mt = mean(t), ml = mean(l), gap = ml - mt;
  const noise = Math.sqrt((sd(t) ** 2 + sd(l) ** 2) / 2);
  return { ok: gap >= .35 && gap >= noise, reason: 'overlap', truth: mt, lie: ml, gap, noise };
}

export function verdict(score, cal) {
  if (!Number.isFinite(score)) return { kind: 'none', position: null };
  if (!cal.ok) return { kind: 'nocal', position: null };
  const position = (score - cal.truth) / cal.gap;  // 0 = practice truths, 1 = practice lies
  return { kind: position < .35 ? 'truth' : position > .65 ? 'lie' : 'unclear', position };
}

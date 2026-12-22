// Hand maths with no DOM access, so it can be tested on its own.
const d3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));

export const PINCH_ON = 0.42;   // thumb-to-index gap, in palm widths
export const PINCH_OFF = 0.62;  // wider than ON so a held pinch does not flicker

// w: 21 world landmarks (metres). Works at any distance from the camera.
export function readHand(w) {
  const palm = d3(w[5], w[17]) || 1e-6;
  const curled = (tip, pip) => d3(w[tip], w[0]) < d3(w[pip], w[0]) * 1.02;
  const curls = [curled(8, 6), curled(12, 10), curled(16, 14), curled(20, 18)];
  return { gap: d3(w[4], w[8]) / palm, fist: curls.every(Boolean) };
}

// One Euro filter: steady when the hand is still, quick when it moves.
export class OneEuro {
  constructor(minCutoff = 1.3, beta = 0.012) { this.mc = minCutoff; this.beta = beta; this.x = null; this.dx = 0; }
  static alpha(cutoff, dt) { const r = 2 * Math.PI * cutoff * dt; return r / (r + 1); }
  next(v, dt) {
    if (this.x === null) { this.x = v; return v; }
    dt = Math.min(Math.max(dt, 0.001), 0.2);
    this.dx += OneEuro.alpha(1, dt) * ((v - this.x) / dt - this.dx);
    this.x += OneEuro.alpha(this.mc + this.beta * Math.abs(this.dx), dt) * (v - this.x);
    return this.x;
  }
}

// The middle 70% of the camera view covers the whole screen, so edges are reachable.
export function toScreen(p, W, H) {
  const m = 0.15, c = v => Math.min(1, Math.max(0, v));
  return { x: c((1 - p.x - m) / (1 - 2 * m)) * W, y: c((p.y - m) / (1 - 2 * m)) * H };
}

// Pinch and fist state for one hand. Returns 'open' | 'pinch' | 'fist'.
export class GripState {
  constructor() { this.grip = 'open'; this.want = 'open'; this.n = 0; this.since = 0; }
  update({ gap, fist }, t) {
    let want = this.grip;
    if (this.grip === 'open') want = fist ? 'fist' : gap < PINCH_ON ? 'pinch' : 'open';
    else if (this.grip === 'pinch') {
      // Closing a fist passes through a pinch, so allow a short upgrade window.
      if (fist && t - this.since < 220) want = 'fist';
      else if (gap > PINCH_OFF) want = 'open';
    } else if (!fist) want = 'open';
    if (want === this.grip) { this.n = 0; return this.grip; }
    this.n = want === this.want ? this.n + 1 : 1;
    this.want = want;
    if (this.n >= 2) { this.grip = want; this.since = t; this.n = 0; }
    return this.grip;
  }
}

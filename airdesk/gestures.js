// Hand maths with no DOM access, so it can be tested on its own.
const d3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const pct = (list, p) => { const s = [...list].sort((a, b) => a - b); return s[Math.round((s.length - 1) * p)]; };

// Used until someone calibrates. gap is in palm widths; box is the part of the camera view that maps to the screen.
export const DEFAULT_CAL = { v: 1, open: 1.3, pinch: 0.15, fist: 1.02, box: { l: 0.15, r: 0.85, t: 0.15, b: 0.85 } };

export function validCal(c) {
  const n = Number.isFinite, b = c?.box;
  return !!(c?.v === 1 && n(c.open) && n(c.pinch) && n(c.fist) && c.open - c.pinch > 0.25 && b && [b.l, b.r, b.t, b.b].every(n) && b.r - b.l > 0.2 && b.b - b.t > 0.15);
}

// sens runs from 1 (firm pinch needed) to 5 (light pinch is enough). off > on, so a held pinch does not flicker.
export function thresholds(cal, sens = 3) {
  const span = cal.open - cal.pinch, on = cal.pinch + span * (0.06 + 0.07 * sens);
  return { on, off: on + span * 0.18, fist: cal.fist };
}

// w: 21 world landmarks (metres), so readings hold at any distance from the camera.
export function readHand(w) {
  const palm = d3(w[5], w[17]) || 1e-6;
  const reach = (tip, pip) => d3(w[tip], w[0]) / (d3(w[pip], w[0]) || 1e-6);
  return { gap: d3(w[4], w[8]) / palm, curl: Math.max(reach(8, 6), reach(12, 10), reach(16, 14), reach(20, 18)) };
}

// One Euro filter: steady when the hand is still, quick when it moves.
export class OneEuro {
  constructor(minCutoff = 1.2, beta = 0.012) { this.mc = minCutoff; this.beta = beta; this.x = null; this.dx = 0; }
  static alpha(cutoff, dt) { const r = 2 * Math.PI * cutoff * dt; return r / (r + 1); }
  next(v, dt) {
    if (this.x === null) { this.x = v; return v; }
    dt = clamp(dt, 0.001, 0.2);
    this.dx += OneEuro.alpha(1.5, dt) * ((v - this.x) / dt - this.dx);
    this.x += OneEuro.alpha(this.mc + this.beta * Math.abs(this.dx), dt) * (v - this.x);
    return this.x;
  }
}

// The camera view is mirrored so the cursor moves the same way as the hand.
export function toScreen(p, W, H, box) {
  return { x: clamp((box.r - p.x) / (box.r - box.l), 0, 1) * W, y: clamp((p.y - box.t) / (box.b - box.t), 0, 1) * H };
}

// Pinch and fist state for one hand: 'open' | 'pinch' | 'fist'.
export class GripState {
  constructor() { this.grip = "open"; this.want = "open"; this.n = 0; this.since = 0; }
  update({ gap, curl }, t, th) {
    const fist = curl < th.fist, stillFist = curl < th.fist + 0.08;
    let want = this.grip;
    if (this.grip === "open") want = fist ? "fist" : gap < th.on ? "pinch" : "open";
    else if (this.grip === "pinch") {
      // Closing a fist passes through a pinch, so allow a short upgrade window.
      if (fist && t - this.since < 220) want = "fist";
      else if (gap > th.off) want = "open";
    } else if (!stillFist) want = "open";
    if (want === this.grip) { this.n = 0; return this.grip; }
    this.n = want === this.want ? this.n + 1 : 1;
    this.want = want;
    if (this.n >= 2) { this.grip = want; this.since = t; this.n = 0; }
    return this.grip;
  }
}

// Page scrolling with a grip, a speed setting and a glide. pos is kept as a decimal so slow moves are not lost.
export class Scroll {
  constructor() { this.pos = 0; this.max = 0; this.vel = 0; this.goal = null; this.log = null; }
  grab(y, t) { this.vel = 0; this.goal = null; this.log = [{ y, t }]; }
  drag(y, t, gain) {
    if (!this.log) return;
    this.set(this.pos + (this.log.at(-1).y - y) * gain); this.log.push({ y, t });
    while (this.log.length > 2 && t - this.log[0].t > 110) this.log.shift();
  }
  // The last moments are ignored because opening the fingers nudges the hand.
  release(t, gain) {
    const l = this.log; this.log = null; if (!l || l.length < 3) return;
    const a = l[0], b = l[Math.max(1, l.length - 3)], dt = b.t - a.t;
    if (t - l.at(-1).t > 120 || dt < 12) return;
    const v = (a.y - b.y) / dt * gain; if (Math.abs(v) > 0.12) this.vel = clamp(v, -6, 6);
  }
  by(d) { this.vel = 0; this.goal = clamp((this.goal ?? this.pos) + d, 0, this.max); }
  set(p) { this.pos = clamp(p, 0, this.max); if (this.pos !== p) this.vel = 0; }
  // Advances the glide by dt milliseconds. Returns true while moving.
  step(dt) {
    if (this.log) return true;
    if (this.goal !== null) {
      this.pos += (this.goal - this.pos) * (1 - Math.exp(-dt / 90));
      if (Math.abs(this.goal - this.pos) < 0.5) { this.pos = this.goal; this.goal = null; }
      return true;
    }
    if (!this.vel) return false;
    const k = Math.exp(-dt / 420), d = this.vel * 420 * (1 - k); this.vel *= k; this.set(this.pos + d);
    if (Math.abs(this.vel) < 0.015) this.vel = 0;
    return true;
  }
}

// Works out one person's settings from four short poses. Time only counts while the pose looks right.
export const STEPS = ["open", "pinch", "fist", "reach"];
export class Calibrator {
  constructor(t) { this.i = 0; this.m = {}; this.begin(t); }
  get step() { return STEPS[this.i] || "done"; }
  begin(t) { this.t0 = this.last = t; this.held = 0; this.s = []; this.progress = 0; }
  next(t) { this.i++; this.begin(t); }
  skip(t) { if (this.step !== "done") this.next(t); }
  slow(t) { return t - this.t0 > 9000; }
  // r: { gap, curl, x, y } with x and y as raw camera positions, or null when no hand is visible.
  feed(r, t) {
    const dt = clamp(t - this.last, 0, 250), step = this.step, m = this.m; this.last = t;
    if (step === "done" || t - this.t0 < 700) return step; // time to read the instruction and change pose
    if (step === "reach") {
      if (r) { this.s.push(r); this.held += dt; }
      if (this.s.length > 5) {
        const X = this.s.map(p => p.x), Y = this.s.map(p => p.y);
        const b = { l: pct(X, 0.04), r: pct(X, 0.96), t: pct(Y, 0.04), b: pct(Y, 0.96) };
        this.progress = Math.min(1, this.held / 4500, (b.r - b.l) / 0.24, (b.b - b.t) / 0.18);
        if (this.progress >= 1) { m.box = b; this.next(t); }
      }
      return this.step;
    }
    const ok = r && (step === "open" ? r.gap > 0.65 && r.curl > 1.12
      : step === "pinch" ? r.gap < (m.open?.gap ?? DEFAULT_CAL.open) * 0.5
      : r.curl < Math.min(1.08, (m.pinch?.curl ?? 1.2) - 0.06));
    if (ok) { this.held += dt; this.s.push(r); }
    else { this.held = Math.max(0, this.held - dt * 1.5); if (!this.held) this.s = []; }
    this.progress = Math.min(1, this.held / 1100);
    if (this.progress >= 1) {
      const late = this.s.slice(Math.floor(this.s.length / 3)); // the first moments are still settling
      m[step] = { gap: pct(late.map(p => p.gap), 0.5), curl: pct(late.map(p => p.curl), 0.5) }; this.next(t);
    }
    return this.step;
  }
  result() {
    const m = this.m, d = DEFAULT_CAL, out = { ...d, box: { ...d.box } };
    if (m.open) out.open = m.open.gap;
    if (m.pinch) out.pinch = m.pinch.gap;
    if (out.open - out.pinch < 0.35) out.open = out.pinch + 0.35;
    if (m.fist) { const other = Math.min(m.open?.curl ?? 1.3, m.pinch?.curl ?? 1.2); out.fist = clamp(m.fist.curl + (other - m.fist.curl) * 0.45, 0.75, 1.2); }
    if (m.box) {
      const fit = (a, b, min) => { // slightly inside the reach, so screen edges need no stretching
        const c = (a + b) / 2, h = Math.max(min, (b - a) * 0.92) / 2, k = clamp(c, h + 0.01, 0.99 - h); return [k - h, k + h];
      };
      const [l, r] = fit(m.box.l, m.box.r, 0.3), [t, b] = fit(m.box.t, m.box.b, 0.24); out.box = { l, r, t, b };
    }
    return out;
  }
}

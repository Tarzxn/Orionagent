// Hand maths with no DOM access, so it can be tested on its own.
const d3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const pct = (list, p) => { const s = [...list].sort((a, b) => a - b); return s[Math.round((s.length - 1) * p)]; };

// Used until someone calibrates. gap is in palm widths; box is the part of the camera view that maps to the screen.
export const DEFAULT_CAL = { v: 2, open: 1.3, pinch: 0.15, fist: 1.02, box: { l: 0.15, r: 0.85, t: 0.15, b: 0.85 } };

export function validCal(c) {
  const n = Number.isFinite, b = c?.box;
  return !!(c?.v === 2 && n(c.open) && n(c.pinch) && n(c.fist) && c.open - c.pinch > 0.25 && b && [b.l, b.r, b.t, b.b].every(n) && b.r - b.l > 0.2 && b.b - b.t > 0.15);
}

// sens runs from 1 (firm pinch needed) to 5 (light pinch is enough). off > on, so a held pinch does not flicker.
export function thresholds(cal, sens = 3) {
  const span = cal.open - cal.pinch, on = cal.pinch + span * (0.06 + 0.07 * sens);
  return { on, off: on + span * 0.12, fist: cal.fist, tight: cal.pinch, span };
}

// w: 21 world landmarks (metres). lm: the same points in the camera picture.
// Depth is a guess, so a pinch must look closed both in 3D and in the flat picture. The wider reading wins.
export function readHand(w, lm, aspect = 4 / 3) {
  const flat = (a, b) => Math.hypot((lm[a].x - lm[b].x) * aspect, lm[a].y - lm[b].y);
  const palm = d3(w[5], w[17]) || 1e-6, size = flat(0, 9), scale = Math.max(flat(5, 17), size * 0.7, 1e-6);
  const reach = (tip, pip) => d3(w[tip], w[0]) / (d3(w[pip], w[0]) || 1e-6);
  return { gap: Math.max(d3(w[4], w[8]) / palm, flat(4, 8) / scale), curl: Math.max(reach(8, 6), reach(12, 10), reach(16, 14), reach(20, 18)), size };
}

// How careful to be, from 1 (quick) to 5 (strict). Times in ms; speed in picture heights per second.
export function guardLevel(n = 3) {
  const at = (...v) => v[n - 1];
  return { hold: at(30, 45, 60, 90, 125), arm: at(80, 140, 200, 300, 450), dwell: at(0, 60, 110, 160, 240), speed: at(9, 2, 1.3, 1, 0.7) };
}

// Why a hand should not control anything, or null when it is fine to use.
export function problem(lm, size, score = 1) {
  if (score < 0.75) return "unsure";
  if (size < 0.07) return "far";
  const inside = (i, m) => lm[i].x > m && lm[i].x < 1 - m && lm[i].y > m && lm[i].y < 1 - m;
  if (![4, 5, 8, 9, 17].every(i => inside(i, 0.005)) || !inside(0, -0.12)) return "edge";
  // Hands resting, typing or hanging point sideways past level, or down.
  if (lm[0].y - lm[9].y < Math.abs(lm[0].x - lm[9].x) * 0.12) return "down";
  return null;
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
// A hand must first be seen open and usable for a moment (armed), so one that appears half closed does nothing.
export class GripState {
  constructor() { this.grip = "open"; this.want = "open"; this.from = 0; this.since = 0; this.armed = false; this.ready = false; this.arming = 0; this.bad = null; this.openFrom = null; this.low = 0; this.high = Infinity; this.last = 0; }
  // issue: from problem(). speed: picture heights per second.
  update({ gap, curl }, t, th, g, issue = null, speed = 0) {
    const dt = Math.min(100, t - this.last); this.last = t;
    const fist = curl < th.fist, loose = curl > th.fist + 0.08, open = gap > th.off && loose;
    this.bad = issue ? this.bad ?? t : null;
    if (issue && t - this.bad >= 280) { this.armed = this.ready = false; this.arming = 0; this.openFrom = null; return this.set("open", t); }
    this.openFrom = open && !issue ? this.openFrom ?? t : null;
    const openFor = this.openFrom === null ? 0 : t - this.openFrom;
    if (!this.armed) {
      this.arming = Math.min(1, openFor / g.arm);
      if (this.openFrom === null || openFor < g.arm) return this.grip;
      this.armed = this.ready = true;
    }
    if (openFor >= 60) this.ready = true;
    let want = this.grip, hold = g.hold;
    if (this.grip === "open") {
      // After a half release the fingers are still close, so closing again means moving clearly inwards from there.
      this.high = Math.max(this.high, gap);
      want = fist ? "fist" : gap < th.on && gap < this.high - th.span * 0.1 ? "pinch" : "open";
      if (fist) hold += 60;
      // A new grip needs a settled, clearly visible hand. Opening a fist passes through a pinch, so it must open first.
      if (want !== "open" && (!this.ready || issue || speed > g.speed)) want = "open";
    } else if (this.grip === "pinch") {
      // Let go as soon as the fingers part from their tightest point, which creeps up slowly to forgive a stray reading.
      this.low = gap < this.low ? gap : this.low + (gap - this.low) * (1 - Math.exp(-dt / 700));
      if (fist && t - this.since < 160) { want = "fist"; hold += 60; } // closing a fist passes through a pinch
      else if (gap > Math.min(th.off, Math.max(this.low, th.tight) + th.span * 0.22)) { want = "open"; hold = Math.max(45, g.hold); } // one bad reading does not drop the page
    } else if (loose) { want = "open"; hold = Math.max(45, g.hold); }
    if (want === this.grip) { this.want = want; return this.grip; }
    if (want !== this.want) { this.want = want; this.from = t; }
    if (t - this.from >= hold - 8) { if (this.grip === "fist") this.ready = false; this.set(want, t); }
    return this.grip;
  }
  set(grip, t) {
    if (grip !== this.grip) { this.high = this.grip === "pinch" ? 0 : Infinity; this.low = Infinity; this.grip = grip; this.since = t; }
    this.want = grip; return grip;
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

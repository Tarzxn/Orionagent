// Pulse signal processing. Pure functions and classes: no DOM, testable in Node.

export const median = a => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
export const sd = a => {
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, a.length - 1));
};

// Second-order Butterworth low-pass or high-pass section.
class Biquad {
  constructor(type, f, fs) {
    const w = 2 * Math.PI * f / fs, c = Math.cos(w), al = Math.sin(w) / Math.SQRT2, a0 = 1 + al;
    const k = type === 'low' ? (1 - c) / 2 : (1 + c) / 2;
    this.b = [k / a0, (type === 'low' ? 2 : -2) * k / a0, k / a0];
    this.a = [-2 * c / a0, (1 - al) / a0];
    this.z = [0, 0];
  }
  step(x) {
    const y = this.b[0] * x + this.z[0];
    this.z[0] = this.b[1] * x - this.a[0] * y + this.z[1];
    this.z[1] = this.b[2] * x - this.a[1] * y;
    return y;
  }
}

// Finds individual heartbeats in a finger sensor stream (100 Hz).
export class BeatDetector {
  constructor({ fs = 100, invert = true } = {}) {
    this.fs = fs;
    this.sign = invert ? -1 : 1;  // reflected light drops when blood arrives
    this.reset();
  }
  reset() {
    this.hp = new Biquad('high', 0.7, this.fs);
    this.lp = new Biquad('low', 5, this.fs);
    this.dc = null; this.env = 0; this.prev = []; this.trough = 0;
    this.lastBeat = null; this.rr = []; this.n = 0;
  }
  // Returns {wave, beat?}. beat = {t, bpm, amp}; bpm is null until it is steady.
  push(t, raw) {
    if (this.dc === null) this.dc = raw;
    this.dc += (raw - this.dc) * 0.01;
    const y = this.sign * this.lp.step(this.hp.step(raw - this.dc));
    const out = { wave: y };
    if (++this.n < this.fs * 2) return out;  // let the filters settle
    this.env = Math.max(this.env * Math.exp(-1 / (2.5 * this.fs)), y);
    this.trough = Math.min(this.trough, y);
    this.prev.push({ t, y });
    if (this.prev.length < 3) return out;
    if (this.prev.length > 3) this.prev.shift();
    const [a, b, c] = this.prev;
    const gap = this.lastBeat === null ? Infinity : b.t - this.lastBeat;
    const typical = this.rr.length >= 3 ? median(this.rr) : 0;
    const refractory = Math.max(300, typical * 0.55);  // skips the dicrotic bump
    if (b.y > a.y && b.y >= c.y && b.y > this.env * 0.5 && gap > refractory) {
      const den = a.y - 2 * b.y + c.y;
      const peak = b.t + (den ? 0.5 * (a.y - c.y) / den : 0) * (c.t - b.t);
      const rr = this.lastBeat === null ? NaN : peak - this.lastBeat;
      this.lastBeat = peak;
      if (rr > 2000) this.rr = [];
      const plausible = rr >= 330 && rr <= 1700 && (!typical || Math.abs(rr - typical) < typical * 0.35);
      if (plausible) { this.rr.push(rr); if (this.rr.length > 5) this.rr.shift(); }
      else if (rr >= 330 && rr <= 1700) this.rr.shift();  // let a real rate change through
      out.beat = {
        t: peak,
        bpm: this.rr.length >= 3 ? 60000 / median(this.rr) : null,
        amp: (b.y - this.trough) / Math.max(1, Math.abs(this.dc)),
      };
      this.trough = 0;
    }
    return out;
  }
}

function resample(t, v, times) {
  let j = 0;
  return times.map(x => {
    while (j < t.length - 2 && t[j + 1] < x) j++;
    const f = Math.min(1, Math.max(0, (x - t[j]) / (t[j + 1] - t[j] || 1)));
    return v[j] + (v[j + 1] - v[j]) * f;
  });
}

// Pulse from skin colour, "plane orthogonal to skin" (Wang et al., 2017).
// samples: [{t(ms), r, g, b}]. Returns {bpm, quality 0..1, wave:[{t,v}]} or null.
export function pulseFromColour(samples, { fs = 30, seconds = 12 } = {}) {
  if (samples.length < 60) return null;
  const end = samples.at(-1).t, start = end - seconds * 1000;
  const s = samples.filter(x => x.t >= start);
  if (s.length < seconds * 10 || s[0].t > start + 500) return null;
  for (let i = 1; i < s.length; i++) if (s[i].t - s[i - 1].t > 700) return null;  // face was lost

  const N = seconds * fs, times = Array.from({ length: N }, (_, i) => start + 500 + i * (seconds * 1000 - 500) / N);
  const step = (seconds - 0.5) / N, t = s.map(x => x.t);
  const [R, G, B] = ['r', 'g', 'b'].map(k => resample(t, s.map(x => x[k]), times));
  const H = new Float64Array(N), L = Math.round(1.6 / step);
  for (let n = 0; n + L <= N; n++) {
    let mr = 0, mg = 0, mb = 0;
    for (let i = n; i < n + L; i++) { mr += R[i]; mg += G[i]; mb += B[i]; }
    mr /= L; mg /= L; mb /= L;
    if (!mr || !mg || !mb) return null;
    const X = new Float64Array(L), Y = new Float64Array(L);
    let sx = 0, sy = 0, xx = 0, yy = 0;
    for (let i = 0; i < L; i++) {
      const r = R[n + i] / mr, g = G[n + i] / mg, b = B[n + i] / mb;
      X[i] = g - b; Y[i] = g + b - 2 * r;
      sx += X[i]; sy += Y[i]; xx += X[i] ** 2; yy += Y[i] ** 2;
    }
    const sdx = Math.sqrt(xx / L - (sx / L) ** 2), sdy = Math.sqrt(yy / L - (sy / L) ** 2);
    const al = sdy > 1e-12 ? sdx / sdy : 0, m = (sx + al * sy) / L;
    for (let i = 0; i < L; i++) H[n + i] += X[i] + al * Y[i] - m;
  }

  // Spectrum over 42 to 180 bpm.
  const f0 = 0.7, df = 0.01, K = 231, P = new Float64Array(K), W = N * step;
  for (let k = 0; k < K; k++) {
    const w = 2 * Math.PI * (f0 + k * df) * step;
    let re = 0, im = 0;
    for (let i = 0; i < N; i++) {
      const h = H[i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1)));
      re += h * Math.cos(w * i); im += h * Math.sin(w * i);
    }
    P[k] = re * re + im * im;
  }
  let p = 0; for (let k = 1; k < K; k++) if (P[k] > P[p]) p = k;
  if (!(P[p] > 0)) return null;
  const half = Math.round(1.6 / W / df);  // main lobe of the window
  let inPeak = 0, total = 0;
  for (let k = 0; k < K; k++) { total += P[k]; if (Math.abs(k - p) <= half) inPeak += P[k]; }

  const hp = new Biquad('high', 0.7, 1 / step), lp = new Biquad('low', 3, 1 / step);
  const wave = Array.from(H, (h, i) => ({ t: times[i], v: lp.step(hp.step(h)) })).slice(fs);
  return {
    bpm: (f0 + p * df) * 60,
    quality: p === 0 || p === K - 1 ? 0 : inPeak / total,
    wave,
  };
}

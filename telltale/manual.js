// Manual mode: every movement as a graph you read yourself. Nothing here scores or judges.
import { median } from './signals.js';

const KEEP = 600000;  // ten minutes of history
// show: units once "normal" is set. pct = % of normal, diff = change x100, x = times normal, bpm = as is.
export const TRACKS = [
  { key: 'wave',   name: 'Pulse wave',     hint: 'bumps are beats', gap: 400 },
  { key: 'hr',     name: 'Heart rate',     hint: 'beats a minute', show: 'bpm', min: 10, gap: 4000, hold: 4000 },
  { key: 'amp',    name: 'Pulse strength', hint: 'falls with stress', show: 'pct', rel: .5, gap: 2500, hold: 2500, board: true },
  { key: 'ear',    name: 'Eyelids',        hint: 'dips are blinks', show: 'pct', rel: .6 },
  { key: 'gx',     name: 'Gaze sideways',  hint: 'eyes left or right', show: 'diff', min: .12 },
  { key: 'gy',     name: 'Gaze up, down',  hint: 'eyes up or down', show: 'diff', min: .12, off: true },
  { key: 'brow',   name: 'Brow height',    hint: 'up is raised', show: 'pct', rel: .12 },
  { key: 'furrow', name: 'Brow gap',       hint: 'down is a frown', show: 'pct', rel: .12, off: true },
  { key: 'lip',    name: 'Lip thickness',  hint: 'down is pressed', show: 'pct', rel: .5 },
  { key: 'mouthW', name: 'Mouth width',    hint: 'up is a smile', show: 'pct', rel: .2, off: true },
  { key: 'open',   name: 'Mouth open',     hint: 'talking shows here', show: 'diff', min: .1 },
  { key: 'turn',   name: 'Head turn',      hint: 'left or right', show: 'diff', min: .25, off: true },
  { key: 'speed',  name: 'Head movement',  hint: 'how fast it moves', show: 'x', min: .15 },
];
const byKey = Object.fromEntries(TRACKS.map(t => [t.key, t]));

// First index with t >= x, in a list sorted by time.
export function indexAt(a, x) {
  let lo = 0, hi = a.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (a[m].t < x) lo = m + 1; else hi = m; }
  return lo;
}
export function valueAt(a, t, hold = 400) {
  const p = a[indexAt(a, t + .001) - 1];
  return p && t - p.t <= hold ? p.v : null;
}

export class Recorder {
  constructor() { this.s = Object.fromEntries(TRACKS.map(t => [t.key, []])); this.buf = []; }
  put(key, t, v) {
    const a = this.s[key];
    if (a.length && t <= a.at(-1).t) return;
    a.push({ t, v });
    if (a.length % 500 === 0) a.splice(0, indexAt(a, t - KEEP));
  }
  // A five-frame median removes tracker jitter and keeps blinks. Lag is two frames.
  face(f) {
    if (this.buf.length && f.t - this.buf.at(-1).t > 400) this.buf = [];
    if (!f.ok) { this.buf = []; return; }
    this.buf.push(f);
    if (this.buf.length < 5) return;
    if (this.buf.length > 5) this.buf.shift();
    const b = this.buf, t = b[2].t, m = k => median(b.map(x => x[k]));
    for (const k of ['ear', 'gx', 'gy', 'brow', 'furrow', 'lip', 'mouthW', 'open', 'turn']) this.put(k, t, m(k));
    const h = i => [(b[i].nx + b[i + 1].nx) / 2, (b[i].ny + b[i + 1].ny) / 2], [p, q] = [h(0), h(3)];
    this.put('speed', t, Math.hypot(q[0] - p[0], q[1] - p[1]) / Math.max(.02, (b[4].t - b[1].t) / 1000));
  }
  // Usual level and range of every track between two times.
  normal(t0, t1) {
    const out = {};
    for (const tr of TRACKS) {
      if (!tr.show) continue;
      const a = this.s[tr.key], v = a.slice(indexAt(a, t0), indexAt(a, t1)).map(p => p.v).sort((x, y) => x - y);
      if (v.length < 5) continue;
      const mid = median(v), q = f => v[Math.min(v.length - 1, Math.floor(f * v.length))];
      // Middle 90% of the calm span, never narrower than a tenth of the track's scale.
      const pad = (tr.min ?? Math.abs(mid) * tr.rel) * .1;
      out[tr.key] = { mid, lo: tr.show === 'x' ? 0 : Math.min(q(.05), mid - pad), hi: Math.max(q(.95), mid + pad) };
    }
    return out;
  }
}

export function format(key, v, normal) {
  const tr = byKey[key], n = normal?.[key];
  if (v === null || !tr.show) return '';
  if (tr.show === 'bpm') return `${Math.round(v)} bpm`;
  if (!n) return '';
  if (tr.show === 'pct') return `${Math.round(v / n.mid * 100)}%`;
  if (tr.show === 'x') return `${(v / Math.max(n.mid, .01)).toFixed(1)}×`;
  const d = Math.round((v - n.mid) * 100);
  return d > 0 ? `+${d}` : `${d}`.replace('-', '−');
}

const clock = ms => `${Math.floor(ms / 60000)}:${String(Math.floor(Math.max(0, ms) / 1000) % 60).padStart(2, '0')}`;

export class ManualView {
  // host: element to fill. opts: {rec, mode, el (element builder), button, onExit, extra: [nodes]}
  constructor(host, { rec, mode, el, button, onExit, extra = [] }) {
    Object.assign(this, { rec, mode, t0: performance.now(), span: 30000, end: null, cursor: null, events: [], normal: null, qn: 0 });
    this.on = new Set(TRACKS.filter(t => !t.off && !(t.board && mode !== 'board')).map(t => t.key));
    this.cv = el('canvas', { className: 'graph', tabIndex: 0 });
    this.cv.setAttribute('role', 'img');
    this.cv.setAttribute('aria-label', 'Graph of each tracked movement over time. Arrow keys move back and forward when paused.');
    this.list = el('ol', { className: 'events' });
    this.status = el('p', { className: 'soft' });
    this.play = button('Pause (P)', () => this.pause(), 'quiet small');
    this.normBtn = button('Set normal', () => this.setNormal(performance.now()), 'quiet small');
    const span = el('select', { onchange: e => { this.span = +e.target.value; } },
      [15, 30, 60, 120].map(s => el('option', { value: s * 1000, textContent: `${s} seconds`, selected: s === 30 })));
    span.setAttribute('aria-label', 'Time shown');
    const toggles = el('div', { className: 'toggles' }, TRACKS.filter(t => !(t.board && mode !== 'board')).map(t => el('label', {},
      el('input', { type: 'checkbox', checked: this.on.has(t.key), onchange: e => { this.on[e.target.checked ? 'add' : 'delete'](t.key); } }), t.name)));
    host.replaceChildren(
      el('div', { className: 'row tools' }, button('Question (Space)', () => this.mark('Q'), 'small'), button('Answer (A)', () => this.mark('A'), 'quiet small'),
        this.play, span, this.normBtn, button('Save picture', () => this.savePicture(), 'quiet small'), button('Save data', () => this.saveData(), 'quiet small'),
        button('Back to set up', () => { this.stop(); onExit(); }, 'quiet small')),
      this.status, ...extra, this.cv,
      el('div', { className: 'under' },
        el('section', {}, el('h3', { textContent: 'Marks' }), this.none = el('p', { className: 'soft', textContent: 'Press Space as you finish a question and A when they answer. Each mark is listed here.' }), this.list),
        el('section', {}, el('h3', { textContent: 'Tracks' }), toggles),
        el('section', {}, el('h3', { textContent: 'Reading it' }), el('ul', { className: 'tips' }, [
          'The shaded band is this person’s normal range. The line turns red outside it.',
          'Start with easy questions, so you know what an ordinary answer looks like.',
          'Look at the 5 to 10 seconds after a question, for several tracks changing together.',
          'Mouth and head tracks move whenever someone talks. That alone means nothing.',
          mode === 'webcam' ? 'Webcam heart rate runs 6 seconds behind and is averaged over 12.' : 'Pulse strength usually drops a few seconds after a surprise.',
          'A change shows a reaction. It can’t tell you why.'].map(t => el('li', { textContent: t }))))));
    this.el = el; this.button = button;
    this.keys = e => this.key(e);
    addEventListener('keydown', this.keys);
    this.pointer();
    const frame = () => { if (this.dead) return; this.tick(); this.draw(); requestAnimationFrame(frame); };
    frame();
  }
  stop() { this.dead = true; removeEventListener('keydown', this.keys); }

  tick() {
    const now = performance.now();
    const ear = this.rec.s.ear, have = ear.length ? ear.at(-1).t - Math.max(this.t0, ear[0].t) : 0;
    if (!this.normal && have >= 15000) this.setNormal(now, true);
    this.normBtn.disabled = have < 8000;
    const text = !this.normal ? `Sit still and quiet. Learning the normal range: ${Math.max(0, Math.ceil(15 - have / 1000))} s`
      : this.end !== null ? 'Paused, still recording. Drag the graph to look back, or point at it to read values.'
      : `${this.auto ? 'Normal taken from the first 15 seconds.' : 'Normal updated from the last 15 seconds.'} Point at the graph to read values.`;
    if (this.status.textContent !== text) this.status.textContent = text;
  }
  setNormal(t, auto = false) { this.normal = this.rec.normal(t - 15000, t); this.auto = auto; }
  mark(kind) {
    const t = performance.now(), ev = { t, kind, name: kind === 'Q' ? `Q${++this.qn}` : `A${this.qn || ''}`, note: '' };
    this.events.push(ev);
    this.none.hidden = true;
    const note = this.el('input', { type: 'text', placeholder: 'Add a note', maxLength: 120, oninput: e => { ev.note = e.target.value; } });
    note.setAttribute('aria-label', `Note for ${ev.name}`);
    this.list.prepend(this.el('li', {}, this.button(`${ev.name}  ${clock(t - this.t0)}`, () => this.goTo(ev.t), 'quiet small'), note));
  }
  goTo(t) { this.view(t + this.span * .7); this.cursor = null; this.cv.scrollIntoView({ block: 'nearest' }); }
  view(end) {
    const now = performance.now();
    this.end = Math.max(Math.min(end, now), Math.max(this.t0, now - KEEP) + Math.min(this.span * .3, now - this.t0));
    this.play.textContent = 'Back to live (P)';
  }
  pause() {
    if (this.end === null) this.view(performance.now());
    else { this.end = null; this.play.textContent = 'Pause (P)'; }
  }
  key(e) {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat && e.code === 'Space') return;
    if (/INPUT|SELECT/.test(e.target.tagName) && e.target.type !== 'checkbox') return;
    if (e.code === 'Space' && !/BUTTON|INPUT/.test(e.target.tagName)) { e.preventDefault(); this.mark('Q'); }
    else if (e.code === 'KeyA') this.mark('A');
    else if (e.code === 'KeyP') this.pause();
    else if (this.end !== null && /^Arrow(Left|Right)$/.test(e.code)) { e.preventDefault(); this.view(this.end + (e.code === 'ArrowLeft' ? -1 : 1) * this.span / 10); }
  }
  pointer() {
    const cv = this.cv; let drag = null;
    const time = e => { const r = cv.getBoundingClientRect(), x = e.clientX - r.left; return x < this.left ? null : this.end0 - (r.width - x) / (r.width - this.left) * this.span; };
    cv.onpointerdown = e => { drag = { x: e.clientX, end: this.end ?? performance.now(), moved: false }; cv.setPointerCapture(e.pointerId); this.cursor = time(e); };
    cv.onpointermove = e => {
      if (drag && (drag.moved || Math.abs(e.clientX - drag.x) > 6)) {
        drag.moved = true; this.cursor = null;
        this.view(drag.end - (e.clientX - drag.x) / (cv.clientWidth - this.left) * this.span);
      } else this.cursor = time(e);
    };
    cv.onpointerup = cv.onpointercancel = () => { drag = null; };
    cv.onpointerleave = () => { this.cursor = null; };
  }

  draw() {
    const cv = this.cv, W = cv.clientWidth; if (!W) return;
    const css = getComputedStyle(document.documentElement), col = n => css.getPropertyValue(n).trim();
    const tracks = TRACKS.filter(t => this.on.has(t.key)), lane = W < 600 ? 54 : 58, top = 24, H = top + tracks.length * lane + 24;
    const dpr = devicePixelRatio || 1, left = this.left = W < 600 ? 104 : 168;
    if (cv.style.height !== H + 'px') cv.style.height = H + 'px';
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const c = cv.getContext('2d'), end = this.end0 = this.end ?? performance.now(), start = end - this.span, PW = W - left;
    const X = t => left + (t - start) / this.span * PW, font = (s, w = '') => { c.font = `${w} ${s}px ${col('--body')}`; };
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = col('--sheet'); c.fillRect(0, 0, W, H);

    const step = [1000, 2000, 5000, 10000, 20000, 30000].find(s => s / this.span * PW >= 52) ?? 60000, bottom = top + tracks.length * lane;
    c.strokeStyle = col('--grid'); c.lineWidth = 1; c.textBaseline = 'middle'; font(12); c.textAlign = 'center';
    for (let t = this.t0 + Math.max(0, Math.ceil((start - this.t0) / step)) * step; t <= end; t += step) {
      const x = Math.round(X(t)) + .5;
      c.beginPath(); c.moveTo(x, top); c.lineTo(x, bottom); c.stroke();
      c.fillStyle = col('--soft'); if (x < W - 14 && x > left + 10) c.fillText(clock(t - this.t0), x, bottom + 12);
    }
    c.textAlign = 'left';

    const at = this.cursor ?? end;
    tracks.forEach((tr, i) => {
      const y0 = top + i * lane, a = this.rec.s[tr.key], n = this.normal?.[tr.key];
      let pts = a.slice(Math.max(0, indexAt(a, start) - 1), indexAt(a, end));
      c.strokeStyle = col('--line'); c.beginPath(); c.moveTo(0, y0 + .5); c.lineTo(W, y0 + .5); c.stroke();
      c.fillStyle = col('--ink'); font(W < 600 ? 12 : 14, '600'); c.fillText(tr.name, 8, y0 + 15);
      c.fillStyle = col('--soft'); font(W < 600 ? 10.5 : 12); c.fillText(tr.hint, 8, y0 + 31);
      const value = valueAt(a, at, this.cursor === null && tr.key === 'hr' ? 9500 : tr.hold ?? 400);
      const out = n && value !== null && (value < n.lo || value > n.hi);
      c.fillStyle = col(out ? '--mark' : '--ink'); font(13, '600');
      c.fillText(format(tr.key, value, this.normal), 8, y0 + 46);
      if (pts.length < 2) return;

      const s = pts.map(p => p.v).sort((x, y) => x - y);
      let lo = s[Math.floor(s.length * .002)], hi = s[Math.ceil(s.length * .998) - 1];
      if (n) { lo = Math.min(lo, n.lo); hi = Math.max(hi, n.hi); }
      const mid = n ? n.mid : (lo + hi) / 2, least = tr.min ?? (tr.rel ? Math.abs(mid) * tr.rel : 1e-9);
      if (hi - lo < least) { const g = (least - hi + lo) / 2; lo -= g; hi += g; }
      const Y = v => y0 + lane - 6 - (v - lo) / (hi - lo) * (lane - 12);
      if (n) { c.fillStyle = col('--band'); c.fillRect(left, Y(n.hi), PW, Y(n.lo) - Y(n.hi)); }

      const path = new Path2D(), stride = Math.max(1, Math.floor(pts.length / (PW * 2)));
      if (stride > 1) pts = pts.filter((_, k) => k % stride === 0 || k === pts.length - 1);
      const gap = Math.max(tr.gap ?? 400, stride * 40);
      pts.forEach((p, k) => path[k && p.t - pts[k - 1].t < gap ? 'lineTo' : 'moveTo'](X(p.t), Y(p.v)));
      const pen = (colour, y, h, w) => { c.save(); c.beginPath(); c.rect(left, y, PW, h); c.clip(); c.strokeStyle = colour; c.lineWidth = w; c.lineJoin = 'round'; c.stroke(path); c.restore(); };
      pen(col('--pen'), y0 + 1, lane - 1, 1.5);
      if (n) { pen(col('--mark'), y0 + 1, Math.max(0, Y(n.hi) - y0 - 1), 2); pen(col('--mark'), Y(n.lo), Math.max(0, y0 + lane - Y(n.lo)), 2); }
    });

    font(12, '600');
    for (const ev of this.events) {
      if (ev.t < start || ev.t > end) continue;
      const x = X(ev.t); c.strokeStyle = c.fillStyle = col(ev.kind === 'Q' ? '--mark' : '--calm');
      c.lineWidth = 1.5; c.setLineDash(ev.kind === 'Q' ? [] : [4, 3]); c.beginPath(); c.moveTo(x, 4); c.lineTo(x, bottom); c.stroke(); c.setLineDash([]);
      c.fillText(ev.name, x + 4, 12);
    }
    if (this.cursor !== null && this.cursor >= this.t0) {
      const x = X(this.cursor); c.strokeStyle = col('--ink'); c.lineWidth = 1; c.beginPath(); c.moveTo(x, top); c.lineTo(x, bottom); c.stroke();
      const label = clock(this.cursor - this.t0); c.fillStyle = col('--ink'); const lx = Math.min(W - 38, Math.max(left, x - 18)); c.fillRect(lx, bottom + 2, 38, 18); c.fillStyle = '#fff'; c.fillText(label, lx + 6, bottom + 12);
    }
  }

  file(url, name) { this.el('a', { href: url, download: name }).click(); setTimeout(() => URL.revokeObjectURL(url), 2000); }
  savePicture() { this.cv.toBlob(b => this.file(URL.createObjectURL(b), 'telltale-graph.png')); }
  csv() {
    const all = TRACKS.filter(t => this.rec.s[t.key].length), now = performance.now(), rows = [['seconds', ...all.map(t => t.name), 'mark', 'note']];
    const evs = [...this.events];
    const from = Math.max(this.t0, now - KEEP), first = Math.ceil((from - this.t0) / 100);
    while (evs.length && evs[0].t < from) evs.shift();
    for (let i = first; this.t0 + i * 100 <= now; i++) {
      const t = this.t0 + i * 100, hit = [];
      while (evs.length && evs[0].t <= t) hit.push(evs.shift());
      rows.push([(i / 10).toFixed(1), ...all.map(tr => { const v = valueAt(this.rec.s[tr.key], t, tr.hold ?? 400); return v === null ? '' : +v.toPrecision(5); }),
        hit.map(e => e.name).join(' '), hit.map(e => e.note).filter(Boolean).join('; ')]);
    }
    const cell = v => { let s = String(v); if (/^[=+\-@]/.test(s) && !Number.isFinite(+s)) s = `'${s}`; return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; };
    return '\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n');
  }
  saveData() { this.file(URL.createObjectURL(new Blob([this.csv()], { type: 'text/csv' })), 'telltale-graph.csv'); }
}

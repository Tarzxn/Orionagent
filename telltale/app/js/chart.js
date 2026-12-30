// The strip chart: four pens on scrolling paper, last 30 seconds.
const SPAN = 30000;
const css = getComputedStyle(document.documentElement);
const colour = n => css.getPropertyValue(n).trim();

export function drawChart(cv, data, mode) {
  const dpr = devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
  if (!W) return;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const c = cv.getContext('2d'), now = performance.now(), left = W < 600 ? 84 : 120;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, W, H);
  const X = t => W - (now - t) / SPAN * (W - left);
  c.strokeStyle = colour('--grid'); c.lineWidth = 1; c.beginPath();
  for (let s = Math.floor(now / 1000); s > (now - SPAN) / 1000; s--) { const x = Math.round(X(s * 1000)) + .5; c.moveTo(x, 0); c.lineTo(x, H); }
  for (let y = 0; y < H; y += H / 12) { c.moveTo(left, Math.round(y) + .5); c.lineTo(W, Math.round(y) + .5); }
  c.stroke();

  const vis = a => a.filter(p => p.t > now - SPAN);
  const frames = vis(data.frames), top = 22, lane = (H - top - 6) / 4;
  const move = frames.slice(3).map((f, i) => ({ t: f.t, v: Math.hypot(f.nx - frames[i].nx, f.ny - frames[i].ny) }));
  const rows = [
    ['Pulse', vis(data.wave), null, 400],
    ['Heart rate', vis(data.hr).map(p => ({ t: p.t, v: p.bpm })), 12, 4000],
    ['Eyes open', frames.map(f => ({ t: f.t, v: f.ear })), .15, 400],
    ['Head', move, .02, 400],
  ];
  c.font = `13px ${colour('--body')}`; c.textBaseline = 'middle';
  rows.forEach(([name, pts, minRange, gap], i) => {
    const y0 = top + i * lane;
    c.fillStyle = colour('--soft'); c.fillText(name, 16, y0 + lane / 2);
    if (pts.length < 2) return;
    const s = pts.map(p => p.v).sort((a, b) => a - b), lo = s[Math.floor(s.length * .01)], hi = s[Math.ceil(s.length * .99) - 1];
    const range = Math.max(hi - lo, minRange ?? 1e-9), mid = (hi + lo) / 2;
    c.save(); c.beginPath(); c.rect(left, y0, W - left, lane); c.clip();
    c.beginPath(); c.strokeStyle = colour('--pen'); c.lineWidth = 1.5; c.lineJoin = 'round';
    pts.forEach((p, k) => c[k && p.t - pts[k - 1].t < gap ? 'lineTo' : 'moveTo'](X(p.t), y0 + lane / 2 - (p.v - mid) / range * lane * .8));
    c.stroke(); c.restore();
  });
  c.strokeStyle = c.fillStyle = colour('--mark');
  for (const m of vis(data.marks)) {
    const x = X(m.t); if (x < left) continue;
    c.beginPath(); c.moveTo(x, 0); c.lineTo(x, H); c.stroke();
    c.fillText(m.text, x + 5, 11);
  }
}

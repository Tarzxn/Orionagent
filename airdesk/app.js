// Air Desk: hands, mouse and touch all feed the same three calls: down, move, up.
import { readHand, problem, guardLevel, OneEuro, GripState, Scroll, toScreen, thresholds, validCal, DEFAULT_CAL } from "./gestures.js";
import { ModelView } from "./model.js";
import { Calibration } from "./calibrate.js";
import { createTracker } from "./tracker.js";
import { drawHand } from "./draw.js";

const $ = id => document.getElementById(id);
const desk = $("desk"), video = $("video"), canvas = $("hands"), ctx = canvas.getContext("2d");
const wins = new Set(), active = new Map(), DOCK = 92, BAR = 56; // active: pointer id -> what it is holding
let topZ = 1, toastTimer, fullWin = null, stream = null;

function toast(text) {
  $("toast").textContent = text; $("toast").classList.add("on");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $("toast").classList.remove("on"), 3400);
}

/* ---------- Saved settings ---------- */
const PREFS = { guard: 3, sens: 3, steady: 3, scroll: 3, video: 2 };
const store = (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* private browsing: settings last for this visit */ } };
const recall = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const prefs = { ...PREFS }, savedPrefs = recall("airdesk.prefs");
for (const k in PREFS) if (Number.isInteger(savedPrefs?.[k]) && savedPrefs[k] >= 1 && savedPrefs[k] <= 5) prefs[k] = savedPrefs[k];
let cal = DEFAULT_CAL, calibrated = false;
function loadCal() { const c = recall("airdesk.cal"); calibrated = validCal(c); cal = calibrated ? c : DEFAULT_CAL; }
loadCal();
const limits = () => thresholds(cal, prefs.sens);
const scrollGain = () => [1, 1.5, 2.1, 3, 4.2][prefs.scroll - 1];
const steadiness = () => [2.6, 1.8, 1.2, 0.8, 0.5][prefs.steady - 1];
const showVideo = () => { video.style.opacity = stream ? [0, 0.14, 0.3, 0.5, 0.75][prefs.video - 1] : 0; };

/* ---------- Windows ---------- */
const ICON = {
  close: "M6 6l12 12M18 6L6 18", full: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5", shrink: "M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5",
  up: "M5 15l7-7 7 7", down: "M5 9l7 7 7-7", reset: "M4 5v5h5M4.6 10A8 8 0 1 1 4 13", undo: "M8 5L4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3", clear: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13",
};
const svg = name => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON[name]}"/></svg>`;

class Win {
  constructor(title, cls, buttons = []) {
    this.el = document.createElement("section"); this.el.className = "win"; this.el.win = this;
    this.el.innerHTML = `<header class="bar"><h2></h2></header><div class="body ${cls}"></div><div class="size"></div>`;
    this.bar = this.el.firstChild; this.body = this.el.children[1]; this.title = title;
    this.bar.firstChild.textContent = title; this.el.setAttribute("aria-label", title);
    for (const b of buttons) this.button(...b);
    this.fullBtn = this.button("full", "Full screen", () => this.full(fullWin !== this));
    this.button("close", "Close window", () => this.close());
    desk.append(this.el); wins.add(this); this.front();
  }
  button(icon, label, fn) {
    const b = document.createElement("button"); if (icon) b.innerHTML = svg(icon); else b.textContent = label;
    b.title = label; b.setAttribute("aria-label", label); b.onclick = fn; this.bar.append(b); return b;
  }
  front() { this.el.style.zIndex = ++topZ; }
  place(x, y, w, h) {
    const W = innerWidth, H = innerHeight;
    if (fullWin === this) [this.x, this.y, this.w, this.h] = [0, 0, W, H];
    else {
      this.w = Math.max(Math.min(280, W - 16), Math.min(w, W - 16)); this.h = Math.max(200, Math.min(h, H - 16));
      this.x = Math.min(W - 90, Math.max(90 - this.w, x)); this.y = Math.min(H - DOCK - BAR, Math.max(0, y));
    }
    this.el.style.transform = `translate3d(${this.x}px,${this.y}px,0)`;
    if (this.w !== this.lw || this.h !== this.lh) {
      this.lw = this.w; this.lh = this.h; this.el.style.width = this.w + "px"; this.el.style.height = this.h + "px"; this.resized?.();
    }
  }
  glide() { this.el.classList.add("glide"); clearTimeout(this.gt); this.gt = setTimeout(() => this.el.classList.remove("glide"), 340); }
  full(on) {
    if (on === (fullWin === this)) return;
    for (const [id, a] of active) if (a.w) up({ id, x: a.x, y: a.y }, true); // nothing stays held across the change
    if (on) { fullWin?.full(false); this.back = [this.x, this.y, this.w, this.h]; fullWin = this; this.front(); } else fullWin = null;
    this.el.classList.toggle("full", on); document.body.classList.toggle("has-full", on);
    const label = on ? "Exit full screen" : "Full screen", b = this.fullBtn; b.innerHTML = svg(on ? "shrink" : "full"); b.title = label; b.setAttribute("aria-label", label);
    this.place(...this.back);
    // Browsers only hide their own toolbar after a real click or tap, so a pinch fills the page instead.
    if (on && navigator.userActivation?.isActive) document.documentElement.requestFullscreen?.().catch(() => {});
    else if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
  close() {
    this.full(false); wins.delete(this); this.el.style.pointerEvents = "none";
    const end = () => { this.dispose?.(); this.el.remove(); };
    if (matchMedia("(prefers-reduced-motion:reduce)").matches) end();
    else this.el.animate({ opacity: [1, 0], scale: [1, 0.96] }, { duration: 130, fill: "forwards" }).finished.then(end, end);
  }
}

function tidy() {
  fullWin?.full(false);
  const list = [...wins], n = list.length; if (!n) return;
  list.forEach(w => w.glide());
  const g = 14, W = innerWidth, H = innerHeight - DOCK, cols = W < 700 || n === 1 ? 1 : n <= 4 ? 2 : 3, rows = Math.ceil(n / cols);
  if (W < 700 && n > 2) { // too small to tile, so stack with the title bars showing
    list.sort((a, b) => a.el.style.zIndex - b.el.style.zIndex);
    list.forEach((w, i) => w.place(8, 8 + i * BAR, W - 16, H - 16 - (n - 1) * BAR)); return;
  }
  const cw = (W - g * (cols + 1)) / cols, ch = (H - g * (rows + 1)) / rows;
  list.forEach((w, i) => w.place(g + (i % cols) * (cw + g), g + Math.floor(i / cols) * (ch + g), cw, ch));
}
function drop(w) {
  fullWin?.full(false);
  const W = innerWidth, H = innerHeight - DOCK, k = (wins.size - 1) % 5, w0 = Math.min(600, W - 16), h0 = Math.min(520, H - 20);
  w.place(W < 700 ? 8 : (W - w0) / 2 + k * 26 - 40, 16 + k * 26, w0, h0); return w;
}

/* ---------- Model windows ---------- */
function openModel(file) {
  let v;
  const w = new Win(file ? file.name : "Drone", "view", [["", "Turn", () => mode("rotate")], ["", "Move", () => mode("move")], ["reset", "Reset view", () => v?.reset()]]);
  const [turn, carry] = w.bar.querySelectorAll("button");
  const mode = m => { if (v) v.mode = m; turn.setAttribute("aria-pressed", m === "rotate"); carry.setAttribute("aria-pressed", m === "move"); };
  try { v = new ModelView(w.body); }
  catch (e) { console.error(e); w.body.innerHTML = '<p class="note">3D graphics are not available in this browser.</p>'; return drop(w); }
  mode("rotate"); w.view = v; w.resized = () => v.resize(); w.frame = dt => v.frame(dt); w.dispose = () => v.dispose();
  w.down = p => v.down(p); w.move = p => v.move(p); w.up = p => v.up(p); w.wheel = e => v.zoom(Math.exp(-e.deltaY * 0.0015));
  drop(w);
  if (file) v.load(file).catch(e => { console.error(e); w.close(); toast(`Could not open ${file.name}. ${/\.gltf$/i.test(file.name) ? "Export it as a single .glb file." : e.message}`); });
  return w;
}

/* ---------- Scrolling windows ---------- */
// A sheet that can be gripped and dragged, glides when let go, and pages from the title bar.
function docWindow(title) {
  const w = new Win(title, "doc", [["up", "Page up", () => w.page(-1)], ["down", "Page down", () => w.page(1)]]);
  const sc = w.scroll = new Scroll(), sheet = w.sheet = document.createElement("div"), thumb = document.createElement("div");
  sheet.className = "sheet"; thumb.className = "thumb"; w.body.append(sheet, thumb);
  let id = null, gain = 1, wrote = 0, drawn = "";
  const pull = () => { // pick up scrolling done by the browser, and any change of length
    sc.max = Math.max(0, sheet.scrollHeight - sheet.clientHeight);
    if (Math.abs(sheet.scrollTop - wrote) > 1.5) sc.pos = wrote = sheet.scrollTop;
    sc.pos = Math.min(sc.pos, sc.max);
  };
  const push = () => { sheet.scrollTop = sc.pos; wrote = sheet.scrollTop; };
  w.page = dir => { pull(); sc.by(dir * sheet.clientHeight * 0.82); };
  w.down = p => { if (id === null) { id = p.id; gain = p.hand ? scrollGain() : 1; pull(); sc.grab(p.y, now()); } };
  w.move = p => { if (p.id === id) { sc.drag(p.y, now(), gain); push(); } };
  w.up = p => { if (p.id === id) { id = null; sc.release(now(), gain); } };
  w.wheel = e => { pull(); sc.vel = 0; sc.goal = null; sc.set(sc.pos + e.deltaY * (e.deltaMode ? 30 : 1)); push(); };
  w.frame = dt => {
    if (id === null) { pull(); if (sc.step(dt)) push(); }
    const H = w.body.clientHeight - 10, size = Math.max(36, H * H / (sc.max + H)), y = sc.max ? (H - size) * sc.pos / sc.max : 0, key = `${size | 0} ${y.toFixed(1)} ${sc.max > 1}`;
    if (key !== drawn) { drawn = key; thumb.hidden = sc.max <= 1; thumb.style.height = size + "px"; thumb.style.transform = `translateY(${y}px)`; }
  };
  return w;
}

function renderText(src, isMarkdown) {
  const root = document.createElement("article"); root.className = "text";
  const el = (tag, text, to = root) => { const n = document.createElement(tag); n.textContent = text; to.append(n); return n; };
  if (!isMarkdown) { el("pre", src); return root; }
  let list = null, para = [], code = null;
  const plain = s => s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/(\*\*|__|`)/g, "");
  const flush = () => { if (para.length) el("p", plain(para.join(" "))); para = []; };
  for (const line of src.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) { flush(); list = null; if (code) { el("pre", code.join("\n")); code = null; } else code = []; continue; }
    if (code) { code.push(line); continue; }
    let m;
    if ((m = line.match(/^(#{1,6})\s+(.*)/))) { flush(); list = null; el("h" + Math.min(3, m[1].length), plain(m[2])); }
    else if ((m = line.match(/^\s*(?:[-*+]|\d+\.)\s+(.*)/))) { flush(); list ||= el("ul", ""); el("li", plain(m[1]), list); }
    else if (!line.trim()) { flush(); list = null; }
    else { list = null; para.push(line.trim()); }
  }
  flush(); if (code) el("pre", code.join("\n"));
  return root;
}

async function renderPdf(w, file) {
  const pdfjs = await import("./vendor/pdf/pdf.min.mjs");
  const at = p => new URL("./vendor/pdf/" + p, import.meta.url).href;
  pdfjs.GlobalWorkerOptions.workerSrc = at("pdf.worker.min.mjs");
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), standardFontDataUrl: at("standard_fonts/") });
  const pdf = await task.promise, first = (await pdf.getPage(1)).getViewport({ scale: 1 });
  w.sheet.replaceChildren();
  // Pages are drawn before they come into view and released once far away, to keep memory low on tablets.
  const io = new IntersectionObserver(es => es.forEach(async e => {
    const c = e.target; c.want = e.isIntersecting;
    if (!c.want) { if (c.done) { c.width = c.height = 1; c.done = false; } return; }
    if (c.done || c.busy) return;
    c.busy = true;
    try {
      const page = await pdf.getPage(c.n), one = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: Math.min(1700, Math.max(1100, c.clientWidth * devicePixelRatio)) / one.width });
      c.style.aspectRatio = `${one.width} / ${one.height}`; c.width = vp.width; c.height = vp.height;
      await page.render({ canvas: c, canvasContext: c.getContext("2d"), viewport: vp }).promise; c.done = true;
    } catch (err) { console.error("PDF page", c.n, err); }
    c.busy = false;
    if (!c.want && c.done) { c.width = c.height = 1; c.done = false; }
  }), { root: w.sheet, rootMargin: "1600px 0px" });
  for (let n = 1; n <= pdf.numPages; n++) {
    const c = document.createElement("canvas"); c.className = "page"; c.n = n; c.width = c.height = 1;
    c.style.aspectRatio = `${first.width} / ${first.height}`; w.sheet.append(c); io.observe(c);
  }
  w.dispose = () => { io.disconnect(); task.destroy(); };
}

const GUIDE = `# Using Air Desk

The hand on screen follows yours. The ring around your fingertips tightens as they get closer and fills in when you have hold of something.

A faint hand is seen but not in control. Hold it up and open for a moment to take over. Lower it and it lets go.

## Scrolling a document

- Pinch anywhere on the page, then move up or down. The page follows your hand.
- Part your fingers slightly to let go. There is no need to open your hand.
- Flick and let go to keep gliding. Pinch again to stop it.
- Pinch the arrows in the title bar to jump a page at a time.
- Page moving too fast or too slowly? Change Scroll speed in Settings.

## Full screen

Press the corners icon in any title bar to fill the screen, and press it again to go back. The Escape key works too. If you click or tap the icon, the browser's own toolbar also hides where the browser allows it.

## Models

- Pinch a model and move to turn it.
- Close your fist over it to carry it around. If fists are awkward, press Move in the title bar and pinch instead.
- Pinch it with both hands and pull apart to enlarge it. Turn your hands like a steering wheel to tilt it.

## Windows

- Pinch a title bar to move the window, or its bottom-right corner to resize it.
- Close your fist over a document or sketch to carry the whole window.

## If it does not feel right

Open Settings. Calibrate again if pinches are missed or happen by accident, then fine-tune with the buttons there.

- Face a light. A bright window behind you makes hands hard to see.
- Keep your whole hand in view, about 40 to 80 cm from the camera.
- Leave your other fingers loose when you pinch.
- Grabbing by accident? Raise Accident guard. Slow to respond? Lower it.

## Opening your own files

Press Open with a mouse, trackpad or finger. Browsers do not let a hand gesture open the file picker. You can also drag files onto the desk.

- Documents: PDF, Markdown, text and code
- Pictures: PNG, JPG, WebP and GIF
- Models: GLB, STL, OBJ and self-contained GLTF

## Without a camera

Drag with a mouse or finger. Hold Shift, or use the right mouse button, to carry a model. Scroll to zoom it.

Files and video stay in this browser tab. Nothing is uploaded, and files close when you reload the page.
`;

function openDoc(file) {
  const w = drop(docWindow(file ? file.name : "Guide"));
  if (!file) { w.sheet.append(renderText(GUIDE, true)); return w; }
  const load = async () => {
    if (/\.pdf$/i.test(file.name)) { w.sheet.innerHTML = '<p class="note">Opening document…</p>'; return renderPdf(w, file); }
    if (file.type.startsWith("image/")) {
      const img = new Image(), url = URL.createObjectURL(file); img.alt = file.name; img.draggable = false; img.src = url;
      w.dispose = () => URL.revokeObjectURL(url); await img.decode(); w.sheet.append(img); return;
    }
    if (file.size > 3e6) throw new Error("Text files can be up to 3 MB.");
    w.sheet.append(renderText(await file.text(), /\.(md|markdown)$/i.test(file.name)));
  };
  load().catch(e => { console.error(e); w.close(); toast(`Could not open ${file.name}. ${e.message}`); });
  return w;
}

/* ---------- Sketch and settings windows ---------- */
function openSketch() {
  const lines = [], live = new Map();
  const w = new Win("Sketch", "pad", [["undo", "Undo", () => { lines.pop(); draw(); }], ["clear", "Clear", () => { lines.length = 0; draw(); }]]);
  const c = document.createElement("canvas"), g = c.getContext("2d"); w.body.append(c);
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const stroke = (l, from = 1) => { // curves through midpoints, so lines look drawn rather than jointed
    if (l.length === 1) { g.beginPath(); g.arc(l[0].x, l[0].y, 2, 0, 7); g.fill(); return; }
    for (let i = from; i < l.length; i++) {
      const a = i > 1 ? mid(l[i - 2], l[i - 1]) : l[0], b = mid(l[i - 1], l[i]);
      g.beginPath(); g.moveTo(a.x, a.y); g.quadraticCurveTo(l[i - 1].x, l[i - 1].y, b.x, b.y); g.stroke();
    }
  };
  const draw = () => {
    const r = Math.min(devicePixelRatio, 2); c.width = w.body.clientWidth * r; c.height = w.body.clientHeight * r;
    g.setTransform(r, 0, 0, r, 0, 0); g.lineWidth = 4; g.lineCap = g.lineJoin = "round"; g.strokeStyle = g.fillStyle = "#1b2226"; lines.forEach(l => stroke(l));
  };
  const pt = p => { const b = w.body.getBoundingClientRect(); return { x: p.x - b.left, y: p.y - b.top }; };
  w.resized = draw;
  w.down = p => { const l = [pt(p)]; live.set(p.id, l); lines.push(l); };
  w.move = p => { const l = live.get(p.id); if (!l) return; const q = pt(p), e = l.at(-1); if (Math.hypot(q.x - e.x, q.y - e.y) > 1.5) { l.push(q); stroke(l, l.length - 1); } };
  w.up = p => { const l = live.get(p.id); if (l?.length === 1) stroke(l); live.delete(p.id); };
  return drop(w);
}

let settingsWin = null;
function openSettings() {
  if (settingsWin && wins.has(settingsWin)) { fullWin?.full(false); settingsWin.front(); return; }
  const w = settingsWin = docWindow("Settings"), box = document.createElement("div"), shown = []; box.className = "prefs"; w.sheet.append(box);
  box.innerHTML = `<div class="calbox"><b>Calibration</b><small id="calState"></small>
    <div class="meter" role="img" aria-label="Live pinch reading"><i></i><u></u></div><small>The bar shows the gap between your thumb and finger. Below the line counts as a pinch.</small>
    <div class="row"><button class="primary">Calibrate</button><button>Reset everything</button></div></div>`;
  const [go, reset] = box.querySelectorAll("button");
  go.onclick = async () => { if (!stream) await startCamera(false); if (stream) { fullWin?.full(false); calibration.start(); } };
  const rows = [["scroll", "Scroll speed", "How far a page moves with your hand"], ["guard", "Accident guard", "Higher ignores more, lower reacts sooner"], ["sens", "Pinch sensitivity", "Higher accepts a looser pinch"], ["steady", "Steadiness", "Higher is calmer, lower is quicker"], ["video", "Camera picture", "How visible you are behind the desk"]];
  for (const [key, name, hint] of rows) {
    const row = document.createElement("div"), out = document.createElement("output"); row.className = "pref";
    row.innerHTML = `<div><b>${name}</b><small>${hint}</small></div>`;
    const step = (d, sign, label) => {
      const b = document.createElement("button"); b.textContent = sign; b.setAttribute("aria-label", `${name}: ${label}`);
      b.onclick = () => { prefs[key] = Math.min(5, Math.max(1, prefs[key] + d)); store("airdesk.prefs", prefs); w.sync(); }; return b;
    };
    row.append(step(-1, "−", "lower"), out, step(1, "+", "higher")); box.append(row); shown.push([out, key]);
  }
  const meter = box.querySelector(".meter"), [fill, tick] = meter.children, base = w.frame;
  w.sync = () => {
    shown.forEach(([o, k]) => { o.textContent = prefs[k]; }); showVideo();
    box.querySelector("#calState").textContent = calibrated ? "Set up for your hand on this device." : "Using standard settings. Calibrate for a better fit.";
    tick.style.left = Math.min(98, limits().on / (cal.open * 1.15) * 100) + "%";
  };
  reset.onclick = () => { Object.assign(prefs, PREFS); store("airdesk.prefs", null); store("airdesk.cal", null); loadCal(); w.sync(); toast("Standard settings restored."); };
  w.frame = dt => {
    base(dt); const h = hands[0]; fill.style.transform = `scaleX(${h ? Math.min(1, h.gap / (cal.open * 1.15)) : 0})`; meter.classList.toggle("pinch", h?.state === "pinch");
  };
  w.sync(); drop(w); const width = Math.min(480, innerWidth - 16); w.place((innerWidth - width) / 2, 12, width, Math.min(720, innerHeight - DOCK - 20));
}

function openFiles(files) {
  for (const f of files) {
    if (/\.(glb|gltf|stl|obj)$/i.test(f.name)) openModel(f);
    else if (/\.(pdf|md|markdown|txt|csv|json|log|py|js|ts|css|html|c|cpp|h|ino|yaml|yml)$/i.test(f.name) || /^(text|image)\//.test(f.type)) openDoc(f);
    else toast(`${f.name} is not a supported file type.`);
  }
}

/* ---------- One input layer for hands, mouse and touch ---------- */
function buttonAt(x, y, reach = 0) {
  const usable = (a, b) => { const el = document.elementFromPoint(a, b)?.closest("button"); return el && !el.disabled ? el : null; };
  const hit = usable(x, y); if (hit || !reach) return hit;
  for (let a = 0; a < 8; a++) { // hands are less exact than a mouse, so look slightly around the point
    const b = usable(x + Math.cos(a * Math.PI / 4) * reach, y + Math.sin(a * Math.PI / 4) * reach); if (b) return b;
  }
  return null;
}

function down(p) {
  const el = document.elementFromPoint(p.x, p.y); if (!el) return;
  if (p.hand && !p.grab) {
    const b = p.button;
    if (b?.isConnected && !b.disabled) { b.classList.add("press"); active.set(p.id, { button: b, x: p.x, y: p.y, t: now() }); return; }
    if (buttonAt(p.x, p.y)) return; // over a button, but not on purpose
  }
  const w = el.closest(".win")?.win; if (!w || !wins.has(w)) return;
  w.front(); w.el.classList.remove("glide");
  const a = { w, x: p.x, y: p.y, wx: w.x, wy: w.y, ww: w.w, wh: w.h, slack: p.hand && w.body.className !== "body pad" ? 9 : 0, sx: 0, sy: 0 }, onBody = el.closest(".body");
  if (el.closest(".size") && !p.grab) a.kind = "size";
  else if (!onBody || (p.grab && !w.view)) a.kind = "drag";
  else { a.kind = "body"; w.down?.(p); }
  if (a.kind !== "body" || p.hand) w.el.classList.add("held");
  active.set(p.id, a);
}
function move(p) {
  const a = active.get(p.id); if (!a || a.button) return;
  const w = a.w; if (!wins.has(w)) { active.delete(p.id); return; }
  if (a.slack) { // nothing moves until the hand clearly does, then it starts without a jump
    const dx = p.x - a.x, dy = p.y - a.y; if (Math.hypot(dx, dy) < a.slack) return;
    a.sx = dx; a.sy = dy; a.slack = 0;
  }
  p = { ...p, x: p.x - a.sx, y: p.y - a.sy };
  if (a.kind === "body") { w.move?.(p); return; }
  if (fullWin === w) return;
  if (a.kind === "drag") w.place(a.wx + p.x - a.x, a.wy + p.y - a.y, w.w, w.h);
  else w.place(w.x, w.y, a.ww + p.x - a.x, a.wh + p.y - a.y);
}
function up(p, cancelled = false) {
  const a = active.get(p.id); if (!a) return; active.delete(p.id);
  if (a.button) {
    a.button.classList.remove("press");
    if (!cancelled && a.button.isConnected && Math.hypot(p.x - a.x, p.y - a.y) < 50 && now() - a.t < 1500) {
      if (a.button.dataset.act === "open") toast("Opening files needs a click or tap."); else a.button.click();
    }
    return;
  }
  if (a.kind === "body") a.w.up?.(p);
  if (![...active.values()].some(o => o.w === a.w)) a.w.el.classList.remove("held");
}

const fromEvent = e => ({ id: "m" + e.pointerId, x: e.clientX, y: e.clientY, grab: e.shiftKey || e.button === 2 });
desk.addEventListener("pointerdown", e => {
  if (e.target.closest("button")) return;
  desk.setPointerCapture(e.pointerId); down(fromEvent(e));
});
desk.addEventListener("pointermove", e => move(fromEvent(e)));
desk.addEventListener("pointerup", e => up(fromEvent(e)));
desk.addEventListener("pointercancel", e => up(fromEvent(e), true));
desk.addEventListener("contextmenu", e => e.preventDefault());
desk.addEventListener("wheel", e => { const w = e.target.closest(".win")?.win; if (w?.wheel) { e.preventDefault(); w.wheel(e); } }, { passive: false });

/* ---------- Hands ---------- */
// The camera gives about 30 readings a second. track() handles each one, and advance() moves
// the cursor on every screen refresh in between, so motion stays fluid.
let hands = [], nextId = 0, clock = 0;
const LOST_MS = 260, now = () => clock || performance.now();
const pointer = h => ({ id: h.id, x: h.x, y: h.y, hand: true, grab: h.state === "fist" });
const aspect = () => (video.videoWidth || 4) / (video.videoHeight || 3);
function setHot(h, b) {
  if (h.hot === b) return;
  if (h.hot) { h.hot.classList.remove("hot"); h.wasHot = { b: h.hot, from: h.hotAt, to: clock }; }
  b?.classList.add("hot"); h.hot = b; h.hotAt = clock;
}
function letGo() { for (const h of hands) { up(h, true); setHot(h, null); } hands = []; }

// landmarks and world: arrays of 21 points per hand, as returned by MediaPipe. scores: how sure it is of each.
function onHands(landmarks, world, t, scores = []) {
  if (!stream && !window.airdesk.testing) return; // a late reading after the camera stopped
  if (calibration.live) { letGo(); calibration.feed(landmarks, world, t); return; }
  const size = lm => Math.hypot((lm[0].x - lm[9].x) * aspect(), lm[0].y - lm[9].y), gap = (a, b) => Math.hypot((a[9].x - b[9].x) * aspect(), a[9].y - b[9].y), kept = [];
  // Largest first. Skip one hand reported twice, and people further back in the room.
  for (const i of landmarks.map((_, n) => n).sort((a, b) => size(landmarks[b]) - size(landmarks[a]))) {
    if (!kept.some(k => size(landmarks[i]) < size(landmarks[k]) * 0.45 || gap(landmarks[i], landmarks[k]) < size(landmarks[k]) * 0.35)) kept.push(i);
  }
  // Match all hands together by least total movement, so left and right never swap when both move at once.
  let best = [], least = Infinity;
  const pair = (n, used, cost) => {
    if (cost >= least) return;
    if (n === kept.length) { least = cost; best = used; return; }
    for (const h of hands) { const d = gap(landmarks[kept[n]], h.lm); if (!used.includes(h) && d < 0.35) pair(n + 1, [...used, h], cost + d); }
    pair(n + 1, [...used, null], cost + 0.35);
  };
  pair(0, [], 0);
  kept.forEach((i, n) => {
    let h = best[n];
    if (!h) hands.push(h = { id: "h" + nextId++, fx: new OneEuro(), fy: new OneEuro(), grip: new GripState(), off: { x: 0, y: 0 }, trail: [], state: "open", seen: t, x: null });
    track(h, landmarks[i], world[i], t, scores[i]);
  });
  hands = hands.filter(h => {
    if (t - h.seen < LOST_MS) return true;
    up(h, true); setHot(h, null); return false;
  });
}

function track(h, lm, world, t, score) {
  const read = readHand(world, lm, aspect()), before = h.state, dt = (t - h.seen) / 1000;
  const speed = h.lm && dt > 0 ? Math.hypot((lm[9].x - h.lm[9].x) * aspect(), lm[9].y - h.lm[9].y) / dt : 0;
  h.speed = (h.speed ?? speed) * 0.5 + speed * 0.5; h.issue = problem(lm, read.size, score);
  const state = h.grip.update(read, t, limits(), guardLevel(prefs.guard), h.issue, h.speed);
  // Follow the pinch point normally, and the knuckle during a fist, because fingertips are hidden then.
  const src = state === "fist" ? lm[9] : { x: (lm[4].x + lm[8].x) / 2, y: (lm[4].y + lm[8].y) / 2 };
  const s = toScreen(src, innerWidth, innerHeight, cal.box);
  if (state !== before && (state === "fist" || before === "fist") && h.rx !== undefined) h.off = { x: h.rx - s.x, y: h.ry - s.y };
  else if (state === "open") { h.off.x *= 0.85; h.off.y *= 0.85; }
  h.rx = s.x + h.off.x; h.ry = s.y + h.off.y;
  h.fx.mc = h.fy.mc = steadiness();
  h.tx = h.fx.next(h.rx, dt); h.ty = h.fy.next(h.ry, dt);
  if (h.x === null) { h.x = h.tx; h.y = h.ty; }
  h.lm = lm; h.seen = t; h.gap = read.gap; h.state = state;
  if (state === before) return;
  // A hand that dropped out of use has not chosen to press anything.
  if (before !== "open") up(pointer(h), state === "fist" || !h.grip.armed);
  // Closing the fingers nudges the cursor, so aim from where it was a moment ago.
  if (state !== "open") { const aim = h.trail[0] || h; down({ ...pointer(h), x: aim.x, y: aim.y, button: aimedButton(h, t) }); }
}

// The button this hand was resting on. Passing over one, or landing on it by chance, does not count.
function aimedButton(h, t) {
  const { dwell } = guardLevel(prefs.guard), was = h.wasHot;
  if (h.hot) return t - h.hotAt >= dwell ? h.hot : was && t - was.to < 160 && was.to - was.from >= dwell ? was.b : null;
  return was && t - was.to < 160 && was.to - was.from >= dwell ? was.b : null;
}

function advance(t, dt) {
  clock = t;
  const k = 1 - Math.exp(-dt / 24), cap = v => Math.max(-30, Math.min(30, v));
  for (const h of hands) {
    // Lead slightly in the direction of travel to make up for camera delay, but not when slow or stale.
    const lead = t - h.seen < 90 ? 0.022 * Math.min(1, Math.hypot(h.fx.dx, h.fy.dx) / 900) : 0;
    h.x += (h.tx + cap(h.fx.dx * lead) - h.x) * k; h.y += (h.ty + cap(h.fy.dx * lead) - h.y) * k;
    h.trail.push({ x: h.x, y: h.y, t }); while (h.trail.length > 2 && (t - h.trail[0].t > 150 || h.trail.length > 40)) h.trail.shift();
    if (h.state !== "open") move(pointer(h));
    setHot(h, h.state !== "open" ? null : h.grip.armed && !h.issue ? buttonAt(h.x, h.y, 14) : null);
  }
  for (const w of wins) w.frame?.(dt);
}

function label(text, x, y, W) {
  ctx.font = "600 15px system-ui, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  const w = ctx.measureText(text).width + 28; x = Math.max(w / 2 + 8, Math.min(W - w / 2 - 8, x));
  ctx.fillStyle = "#0f1416"; ctx.beginPath(); ctx.roundRect(x - w / 2, y - 17, w, 34, 11); ctx.fill(); ctx.fillStyle = "#fff"; ctx.fillText(text, x, y + 1);
}
let painted = false;
function paintHands() {
  if (!hands.length && !painted) return;
  const r = Math.min(devicePixelRatio, 2), W = innerWidth, H = innerHeight, cw = Math.round(W * r), ch = Math.round(H * r);
  if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
  ctx.setTransform(r, 0, 0, r, 0, 0); ctx.clearRect(0, 0, W, H); painted = hands.length > 0;
  const { on } = limits(), palm = Math.max(40, Math.min(58, W / 22));
  const anyArmed = hands.some(h => h.grip.armed);
  for (const h of hands) {
    if (!h.grip.armed) { // seen, but not in control yet
      drawHand(ctx, h.lm, h.x, h.y, { palm: palm * 0.8, aspect: aspect(), at: [4, 8], alpha: 0.2 });
      if (h.grip.arming > 0) { ctx.beginPath(); ctx.arc(h.x, h.y, 22, -Math.PI / 2, -Math.PI / 2 + h.grip.arming * Math.PI * 2); ctx.strokeStyle = "#1b2226"; ctx.lineWidth = 6; ctx.stroke(); ctx.strokeStyle = "#f6f7f4"; ctx.lineWidth = 3; ctx.stroke(); }
      const tip = h.issue ? { far: "Move closer", edge: "Move into view", down: "Point your hand up" }[h.issue] : "Open your hand";
      h.idle = h.grip.arming ? 0 : (h.idle || 0) + 1;
      if (tip && !anyArmed && h.idle > 45) label(tip, h.x, Math.min(H - 30, h.y + palm * 1.7), W);
      continue;
    }
    h.idle = 0;
    const held = h.state !== "open", goal = held ? 10 : 10 + Math.min(1, Math.max(0, (h.gap - on) / Math.max(0.2, cal.open - on))) * 16;
    drawHand(ctx, h.lm, h.x, h.y, { palm, aspect: aspect(), at: h.state === "fist" ? [9] : [4, 8], alpha: held ? 0.34 : 0.5 });
    h.rad = h.rad === undefined ? goal : h.rad + (goal - h.rad) * 0.35;
    ctx.beginPath(); ctx.arc(h.x, h.y, h.rad, 0, 7);
    ctx.strokeStyle = "#1b2226"; ctx.lineWidth = 6.5; ctx.stroke(); ctx.strokeStyle = "#ff6b3a"; ctx.lineWidth = 3.5; ctx.stroke();
    if (held) { ctx.fillStyle = "#ff6b3a"; ctx.fill(); }
  }
}

/* ---------- Camera and calibration ---------- */
let tracker = null, lastVideo = -1, starting = false, lastFrame = 0;
const calibration = new Calibration({
  aspect, apply(c) { cal = c; },
  finish(saved) {
    if (saved) { store("airdesk.cal", cal); calibrated = true; toast("Calibration saved."); } else loadCal();
    letGo(); settingsWin?.sync();
  },
});

function cameraError(e) {
  if (!isSecureContext) return "The camera needs a secure (https) address.";
  return { NotAllowedError: "Camera access is blocked. Allow it in your browser's site settings, then try again.",
    NotFoundError: "No camera was found. You can still use a mouse or touch.",
    NotReadableError: "Another app is using the camera. Close it, then try again." }[e.name] || "Hand tracking could not start. Check your connection, then try again.";
}
async function startCamera(firstRun = true) {
  if (starting || stream) return; starting = true;
  const say = text => { $("status").textContent = text; if ($("welcome").hidden) toast(text); };
  $("start").disabled = $("camBtn").disabled = true; say("Waiting for the camera…");
  try {
    if (!navigator.mediaDevices) throw new Error("No camera API");
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } } });
    stream.getVideoTracks()[0].onended = () => { stopCamera(); toast("The camera stopped."); };
    video.srcObject = stream; await video.play();
    if (!tracker) {
      say("Loading hand tracking. The first time takes a little longer…");
      tracker = await createTracker(onHands, () => { stopCamera(); toast("Hand tracking stopped. Start the camera to try again."); });
    }
    showVideo(); $("welcome").hidden = true; $("camBtn").setAttribute("aria-pressed", "true"); $("camBtn").title = "Stop camera";
    if (firstRun && !calibrated) calibration.start(); else if (firstRun) toast("Hold up a hand, then pinch to grab.");
  } catch (e) { console.error(e); stopCamera(); say(cameraError(e)); }
  starting = false; $("start").disabled = $("camBtn").disabled = false;
}
function stopCamera() {
  stream?.getTracks().forEach(t => { t.onended = null; t.stop(); }); stream = null; video.srcObject = null; showVideo();
  if (calibration.on) calibration.end(false);
  letGo(); $("camBtn").setAttribute("aria-pressed", "false"); $("camBtn").title = "Start camera";
}

function loop(t) {
  requestAnimationFrame(loop);
  if (stream && tracker && video.readyState >= 2 && video.currentTime !== lastVideo) { lastVideo = video.currentTime; tracker.detect(video, t); }
  if (!window.airdesk.testing) advance(t, Math.min(60, Math.max(1, t - lastFrame)));
  lastFrame = t; paintHands(); calibration.paint();
}

/* ---------- Controls ---------- */
const acts = { model: () => openModel(), doc: () => openDoc(), sketch: openSketch, open: () => $("file").click(), tidy, settings: openSettings, camera: () => stream ? stopCamera() : startCamera() };
$("dock").addEventListener("click", e => acts[e.target.closest("button")?.dataset.act]?.());
$("file").onchange = e => { openFiles(e.target.files); e.target.value = ""; };
$("start").onclick = () => startCamera();
$("skip").onclick = () => { $("welcome").hidden = true; };
addEventListener("keydown", e => {
  if (e.key === "Escape") { if (calibration.on) calibration.end(false); else fullWin?.full(false); return; }
  const d = { PageDown: 1, " ": 1, PageUp: -1 }[e.key]; if (!d || (e.key === " " && e.target.closest?.("button"))) return;
  const w = fullWin || [...wins].filter(x => x.page).sort((a, b) => b.el.style.zIndex - a.el.style.zIndex)[0];
  if (w?.page) { e.preventDefault(); w.page(d); }
});
// Leaving the browser's own full screen (Escape or a swipe) also shrinks the window.
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement) fullWin?.full(false); });
addEventListener("dragover", e => e.preventDefault());
addEventListener("drop", e => { e.preventDefault(); openFiles(e.dataTransfer.files); });
addEventListener("resize", () => { for (const w of wins) w.place(w.x, w.y, w.w, w.h); });
document.addEventListener("visibilitychange", () => { if (document.hidden) letGo(); });

// For tests and tinkering in the console.
window.airdesk = { onHands, advance, wins, calibration, prefs, get hands() { return hands; }, get cal() { return cal; }, get tracker() { return tracker?.kind; } };
openDoc(); openModel(); tidy();
requestAnimationFrame(loop);

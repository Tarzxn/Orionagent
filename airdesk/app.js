// Air Desk: hands, mouse and touch all feed the same three calls: down, move, up.
import { readHand, OneEuro, GripState, toScreen, PINCH_ON } from "./gestures.js";
import { ModelView } from "./model.js";

const $ = id => document.getElementById(id);
const desk = $("desk"), video = $("video"), canvas = $("hands"), ctx = canvas.getContext("2d");
const wins = new Set(), DOCK = 86, BAR = 52;
let topZ = 1, toastTimer;

function toast(text) {
  $("toast").textContent = text; $("toast").classList.add("on");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $("toast").classList.remove("on"), 3200);
}

/* ---------- Windows ---------- */
class Win {
  constructor(title, cls, buttons = []) {
    this.el = document.createElement("section"); this.el.className = "win"; this.el.win = this;
    this.el.innerHTML = `<header class="bar"><h2></h2></header><div class="body ${cls}"></div><div class="size"></div>`;
    this.bar = this.el.firstChild; this.body = this.el.children[1];
    this.setTitle(title);
    for (const [label, fn] of buttons) this.button(label, fn);
    const x = this.button("×", () => this.close()); x.className = "x"; x.setAttribute("aria-label", "Close window");
    desk.append(this.el); wins.add(this); this.front();
  }
  setTitle(t) { this.title = t; this.bar.firstChild.textContent = t; this.el.setAttribute("aria-label", t); }
  button(label, fn) {
    const b = document.createElement("button"); b.textContent = label; b.onclick = () => fn(b); this.bar.append(b); return b;
  }
  front() { this.el.style.zIndex = ++topZ; }
  place(x, y, w, h) {
    const W = innerWidth, H = innerHeight;
    this.w = Math.max(Math.min(260, W - 16), Math.min(w, W - 16)); this.h = Math.max(200, Math.min(h, H - 16));
    this.x = Math.min(W - 90, Math.max(90 - this.w, x)); this.y = Math.min(H - DOCK - BAR, Math.max(0, y));
    Object.assign(this.el.style, { left: this.x + "px", top: this.y + "px", width: this.w + "px", height: this.h + "px" });
    if (this.w !== this.lw || this.h !== this.lh) { this.lw = this.w; this.lh = this.h; this.resized?.(); }
  }
  close() { this.dispose?.(); this.el.remove(); wins.delete(this); }
}

function tidy() {
  const list = [...wins]; if (!list.length) return;
  const g = 14, W = innerWidth, H = innerHeight - DOCK, n = list.length;
  const cols = W < 700 ? 1 : n === 1 ? 1 : n <= 4 ? 2 : 3, rows = Math.ceil(n / cols);
  if (W < 700 && n > 2) { // too small to tile, so stack with the title bars showing
    list.sort((a, b) => a.el.style.zIndex - b.el.style.zIndex);
    list.forEach((w, i) => w.place(8, 8 + i * BAR, W - 16, H - 16 - (n - 1) * BAR)); return;
  }
  const cw = (W - g * (cols + 1)) / cols, ch = (H - g * (rows + 1)) / rows;
  list.forEach((w, i) => w.place(g + (i % cols) * (cw + g), g + Math.floor(i / cols) * (ch + g), cw, ch));
}
function drop(w) {
  const W = innerWidth, H = innerHeight - DOCK, k = (wins.size - 1) % 5, w0 = Math.min(560, W - 16), h0 = Math.min(480, H - 20);
  w.place((W - w0) / 2 + k * 26 - 40, 20 + k * 26, w0, h0); return w;
}

/* ---------- Model, document and sketch windows ---------- */
function openModel(file) {
  const w = new Win(file ? file.name : "Drone", "view", [
    ["Rotate", b => { v.mode = v.mode === "rotate" ? "move" : "rotate"; b.textContent = v.mode === "rotate" ? "Rotate" : "Move"; b.setAttribute("aria-label", "One-hand mode: " + v.mode); }],
    ["Reset", () => v.reset()],
  ]);
  let v;
  try { v = new ModelView(w.body); }
  catch (e) { console.error(e); w.body.innerHTML = '<p class="note">3D graphics are not available in this browser.</p>'; return drop(w); }
  w.view = v; w.resized = () => v.resize(); w.frame = () => v.frame(); w.dispose = () => v.dispose();
  w.down = p => v.down(p); w.move = p => v.move(p); w.up = p => v.up(p); w.wheel = e => v.zoom(Math.exp(-e.deltaY * 0.0015));
  drop(w);
  if (file) v.load(file).catch(e => { console.error(e); w.close(); toast(`Could not open ${file.name}. ${/\.gltf$/i.test(file.name) ? "Export it as a single .glb file." : e.message}`); });
  return w;
}

function scroller(w) {
  let last = null, vel = 0, id = null;
  w.down = p => { if (id === null) { id = p.id; last = { y: p.y, t: performance.now() }; vel = 0; } };
  w.move = p => {
    if (p.id !== id) return;
    const t = performance.now(), dy = last.y - p.y; w.body.scrollTop += dy;
    vel = vel * 0.6 + (dy / Math.max(8, t - last.t)) * 16 * 0.4; last = { y: p.y, t };
  };
  w.up = p => { if (p.id !== id) return; id = null; if (performance.now() - last.t > 90) vel = 0; };
  w.frame = () => { if (id === null && Math.abs(vel) > 0.4) { w.body.scrollTop += vel; vel *= 0.95; } };
  w.wheel = e => { vel = 0; w.body.scrollTop += e.deltaY; };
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
  w.body.replaceChildren();
  // Pages are drawn near the viewport and released once far away, to keep memory low on tablets.
  const io = new IntersectionObserver(es => es.forEach(async e => {
    const c = e.target; c.want = e.isIntersecting;
    if (!c.want) { if (c.done) { c.width = c.height = 1; c.done = false; } return; }
    if (c.done || c.busy) return;
    c.busy = true;
    try {
      const page = await pdf.getPage(c.n), one = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: Math.min(1600, Math.max(900, w.w * devicePixelRatio)) / one.width });
      c.style.aspectRatio = `${one.width} / ${one.height}`; c.width = vp.width; c.height = vp.height;
      await page.render({ canvas: c, canvasContext: c.getContext("2d"), viewport: vp }).promise; c.done = true;
    } catch (err) { console.error("PDF page", c.n, err); }
    c.busy = false;
    if (!c.want && c.done) { c.width = c.height = 1; c.done = false; }
  }), { root: w.body, rootMargin: "1200px 0px" });
  for (let n = 1; n <= pdf.numPages; n++) {
    const c = document.createElement("canvas"); c.className = "page"; c.n = n; c.width = c.height = 1;
    c.style.aspectRatio = `${first.width} / ${first.height}`; w.body.append(c); io.observe(c);
  }
  w.dispose = () => { io.disconnect(); task.destroy(); };
}

const GUIDE = `# Using Air Desk

The ring on screen follows your thumb and index finger. It tightens as they get closer and fills in when you have hold of something.

## Pinch

- Pinch a button to press it.
- Pinch a page and move up or down to scroll. Let go while moving and it keeps gliding.
- Pinch a model and move to turn it.
- Pinch a title bar to move its window, or the bottom-right corner to resize it.

## Fist

- Close your fist over a model to carry it around its window.
- Close your fist over a document or sketch to carry the whole window.

If fists are awkward, press Rotate on the model window. It switches to Move, so a pinch carries the model instead.

## Two hands

Pinch the same model with both hands. Pull apart to enlarge it, push together to shrink it, and turn your hands like a steering wheel to tilt it.

## Opening your own files

Press Open file with a mouse, trackpad or finger. Browsers do not let a hand gesture open the file picker. You can also drag files onto the desk.

- Models: GLB, STL, OBJ and self-contained GLTF
- Documents: PDF, Markdown, text and code
- Pictures: PNG, JPG, WebP and GIF

## If tracking is shaky

- Face a light. A bright window behind you makes hands hard to see.
- Keep your whole hand in view, about 40 to 80 cm from the camera.
- Turn your palm towards the camera and leave your other fingers loose when you pinch.

## Without a camera

Drag with a mouse or finger. Hold Shift, or use the right mouse button, to carry a model. Scroll to zoom it.

Files and video stay in this browser tab. Nothing is uploaded, and files close when you reload the page.
`;

function openDoc(file) {
  const w = new Win(file ? file.name : "Guide", "doc"); scroller(w); drop(w);
  if (!file) { w.body.append(renderText(GUIDE, true)); return w; }
  const load = async () => {
    if (/\.pdf$/i.test(file.name)) { w.body.innerHTML = '<p class="note">Opening document…</p>'; return renderPdf(w, file); }
    if (file.type.startsWith("image/")) {
      const img = new Image(), url = URL.createObjectURL(file); img.alt = file.name; img.draggable = false; img.src = url;
      w.dispose = () => URL.revokeObjectURL(url); await img.decode(); w.body.append(img); return;
    }
    if (file.size > 3e6) throw new Error("Text files can be up to 3 MB.");
    w.body.append(renderText(await file.text(), /\.(md|markdown)$/i.test(file.name)));
  };
  load().catch(e => { console.error(e); w.close(); toast(`Could not open ${file.name}. ${e.message}`); });
  return w;
}

function openSketch() {
  const lines = [], live = new Map();
  const w = new Win("Sketch", "pad", [["Undo", () => { lines.pop(); draw(); }], ["Clear", () => { lines.length = 0; draw(); }]]);
  const c = document.createElement("canvas"), g = c.getContext("2d"); w.body.append(c);
  const stroke = (l, from = 1) => {
    if (l.length === 1) { g.beginPath(); g.arc(l[0].x, l[0].y, 2, 0, 7); g.fill(); return; }
    g.beginPath(); g.moveTo(l[from - 1].x, l[from - 1].y); for (let i = from; i < l.length; i++) g.lineTo(l[i].x, l[i].y); g.stroke();
  };
  const draw = () => {
    const r = Math.min(devicePixelRatio, 2); c.width = w.body.clientWidth * r; c.height = w.body.clientHeight * r;
    g.setTransform(r, 0, 0, r, 0, 0); g.lineWidth = 4; g.lineCap = g.lineJoin = "round"; g.strokeStyle = g.fillStyle = "#1c2327"; lines.forEach(l => stroke(l));
  };
  const pt = p => { const b = w.body.getBoundingClientRect(); return { x: p.x - b.left, y: p.y - b.top }; };
  w.resized = draw;
  w.down = p => { const l = [pt(p)]; live.set(p.id, l); lines.push(l); };
  w.move = p => { const l = live.get(p.id); if (l) { l.push(pt(p)); stroke(l, l.length - 1); } };
  w.up = p => { const l = live.get(p.id); if (l?.length === 1) stroke(l); live.delete(p.id); };
  return drop(w);
}

function openFiles(files) {
  for (const f of files) {
    if (/\.(glb|gltf|stl|obj)$/i.test(f.name)) openModel(f);
    else if (/\.(pdf|md|markdown|txt|csv|json|log|py|js|ts|css|html|c|cpp|h|ino|yaml|yml)$/i.test(f.name) || /^(text|image)\//.test(f.type)) openDoc(f);
    else toast(`${f.name} is not a supported file type.`);
  }
}

/* ---------- One input layer for hands, mouse and touch ---------- */
const active = new Map(); // pointer id -> what it is holding

function buttonAt(x, y, reach = 0) {
  const hit = document.elementFromPoint(x, y)?.closest("button");
  if (hit || !reach) return hit || null;
  for (let a = 0; a < 8; a++) { // hands are less exact than a mouse, so look slightly around the point
    const b = document.elementFromPoint(x + Math.cos(a * Math.PI / 4) * reach, y + Math.sin(a * Math.PI / 4) * reach)?.closest("button");
    if (b) return b;
  }
  return null;
}

function down(p) {
  const el = document.elementFromPoint(p.x, p.y); if (!el) return;
  if (p.hand && !p.grab) {
    const b = buttonAt(p.x, p.y, 14);
    if (b && !b.disabled) { b.classList.add("press"); active.set(p.id, { button: b, x: p.x, y: p.y }); return; }
  }
  const w = el.closest(".win")?.win; if (!w) return;
  w.front();
  const start = { w, x: p.x, y: p.y, wx: w.x, wy: w.y, ww: w.w, wh: w.h };
  const onBody = el.closest(".body");
  if (el.closest(".size") && !p.grab) start.kind = "size";
  else if (!onBody || (p.grab && !w.view)) start.kind = "drag";
  else { start.kind = "body"; w.down?.(p); }
  if (start.kind !== "body" || p.hand) w.el.classList.add("held");
  active.set(p.id, start);
}
function move(p) {
  const a = active.get(p.id); if (!a || a.button) return;
  if (!a.w.el.isConnected) { active.delete(p.id); return; }
  if (a.kind === "drag") a.w.place(a.wx + p.x - a.x, a.wy + p.y - a.y, a.w.w, a.w.h);
  else if (a.kind === "size") a.w.place(a.w.x, a.w.y, a.ww + p.x - a.x, a.wh + p.y - a.y);
  else a.w.move?.(p);
}
function up(p, cancelled = false) {
  const a = active.get(p.id); if (!a) return; active.delete(p.id);
  if (a.button) {
    a.button.classList.remove("press");
    if (!cancelled && a.button.isConnected && Math.hypot(p.x - a.x, p.y - a.y) < 90) {
      if (a.button.dataset.act === "open") toast("Open file needs a click or tap."); else a.button.click();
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
desk.addEventListener("wheel", e => { const w = e.target.closest(".body")?.parentNode.win; if (w?.wheel) { e.preventDefault(); w.wheel(e); } }, { passive: false });

/* ---------- Hands ---------- */
let hands = [], nextId = 0;
const LOST_MS = 260;

// landmarks and world: arrays of 21 points per hand, as returned by MediaPipe.
function onHands(landmarks, world, t) {
  const free = new Set(hands);
  landmarks.forEach((lm, i) => {
    let best = null, bd = 0.3;
    for (const h of free) { const d = Math.hypot(h.wrist.x - lm[0].x, h.wrist.y - lm[0].y); if (d < bd) { bd = d; best = h; } }
    if (best) free.delete(best);
    else hands.push(best = { id: "h" + nextId++, fx: new OneEuro(), fy: new OneEuro(), grip: new GripState(), off: { x: 0, y: 0 }, trail: [], state: "open", seen: t, x: 0, y: 0 });
    track(best, lm, world[i], t);
  });
  hands = hands.filter(h => {
    if (t - h.seen < LOST_MS) return true;
    up(h, true); setHot(h, null); return false;
  });
}

function track(h, lm, world, t) {
  const read = readHand(world), first = !h.trail.length, before = h.state, state = h.grip.update(read, t);
  // Track the pinch point normally, and the knuckle during a fist, because fingertips are hidden then.
  const src = state === "fist" ? lm[9] : { x: (lm[4].x + lm[8].x) / 2, y: (lm[4].y + lm[8].y) / 2 };
  const s = toScreen(src, innerWidth, innerHeight);
  if (state !== before && (state === "fist" || before === "fist") && !first) h.off = { x: h.rx - s.x, y: h.ry - s.y };
  else if (state === "open") { h.off.x *= 0.85; h.off.y *= 0.85; }
  h.rx = s.x + h.off.x; h.ry = s.y + h.off.y;
  const dt = (t - h.seen) / 1000;
  h.x = h.fx.next(h.rx, dt); h.y = h.fy.next(h.ry, dt);
  h.wrist = lm[0]; h.lm = lm; h.seen = t; h.gap = read.gap; h.state = state;
  h.trail.push({ x: h.x, y: h.y, t }); while (h.trail.length > 2 && t - h.trail[0].t > 130) h.trail.shift();
  const p = { id: h.id, x: h.x, y: h.y, hand: true, grab: state === "fist" };
  if (state !== before) {
    if (before !== "open") up(p, state === "fist");
    if (state !== "open") {
      // Closing the fingers nudges the cursor, so aim from where it was a moment ago.
      const aim = h.trail[0]; down({ ...p, x: aim.x, y: aim.y }); move(p);
    }
  } else if (state !== "open") move(p);
  setHot(h, state === "open" ? buttonAt(h.x, h.y, 14) : null);
}
function setHot(h, b) { if (h.hot === b) return; h.hot?.classList.remove("hot"); b?.classList.add("hot"); h.hot = b; }

const BONES = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],[9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
let painted = false;
function paintHands() {
  if (!hands.length && !painted) return;
  const r = Math.min(devicePixelRatio, 2), W = innerWidth, H = innerHeight;
  if (canvas.width !== Math.round(W * r) || canvas.height !== Math.round(H * r)) { canvas.width = Math.round(W * r); canvas.height = Math.round(H * r); }
  ctx.setTransform(r, 0, 0, r, 0, 0); ctx.clearRect(0, 0, W, H); painted = hands.length > 0;
  for (const h of hands) {
    // A small hand drawn around the cursor, so it lines up with what you are pointing at.
    const cx = (h.lm[4].x + h.lm[8].x) / 2, cy = (h.lm[4].y + h.lm[8].y) / 2, asp = (video.videoWidth || 4) / (video.videoHeight || 3), k = 330;
    const pt = i => [h.x - (h.lm[i].x - cx) * k * asp, h.y + (h.lm[i].y - cy) * k];
    ctx.lineCap = "round"; ctx.beginPath();
    for (const [a, b] of BONES) { ctx.moveTo(...pt(a)); ctx.lineTo(...pt(b)); }
    ctx.strokeStyle = "rgba(28,35,39,.45)"; ctx.lineWidth = 5; ctx.stroke(); ctx.strokeStyle = "rgba(255,255,255,.8)"; ctx.lineWidth = 2; ctx.stroke();
    const held = h.state !== "open", rad = held ? 11 : 11 + Math.min(1, Math.max(0, (h.gap - PINCH_ON) / 1.2)) * 17;
    ctx.beginPath(); ctx.arc(h.x, h.y, rad, 0, 7);
    ctx.strokeStyle = "#1c2327"; ctx.lineWidth = 6; ctx.stroke(); ctx.strokeStyle = "#ff6b3a"; ctx.lineWidth = 3; ctx.stroke();
    if (held) { ctx.fillStyle = "#ff6b3a"; ctx.fill(); }
  }
}

/* ---------- Camera ---------- */
let landmarker = null, stream = null, lastVideo = -1, starting = false;

async function loadTracker() {
  if (landmarker) return landmarker;
  const { HandLandmarker, FilesetResolver } = await import("../facemesh/vendor/vision_bundle.mjs");
  const files = await FilesetResolver.forVisionTasks(new URL("../facemesh/vendor/wasm", import.meta.url).href);
  const make = delegate => HandLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: new URL("./models/hand_landmarker.task", import.meta.url).href, delegate },
    runningMode: "VIDEO", numHands: 2, minHandDetectionConfidence: 0.6, minHandPresenceConfidence: 0.6, minTrackingConfidence: 0.6,
  });
  try { landmarker = await make("GPU"); } catch (e) { console.warn("GPU tracking unavailable, using CPU", e); landmarker = await make("CPU"); }
  return landmarker;
}
function cameraError(e) {
  if (!isSecureContext) return "The camera needs a secure (https) address.";
  return { NotAllowedError: "Camera access is blocked. Allow it in your browser's site settings, then try again.",
    NotFoundError: "No camera was found. You can still use a mouse or touch.",
    NotReadableError: "Another app is using the camera. Close it, then try again." }[e.name] || "Hand tracking could not start. Check your connection, then try again.";
}
async function startCamera() {
  if (starting || stream) return; starting = true;
  $("start").disabled = $("camBtn").disabled = true; $("status").textContent = "Waiting for the camera…";
  try {
    if (!navigator.mediaDevices) throw new Error("No camera API");
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } } });
    stream.getVideoTracks()[0].onended = () => { stopCamera(); toast("The camera stopped."); };
    video.srcObject = stream; await video.play();
    $("status").textContent = "Loading hand tracking. The first time takes a little longer…";
    await loadTracker();
    video.classList.add("on"); $("welcome").hidden = true; $("camBtn").textContent = "Stop camera"; toast("Hold up a hand, then pinch to grab.");
  } catch (e) {
    console.error(e); stopCamera(); $("status").textContent = cameraError(e); if ($("welcome").hidden) toast(cameraError(e));
  }
  starting = false; $("start").disabled = $("camBtn").disabled = false;
}
function stopCamera() {
  stream?.getTracks().forEach(t => { t.onended = null; t.stop(); }); stream = null; video.srcObject = null; video.classList.remove("on");
  for (const h of hands) { up(h, true); setHot(h, null); } hands = []; $("camBtn").textContent = "Start camera";
}

let failures = 0;
function loop(t) {
  requestAnimationFrame(loop);
  if (stream && landmarker && video.readyState >= 2 && video.currentTime !== lastVideo) {
    lastVideo = video.currentTime;
    try { const r = landmarker.detectForVideo(video, t); failures = 0; onHands(r.landmarks, r.worldLandmarks, t); }
    catch (e) { if (++failures === 30) { console.error(e); stopCamera(); toast("Hand tracking stopped. Start the camera to try again."); } }
  }
  for (const w of wins) w.frame?.();
  paintHands();
}

/* ---------- Controls ---------- */
const acts = { model: () => openModel(), doc: () => openDoc(), sketch: openSketch, open: () => $("file").click(), tidy, camera: () => stream ? stopCamera() : startCamera() };
$("dock").addEventListener("click", e => acts[e.target.closest("button")?.dataset.act]?.());
$("file").onchange = e => { openFiles(e.target.files); e.target.value = ""; };
$("start").onclick = startCamera;
$("skip").onclick = () => { $("welcome").hidden = true; };
addEventListener("dragover", e => e.preventDefault());
addEventListener("drop", e => { e.preventDefault(); openFiles(e.dataTransfer.files); });
addEventListener("resize", () => { for (const w of wins) w.place(w.x, w.y, w.w, w.h); });
document.addEventListener("visibilitychange", () => { if (document.hidden) for (const h of hands) up(h, true); });

openDoc(); openModel(); tidy();
requestAnimationFrame(loop);
window.airdesk = { onHands, wins, get hands() { return hands; } }; // for tests and tinkering in the console

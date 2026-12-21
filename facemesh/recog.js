// Face recognition for FaceMesh Live.
// face-api.js (TinyFaceDetector + 68 landmarks + 128-d ResNet descriptor) runs in a Web Worker
// (recog-worker.js) so the camera and mesh never freeze. MediaPipe (app.js) supplies liveness
// (blink) and head pose to gate enrolment and labels.
// People are enrolled live on camera only, with consent, and stored only in this browser.

const MODEL_URL = new URL("./vendor/face-api/model", import.meta.url).href;
const MAX_FRAME_W = 640;          // frames sent to the worker are scaled down to this width
const STALL_MS = 20000;           // if the worker hasn't answered by then, report it
const STORE_KEY = "facemesh.people.v1";
const SAMPLES = 5;               // descriptors captured per enrolment
const LIVE_WINDOW_MS = 10000;    // a blink within this window counts as "live"
let RECOG_INTERVAL_MS = 350;
let INPUT_SIZE = 320;

const state = {
  ready: false, loading: false, enabled: false, busy: false, lastRun: 0,
  threshold: 0.40,
  people: load(),
  results: [],                   // [{box:{x,y,w,h} normalised, name, distance}]
  blink: [],                     // per MediaPipe face index: {closed, lastBlink}
  enrol: null,                   // {name, stage, samples[], started}
};

function load() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY)) || []; } catch { return []; }
}
function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state.people)); }
  catch (e) { console.warn("Couldn't save people:", e); }
}

// ---- Worker plumbing ----
let worker = null, reqId = 0, statusCb = null, initPromise = null;
const pending = new Map();   // request id -> resolve

function startWorker() {
  worker = new Worker(new URL("./recog-worker.js", import.meta.url), { type: "module" });
  worker.onmessage = ({ data }) => {
    if (data.type === "status") statusCb?.(data.text);
    else if (data.type === "diag") console.log("DIAG " + JSON.stringify(data));
    else if (data.type === "result" || data.type === "error") {
      const resolve = pending.get(data.id);
      if (resolve) { pending.delete(data.id); resolve(data); }
      else if (data.type === "error") console.warn("Recognition worker:", data.message);
    }
  };
  worker.onerror = (e) => { console.error("Recognition worker crashed:", e.message); statusCb?.("Recognition stopped: " + (e.message || "worker error")); };
  return new Promise((resolve, reject) => {
    const onInit = ({ data }) => {
      if (data.type === "ready") { worker.removeEventListener("message", onInit); resolve(data.backend); }
      if (data.type === "error") { worker.removeEventListener("message", onInit); reject(new Error(data.message)); }
    };
    worker.addEventListener("message", onInit);
    worker.postMessage({ type: "init", modelUrl: MODEL_URL, inputSize: INPUT_SIZE });
  });
}

export async function ensureModels(setMsg) {
  if (setMsg) statusCb = setMsg;
  if (state.ready) return true;
  if (!initPromise) {
    state.loading = true;
    statusCb?.("Loading recognition models (~7 MB)…");
    initPromise = startWorker().then((backend) => {
      state.ready = true; statusCb?.(`Ready · ${backend} (background)`); return true;
    }).catch((e) => {
      console.error(e); statusCb?.("Couldn't start recognition: " + (e.message || e));
      worker?.terminate(); worker = null; initPromise = null; return false;
    }).finally(() => { state.loading = false; });
  }
  return initPromise;
}

const frameCanvas = document.createElement("canvas");
async function detectInWorker(video) {
  const scale = Math.min(1, MAX_FRAME_W / video.videoWidth);
  frameCanvas.width = Math.round(video.videoWidth * scale);
  frameCanvas.height = Math.round(video.videoHeight * scale);
  frameCanvas.getContext("2d").drawImage(video, 0, 0, frameCanvas.width, frameCanvas.height);
  const bitmap = await createImageBitmap(frameCanvas);
  const id = ++reqId;
  const reply = new Promise((resolve) => pending.set(id, resolve));
  worker.postMessage({ type: "detect", id, bitmap }, [bitmap]);
  // Never wait forever: a lost reply would otherwise stop recognition silently.
  const timer = setTimeout(() => {
    statusCb?.("Recognition is running slowly on this device…");
    pending.get(id)?.({ type: "error", message: "Recognition timed out" }); pending.delete(id);
  }, STALL_MS);
  const data = await reply; clearTimeout(timer);
  if (data.type === "error") throw new Error(data.message);
  return data.faces;
}

function euclidean(a, b) {
  let s = 0; for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; }
  return Math.sqrt(s);
}

/** Lighter settings for phones: smaller detector input, fewer runs per second. */
export function setPerformance({ inputSize, intervalMs }) {
  if (inputSize) { INPUT_SIZE = inputSize; worker?.postMessage({ type: "config", inputSize }); }
  if (intervalMs) RECOG_INTERVAL_MS = intervalMs;
}

export const setEnabled = (on) => { state.enabled = on; if (!on) state.results = []; };
export const setThreshold = (t) => { state.threshold = t; };
export const people = () => state.people;
export function removePerson(id) { state.people = state.people.filter(p => p.id !== id); save(); }
export function removeAll() { state.people = []; save(); }

export function startEnrol(name) {
  state.enrol = { name, stage: "blink", samples: [], started: performance.now() };
}
export const cancelEnrol = () => { state.enrol = null; };

const MARGIN = 0.05; // the best person must beat the next-best person by this much

function bestMatch(desc) {
  // Closest sample per person, then compare the top two people.
  const perPerson = state.people.map(p => ({
    name: p.name, distance: Math.min(...p.descriptors.map(d => euclidean(desc, d))),
  })).sort((a, b) => a.distance - b.distance);
  const best = perPerson[0] || { name: null, distance: Infinity };
  const second = perPerson[1]?.distance ?? Infinity;
  return { name: best.name, distance: best.distance, ambiguous: second - best.distance < MARGIN };
}

// Liveness: track a closed→open eye transition per face from MediaPipe blendshapes.
function updateBlink(res, now) {
  const n = res.faceLandmarks.length;
  state.blink.length = n;
  for (let i = 0; i < n; i++) {
    const b = state.blink[i] ||= { closed: false, lastBlink: 0 };
    const c = res.faceBlendshapes?.[i]?.categories || [];
    const score = Math.max(c.find(x => x.categoryName === "eyeBlinkLeft")?.score || 0,
                           c.find(x => x.categoryName === "eyeBlinkRight")?.score || 0);
    if (score > 0.5) b.closed = true;
    else if (b.closed && score < 0.25) { b.closed = false; b.lastBlink = now; }
  }
}

function faceBoxNorm(lm) {
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  for (const p of lm) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// Which MediaPipe face is nearest to a face-api box (both normalised 0..1)?
function nearestFace(res, box) {
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  let best = -1, bd = Infinity;
  res.faceLandmarks.forEach((lm, i) => {
    const b = faceBoxNorm(lm), d = Math.hypot(b.x + b.w / 2 - cx, b.y + b.h / 2 - cy);
    if (d < bd) { bd = d; best = i; }
  });
  return bd < 0.15 ? best : -1;
}

/**
 * Called every frame from app.js after MediaPipe runs.
 * poses: [{yaw,pitch,roll}] in degrees per face. Returns a status string for the UI.
 */
let latestRes = null;
export function onFrame(video, res, poses, now) {
  latestRes = res;
  updateBlink(res, now);
  const e = state.enrol;
  let status = null;

  if (e) {
    if (now - e.started > 30000) { state.enrol = null; return "Enrolment timed out."; }
    if (res.faceLandmarks.length !== 1) status = "Enrolment needs exactly one face in view.";
    else if (e.stage === "blink") {
      status = "Blink once to confirm this is a live person…";
      if (state.blink[0]?.lastBlink > e.started) e.stage = "capture";
    } else {
      const p = poses[0];
      status = Math.abs(p.yaw) > 20 || Math.abs(p.pitch) > 20
        ? "Look at the camera…"
        : `Hold still, capturing ${e.samples.length}/${SAMPLES}…`;
    }
  }

  const due = now - state.lastRun > RECOG_INTERVAL_MS;
  const wantCapture = e?.stage === "capture" && res.faceLandmarks.length === 1
    && Math.abs(poses[0].yaw) <= 20 && Math.abs(poses[0].pitch) <= 20;
  if (state.ready && !state.busy && due && (state.enabled || wantCapture) && video.videoWidth) {
    state.busy = true; state.lastRun = now;
    run(video, res, wantCapture).catch((err) => console.warn(err)).finally(() => { state.busy = false; });
  }
  return status;
}

async function run(video, res, capture) {
  const dets = await detectInWorker(video);
  const now = performance.now();

  const e = state.enrol;
  if (capture && e && dets.length === 1 && dets[0].score > 0.7) {
    e.samples.push(dets[0].descriptor);
    if (e.samples.length >= SAMPLES) {
      state.people.push({ id: crypto.randomUUID?.() || String(Date.now()), name: e.name,
                          descriptors: e.samples, created: new Date().toISOString() });
      save(); state.enrol = null;
      onEnrolled?.(e.name);
    }
  }

  // MediaPipe results may have moved on while the worker ran; match against the newest frame.
  res = latestRes || res;
  state.results = state.enabled ? dets.map(d => {
    const box = d.box;
    const m = bestMatch(d.descriptor);
    const fi = nearestFace(res, box);
    const live = fi >= 0 && now - (state.blink[fi]?.lastBlink || 0) < LIVE_WINDOW_MS;
    const close = m.distance <= state.threshold;
    return { box, live, distance: m.distance, name: close && !m.ambiguous ? m.name : null,
             unsure: close && m.ambiguous, t: now };
  }) : [];
}

let onEnrolled = null;
export const onEnrolledCallback = (fn) => { onEnrolled = fn; };

/** Draw labels onto the overlay canvas. Text is counter-flipped when the canvas is CSS-mirrored. */
export function draw(ctx, w, h, mirrored) {
  const now = performance.now(), s = Math.max(1, w / 640);
  for (const r of state.results) {
    if (now - r.t > 1500) continue;
    const x = r.box.x * w, y = r.box.y * h, bw = r.box.w * w, bh = r.box.h * h;
    const known = !!r.name;
    const colour = known ? (r.live ? "#5ad1c4" : "#f5c26b") : "#8a919c";
    ctx.strokeStyle = colour; ctx.lineWidth = 2 * s; ctx.strokeRect(x, y, bw, bh);

    const label = !state.people.length ? "No one enrolled"
      : known ? (r.live ? `Likely: ${r.name}` : `${r.name}? · blink to verify`)
      : r.unsure ? "Unsure · looks like more than one person"
      : "Unknown";
    const sub = isFinite(r.distance) ? `distance ${r.distance.toFixed(2)}` : "";
    ctx.save();
    ctx.font = `600 ${14 * s}px system-ui, sans-serif`;
    const tw = Math.max(ctx.measureText(label).width, ctx.measureText(sub).width) + 12 * s;
    ctx.translate(x + bw / 2, y - 6 * s);
    if (mirrored) ctx.scale(-1, 1);
    ctx.fillStyle = "rgba(13,15,18,0.8)";
    ctx.fillRect(-tw / 2, -36 * s, tw, 34 * s);
    ctx.fillStyle = colour; ctx.textAlign = "center";
    ctx.fillText(label, 0, -20 * s);
    ctx.font = `${11 * s}px system-ui, sans-serif`; ctx.fillStyle = "#8a919c";
    ctx.fillText(sub, 0, -7 * s);
    ctx.restore();
  }
}

// Exposed for the self-test page only.
export const _internal = { bestMatch, state, detectInWorker, diag: () => worker?.postMessage({ type: "diag" }) };

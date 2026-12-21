// FaceMesh Live - real-time 478-point face mesh using MediaPipe Face Landmarker.
// Library + WASM are vendored in ./vendor so nothing loads from a CDN.
import { FaceLandmarker, FilesetResolver } from "./vendor/vision_bundle.mjs";
import * as recog from "./recog.js";

const LOCAL_MODEL = "models/face_landmarker.task";
const REMOTE_MODEL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

const $ = (id) => document.getElementById(id);
const video = $("video"), canvas = $("overlay"), ctx = canvas.getContext("2d");
const opt = {
  mesh: $("optMesh"), contours: $("optContours"), iris: $("optIris"),
  points: $("optPoints"), showVideo: $("optVideo"), mirror: $("optMirror"), faces: $("optFaces"),
};

let landmarker = null, stream = null, running = false, lastVideoTime = -1;
// Phones/tablets: lighter camera + recognition settings to keep frame rate up and heat down.
const UA = navigator.userAgent;
const IS_MOBILE = /iPhone|iPad|iPod|Android/.test(UA) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(UA));
const phoneQuery = matchMedia("(max-width: 760px)");
if (IS_MOBILE) recog.setPerformance({ inputSize: 224, intervalMs: 600 });
let facing = "user"; // "user" = front camera, "environment" = back camera (iPad/phone)
let frames = 0, fpsT0 = performance.now();

const SHOW_BLEND = [
  ["eyeBlinkLeft", "Blink L"], ["eyeBlinkRight", "Blink R"], ["jawOpen", "Jaw open"],
  ["mouthSmileLeft", "Smile L"], ["mouthSmileRight", "Smile R"],
  ["browInnerUp", "Brows up"], ["mouthPucker", "Pucker"],
];
$("blend").innerHTML = SHOW_BLEND.map(([k, n]) =>
  `<div class="bar"><span>${n}</span><div><i id="b_${k}"></i></div></div>`).join("");

const setStatus = (t) => { $("status").textContent = t; };

async function modelPath() {
  try {
    const r = await fetch(LOCAL_MODEL, { method: "HEAD" });
    if (r.ok) return LOCAL_MODEL;
  } catch { /* fall through */ }
  return REMOTE_MODEL;
}

async function createLandmarker() {
  const fileset = await FilesetResolver.forVisionTasks("./vendor/wasm");
  const path = await modelPath();
  const make = (delegate) => FaceLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: path, delegate },
    runningMode: "VIDEO",
    numFaces: Math.max(1, Math.min(4, +opt.faces.value || 1)),
    outputFaceBlendshapes: true,
    outputFacialTransformationMatrixes: true,
  });
  try { return await make("GPU"); }
  catch (e) { console.warn("GPU delegate failed, using CPU:", e); return await make("CPU"); }
}

async function listCameras() {
  const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === "videoinput");
  const sel = $("camSelect"), current = sel.value;
  sel.innerHTML = `<option value="">Auto (use flip button)</option>` + devs.map((d, i) =>
    `<option value="${d.deviceId}">${d.label || "Camera " + (i + 1)}</option>`).join("");
  if ([...sel.options].some(o => o.value === current)) sel.value = current;
}

async function start() {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    setStatus("Camera needs a secure context - open http://localhost:5000 rather than an IP address.");
    return;
  }
  $("startBtn").disabled = true;
  try {
    if (!landmarker) { setStatus("Loading face model…"); landmarker = await createLandmarker(); }
    setStatus("Waiting for camera permission…");
    const deviceId = $("camSelect").value;
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: IS_MOBILE ? 640 : 1280 }, height: { ideal: IS_MOBILE ? 480 : 720 },
               ...(deviceId && deviceId.length > 20 ? { deviceId: { exact: deviceId } } : { facingMode: facing }) },
      audio: false,
    });
    video.srcObject = stream;
    await video.play();
    canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    await listCameras();
    $("placeholder").style.display = "none";
    $("snapBtn").disabled = $("stopBtn").disabled = false;
    $("recDot").classList.add("on");
    running = true; lastVideoTime = -1;
    syncQuick();
    requestAnimationFrame(loop);
  } catch (e) {
    console.error(e);
    setStatus(e.name === "NotAllowedError" ? "Camera permission was denied. Allow it in the address bar and retry."
            : e.name === "NotFoundError" ? "No camera found."
            : e.name === "NotReadableError" ? "Camera is in use by another app (Teams, Zoom…)."
            : /fetch/i.test(e.message || "") && !landmarker
              ? "Couldn't load the face model. Connect to the internet once (or run server.py online) so it can be downloaded."
            : "Couldn't start: " + (e.message || e));
    $("startBtn").disabled = false;
    syncQuick();
  }
}

function stop() {
  running = false;
  stream?.getTracks().forEach(t => t.stop());
  stream = null; video.srcObject = null;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  $("placeholder").style.display = ""; setStatus("Camera is off");
  $("startBtn").disabled = false;
  $("snapBtn").disabled = $("stopBtn").disabled = true;
  $("recDot").classList.remove("on");
  $("fps").textContent = "– fps"; $("faces").textContent = "0 faces";
  syncQuick();
}

function drawConnections(lm, conns, color, width) {
  const w = canvas.width, h = canvas.height;
  ctx.strokeStyle = color; ctx.lineWidth = width; ctx.beginPath();
  for (const { start, end } of conns) {
    const a = lm[start], b = lm[end];
    ctx.moveTo(a.x * w, a.y * h); ctx.lineTo(b.x * w, b.y * h);
  }
  ctx.stroke();
}

function render(res) {
  const w = canvas.width, h = canvas.height, s = Math.max(1, w / 640);
  ctx.clearRect(0, 0, w, h);
  for (const lm of res.faceLandmarks) {
    if (opt.mesh.checked) drawConnections(lm, FaceLandmarker.FACE_LANDMARKS_TESSELATION, "rgba(200,210,220,0.28)", 0.6 * s);
    if (opt.contours.checked) {
      drawConnections(lm, FaceLandmarker.FACE_LANDMARKS_FACE_OVAL, "#e6e8eb", 1.6 * s);
      drawConnections(lm, FaceLandmarker.FACE_LANDMARKS_LIPS, "#ff7a90", 1.6 * s);
      drawConnections(lm, FaceLandmarker.FACE_LANDMARKS_LEFT_EYE, "#5ad1c4", 1.6 * s);
      drawConnections(lm, FaceLandmarker.FACE_LANDMARKS_RIGHT_EYE, "#5ad1c4", 1.6 * s);
      drawConnections(lm, FaceLandmarker.FACE_LANDMARKS_LEFT_EYEBROW, "#f5c26b", 1.6 * s);
      drawConnections(lm, FaceLandmarker.FACE_LANDMARKS_RIGHT_EYEBROW, "#f5c26b", 1.6 * s);
    }
    if (opt.iris.checked) {
      drawConnections(lm, FaceLandmarker.FACE_LANDMARKS_LEFT_IRIS, "#7aa2ff", 1.4 * s);
      drawConnections(lm, FaceLandmarker.FACE_LANDMARKS_RIGHT_IRIS, "#7aa2ff", 1.4 * s);
    }
    if (opt.points.checked) {
      ctx.fillStyle = "#5ad1c4";
      for (const p of lm) ctx.fillRect(p.x * w - s, p.y * h - s, 2 * s, 2 * s);
    }
  }
  const poses = (res.facialTransformationMatrixes || []).map(poseOf);
  const status = recog.onFrame(video, res, poses, performance.now());
  if (status) { $("recStatus").textContent = status; showChip(status, 1200); }
  recog.draw(ctx, w, h, opt.mirror.checked);
  $("faces").textContent = `${res.faceLandmarks.length} face${res.faceLandmarks.length === 1 ? "" : "s"}`;
  updatePose(res.facialTransformationMatrixes?.[0]);
  updateBlend(res.faceBlendshapes?.[0]);
}

function poseOf(m) {
  const d = m.data, k = 180 / Math.PI; // column-major 4x4
  return { pitch: Math.atan2(d[6], d[10]) * k,
           yaw: Math.asin(Math.max(-1, Math.min(1, -d[2]))) * k,
           roll: Math.atan2(d[1], d[0]) * k };
}

function updatePose(m) {
  if (!m) { ["yaw", "pitch", "roll"].forEach(k => $(k).textContent = "–"); return; }
  const p = poseOf(m);
  for (const k of ["yaw", "pitch", "roll"]) $(k).textContent = `${p[k].toFixed(0)}°`;
}

function updateBlend(b) {
  const map = {};
  b?.categories.forEach(c => { map[c.categoryName] = c.score; });
  for (const [k] of SHOW_BLEND) $("b_" + k).style.width = `${((map[k] || 0) * 100).toFixed(0)}%`;
}

function loop() {
  if (!running) return;
  if (video.readyState >= 2 && video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    // iPad: size can arrive late and changes when the device rotates.
    if (video.videoWidth && (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight)) {
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    }
    render(landmarker.detectForVideo(video, performance.now()));
    frames++;
  }
  const now = performance.now();
  if (now - fpsT0 >= 1000) {
    $("fps").textContent = `${Math.round(frames * 1000 / (now - fpsT0))} fps`;
    frames = 0; fpsT0 = now;
  }
  requestAnimationFrame(loop);
}

function snapshot() {
  const out = document.createElement("canvas");
  out.width = canvas.width; out.height = canvas.height;
  const o = out.getContext("2d");
  if (opt.mirror.checked) { o.translate(out.width, 0); o.scale(-1, 1); }
  if (opt.showVideo.checked) o.drawImage(video, 0, 0);
  o.drawImage(canvas, 0, 0);
  const name = `facemesh-${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
  out.toBlob(async (blob) => {
    // iPhone/iPad: the share sheet offers "Save Image" straight to Photos.
    const file = new File([blob], name, { type: "image/png" });
    if (IS_MOBILE && navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return; }
      catch (e) { if (e.name === "AbortError") return; }
    }
    const a = document.createElement("a");
    a.download = name; a.href = URL.createObjectURL(blob); a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }, "image/png");
}

function applyView() {
  video.classList.toggle("mirror", opt.mirror.checked);
  canvas.classList.toggle("mirror", opt.mirror.checked);
  video.classList.toggle("hidden", !opt.showVideo.checked);
}

$("startBtn").onclick = start;
$("stopBtn").onclick = stop;
$("snapBtn").onclick = snapshot;
opt.mirror.onchange = opt.showVideo.onchange = applyView;
opt.faces.onchange = async () => { landmarker?.setOptions({ numFaces: Math.max(1, Math.min(4, +opt.faces.value || 1)) }); };
$("camSelect").onchange = () => { if (running) { stop(); start(); } };
$("flipBtn").onclick = () => {
  facing = facing === "user" ? "environment" : "user";
  $("camSelect").value = "";            // let facingMode pick the camera
  opt.mirror.checked = facing === "user"; applyView();
  if (running) { stop(); start(); }
};
applyView();
listCameras().catch(() => {});

// ---- Phone layout: quick bar over the camera + pull-up settings sheet ----
const sheet = document.querySelector(".panel");
const openSheet = (on) => { sheet.classList.toggle("open", on); $("backdrop").classList.toggle("show", on); };
$("qMore").onclick = () => openSheet(!sheet.classList.contains("open"));
$("sheetClose").onclick = $("backdrop").onclick = () => openSheet(false);
$("qStart").onclick = () => (running ? stop() : start());
$("qFlip").onclick = () => $("flipBtn").click();
$("qSnap").onclick = () => running && snapshot();
$("qRecog").onclick = () => { opt.recog.checked = !opt.recog.checked; opt.recog.dispatchEvent(new Event("change")); };
function syncQuick() {
  $("qStart").textContent = running ? "Stop" : "Start";
  $("qStart").classList.toggle("primary", !running);
  $("qSnap").disabled = !running;
  $("qRecog").classList.toggle("on", opt.recog.checked);
}
phoneQuery.addEventListener?.("change", () => openSheet(false));

let chipTimer = 0;
function showChip(text, ms) {
  const c = $("chip"); c.textContent = text; c.classList.add("show");
  clearTimeout(chipTimer); chipTimer = setTimeout(() => c.classList.remove("show"), ms);
}

// iOS pauses the camera when you switch apps; resume when the page comes back.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && running && video.paused) video.play().catch(() => {});
});

// ---- Recognition panel ----
const recMsg = (t) => { $("recStatus").textContent = t; if (t !== "Off") showChip(t, 3500); };
function renderPeople() {
  const list = $("peopleList"); list.innerHTML = "";
  for (const p of recog.people()) {
    const li = document.createElement("li");
    const name = document.createElement("span"); name.textContent = p.name;   // textContent: no HTML injection
    const del = document.createElement("button"); del.textContent = "Delete";
    del.onclick = () => { recog.removePerson(p.id); renderPeople(); };
    li.append(name, del); list.append(li);
  }
  $("clearPeople").disabled = !recog.people().length;
  $("peopleCount").textContent = recog.people().length ? `(${recog.people().length})` : "";
}
renderPeople();
recog.onEnrolledCallback((n) => { recMsg(`Enrolled ${n}. Stored only on this device.`); renderPeople(); $("enrolName").value = ""; $("enrolConsent").checked = false; });

opt.recog = $("optRecog");
opt.recog.onchange = async (ev) => {
  syncQuick();
  if (ev.target.checked && !(await recog.ensureModels(recMsg))) { ev.target.checked = false; syncQuick(); return; }
  recog.setEnabled(ev.target.checked);
  if (!ev.target.checked) recMsg("Off");
  syncQuick();
};
$("thresh").oninput = (ev) => { recog.setThreshold(+ev.target.value); $("threshVal").textContent = (+ev.target.value).toFixed(2); };
$("enrolBtn").onclick = async () => {
  const name = $("enrolName").value.trim().slice(0, 40);
  if (!running) return recMsg("Start the camera first.");
  if (!name) return recMsg("Enter a name first.");
  if (!$("enrolConsent").checked) return recMsg("Tick the consent box. Only enrol people who are present and agree.");
  if (!(await recog.ensureModels(recMsg))) return;
  recog.startEnrol(name);
  $("enrolName").blur(); openSheet(false);   // phone: get the sheet out of the way so they can see the camera
  showChip("Blink once to confirm this is a live person…", 3000);
};
$("clearPeople").onclick = () => {
  if (confirm("Delete everyone enrolled on this device? This can't be undone.")) { recog.removeAll(); renderPeople(); recMsg("Deleted all enrolled people."); }
};

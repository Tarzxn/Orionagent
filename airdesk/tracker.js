const url = p => new URL(p, import.meta.url).href;
const CONFIG = {
  bundle: url("../facemesh/vendor/vision_bundle.mjs"), wasm: url("../facemesh/vendor/wasm"), model: url("./models/hand_landmarker.task"),
  options: { runningMode: "VIDEO", numHands: 2, minHandDetectionConfidence: 0.7, minHandPresenceConfidence: 0.7, minTrackingConfidence: 0.6 },
};

// Uses a worker where the browser can, and the main thread where it cannot.
export async function createTracker(onHands, onFail) {
  try { return await inWorker(onHands, onFail); }
  catch (e) { console.warn("Worker tracking unavailable, using the main thread", e); return inPage(onHands, onFail); }
}

function counter(onFail) { let n = 0; return { ok() { n = 0; }, bad(m) { if (++n === 30) { console.error(m); onFail(); } } }; }

async function inWorker(onHands, onFail) {
  if (!self.OffscreenCanvas || !self.createImageBitmap) throw new Error("not supported");
  const w = new Worker(url("./tracker-worker.js")), c = counter(onFail);
  let busy = false;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => fail("timed out"), 45000);
    const fail = m => { clearTimeout(timer); w.terminate(); reject(new Error(m)); };
    w.onerror = e => fail(e.message || "worker error");
    w.onmessage = ({ data }) => {
      if (data.type === "ready") {
        clearTimeout(timer);
        w.onerror = e => { busy = false; c.bad(e.message); };
        resolve({ kind: "worker", async detect(video, t) {
          if (busy) return; busy = true;
          try { const frame = await createImageBitmap(video); w.postMessage({ type: "frame", frame, t }, [frame]); }
          catch (e) { busy = false; c.bad(e); }
        } });
      } else if (data.type === "failed") fail(data.message);
      else { busy = false; if (data.type === "hands") { c.ok(); onHands(data.landmarks, data.world, data.t, data.scores); } else c.bad(data.message); }
    };
    w.postMessage({ type: "init", ...CONFIG });
  });
}

async function inPage(onHands, onFail) {
  const { HandLandmarker, FilesetResolver } = await import(CONFIG.bundle), c = counter(onFail);
  const files = await FilesetResolver.forVisionTasks(CONFIG.wasm);
  const make = delegate => HandLandmarker.createFromOptions(files, { ...CONFIG.options, baseOptions: { modelAssetPath: CONFIG.model, delegate } });
  let lm; try { lm = await make("GPU"); } catch { lm = await make("CPU"); }
  return { kind: "page", async detect(video, t) {
    try { const r = lm.detectForVideo(video, t); c.ok(); onHands(r.landmarks, r.worldLandmarks, t, (r.handedness ?? r.handednesses).map(h => h[0].score)); } catch (e) { c.bad(e); }
  } };
}

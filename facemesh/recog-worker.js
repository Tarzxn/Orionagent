// Background worker: runs face-api.js (detector + 68 landmarks + 128-d descriptor) off the main thread,
// so the camera and mesh never freeze while TF.js compiles shaders or computes descriptors.
import * as faceapi from "./vendor/face-api/face-api.esm.js";

class Unavailable { constructor() { throw new Error("Not available in a worker"); } }
// face-api expects a browser or Node environment; give it a worker-safe one built on OffscreenCanvas.
faceapi.env.setEnv({
  Canvas: OffscreenCanvas,
  CanvasRenderingContext2D: self.OffscreenCanvasRenderingContext2D || Unavailable,
  Image: Unavailable, Video: Unavailable, ImageData,
  createCanvasElement: () => new OffscreenCanvas(1, 1),
  createImageElement: () => new Unavailable(),
  createVideoElement: () => new Unavailable(),
  fetch: (...a) => fetch(...a),
  readFile: () => { throw new Error("No filesystem in a worker"); },
});

const tf = faceapi.tf;
let canvas = null, ctx = null, inputSize = 320;

async function pickBackend() {
  // WebGL in a worker needs OffscreenCanvas WebGL (Safari 16.4+, Chrome). Otherwise fall back to CPU.
  for (const b of ["webgl", "cpu"]) {
    try { if (await tf.setBackend(b)) { await tf.ready(); return b; } } catch { /* try next */ }
  }
  throw new Error("No TF.js backend available");
}

async function init({ modelUrl, inputSize: size }) {
  if (size) inputSize = size;
  const backend = await pickBackend();
  await Promise.all([
    faceapi.nets.tinyFaceDetector.loadFromUri(modelUrl),
    faceapi.nets.faceLandmark68Net.loadFromUri(modelUrl),
    faceapi.nets.faceRecognitionNet.loadFromUri(modelUrl),
  ]);
  postMessage({ type: "status", text: "Warming up recognition…" });
  // Warm-up: the first pass compiles GPU shaders and can take seconds on phones. Do it now, in the background.
  const blank = tf.zeros([160, 160, 3], "int32");
  await faceapi.detectAllFaces(blank, new faceapi.TinyFaceDetectorOptions({ inputSize })).withFaceLandmarks().withFaceDescriptors();
  const chip = tf.zeros([150, 150, 3], "int32");
  const d = await faceapi.computeFaceDescriptor(chip);
  blank.dispose(); chip.dispose();
  if (d?.dispose) d.dispose();
  return backend;
}

async function detect(bitmap) {
  const { width: W, height: H } = bitmap;
  if (!canvas || canvas.width !== W || canvas.height !== H) {
    canvas = new OffscreenCanvas(W, H); ctx = canvas.getContext("2d", { willReadFrequently: true });
  }
  ctx.drawImage(bitmap, 0, 0); bitmap.close();
  const input = tf.browser.fromPixels(ctx.getImageData(0, 0, W, H));
  try {
    const dets = await faceapi.detectAllFaces(input, new faceapi.TinyFaceDetectorOptions({ inputSize, scoreThreshold: 0.5 }))
      .withFaceLandmarks().withFaceDescriptors();
    return dets.map(d => {
      const b = d.detection.box;
      return { box: { x: b.x / W, y: b.y / H, w: b.width / W, h: b.height / H },
               score: d.detection.score, descriptor: Array.from(d.descriptor) };
    });
  } finally { input.dispose(); }
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === "init") postMessage({ type: "ready", backend: await init(data) });
    else if (data.type === "detect") postMessage({ type: "result", id: data.id, faces: await detect(data.bitmap) });
    else if (data.type === "config" && data.inputSize) inputSize = data.inputSize;
    else if (data.type === "diag") {
      const env = tf.env(), flag = (k) => { try { return env.get(k); } catch { return null; } };
      postMessage({ type: "diag", backend: tf.getBackend(), webglVersion: flag("WEBGL_VERSION"),
                    float32: flag("WEBGL_RENDER_FLOAT32_ENABLED"), float32Capable: flag("WEBGL_RENDER_FLOAT32_CAPABLE") });
    }
  } catch (e) {
    data.bitmap?.close?.();
    postMessage({ type: "error", id: data.id, message: String(e?.message || e) });
  }
};

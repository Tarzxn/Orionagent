// Hand tracking off the main thread, so a slow frame never stalls the interface.
let landmarker;
onmessage = async ({ data }) => {
  if (data.type === "init") {
    try {
      const { HandLandmarker, FilesetResolver } = await import(data.bundle);
      const files = await FilesetResolver.forVisionTasks(data.wasm);
      const make = delegate => HandLandmarker.createFromOptions(files, { ...data.options, baseOptions: { modelAssetPath: data.model, delegate }, canvas: new OffscreenCanvas(1, 1) });
      try { landmarker = await make("GPU"); } catch (e) { console.warn("GPU tracking unavailable, using CPU", e); landmarker = await make("CPU"); }
      postMessage({ type: "ready" });
    } catch (e) { postMessage({ type: "failed", message: String(e) }); }
    return;
  }
  try {
    const r = landmarker.detectForVideo(data.frame, data.t);
    postMessage({ type: "hands", t: data.t, landmarks: r.landmarks, world: r.worldLandmarks, scores: (r.handedness ?? r.handednesses).map(h => h[0].score) });
  } catch (e) { postMessage({ type: "error", message: String(e) }); }
  data.frame.close();
};

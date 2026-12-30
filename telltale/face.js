// Webcam capture, face landmarks and the measurements taken from them.
/* global FaceMesh */
const BROWS = [[70, 63, 105, 66, 107], [300, 293, 334, 296, 336]];
const EYES = [[33, 160, 158, 133, 153, 144], [362, 385, 387, 263, 373, 380]];
const LIPS = [[61, 40, 37, 0, 267, 270, 291, 321, 314, 17, 84, 91], [78, 81, 13, 311, 308, 402, 14, 178]];
// Forehead and both cheeks: flat, well-supplied skin used to read the pulse.
const SKIN = [[67, 109, 10, 338, 297, 299, 337, 151, 108, 69], [117, 118, 101, 36, 205, 50], [346, 347, 330, 266, 425, 280]];

const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// Landmarks to scale-free numbers. Distances are divided by eye-corner distance,
// so leaning closer to the camera does not count as a change.
export function features(lm, w, h) {
  const p = i => ({ x: lm[i].x * w, y: lm[i].y * h, z: lm[i].z * w });
  const s = dist(p(33), p(263)), d = (a, b) => dist(p(a), p(b)) / s;
  const ear = e => (dist(p(e[1]), p(e[5])) + dist(p(e[2]), p(e[4]))) / (2 * dist(p(e[0]), p(e[3])));
  const eyeMid = [mid(p(33), p(133)), mid(p(362), p(263))];
  const gaze = (iris, a, b) => {  // iris position along and across the eye
    const A = p(a), B = p(b), I = p(iris), ux = B.x - A.x, uy = B.y - A.y, n = ux * ux + uy * uy;
    return [((I.x - A.x) * ux + (I.y - A.y) * uy) / n, ((I.y - A.y) * ux - (I.x - A.x) * uy) / n];
  };
  const g1 = gaze(468, 33, 133), g2 = gaze(473, 362, 263), nose = p(1);
  const l = Math.abs(nose.x - p(234).x), r = Math.abs(p(454).x - nose.x);
  return {
    ear: (ear(EYES[0]) + ear(EYES[1])) / 2,
    brow: (dist(p(105), eyeMid[0]) + dist(p(334), eyeMid[1])) / (2 * s),
    furrow: d(55, 285),
    lip: d(0, 13) + d(14, 17),
    open: d(13, 14),
    turn: (l - r) / (l + r),
    mouthW: d(61, 291),
    gx: (g1[0] + g2[0]) / 2, gy: (g1[1] + g2[1]) / 2,
    nx: nose.x / s, ny: nose.y / s,
    ok: Math.abs(l - r) / (l + r) < .45 && s > 40,  // facing the camera and close enough
  };
}

function skinColour(img, lm, w, h) {
  let r = 0, g = 0, b = 0, n = 0;
  for (const poly of SKIN) {
    const P = poly.map(i => [lm[i].x * w, lm[i].y * h]);
    const xs = P.map(q => q[0]), ys = P.map(q => q[1]);
    const x0 = Math.max(0, Math.floor(Math.min(...xs))), x1 = Math.min(w - 1, Math.ceil(Math.max(...xs)));
    const y0 = Math.max(0, Math.floor(Math.min(...ys))), y1 = Math.min(h - 1, Math.ceil(Math.max(...ys)));
    if (x1 <= x0 || y1 <= y0) continue;
    const px = img.getImageData(x0, y0, x1 - x0 + 1, y1 - y0 + 1), W = px.width;
    for (let y = y0; y <= y1; y++) {
      const cross = [];
      for (let i = 0, j = P.length - 1; i < P.length; j = i++)
        if ((P[i][1] > y) !== (P[j][1] > y)) cross.push(P[i][0] + (y - P[i][1]) * (P[j][0] - P[i][0]) / (P[j][1] - P[i][1]));
      cross.sort((a, c) => a - c);
      for (let k = 0; k + 1 < cross.length; k += 2)
        for (let x = Math.max(x0, Math.ceil(cross[k])); x <= Math.min(x1, cross[k + 1]); x++) {
          const o = ((y - y0) * W + x - x0) * 4;
          r += px.data[o]; g += px.data[o + 1]; b += px.data[o + 2]; n++;
        }
    }
  }
  return n > 200 ? { r: r / n, g: g / n, b: b / n } : null;
}

export class FaceTracker {
  // onFrame({t, face: features|null, colour: {r,g,b}|null})
  constructor(video, overlay, onFrame) {
    Object.assign(this, { video, overlay, onFrame, alert: {}, running: false });
    this.work = document.createElement('canvas');
    this.img = this.work.getContext('2d', { willReadFrequently: true });
  }
  async start() {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot open a webcam here.');
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false, video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 }, facingMode: 'user' },
    });
    this.stream.getVideoTracks()[0].onended = () => { this.running = false; this.onLost?.(); };
    this.video.srcObject = this.stream;
    await this.video.play();
    if (!this.mesh) {
      this.mesh = new FaceMesh({ locateFile: f => `vendor/face_mesh/${f}` });
      this.mesh.setOptions({ maxNumFaces: 1, refineLandmarks: true, minDetectionConfidence: .5, minTrackingConfidence: .5 });
      this.mesh.onResults(r => { this.lm = r.multiFaceLandmarks?.[0] ?? null; });
      await this.mesh.initialize();
    }
    this.running = true;
    this.loop();
  }
  async loop() {
    while (this.running) {
      const t = await new Promise(res => this.video.requestVideoFrameCallback
        ? this.video.requestVideoFrameCallback(now => res(now)) : requestAnimationFrame(res));
      const w = this.video.videoWidth, h = this.video.videoHeight;
      if (!w) continue;
      if (this.work.width !== w || this.work.height !== h) {
        this.work.width = this.overlay.width = w; this.work.height = this.overlay.height = h;
      }
      this.img.drawImage(this.video, 0, 0);
      try { await this.mesh.send({ image: this.work }); }
      catch (e) { this.running = false; this.onLost?.(e); return; }
      const lm = this.lm;
      this.onFrame({ t, face: lm ? features(lm, w, h) : null, colour: lm ? skinColour(this.img, lm, w, h) : null });
      this.draw(lm, w, h);
    }
  }
  draw(lm, w, h) {
    const c = this.overlay.getContext('2d');
    c.clearRect(0, 0, w, h);
    if (!lm) return;
    const line = (idx, closed, col, width = 1.6) => {
      c.beginPath();
      idx.forEach((i, k) => c[k ? 'lineTo' : 'moveTo'](lm[i].x * w, lm[i].y * h));
      if (closed) c.closePath();
      c.strokeStyle = col; c.lineWidth = width; c.stroke();
    };
    c.fillStyle = 'rgba(255,255,255,.45)';
    for (let i = 0; i < 468; i += 3) c.fillRect(lm[i].x * w - .6, lm[i].y * h - .6, 1.2, 1.2);
    SKIN.forEach(s => line(s, true, 'rgba(255,255,255,.4)', 1));
    const col = k => this.alert[k] ? '#ff5a3c' : '#ffffff', wd = k => this.alert[k] ? 3 : 1.6;
    BROWS.forEach(b => line(b, false, col('brow'), wd('brow')));
    EYES.forEach(e => line(e, true, col('eyes'), wd('eyes')));
    LIPS.forEach(l => line(l, true, col('mouth'), wd('mouth')));
  }
}

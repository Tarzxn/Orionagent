import { Calibrator, STEPS, readHand } from "./gestures.js";
import { drawHand } from "./draw.js";

const $ = id => document.getElementById(id);
const TEXT = {
  open: ["Open your hand", "Hold it up with your fingers relaxed and your palm facing the camera.", "Spread your thumb and index finger a little further apart."],
  pinch: ["Pinch and hold", "Touch your thumb to your index finger, the way you would pick up a coin.", "Bring your fingertips right together and keep your hand facing the camera."],
  fist: ["Make a fist", "Close your whole hand, as if you were holding a rope.", "Tuck in all four fingertips."],
  reach: ["Draw a big circle", "Sweep your open hand as far as is comfortable. This sets how far you need to move.", "Go a little further left and right, then up and down."],
  practice: ["Pinch each dot", "Use either hand to check that your new settings feel right."],
};

// Runs the guided setup. opts: { aspect(), apply(cal), finish(saved) }
export class Calibration {
  constructor(opts) {
    this.o = opts; this.root = $("calib"); this.c = $("calHand"); this.g = this.c.getContext("2d"); this.on = false;
    $("calSkip").onclick = () => { if (this.practice) this.end(true); else { this.cal.skip(this.t); this.sync(); } };
    $("calAgain").onclick = () => this.start(); $("calCancel").onclick = () => this.end(false);
  }
  get live() { return this.on && !this.practice; } // hands only feed measurements here, they do not click
  start() {
    this.on = true; this.practice = false; this.t = performance.now(); this.cal = new Calibrator(this.t); this.lm = null; this.shown = ""; this.arc = 0;
    this.root.hidden = false; $("calDots").replaceChildren(); this.sync(); $("calTitle").focus();
  }
  end(saved) { this.on = this.practice = false; this.root.hidden = true; $("calDots").replaceChildren(); this.o.finish(saved); }
  // The hand closest to the camera is the one measured.
  feed(landmarks, world, t) {
    this.t = t; let best = -1, size = 0;
    landmarks.forEach((l, i) => { const s = Math.hypot(l[0].x - l[9].x, l[0].y - l[9].y); if (s > size) { size = s; best = i; } });
    const l = this.lm = best < 0 ? null : landmarks[best];
    this.cal.feed(l && { ...readHand(world[best], l, this.o.aspect()), x: (l[4].x + l[8].x) / 2, y: (l[4].y + l[8].y) / 2 }, t); this.sync();
  }
  sync() {
    if (!this.practice && this.cal.step === "done") { this.practice = true; this.o.apply(this.cal.result()); this.dots(); }
    const step = this.practice ? "practice" : this.cal.step, late = !this.practice && this.cal.slow(this.t);
    const key = step + late + !!this.lm; if (key === this.shown) return; this.shown = key;
    const [title, body, hint] = TEXT[step]; $("calTitle").textContent = title;
    $("calText").textContent = !this.practice && !this.lm ? "Hold one hand up where the camera can see it." : late ? hint : body;
    $("calSkip").textContent = this.practice ? "Done" : "Skip step"; $("calAgain").hidden = !this.practice; this.root.classList.toggle("practice", this.practice);
    const i = this.practice ? 4 : STEPS.indexOf(step);
    $("calSteps").setAttribute("aria-label", `Step ${i + 1} of 5`);
    $("calSteps").replaceChildren(...[0, 1, 2, 3, 4].map(n => Object.assign(document.createElement("i"), { className: n < i ? "past" : n === i ? "now" : "" })));
  }
  dots() {
    const spots = [[0.16, 0.2], [0.84, 0.24], [0.2, 0.76], [0.8, 0.78]]; let left = spots.length;
    $("calDots").replaceChildren(...spots.map(([x, y], i) => {
      const b = document.createElement("button"); b.className = "dot"; b.style.left = x * 100 + "%"; b.style.top = y * 100 + "%"; b.setAttribute("aria-label", `Dot ${i + 1}`);
      b.onclick = () => { b.disabled = true; b.classList.add("hit"); if (!--left) setTimeout(() => this.practice && this.end(true), 450); }; return b;
    }));
  }
  paint() {
    if (!this.live) return;
    const S = 280, r = Math.min(devicePixelRatio, 2), g = this.g, p = this.cal.progress, px = Math.round(S * r);
    if (this.c.width !== px) this.c.width = this.c.height = px;
    this.arc += (p - this.arc) * 0.25;
    g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, S, S); g.lineCap = "round"; g.lineWidth = 6;
    const ring = (style, a) => { g.strokeStyle = style; g.beginPath(); g.arc(S / 2, S / 2, S / 2 - 6, -Math.PI / 2, -Math.PI / 2 + a * Math.PI * 2); g.stroke(); };
    ring("rgba(255,255,255,.14)", 1); if (this.arc > 0.01) ring("#ff6b3a", this.arc);
    if (!this.lm) return;
    const reach = this.cal.step === "reach";
    const x = reach ? S / 2 + (0.5 - this.lm[9].x) * 170 : S / 2, y = reach ? S / 2 + (this.lm[9].y - 0.5) * 150 : S / 2 + 8;
    drawHand(g, this.lm, x, y, { palm: reach ? 38 : 74, aspect: this.o.aspect(), at: [0, 9, 9, 12] });
  }
}

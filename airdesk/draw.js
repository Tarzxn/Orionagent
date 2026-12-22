// A solid little hand, drawn from the 21 tracked points.
const FINGERS = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]];
const pad = document.createElement("canvas"), g = pad.getContext("2d");

// at: the points whose average sits on (x, y). palm: wrist-to-knuckle size in pixels.
export function drawHand(ctx, lm, x, y, { palm = 70, aspect = 4 / 3, at = [9], alpha = 1, fill = "#f6f7f4", edge = "#1b2226" } = {}) {
  const len = Math.hypot((lm[0].x - lm[9].x) * aspect, lm[0].y - lm[9].y), wide = Math.hypot((lm[5].x - lm[17].x) * aspect, lm[5].y - lm[17].y);
  const k = palm / Math.max(len, wide * 1.15, 1e-4), S = Math.ceil(palm * 7), r = Math.min(devicePixelRatio, 2);
  if (pad.width !== Math.round(S * r)) pad.width = pad.height = Math.round(S * r);
  g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, S, S);
  const ax = at.reduce((s, i) => s + lm[i].x, 0) / at.length, ay = at.reduce((s, i) => s + lm[i].y, 0) / at.length;
  const P = lm.map(p => [S / 2 - (p.x - ax) * k * aspect, S / 2 + (p.y - ay) * k]);
  const trace = f => { g.beginPath(); f.forEach((i, m) => m ? g.lineTo(...P[i]) : g.moveTo(...P[i])); };
  const shape = grow => {
    g.lineCap = g.lineJoin = "round";
    trace([0, 1, 5, 9, 13, 17]); g.closePath(); g.lineWidth = palm * 0.3 + grow; g.fill(); g.stroke();
    FINGERS.forEach((f, n) => { trace(f); g.lineWidth = palm * (n === 0 ? 0.27 : n === 4 ? 0.2 : 0.235) + grow; g.stroke(); });
  };
  g.fillStyle = g.strokeStyle = edge; shape(palm * 0.055); g.fillStyle = g.strokeStyle = fill; shape(0);
  ctx.globalAlpha = alpha; ctx.drawImage(pad, x - S / 2, y - S / 2, S, S); ctx.globalAlpha = 1;
}

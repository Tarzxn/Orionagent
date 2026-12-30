import test from 'node:test';
import assert from 'node:assert/strict';
import { BeatDetector, pulseFromColour } from './signals.js';
import { buildBaseline, calibrate, countBlinks, measure, reaction, verdict } from './scoring.js';

let seed = 1;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const noise = s => s * Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());

// Finger waveform: sharp systolic peak, then a smaller dicrotic bump.
const ppg = p => Math.exp(-(((p - .2) / .09) ** 2)) + .35 * Math.exp(-(((p - .5) / .1) ** 2));

for (const bpm of [48, 60, 75, 100, 140]) {
  test(`finger sensor reads ${bpm} bpm`, () => {
    const d = new BeatDetector(); let last, beats = 0;
    for (let i = 0; i < 3000; i++) {
      const t = i * 10, r = 120000 - 1500 * ppg((t * bpm / 60000) % 1) + 800 * Math.sin(t / 2500) + noise(60);
      const o = d.push(t, r);
      if (o.beat && t > 10000) { beats++; if (o.beat.bpm) last = o.beat.bpm; }
    }
    assert.ok(Math.abs(last - bpm) < 2, `got ${last}`);
    assert.ok(Math.abs(beats - bpm / 3) <= 1.5, `got ${beats} beats in 20 s`);
  });
  test(`webcam colour reads ${bpm} bpm`, () => {
    const s = [];
    for (let i = 0; i < 450; i++) {
      const t = i * 33.3 + noise(3), p = Math.sin(2 * Math.PI * bpm / 60 * t / 1000), light = 1 + .02 * Math.sin(t / 1900);
      s.push({ t, r: 160 * light * (1 + .0015 * p) + noise(.08), g: 110 * light * (1 + .004 * p) + noise(.08), b: 90 * light * (1 + .002 * p) + noise(.08) });
    }
    const r = pulseFromColour(s);
    assert.ok(Math.abs(r.bpm - bpm) < 3, `got ${r.bpm}`);
    assert.ok(r.quality > .5, `quality ${r.quality}`);
  });
}
test('webcam colour with no pulse scores low quality', () => {
  const qs = [];
  for (let k = 0; k < 20; k++) {
    const s = Array.from({ length: 450 }, (_, i) => ({ t: i * 33.3, r: 160 + noise(.3), g: 110 + noise(.3), b: 90 + noise(.3) }));
    qs.push(pulseFromColour(s).quality);
  }
  console.log('noise-only quality max', Math.max(...qs).toFixed(2));
  assert.ok(qs.filter(q => q > .45).length <= 1, qs.map(q => q.toFixed(2)).join(' '));
});
test('follows a step in heart rate', () => {
  const d = new BeatDetector(); let ph = 0, last;
  for (let i = 0; i < 4000; i++) { ph += (i < 2000 ? 65 : 95) / 6000; const o = d.push(i * 10, 120000 - 1500 * ppg(ph % 1)); if (o.beat?.bpm) last = o.beat.bpm; }
  assert.ok(Math.abs(last - 95) < 2, `got ${last}`);
});

// Synthetic person: `stress` windows shift several channels.
function person(stressTimes, dur) {
  const frames = [], hr = [], beats = [];
  const on = t => stressTimes.some(s => t >= s && t < s + 10000);
  for (let t = 0; t < dur; t += 33) {
    const s = on(t), k = s ? 3 : 1, blink = (t % (s ? 1500 : 4500)) < 150;
    frames.push({ t, ok: true, ear: blink ? .1 : .3 + noise(.005), brow: .4 + noise(.004) + .01 * k * Math.sin(t / 700), furrow: .3 + noise(.003),
      lip: .2 + .01 * k * Math.sin(t / 900) + noise(.003), mouthW: .7 + noise(.003), gx: .5 + .02 * k * Math.sin(t / 600) + noise(.01), gy: noise(.01),
      nx: .02 * k * Math.sin(t / 800), ny: 0 });
  }
  for (let t = 0; t < dur; t += 850) { const s = on(t); hr.push({ t, bpm: 70 + (s ? 9 : 0) + noise(1) }); beats.push({ t, amp: .01 * (s ? .6 : 1) + noise(.0004) }); }
  return { frames, hr, beats };
}
test('blinks are counted', () => {
  const p = person([], 45000);
  assert.ok(Math.abs(countBlinks(p.frames) - 10) <= 1);
});
for (const mode of ['board', 'webcam']) test(`${mode}: stressed answers separate from calm ones`, () => {
  const T = [50000, 90000, 130000, 210000], L = [70000, 110000, 150000, 230000];
  const p = person(L, 260000), base = buildBaseline(p, 0, 40000);
  const sc = t => reaction(measure(p, t), base, mode).score;
  const cal = calibrate(T.slice(0, 3).map(sc), L.slice(0, 3).map(sc));
  assert.ok(cal.ok, JSON.stringify(cal));
  assert.equal(verdict(sc(T[3]), cal).kind, 'truth');
  assert.equal(verdict(sc(L[3]), cal).kind, 'lie');
});
test('no difference between truths and lies gives no call', () => {
  const cal = calibrate([1, 1.3, .8], [1.1, .9, 1.2]);
  assert.equal(cal.ok, false);
  assert.equal(verdict(2, cal).kind, 'nocal');
});
test('missing face gives no reading', () => {
  const p = person([], 60000), base = buildBaseline(p, 0, 40000);
  p.frames = p.frames.filter(f => f.t < 45000); p.hr = []; p.beats = [];
  assert.equal(reaction(measure(p, 48000), base, 'webcam').score, null);
});
test('manual graph: normal range, lookup and formatting', async () => {
  const { Recorder, valueAt, format } = await import('./manual.js');
  const r = new Recorder();
  for (let t = 0; t < 20000; t += 33) r.face({ t, ok: true, ear: t % 4000 < 150 ? .1 : .3, gx: .5, gy: 0, brow: .4, furrow: .3, lip: .2, mouthW: .7, open: 0, turn: 0, nx: 0, ny: 0 });
  assert.ok(r.s.ear.some(p => p.v < .15), 'blinks survive smoothing');
  const n = r.normal(0, 15000);
  assert.ok(Math.abs(n.ear.mid - .3) < 1e-9 && n.brow.lo < .4 && n.brow.hi > .4);
  assert.equal(format('ear', .15, n), '50%');
  assert.equal(format('gx', .45, n), '−5');
  assert.equal(valueAt(r.s.ear, 25000), null);
  assert.equal(valueAt(r.s.ear, 10000), .3);
});

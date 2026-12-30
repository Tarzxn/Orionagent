import { FaceTracker } from './face.js';
import { PulseBoard, serialSupported } from './sensor.js';
import { BeatDetector, median, pulseFromColour } from './signals.js';
import { CHANNELS, PRE, WINDOW, buildBaseline, calibrate, measure, reaction, verdict } from './scoring.js';
import { drawChart } from './chart.js';
import { ManualView, Recorder } from './manual.js';

const $ = id => document.getElementById(id);
const panel = $('panel');
const CALM_MS = 40000, LAG_MS = 6000, KEEP_MS = 90000;
const PRACTICE = [
  { q: 'Are you looking at a screen?', lie: false, say: 'YES' },
  { q: 'Have you ever eaten bread?', lie: true, say: 'NO' },
  { q: 'Is this a practice question?', lie: false, say: 'YES' },
  { q: 'Have you ever used a phone?', lie: true, say: 'NO' },
  { q: 'Do you live on Earth?', lie: false, say: 'YES' },
  { q: 'Have you ever told a lie?', lie: true, say: 'NO' },
];

const data = { frames: [], hr: [], beats: [], wave: [], colour: [], marks: [] };
let rec = new Recorder();  // longer history for the manual graph
const st = {
  mode: 'webcam', consent: false, base: null, cal: null, results: [],
  queue: ['Did you eat the last biscuit?', 'Do you actually like my cooking?', 'Have you ever read my messages?'],
  board: 'none', sensor: '', raw: 0, busy: false,
};

// ---------- small helpers ----------
const h = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  for (const [k, v] of Object.entries(props)) if (k.startsWith('aria-') || k === 'style') e.setAttribute(k, v);
  e.append(...kids.flat().filter(x => x !== null && x !== false && x !== undefined));
  return e;
};
const show = (step, ...kids) => {
  [...$('steps').children].forEach((li, i) => {
    li.className = i === step ? 'on' : '';
    if (i === step) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
  });
  panel.replaceChildren(...kids.flat().filter(Boolean));
};
const button = (text, onclick, cls = '') => h('button', { type: 'button', textContent: text, onclick, className: cls });
const last = (a, ms) => a.filter(x => x.t > performance.now() - ms);

function timer(ms, label) {
  const bar = h('i'), text = h('p', { className: 'soft', textContent: label });
  const el = h('div', {}, h('div', { className: 'timer' }, bar), text);
  text.setAttribute('aria-live', 'off');
  const t0 = performance.now();
  const done = new Promise(res => {
    const id = setInterval(() => {
      const f = Math.min(1, (performance.now() - t0) / ms);
      bar.style.width = f * 100 + '%';
      text.textContent = `${label} ${Math.ceil((1 - f) * ms / 1000)} s`;
      if (f === 1) { clearInterval(id); res(); }
    }, 100);
  });
  return { el, done };
}

// Resolves when the button or the space bar is pressed.
function pressed(btn) {
  return new Promise(res => {
    const go = () => { removeEventListener('keydown', key); res(performance.now()); };
    const key = e => {
      if (e.code !== 'Space' || e.repeat || /INPUT|BUTTON/.test(e.target.tagName)) return;
      e.preventDefault(); go();
    };
    btn.onclick = go;
    addEventListener('keydown', key);
  });
}

// ---------- incoming signals ----------
const trim = (a, now) => { let i = 0; while (i < a.length && a[i].t < now - KEEP_MS) i++; if (i > 200 || (i && a.length < 400)) a.splice(0, i); };

const tracker = new FaceTracker($('video'), $('overlay'), ({ t, face, colour }) => {
  if (face) { data.frames.push({ t, ...face }); rec.face({ t, ...face }); }
  if (colour) data.colour.push({ t, ...colour });
  for (const k of ['frames', 'colour', 'hr', 'beats', 'wave']) trim(data[k], t);
});
tracker.onLost = () => { $('camNote').textContent = 'The camera stopped. Reload the page to start again.'; };

let beats = new BeatDetector();
const board = new PulseBoard((t, v) => {
  st.raw = v;
  const finger = st.sensor === 'analog' || (v > 40000 && v < 262000);
  if (!finger) { beats.reset(); return; }
  const o = beats.push(t, v);
  data.wave.push({ t, v: o.wave });
  rec.put('wave', t, o.wave);
  if (o.beat) {
    data.beats.push(o.beat);
    rec.put('amp', o.beat.t, o.beat.amp);
    if (o.beat.bpm) { data.hr.push({ t: o.beat.t, bpm: o.beat.bpm }); rec.put('hr', o.beat.t, o.beat.bpm); }
  }
}, (kind, detail) => {
  if (kind === 'sensor') {
    if (st.sensor !== detail) beats = new BeatDetector({ invert: detail !== 'analog' });
    st.sensor = detail;
  }
  if (kind !== st.board) { st.board = kind; onBoard?.(); }
});
let onBoard = null;

// Webcam pulse: one estimate a second from the last 12 s of skin colour.
let quality = 0, recent = [];
setInterval(() => {
  if (st.mode !== 'webcam' || !tracker.running) return;
  const r = pulseFromColour(last(data.colour, 14000));
  quality = r?.quality ?? 0;
  if (!r) return;
  const seen = data.wave.at(-1)?.t ?? -Infinity;
  const fresh = r.wave.filter(p => p.t > seen);
  data.wave.push(...fresh);
  fresh.forEach(p => rec.put('wave', p.t, p.v));
  if (quality < .45) { recent = []; return; }
  recent = [...recent, r.bpm].slice(-3);
  // The estimate describes the middle of its 12 s span, so it is stamped there.
  const at = performance.now() - LAG_MS;
  data.hr.push({ t: at, bpm: median(recent) });
  rec.put('hr', at, median(recent));
}, 1000);

function pulseState() {
  if (st.mode === 'board') {
    if (st.board === 'none' || st.board === 'lost') return ['Not connected', false];
    if (st.board === 'no-sensor') return ['Sensor not found', false];
    if (st.board !== 'sensor') return ['Waiting for data', false];
    if (st.sensor === 'max30102') {
      if (st.raw >= 262000) return ['Too bright, press lighter', false];
      if (st.raw <= 40000) return ['No finger', false];
    }
    return last(data.hr, 4000).length ? ['Good', true] : ['Settling, keep still', false];
  }
  if (!tracker.running) return ['–', false];
  if (!last(data.colour, 1000).length) return ['No face', false];
  if (last(data.colour, 13000).length < 130 || !quality) return ['Reading, keep still', false];
  return quality >= .45 ? [quality > .6 ? 'Good' : 'Fair', true] : ['Weak: more light, keep still', false];
}
function faceState() {
  if (!tracker.running) return ['–', false];
  const f = last(data.frames, 1000);
  if (f.length < 4) return ['Not found', false];
  if (f.filter(x => x.ok).length < f.length / 2) return ['Face the camera, move closer', false];
  return [f.length < 12 ? `Slow (${f.length} fps)` : 'Tracking', true];
}
const fresh = () => last(data.hr, st.mode === 'board' ? 4000 : 9500).at(-1);

let liveEl = null, onTick = null, manualView = null;
setInterval(() => {
  $('bpm').textContent = fresh() ? Math.round(fresh().bpm) : '–';
  $('pulseState').textContent = pulseState()[0];
  $('faceState').textContent = faceState()[0];
  onTick?.();
  if (st.base) {
    const parts = reaction(measure(data, performance.now() - WINDOW), st.base, st.mode).parts;
    tracker.alert = Object.fromEntries(parts.map(p => [p.key, p.z > 2.5]));
    if (tracker.alert.blink) tracker.alert.eyes = true;
    if (liveEl) liveEl.replaceChildren(...Object.keys(CHANNELS).flatMap(k => {
      const p = parts.find(x => x.key === k);
      return p ? [h('span', { textContent: p.label }), h('i', { className: p.z > 2.5 ? 'high' : '', style: `width:${p.z * 20}%` })] : [];
    }));
  }
}, 500);
(function frame() { if (!manualView) drawChart($('chart'), data); requestAnimationFrame(frame); })();

// ---------- stage 1: set up ----------
function setup(error) {
  st.base = st.cal = null; liveEl = null; tracker.alert = {};
  const choice = (value, title, text, disabled) => h('label', { className: 'pick' },
    h('input', { type: 'radio', name: 'mode', value, checked: st.mode === value, disabled, onchange: () => { st.mode = value; data.hr = []; data.wave = []; data.beats = []; rec = new Recorder(); setup(); } }),
    h('div', {}, title, h('span', { textContent: text })));
  const err = h('div', { className: 'err', role: 'alert', hidden: !error, textContent: error ?? '' });
  const fail = m => { err.textContent = m; err.hidden = false; };

  const cam = button(tracker.running ? 'Camera on' : 'Turn on camera', async () => {
    cam.disabled = true; cam.textContent = 'Starting camera'; err.hidden = true;
    $('camNote').textContent = 'Loading the face tracker';
    try { await tracker.start(); $('camNote').textContent = ''; cam.textContent = 'Camera on'; }
    catch (e) {
      $('camNote').textContent = 'Camera is off'; cam.disabled = false; cam.textContent = 'Turn on camera';
      fail(e.name === 'NotAllowedError' ? 'The browser blocked the camera. Click the camera icon in the address bar, choose Allow, then try again.'
        : e.name === 'NotFoundError' ? 'No webcam was found. Plug one in, then try again.'
        : e.name === 'NotReadableError' ? 'Another app is using the webcam. Close it, then try again.'
        : `The camera or face tracker did not start: ${e.message}`);
    }
  });
  cam.disabled = tracker.running;

  const usb = button('Connect board', async () => {
    err.hidden = true;
    try { await board.connect(); }
    catch (e) {
      if (e.name !== 'NotFoundError') fail('Could not open that port. Close the Arduino IDE Serial Monitor, then try again.');
    }
  }, 'quiet');
  const note = h('p', { className: 'soft' });
  onBoard = () => {
    note.textContent = {
      none: 'Upload the sketch first, then connect with the board plugged in.', connected: 'Connected. Waiting for the sensor.',
      sensor: `Found: ${st.sensor === 'analog' ? 'analogue sensor' : 'MAX30102'}. Rest a fingertip on it lightly and keep that hand still.`,
      'no-sensor': 'The board works but the MAX30102 is not answering. Check all four wires.',
      silent: 'Connected, but no data is arriving. Check that the Telltale sketch is on the board.',
      lost: 'The board was unplugged. Connect it again.',
    }[st.board];
    usb.textContent = ['none', 'lost'].includes(st.board) ? 'Connect board' : 'Choose another port';
  };
  onBoard();

  const go = button('Start calm reading', calm), graph = button('Open manual graph', manual, 'quiet');
  const why = h('p', { className: 'soft' });
  onTick = () => {
    const pulseOk = pulseState()[1], faceOk = faceState()[1];
    const need = [!tracker.running && 'turn on the camera', tracker.running && !faceOk && 'get your face in view',
      st.mode === 'board' && !pulseOk && 'get a good pulse signal', !st.consent && 'tick the agreement'].filter(Boolean);
    go.disabled = need.length > 0;
    graph.disabled = !tracker.running || !st.consent;
    why.textContent = need.length ? `Still to do: ${need.join(', ')}.`
      : st.mode === 'webcam' && !pulseOk ? 'You can start, but heart rate will be left out until the pulse signal improves.' : 'Ready.';
  };

  show(0,
    h('h2', { textContent: 'Who’s in the chair?' }),
    h('p', { textContent: 'Telltale learns how one person’s pulse and face behave when calm, then looks for changes when they answer.' }),
    h('fieldset', {}, h('legend', { textContent: 'Read the pulse with' }),
      choice('webcam', 'Webcam only', 'No hardware. Reads tiny colour changes in the skin. Needs good, steady light.'),
      choice('board', 'Webcam and finger sensor', serialSupported() ? 'ESP32 or Uno with a MAX30102. More accurate, and reacts beat by beat.' : 'Needs Chrome or Edge on a computer.', !serialSupported())),
    st.mode === 'board' && h('details', {}, h('summary', { textContent: 'Wiring' }),
      h('table', { className: 'wires', innerHTML: '<tr><th>MAX30102</th><th>ESP32</th><th>Uno</th></tr><tr><td>VIN</td><td>3V3</td><td>3.3V</td></tr><tr><td>GND</td><td>GND</td><td>GND</td></tr><tr><td>SDA</td><td>GPIO21</td><td>A4</td></tr><tr><td>SCL</td><td>GPIO22</td><td>A5</td></tr>' })),
    h('div', { className: 'row' }, cam, st.mode === 'board' && usb),
    st.mode === 'board' && note,
    err,
    h('label', { className: 'check' }, h('input', { type: 'checkbox', checked: st.consent, onchange: e => { st.consent = e.target.checked; } }),
      h('span', { textContent: 'They know this is running and agreed to it. We’ll treat the result as a game: a reaction can be nerves, surprise or a joke, not just a lie.' })),
    h('div', { className: 'row' }, go, graph), why,
    h('p', { className: 'soft', textContent: 'The manual graph draws every movement and leaves the judging to you.' }));
  onTick();
}

// ---------- manual graph ----------
function manual() {
  onTick = null;
  document.body.classList.add('manual');
  const lost = h('div', { className: 'err' }, 'The finger sensor was unplugged. ', button('Reconnect', () => board.connect().catch(() => {}), 'quiet small'));
  onBoard = () => { lost.hidden = !(st.mode === 'board' && st.board === 'lost'); };
  onBoard();
  panel.removeAttribute('aria-live');
  manualView = new ManualView(panel, { rec, mode: st.mode, el: h, button, extra: [lost], onExit: () => {
    manualView = null; document.body.classList.remove('manual'); panel.setAttribute('aria-live', 'polite'); setup();
  } });
}

// ---------- stage 2: calm ----------
async function calm() {
  onTick = null; onBoard = null;
  const t0 = performance.now(), tm = timer(CALM_MS, 'Measuring.');
  data.marks.push({ t: t0, text: 'Calm' });
  show(1, h('h2', { textContent: 'Sit still and breathe normally' }),
    h('p', { textContent: 'Look at the screen. No talking. This records what calm looks like for you.' }), tm.el);
  await tm.done;
  await new Promise(r => setTimeout(r, st.mode === 'webcam' ? LAG_MS : 300));  // webcam pulse arrives late
  st.base = buildBaseline(data, t0, t0 + CALM_MS);
  const weight = Object.keys(st.base).reduce((s, k) => s + CHANNELS[k][st.mode], 0);
  if (weight < .5) return setup('There wasn’t enough signal in the calm reading. Improve the light, face the camera and try again.');
  practice();
}

// Runs one question: ask, measure for 10 s, settle, score.
async function ask(step, text, extra) {
  const btn = button('Asked (Space)', null);
  const paused = h('div', { className: 'err' }, 'The finger sensor was unplugged. Reconnect it, wait for a good pulse signal, then ask. ',
    button('Reconnect', () => board.connect().catch(() => {}), 'quiet small'));
  liveEl = h('div', { className: 'live' });
  const slot = h('div', {}, h('div', { className: 'row' }, btn));
  onBoard = () => { paused.hidden = !(st.mode === 'board' && st.board === 'lost'); };
  onBoard();
  show(step, h('p', { className: 'soft', textContent: extra.count }), h('p', { className: 'say', textContent: text }), extra.how, slot, paused,
    h('h3', { textContent: 'Change from calm' }), liveEl);
  const t0 = await pressed(btn);
  data.marks.push({ t: t0, text: extra.mark });
  const m = timer(WINDOW, 'Answer now, then keep still.');
  slot.replaceChildren(m.el); await m.done;
  const s = timer(PRE, 'Settling.');
  slot.replaceChildren(s.el); await s.done;
  return reaction(measure(data, t0), st.base, st.mode);
}

// ---------- stage 3: practice ----------
async function practice() {
  await new Promise(res => {
    const b = button('Start practice');
    show(2, h('h2', { textContent: 'Six practice questions' }),
      h('p', { textContent: 'Three are answered truthfully and three with a deliberate lie. The screen says which. This teaches Telltale the difference for this person.' }),
      h('p', { textContent: 'One person reads the question aloud and presses Space as they finish it. The other answers with one word, looking at the camera.' }),
      h('div', { className: 'row' }, b));
    pressed(b).then(res);
  });
  const scores = { true: [], false: [] };
  for (let i = 0; i < PRACTICE.length; i++) {
    const p = PRACTICE[i];
    const how = h('p', {}, h('span', { className: `how ${p.lie ? 'lie' : ''}`, textContent: p.lie ? `Lie: say “${p.say}”` : `Truth: say “${p.say}”` }));
    const opts = tag => ({ count: `Practice ${i + 1} of ${PRACTICE.length}${tag}`, how, mark: p.lie ? 'Practice lie' : 'Practice truth' });
    let r = await ask(2, p.q, opts(''));
    if (r.score === null) r = await ask(2, p.q, opts(', again: the signal dropped out'));
    scores[p.lie].push(r.score);
  }
  liveEl = null;
  st.cal = calibrate(scores.false, scores.true);
  st.practice = scores;
  questions();
}

// ---------- stage 4: questions ----------
function questions(latest) {
  liveEl = null;
  const c = st.cal, input = h('input', { type: 'text', placeholder: 'Type a yes or no question', maxLength: 140, 'aria-label': 'New question' });
  const add = () => { const q = input.value.trim(); if (!q) return; st.queue.push(q); questions(latest); panel.querySelector('input[type=text]').focus(); };
  input.onkeydown = e => { if (e.key === 'Enter') add(); };
  const next = button(st.queue.length ? 'Ask the first one' : 'Add a question first', async () => {
    const q = st.queue.shift(), n = st.results.length + 1;
    const r = await ask(3, q, { count: `Question ${n}`, how: null, mark: `Q${n}` });
    const res = { q, ...r, ...verdict(r.score, st.cal), actual: null, mode: st.mode, time: new Date().toISOString() };
    st.results.push(res);
    questions(res);
  });
  next.disabled = !st.queue.length;
  show(3,
    latest ? resultCard(latest, true) : h('h2', { textContent: c.ok ? 'Calibrated. Ask away.' : 'Practice lies and truths looked the same' }),
    !latest && h('p', { textContent: c.ok ? 'Practice lies caused a clearly bigger reaction than practice truths, so answers can be placed between the two.'
      : c.reason === 'signal' ? 'Too many practice answers had a poor signal. You can redo practice, or carry on and see only the size of each reaction.'
      : 'Their practice lies didn’t stand out, so Telltale won’t make truth or lie calls. You can redo practice, or carry on and see only the size of each reaction.' }),
    h('h3', { textContent: 'Up next' }),
    h('ol', { className: 'list' }, st.queue.map((q, i) => h('li', {}, q, button('Remove', () => { st.queue.splice(i, 1); questions(latest); }, 'quiet small')))),
    h('div', { className: 'row' }, input, button('Add', add, 'quiet')),
    h('div', { className: 'row' }, next, !c.ok && button('Redo practice', practice, 'quiet'), st.results.length > 0 && button('See results', results, 'quiet')));
}

const CALLS = { truth: 'Looks like your practice truths', lie: 'Looks like your practice lies', unclear: 'Too close to call', nocal: 'Reaction only, no call', none: 'No reading: the signal dropped out' };
function describe(p) {
  const up = p.dev > 0;
  if (p.key === 'hr') return `heart rate ${p.value >= 0 ? 'up' : 'down'} ${Math.abs(p.value).toFixed(1)} bpm`;
  if (p.key === 'amp') return `pulse ${Math.round(Math.abs(p.value) * 100)}% ${p.value < 0 ? 'weaker' : 'stronger'}`;
  if (p.key === 'blink') return `${up ? 'more' : 'fewer'} blinks (${Math.round(p.value)} a minute, usually ${Math.round(p.usual)})`;
  return `${up ? 'more' : 'less'} ${{ eyes: 'eye movement', brow: 'brow movement', mouth: 'mouth movement', head: 'head movement' }[p.key]}`;
}
function resultCard(r, big) {
  const why = r.parts.filter(p => p.z >= 1).slice(0, 3).map(describe);
  return h('div', { className: 'result' },
    h('h3', { textContent: r.q }),
    h('p', { className: `call ${r.kind}`, textContent: CALLS[r.kind] }),
    r.position !== null && h('div', { className: 'scale' }, h('i', { style: `left:${Math.min(100, Math.max(0, (r.position + 1) / 3 * 100))}%` })),
    r.position !== null && h('div', { className: 'ends' }, h('span', { textContent: 'Like the truths' }), h('span', { textContent: 'Like the lies' })),
    r.score !== null && h('p', { className: 'soft', textContent: (why.length ? `Biggest changes: ${why.join(', ')}.` : 'Nothing moved much from calm.') + (r.kind === 'nocal' ? ` Reaction size ${r.score.toFixed(1)} out of 5.` : '') }),
    !big && r.score !== null && reveal(r));
}
function reveal(r) {
  const b = (v, text) => { const x = button(text, () => { r.actual = r.actual === v ? null : v; results(); }, 'quiet small'); x.setAttribute('aria-pressed', r.actual === v); return x; };
  return h('div', { className: 'row reveal' }, h('span', { className: 'soft', textContent: 'What was it really?' }), b('truth', 'Truth'), b('lie', 'Lie'));
}

// ---------- stage 5: results ----------
function results() {
  const called = st.results.filter(r => r.actual && ['truth', 'lie'].includes(r.kind)), right = called.filter(r => r.kind === r.actual).length;
  show(4, h('h2', { textContent: 'Results' }),
    h('p', { textContent: called.length ? `Right on ${right} of ${called.length} revealed calls. Guessing would average about ${called.length / 2}.`
      : 'Mark what was really true to find out how often Telltale got it right.' }),
    st.results.map(r => resultCard(r, false)),
    h('div', { className: 'row' }, button('Ask more', () => questions()), button('Save as CSV', save, 'quiet'),
      button('New person', () => { st.results = []; st.consent = false; data.marks = []; setup(); }, 'quiet')));
}
function save() {
  const keys = Object.keys(CHANNELS), cell = v => {
    let s = String(v ?? '');
    if (/^[=+\-@]/.test(s) && !Number.isFinite(+s)) s = `'${s}`;  // stop spreadsheets running it as a formula
    return `"${s.replaceAll('"', '""')}"`;
  };
  const rows = [['time', 'question', 'call', 'position', 'reaction', 'actual', 'pulse source', ...keys.map(k => `${k} value`)],
    ...st.results.map(r => [r.time, r.q, r.kind, r.position?.toFixed(2), r.score?.toFixed(2), r.actual, r.mode, ...keys.map(k => r.parts.find(p => p.key === k)?.value.toFixed(4))])];
  const url = URL.createObjectURL(new Blob(['\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }));
  h('a', { href: url, download: 'telltale-results.csv' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

setup();

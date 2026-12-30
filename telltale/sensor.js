// Reads the ESP32 or Uno over USB with Web Serial (Chrome and Edge on a computer).
export const serialSupported = () => 'serial' in navigator;

export class PulseBoard {
  // onSample(t, value), onStatus(kind, detail): connected | sensor | no-sensor | silent | lost
  constructor(onSample, onStatus) { Object.assign(this, { onSample, onStatus, port: null }); }

  async connect() {
    if (this.port) await this.disconnect();
    const port = await navigator.serial.requestPort();
    await port.open({ baudRate: 115200 });
    this.port = port;
    // Released lines let an ESP32 run its sketch rather than sit in reset or boot mode.
    await port.setSignals({ dataTerminalReady: false, requestToSend: false }).catch(() => {});
    this.offset = null; this.lastBoard = 0; this.lastSample = performance.now();
    this.onStatus('connected');
    this.watch = setInterval(() => {
      if (performance.now() - this.lastSample > 5000 && !this.missing) this.onStatus('silent');
    }, 1000);
    this.done = this.read(port);
  }

  async read(port) {
    const dec = new TextDecoder();
    let buf = '';
    try {
      while (port.readable && this.port === port) {
        this.reader = port.readable.getReader();
        try {
          for (;;) {
            const { value, done } = await this.reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            const lines = buf.split('\n');
            buf = lines.pop().slice(-200);
            lines.forEach(l => this.line(l.trim()));
          }
          if (this.port !== port) break;
        } finally { this.reader.releaseLock(); }
      }
    } catch (e) {
      if (this.port !== port || e.name === 'NetworkError') { /* unplugged or closed */ }
    }
    clearInterval(this.watch);
    if (this.port === port) { this.port = null; port.close().catch(() => {}); this.onStatus('lost'); }
  }

  line(l) {
    let m;
    if ((m = /^D,(\d+),(\d+)$/.exec(l))) {
      const now = performance.now(), board = +m[1];
      if (this.offset === null || board < this.lastBoard) this.offset = Infinity;  // first sample, or board restarted
      this.lastBoard = board; this.lastSample = now; this.missing = false;
      // Board clock to page clock: the least-delayed sample wins, with a slow creep for drift.
      this.offset = Math.min(this.offset + .003, now - board);
      this.onSample(board + this.offset, +m[2]);
    } else if ((m = /^H,1,(\w+)$/.exec(l))) this.onStatus('sensor', m[1]);
    else if (l === 'E,no-sensor') { this.missing = true; this.onStatus('no-sensor'); }
  }

  async disconnect() {
    const port = this.port;
    this.port = null;
    clearInterval(this.watch);
    await this.reader?.cancel().catch(() => {});
    await this.done;
    await port?.close().catch(() => {});
  }
}

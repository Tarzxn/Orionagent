import * as T from "./vendor/three.bundle.js";

const FOV = 35, DIST = 6;
const mat = (color, metalness = 0.1, roughness = 0.55) => new T.MeshStandardMaterial({ color, metalness, roughness });
const add = (parent, geo, material, x = 0, y = 0, z = 0) => {
  const m = new T.Mesh(geo, material); m.position.set(x, y, z); parent.add(m); return m;
};

// Built-in sample: a quadcopter made from simple parts.
function drone() {
  const g = new T.Group(), shell = mat(0xf2f3f0), dark = mat(0x2a3136, 0.3, 0.5), mark = mat(0xff6b3a), glass = mat(0x11171a, 0.6, 0.15);
  add(g, new T.CapsuleGeometry(0.42, 0.75, 8, 24), shell).rotation.x = Math.PI / 2;
  add(g, new T.BoxGeometry(0.5, 0.16, 0.85), dark, 0, 0.38, -0.05);
  add(g, new T.BoxGeometry(0.2, 0.03, 0.4), mark, 0, 0.47, -0.05);
  add(g, new T.SphereGeometry(0.2, 24, 16), dark, 0, -0.26, 0.72);
  add(g, new T.CylinderGeometry(0.1, 0.12, 0.12, 24), glass, 0, -0.26, 0.92).rotation.x = Math.PI / 2;
  for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    const ex = sx * 1.35, ez = sz * 1.15, len = Math.hypot(ex, ez);
    add(g, new T.BoxGeometry(0.15, 0.1, len), shell, ex / 2, 0.08, ez / 2).rotation.y = Math.atan2(ex, ez);
    add(g, new T.CylinderGeometry(0.17, 0.19, 0.34, 24), dark, ex, 0.12, ez);
    add(g, new T.CylinderGeometry(0.05, 0.05, 0.12, 16), mark, ex, 0.34, ez);
    for (const turn of [0, Math.PI]) {
      const blade = add(g, new T.BoxGeometry(0.62, 0.018, 0.11), dark, ex, 0.36, ez);
      blade.rotation.set(0.16, turn + sx * sz * 0.6, 0);
      blade.translateX(0.33);
    }
    add(g, new T.CylinderGeometry(0.03, 0.03, 0.5, 12), dark, ex * 0.9, -0.28, ez * 0.9);
  }
  return g;
}

export class ModelView {
  constructor(body) {
    this.body = body; this.mode = "rotate"; this.ptrs = new Map(); this.dirty = true; this.spin = { x: 0, y: 0 };
    this.r = new T.WebGLRenderer({ antialias: true, alpha: true });
    this.r.toneMapping = T.ACESFilmicToneMapping;
    body.append(this.r.domElement);
    this.scene = new T.Scene();
    const pm = new T.PMREMGenerator(this.r), room = new T.Scene();
    room.add(new T.RoomEnvironment());
    this.scene.environment = pm.fromScene(room, 0.04).texture; pm.dispose();
    const sun = new T.DirectionalLight(0xffffff, 1.6); sun.position.set(3, 5, 4); this.scene.add(sun);
    this.cam = new T.PerspectiveCamera(FOV, 1, 0.1, 100); this.cam.position.z = DIST;
    this.obj = new T.Group(); this.scene.add(this.obj);
    this.show(drone()); this.resize();
  }
  show(content) {
    this.free();
    const box = new T.Box3().setFromObject(content);
    if (box.isEmpty()) throw new Error("That file has no visible geometry");
    const size = box.getSize(new T.Vector3()), c = box.getCenter(new T.Vector3());
    const holder = new T.Group(); holder.add(content); content.position.sub(c);
    holder.scale.setScalar(2.7 / (Math.max(size.x, size.y, size.z) || 1));
    this.obj.add(holder); this.reset();
  }
  free() {
    this.obj.traverse(o => {
      o.geometry?.dispose();
      for (const m of [].concat(o.material || [])) { for (const v of Object.values(m)) if (v?.isTexture) v.dispose(); m.dispose(); }
    });
    this.obj.clear();
  }
  reset() {
    this.obj.position.set(0, 0, 0); this.obj.scale.setScalar(1); this.obj.rotation.set(0.42, -0.6, 0);
    this.spin.x = this.spin.y = 0; this.dirty = true;
  }
  async load(file) {
    const ext = file.name.split(".").pop().toLowerCase(), buf = await file.arrayBuffer();
    const grey = () => mat(0xb9c2c5, 0.15, 0.5);
    if (ext === "stl") {
      const g = new T.STLLoader().parse(buf); if (!g.attributes.normal) g.computeVertexNormals();
      const m = new T.Mesh(g, grey()); m.rotation.x = -Math.PI / 2; const w = new T.Group(); w.add(m); this.show(w);
    } else if (ext === "obj") {
      const o = new T.OBJLoader().parse(new TextDecoder().decode(buf));
      o.traverse(m => { if (m.isMesh) m.material = grey(); }); this.show(o);
    } else {
      const gltf = await new T.GLTFLoader().parseAsync(buf, ""); this.show(gltf.scene);
    }
  }
  resize() {
    const w = this.body.clientWidth, h = this.body.clientHeight; if (!w || !h) return;
    this.r.setPixelRatio(Math.min(devicePixelRatio, 2)); this.r.setSize(w, h, false);
    this.cam.aspect = w / h; this.cam.position.z = DIST * Math.max(1, 1 / this.cam.aspect);
    this.cam.updateProjectionMatrix(); this.dirty = true;
  }
  perPx() { return 2 * Math.tan(FOV * Math.PI / 360) * this.cam.position.z / this.body.clientHeight; }
  turn(dx, dy) {
    const q = new T.Quaternion().setFromEuler(new T.Euler(dy * 0.009, dx * 0.009, 0));
    this.obj.quaternion.premultiply(q); this.dirty = true;
  }
  shift(dx, dy) {
    const k = this.perPx(), p = this.obj.position, ly = 2.2, lx = ly * this.cam.aspect;
    p.x = Math.min(lx, Math.max(-lx, p.x + dx * k)); p.y = Math.min(ly, Math.max(-ly, p.y - dy * k)); this.dirty = true;
  }
  zoom(f) { this.obj.scale.setScalar(Math.min(6, Math.max(0.2, this.obj.scale.x * f))); this.dirty = true; }

  down(p) { this.spin.x = this.spin.y = 0; this.ptrs.set(p.id, { x: p.x, y: p.y, grab: p.grab }); }
  move(p) {
    const me = this.ptrs.get(p.id); if (!me) return;
    const dx = p.x - me.x, dy = p.y - me.y;
    if (this.ptrs.size >= 2) {
      const other = [...this.ptrs].find(([id]) => id !== p.id)[1];
      const a = { x: me.x - other.x, y: me.y - other.y }, b = { x: p.x - other.x, y: p.y - other.y };
      const la = Math.hypot(a.x, a.y), lb = Math.hypot(b.x, b.y);
      if (la > 20 && lb > 20) {
        this.zoom(lb / la);
        let roll = Math.atan2(a.y, a.x) - Math.atan2(b.y, b.x);
        roll = Math.atan2(Math.sin(roll), Math.cos(roll));
        this.obj.quaternion.premultiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), roll));
      }
      this.shift(dx / 2, dy / 2);
    } else if (me.grab || this.mode === "move") this.shift(dx, dy);
    else { this.turn(dx, dy); this.spin.x = this.spin.x * 0.6 + dx * 0.4; this.spin.y = this.spin.y * 0.6 + dy * 0.4; }
    me.x = p.x; me.y = p.y; me.t = performance.now();
  }
  up(p) {
    const me = this.ptrs.get(p.id); this.ptrs.delete(p.id);
    if (this.ptrs.size || !me || performance.now() - (me.t || 0) > 90) this.spin.x = this.spin.y = 0;
  }
  frame() {
    if (!this.ptrs.size && Math.hypot(this.spin.x, this.spin.y) > 0.15) {
      this.turn(this.spin.x, this.spin.y); this.spin.x *= 0.93; this.spin.y *= 0.93;
    }
    if (this.dirty) { this.dirty = false; this.r.render(this.scene, this.cam); }
  }
  dispose() { this.free(); this.scene.environment?.dispose(); this.r.dispose(); this.r.forceContextLoss(); }
}

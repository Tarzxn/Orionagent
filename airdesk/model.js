import * as T from "./vendor/three.bundle.js";

const FOV = 35, DIST = 6;
const mat = (color, metalness = 0.1, roughness = 0.55) => new T.MeshStandardMaterial({ color, metalness, roughness });
const add = (parent, geo, material, x = 0, y = 0, z = 0) => {
  const m = new T.Mesh(geo, material); m.position.set(x, y, z); parent.add(m); return m;
};

// Built-in sample: a quadcopter with guarded propellers, made from simple parts.
function drone() {
  const g = new T.Group(), shell = mat(0xf4f5f2, 0.05, 0.38), dark = mat(0x2b3338, 0.35, 0.45), mark = mat(0xff6b3a, 0.05, 0.45), glass = mat(0x0c1113, 0.7, 0.12);
  add(g, new T.SphereGeometry(0.62, 48, 32), shell).scale.set(0.82, 0.5, 1.28);
  add(g, new T.SphereGeometry(0.46, 40, 24), dark, 0, 0.13, -0.12).scale.set(0.8, 0.5, 1.2);
  add(g, new T.CylinderGeometry(0.07, 0.07, 0.03, 32), mark, 0, 0.365, -0.12);
  add(g, new T.SphereGeometry(0.2, 32, 24), dark, 0, -0.2, 0.66);
  add(g, new T.CylinderGeometry(0.115, 0.13, 0.1, 32), glass, 0, -0.2, 0.84).rotation.x = Math.PI / 2;
  for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    const ex = sx * 1.3, ez = sz * 1.12, a = Math.atan2(ex, ez);
    const arm = new T.Group(); arm.rotation.y = a; arm.position.set(ex * 0.52, 0.05, ez * 0.52); g.add(arm);
    add(arm, new T.CapsuleGeometry(0.075, Math.hypot(ex, ez) * 0.9, 8, 20), shell).rotation.x = Math.PI / 2;
    add(g, new T.CylinderGeometry(0.15, 0.17, 0.26, 32), dark, ex, 0.08, ez);
    add(g, new T.CylinderGeometry(0.055, 0.07, 0.1, 24), mark, ex, 0.29, ez);
    add(g, new T.TorusGeometry(0.72, 0.028, 12, 72), dark, ex, 0.2, ez).rotation.x = Math.PI / 2;
    for (let n = 0; n < 3; n++) {
      const hub = new T.Group(); hub.position.set(ex, 0, ez); hub.rotation.y = a + n * Math.PI * 2 / 3; g.add(hub);
      add(hub, new T.CylinderGeometry(0.013, 0.013, 0.6, 8), dark, 0, 0.17, 0.42).rotation.x = Math.PI / 2;
      const blade = add(hub, new T.SphereGeometry(0.3, 24, 12), dark, 0.33, 0.29, 0); blade.scale.set(1, 0.035, 0.19); blade.rotation.x = 0.14;
    }
    add(g, new T.CapsuleGeometry(0.03, 0.3, 6, 12), dark, ex * 0.95, -0.2, ez * 0.95);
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
    const pm = new T.PMREMGenerator(this.r), room = new T.RoomEnvironment();
    this.scene.environment = pm.fromScene(room, 0.04).texture; this.scene.environmentIntensity = 0.75; pm.dispose();
    const sun = new T.DirectionalLight(0xffffff, 1.9); sun.position.set(2.5, 7, 3.5); this.scene.add(sun);
    this.r.shadowMap.enabled = true; this.r.shadowMap.type = T.PCFShadowMap; sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024); sun.shadow.radius = 5; sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.02;
    Object.assign(sun.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 1, far: 16 });
    const floor = new T.Mesh(new T.PlaneGeometry(40, 40), new T.ShadowMaterial({ opacity: 0.2 }));
    floor.rotation.x = -Math.PI / 2; floor.position.y = -1.75; floor.receiveShadow = true; this.scene.add(floor);
    this.cam = new T.PerspectiveCamera(FOV, 1, 0.1, 100); this.aim(DIST);
    this.obj = new T.Group(); this.scene.add(this.obj);
    this.show(drone()); this.resize();
  }
  show(content) {
    const box = new T.Box3().setFromObject(content);
    if (box.isEmpty()) throw new Error("That file has no visible geometry");
    const size = box.getSize(new T.Vector3()), c = box.getCenter(new T.Vector3());
    this.free();
    const holder = new T.Group(); holder.add(content); content.position.sub(c);
    holder.scale.setScalar(2.7 / (Math.max(size.x, size.y, size.z) || 1));
    content.traverse(o => { if (o.isMesh) o.castShadow = o.receiveShadow = true; });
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
    this.cam.aspect = w / h; this.aim(DIST * Math.max(1, 1 / this.cam.aspect));
    this.cam.updateProjectionMatrix(); this.dirty = true;
  }
  aim(d) { this.dist = d; this.cam.position.set(0, d * 0.14, d); this.cam.lookAt(0, 0, 0); }
  perPx() { return 2 * Math.tan(FOV * Math.PI / 360) * this.dist / this.body.clientHeight; }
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
    else { this.turn(dx, dy); const n = Math.max(4, performance.now() - (me.t || 0)) / 16.7; this.spin.x = this.spin.x * 0.7 + dx / n * 0.3; this.spin.y = this.spin.y * 0.7 + dy / n * 0.3; }
    me.x = p.x; me.y = p.y; me.t = performance.now();
  }
  up(p) {
    const me = this.ptrs.get(p.id); this.ptrs.delete(p.id);
    if (this.ptrs.size || !me || performance.now() - (me.t || 0) > 90) this.spin.x = this.spin.y = 0;
  }
  frame(dt) {
    const n = dt / 16.7;
    if (!this.ptrs.size && Math.hypot(this.spin.x, this.spin.y) > 0.15) {
      this.turn(this.spin.x * n, this.spin.y * n); const k = 0.94 ** n; this.spin.x *= k; this.spin.y *= k;
    }
    if (this.dirty) { this.dirty = false; this.r.render(this.scene, this.cam); }
  }
  dispose() { this.free(); this.scene.environment?.dispose(); this.r.dispose(); this.r.forceContextLoss(); }
}

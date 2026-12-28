import * as T from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { D2R } from '../../../packages/core/kinematics.ts';
import type { SnapPart } from '../../../packages/station/station.ts';
import { isReal, now, on } from './api.ts';
import { SITE } from './place.ts';
import { h, problem } from './ui.ts';

const COLOURS: Record<string, number> = { red: 0xc8322b, silver: 0xc4c9ce, black: 0x24272b, blue: 0x2f6fc4, steel: 0x9aa3ab };
const mat = (c: number, o: T.MeshStandardMaterialParameters = {}): T.MeshStandardMaterial => new T.MeshStandardMaterial({ color: c, roughness: 0.55, metalness: 0.1, ...o });
const ALU = mat(0xb9bfc4, { metalness: 0.5, roughness: 0.4 }), DARK = mat(0x3b4046), BELT = mat(0x1f2225, { roughness: 0.9 }), CLEAR = mat(0x9fc3e0, { transparent: true, opacity: 0.28, side: T.DoubleSide, depthWrite: false });

function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, m: T.Material): T.Mesh {
  const b = new T.Mesh(new T.BoxGeometry(sx, sy, sz), m);
  b.position.set(x, y, z); b.castShadow = b.receiveShadow = true;
  return b;
}
/** Upright cylinder from z0 to z1. */
function rod(x: number, y: number, z0: number, z1: number, r: number, m: T.Material, open = false): T.Mesh {
  const g = new T.CylinderGeometry(r, r, z1 - z0, 40, 1, open).rotateX(Math.PI / 2);
  const c = new T.Mesh(g, m);
  c.position.set(x, y, (z0 + z1) / 2); c.castShadow = c.receiveShadow = !open;
  return c;
}
function label(text: string, x: number, y: number, z: number): T.Sprite {
  const c = document.createElement('canvas'), g = c.getContext('2d')!, f = '600 40px "Segoe UI", sans-serif';
  g.font = f; c.width = g.measureText(text).width + 32; c.height = 60;
  g.font = f; g.fillStyle = 'rgba(25,28,32,.82)'; g.beginPath(); g.roundRect(0, 0, c.width, 60, 12); g.fill();
  g.fillStyle = '#fff'; g.textBaseline = 'middle'; g.fillText(text, 16, 32);
  const s = new T.Sprite(new T.SpriteMaterial({ map: new T.CanvasTexture(c), depthTest: false }));
  s.scale.set(c.width * 0.33, 20, 1); s.position.set(x, y, z);
  return s;
}
/** Part drawn in its grip frame, where +Z points down. */
function part(p: SnapPart): T.Object3D {
  const g = new T.Group(), m = mat(COLOURS[p.colour] ?? 0x888888, p.colour === 'silver' || p.colour === 'steel' ? { metalness: 0.6, roughness: 0.35 } : {});
  if (p.kind === 'body') g.add(rod(0, 0, -8, 17, 20, m), rod(0, 0, -8.4, -8, 12, DARK), box(17, 0, -7, 7, 5, 3, DARK));
  else if (p.kind === 'cover') g.add(rod(0, 0, -12, -6, 20, m), rod(0, 0, -15, -12, 7, m), box(17, 0, -10, 7, 5, 5, DARK));
  else if (p.kind === 'piston') g.add(rod(0, 0, 0, 12, 10, m), rod(0, 0, -10, 0, 4, m));
  else for (let i = 0; i < 5; i++) { const t = new T.Mesh(new T.TorusGeometry(7, 1.3, 8, 24), m); t.position.z = -8 + i * 5; g.add(t); }
  g.matrixAutoUpdate = false;
  return g;
}

/** One 3D view that moves between the screens that show it. */
export class View3D {
  readonly el = h('div', { class: 'view3d' });
  private r = new T.WebGLRenderer({ antialias: true });
  private scene = new T.Scene();
  private cam = new T.PerspectiveCamera(38, 1, 10, 6000);
  private ctl: OrbitControls;
  private joints: T.Group[] = [];
  private q = [0, 0, 0, 0, 0, 0];
  private goal = [0, 0, 0, 0, 0, 0];
  private parts = new Map<number, T.Object3D>();
  private partGroup = new T.Group();
  private labels = new T.Group();
  private fingers: T.Mesh[] = [];
  private slides: Record<'spring' | 'cover', T.Group> = { spring: new T.Group(), cover: new T.Group() };
  private stacks: Record<'spring' | 'cover', T.Group> = { spring: new T.Group(), cover: new T.Group() };
  private last = 0;

  constructor() {
    const s = this.scene;
    s.background = new T.Color(matchMedia('(prefers-color-scheme: dark)').matches ? 0x22262a : 0xe3e7ea);
    this.r.shadowMap.enabled = true; this.r.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.cam.up.set(0, 0, 1);
    this.ctl = new OrbitControls(this.cam, this.r.domElement);
    this.ctl.maxPolarAngle = Math.PI / 2; this.ctl.minDistance = 250; this.ctl.maxDistance = 3000;
    this.look('default');
    s.add(new T.HemisphereLight(0xffffff, 0x8a9096, 2));
    const sun = new T.DirectionalLight(0xffffff, 2.4);
    sun.position.set(500, -500, 1200); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -700, right: 700, top: 700, bottom: -700, near: 100, far: 2500 });
    sun.shadow.bias = -0.0005;
    s.add(sun, this.partGroup, this.labels);
    this.station(); this.robot();
    this.el.append(this.r.domElement);
    this.r.domElement.setAttribute('aria-label', '3D view of the robot station');
    const tools = h('div', { class: 'viewtools' }, ...([['default', 'Overview'], ['top', 'Top'], ['front', 'Front']] as const).map(([v, t]) => h('button', { type: 'button', onclick: () => this.look(v) }, t)),
      h('button', { type: 'button', 'aria-pressed': 'true', onclick: (e: Event) => { this.labels.visible = !this.labels.visible; (e.currentTarget as Element).setAttribute('aria-pressed', String(this.labels.visible)); } }, 'Labels'));
    this.el.append(tools);
    new ResizeObserver(() => { const { clientWidth: w, clientHeight: v } = this.el; if (w && v) { this.r.setSize(w, v); this.cam.aspect = w / v; this.cam.updateProjectionMatrix(); } }).observe(this.el);
    on('station', (m) => { if (isReal()) return; this.goal = m.joints; this.q = [...m.joints]; this.setParts(m.parts, m); });
    on('status', (m) => { if (isReal()) { this.goal = m.joints; this.setParts([], null); this.setHand((m.outputs[1]! & 2) !== 0); } });
    requestAnimationFrame((t) => this.frame(t));
  }

  look(v: 'default' | 'top' | 'front'): void {
    const p = { default: [1230, -860, 900], top: [180, 89, 1700], front: [1800, 60, 420] }[v];
    this.cam.position.set(p[0]!, p[1]!, p[2]!);
    this.ctl.target.set(180, 90, v === 'top' ? 100 : 230); this.ctl.update();
  }

  private robot(): void {
    const loader = new STLLoader(), white = mat(0xe9ebec, { roughness: 0.45 }), files = ['base', 'shoulder', 'upper_arm', 'elbow', 'forearm', 'wrist', 'hand_flange'];
    const at = [[0, 0, 0], [0, 0, 295], [0, 0, 230], [-50, 0, 0], [0, 0, 270], [0, 0, 70]];
    let parent: T.Object3D = this.scene;
    files.forEach((f, i) => {
      const g = new T.Group();
      if (i) { const p = at[i - 1]!; g.position.set(p[0]!, p[1]!, p[2]!); this.joints.push(g); }
      parent.add(g); parent = g;
      const show = (geo: T.BufferGeometry): void => { const m = new T.Mesh(geo, i === 6 ? DARK : white); m.scale.setScalar(1000); m.castShadow = m.receiveShadow = true; g.add(m); };
      // The website has compressed copies, to keep the download small.
      if (SITE) void fetch(`/robot/${f}.stlz`).then((r) => new Response(r.body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()).then((b) => show(loader.parse(b)), () => problem(new Error('The robot model could not be loaded. Reload the page.')));
      else loader.load(`/robot/${f}.STL`, show);
    });
    // Festo gripper with its three grip points at X 0, 40 and -40 (IcM manual 4.3).
    parent.add(rod(0, 0, 0, 12, 24, DARK), box(0, 0, 36, 112, 44, 48, ALU));
    for (const [x, z, w] of [[0, 115, 14], [40, 110.5, 14], [-40, 117.5, 6]] as const)
      for (const side of [-1, 1]) { const f = box(x, 0, (60 + z) / 2, w, 5, z - 60 + 6, DARK); f.userData = { side, r: x === -40 ? 10 : 20 }; this.fingers.push(f); parent.add(f); }
    this.setHand(false);
  }
  private setHand(closed: boolean): void { for (const f of this.fingers) f.position.y = (f.userData.side as number) * ((f.userData.r as number) + (closed ? 2.5 : 8)); }

  private station(): void {
    const g = new T.Group();
    g.add(box(150, 60, -12, 900, 900, 24, mat(0xcfd4d7, { metalness: 0.3 })));
    // Conveyor
    g.add(box(135.6, 128, 108, 46, 720, 14, BELT), box(110, 128, 104, 5, 720, 28, ALU), box(161, 128, 104, 5, 720, 28, ALU));
    for (const y of [-190, 60, 330, 450]) g.add(box(135.6, y, 45, 30, 16, 90, ALU));
    for (const y of [440, 154.8, 60, -180]) g.add(box(170, y, 128, 12, 12, 24, mat(0xe0a012)));
    // Assembly retainer, regrip place, orientation sensors
    g.add(box(397, -20.6, 20, 60, 60, 40, ALU), box(351, -21.7, 26, 40, 46, 53, DARK), box(320.6, -37.5, 26, 14, 14, 52, mat(0xe0a012)), box(320.4, -4.5, 20, 14, 14, 40, mat(0xe0a012)));
    // Piston pallet
    g.add(box(354.5, 131, 31, 66, 106, 62, ALU));
    // Reject pipes
    for (const x of [323.4, 394.5]) g.add(rod(x, -145.9, 0, 236, 26, CLEAR, true));
    // Magazines
    for (const [k, x, y, z, r] of [['spring', 449.6, 165, 59, 9], ['cover', 250.9, 147.7, 63, 21]] as const) {
      const ty = y + 62;
      g.add(box(x, y + 45, (z - 14) / 2, r * 2 + 16, 150, z - 14, ALU), rod(x, ty, z - 10, z + 150, r + 3, CLEAR, true));
      const push = this.slides[k]; push.add(box(0, 48, 0, r * 1.4, 60, 8, DARK)); push.position.set(x, ty, z - 2); g.add(push);
      const st = this.stacks[k]; st.position.set(x, ty, z); g.add(st);
      for (let i = 0; i < 8; i++) st.add(rod(0, 0, i * 16 - 6, i * 16 + 4, r, mat(k === 'spring' ? COLOURS.steel! : COLOURS.blue!)));
    }
    for (const c of g.children) c.receiveShadow = true;
    this.scene.add(g);
    for (const [t, x, y, z] of [['Conveyor start', 135, 440, 190], ['Conveyor end', 135, -190, 190], ['Assembly', 420, -20, 105], ['Pistons', 354, 131, 125], ['Springs', 449, 227, 240], ['Covers', 251, 210, 245], ['Bad cylinders', 300, -160, 270], ['Bad covers', 420, -160, 270]] as const) this.labels.add(label(t, x, y, z));
  }

  private setParts(list: SnapPart[], s: { spring: { pos: number; count: number; loaded: boolean }; cover: { pos: number; count: number; loaded: boolean }; handClosed: boolean } | null): void {
    const seen = new Set<number>();
    for (const p of list) {
      seen.add(p.id);
      let o = this.parts.get(p.id);
      if (!o) { o = part(p); this.parts.set(p.id, o); this.partGroup.add(o); }
      const m = p.pose;
      o.matrix.set(m[0]!, m[1]!, m[2]!, m[3]!, m[4]!, m[5]!, m[6]!, m[7]!, m[8]!, m[9]!, m[10]!, m[11]!, 0, 0, 0, 1);
      o.matrixWorldNeedsUpdate = true;
    }
    for (const [id, o] of this.parts) if (!seen.has(id)) { this.partGroup.remove(o); this.parts.delete(id); }
    for (const k of ['spring', 'cover'] as const) {
      const v = s?.[k];
      this.slides[k].position.y = (k === 'spring' ? 227 : 209.7) + 14 - (v?.pos ?? 0) * 62;
      this.stacks[k].children.forEach((c, i) => { c.visible = i < (v ? v.count + (v.loaded ? 1 : 0) : 0); });
    }
    if (s) this.setHand(s.handClosed);
  }

  private frame(t: number): void {
    requestAnimationFrame((x) => this.frame(x));
    if (!this.el.isConnected) return;
    const k = 1 - Math.exp(-(t - this.last) / 60);
    this.last = t;
    this.joints.forEach((g, i) => {
      this.q[i]! += (this.goal[i]! - this.q[i]!) * k; // smooths the slower updates of the real robot
      const a = this.q[i]! * D2R;
      if (i === 0 || i === 3 || i === 5) g.rotation.z = a; else g.rotation.y = a;
    });
    this.r.render(this.scene, this.cam);
  }
}
let shared: View3D | null = null;
export const view3d = (): View3D => (shared ??= new View3D());
void now;

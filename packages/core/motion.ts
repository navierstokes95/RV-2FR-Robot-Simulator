import { type Joints, type Mat4, JOINT_VMAX, JOINT_MIN, JOINT_MAX, fkFlange, ikNear, inv, interpolate, mul, poseToMat, rotationBetween, trans, TOOLS, D2R } from './kinematics.ts';

const ACCEL_TIME = 0.2;
const HOLD_RAMP = 0.06;
const ROT_SPEED = 180 * D2R;

export class MotionError extends Error {}

interface Move { at: (s: number) => Joints; end: Joints; v: number; ta: number; T: number; t: number; blend: boolean }

function profile(m: Move, t: number): number {
  if (t >= m.T) return 1;
  if (t <= 0) return 0;
  const a = m.v / m.ta, td = m.T - m.ta;
  if (t < m.ta) return 0.5 * a * t * t;
  if (t < td) return m.v * (t - m.ta / 2);
  const r = m.T - t;
  return 1 - 0.5 * a * r * r;
}
function makeMove(at: Move['at'], end: Joints, duration: number, blend: boolean): Move {
  // `duration` is the time at constant peak speed; the ramps add one acceleration time.
  let v = 1 / Math.max(duration, 1e-6), ta = ACCEL_TIME;
  if (v * ta > 1) { const a = v / ta; ta = Math.sqrt(1 / a); v = a * ta; }
  return { at, end, v, ta, T: 1 / v + ta, t: 0, blend };
}

export interface JogCommand { mode: 'joint' | 'xyz' | 'tool'; dir: number[]; speed: number }

/** Moves the arm along joint or straight-line paths, with hold, override and jogging. */
export class Motion {
  q: Joints;
  /** Operator override 0..1. */
  override = 1;
  /** Stops all movement while keeping the path, so that it can go on later. */
  paused = false;
  private cur: Move | null = null;
  private tails: Move[] = [];
  private scale = 1;
  private hold = false;
  private jog: JogCommand | null = null;
  private jogV: number[] = [0, 0, 0, 0, 0, 0];
  private jogMode: JogCommand['mode'] = 'joint';
  /** Set when jogging hits a joint limit or an unreachable point. */
  jogBlocked = false;

  constructor(q: Joints) { this.q = [...q]; }

  /** A program motion is loaded (running or held). */
  get loaded(): boolean { return this.cur !== null; }
  get moving(): boolean { return this.cur !== null || this.tails.length > 0 || this.jogV.some((v) => v !== 0); }
  get stopped(): boolean { return !this.moving || this.scale === 0; }
  /** True once the program may go on to its next line. */
  get lineDone(): boolean { return !this.cur || (this.cur.blend && this.cur.t >= this.cur.T - this.cur.ta); }
  /** Joints where the next motion starts. */
  get startPoint(): Joints { return this.cur ? this.cur.end : this.q; }

  setHold(on: boolean): void { this.hold = on; }
  get holding(): boolean { return this.hold; }
  abort(): void { this.cur = null; this.tails = []; this.jog = null; this.jogV.fill(0); }

  private start(m: Move): void {
    if (this.cur) this.tails.push(this.cur);
    this.cur = m;
  }

  moveJoint(to: Joints, speed: number, blend: boolean): void {
    const from = this.startPoint;
    to.forEach((v, i) => {
      if (v < JOINT_MIN[i]! - 1e-6 || v > JOINT_MAX[i]! + 1e-6) throw new MotionError(`J${i + 1} target ${(v / D2R).toFixed(1)}° is outside its limits`);
    });
    const d = to.map((v, i) => v - from[i]!);
    const time = Math.max(...d.map((v, i) => Math.abs(v) / (JOINT_VMAX[i]! * Math.max(speed, 1e-6))));
    this.start(makeMove((s) => from.map((v, i) => v + d[i]! * s) as Joints, [...to], time, blend));
  }

  moveLinear(target: Mat4, tool: number, speed: number, blend: boolean, timeScale: number): void {
    const from = this.startPoint, toolM = poseToMat(TOOLS[tool]!.pose), toolInv = inv(toolM);
    const a = mul(fkFlange(from), toolM), path = interpolate(a, target);
    const N = 48;
    const pts: Joints[] = [[...from]];
    for (let i = 1; i <= N; i++) {
      const q = ikNear(mul(path(i / N), toolInv), pts[i - 1]!);
      if (!q) throw new MotionError('Straight-line path leaves the reachable area');
      pts.push(q);
    }
    const dist = Math.hypot(target[3]! - a[3]!, target[7]! - a[7]!, target[11]! - a[11]!);
    let time = Math.max(dist / Math.max(speed, 1e-6), rotationBetween(a, target) / ROT_SPEED) / Math.max(timeScale, 1e-6);
    for (let i = 1; i <= N; i++)
      for (let k = 0; k < 6; k++) time = Math.max(time, (Math.abs(pts[i]![k]! - pts[i - 1]![k]!) * N) / JOINT_VMAX[k]!);
    let last = pts[0]!;
    this.start(makeMove((s) => (last = ikNear(mul(path(s), toolInv), last) ?? last), pts[N]!, time, blend));
  }

  setJog(cmd: JogCommand | null): void {
    if (cmd && this.cur) return;
    this.jog = cmd;
    if (cmd) { if (cmd.mode !== this.jogMode) this.jogV.fill(0); this.jogMode = cmd.mode; this.jogBlocked = false; }
  }

  tick(dt: number, tool: number): void {
    const goal = this.hold || this.paused ? 0 : 1;
    this.scale = goal > this.scale ? Math.min(goal, this.scale + dt / HOLD_RAMP) : Math.max(goal, this.scale - dt / HOLD_RAMP);
    if (this.cur) {
      const step = dt * this.scale * this.override, m = this.cur;
      m.t += step;
      const q = [...m.at(profile(m, m.t))] as Joints;
      this.tails = this.tails.filter((r) => {
        r.t += step;
        if (r.t >= r.T) return false;
        const e = r.at(profile(r, r.t));
        for (let i = 0; i < 6; i++) q[i]! += e[i]! - r.end[i]!;
        return true;
      });
      this.q = q;
      if (m.t >= m.T && this.tails.length === 0) this.cur = null;
      return;
    }
    this.tickJog(dt, tool);
  }

  private tickJog(dt: number, tool: number): void {
    const linear = this.jogMode !== 'joint';
    const s = this.jog ? this.jog.speed : 0;
    let active = false;
    for (let i = 0; i < 6; i++) {
      // Jog tops out at 250 mm/s, 90 deg/s in orientation and 25 % of joint speed.
      const max = linear ? (i < 3 ? 250 : 90 * D2R) : JOINT_VMAX[i]! * 0.25;
      const goal = this.jog ? this.jog.dir[i]! * max * s : 0, step = (max * dt) / 0.12;
      const v = this.jogV[i]!;
      this.jogV[i] = Math.abs(goal - v) <= step ? goal : v + Math.sign(goal - v) * step;
      if (this.jogV[i] !== 0) active = true;
    }
    if (!active) return;
    if (!linear) {
      for (let i = 0; i < 6; i++) {
        const n = this.q[i]! + this.jogV[i]! * dt;
        const c = Math.max(JOINT_MIN[i]!, Math.min(JOINT_MAX[i]!, n));
        if (c !== n) { this.jogBlocked = true; this.jogV[i] = 0; }
        this.q[i] = c;
      }
      return;
    }
    const toolM = poseToMat(TOOLS[tool]!.pose), t = mul(fkFlange(this.q), toolM), v = this.jogV;
    const d = poseToMat([0, 0, 0, v[3]! * dt, v[4]! * dt, v[5]! * dt]);
    let n: Mat4;
    if (this.jogMode === 'tool') n = mul(t, mul(trans(v[0]! * dt, v[1]! * dt, v[2]! * dt), d));
    else {
      const r = [...t]; r[3] = r[7] = r[11] = 0;
      n = mul(d, r);
      n[3] = t[3]! + v[0]! * dt; n[7] = t[7]! + v[1]! * dt; n[11] = t[11]! + v[2]! * dt;
    }
    const q = ikNear(mul(n, inv(toolM)), this.q);
    if (!q || q.some((a, i) => Math.abs(a - this.q[i]!) > JOINT_VMAX[i]! * dt)) { this.jogBlocked = true; this.jogV.fill(0); return; }
    this.q = q;
  }
}

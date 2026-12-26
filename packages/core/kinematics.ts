/** RV-2FR arm geometry and forward/inverse kinematics. Lengths in mm, angles in rad. */
export const D2R = Math.PI / 180;
export const R2D = 180 / Math.PI;

/** Dimensions from Mitsubishi's melfa_description (rv2fr), checked against taught station data. */
export const GEOMETRY = { shoulderZ: 295, upperArm: 230, elbowX: -50, forearm: 270, flange: 70 } as const;
export const JOINT_MIN = [-240, -120, 0, -200, -120, -360].map((d) => d * D2R);
export const JOINT_MAX = [240, 120, 160, 200, 120, 360].map((d) => d * D2R);
/** Maximum joint speeds [rad/s]. */
export const JOINT_VMAX = [300, 150, 300, 450, 450, 720].map((d) => d * D2R);

/** Row-major 4x4 homogeneous matrix. */
export type Mat4 = number[];
/** X, Y, Z [mm], A, B, C [rad]. Orientation is Rz(C) * Ry(B) * Rx(A). */
export type Pose = [number, number, number, number, number, number];
export type Joints = [number, number, number, number, number, number];

export const mul = (a: Mat4, b: Mat4): Mat4 => {
  const r = new Array<number>(16).fill(0);
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 4; j++)
      for (let k = 0; k < 4; k++) r[i * 4 + j]! += a[i * 4 + k]! * b[k * 4 + j]!;
  return r;
};
export const trans = (x: number, y: number, z: number): Mat4 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
const rotY = (t: number): Mat4 => {
  const c = Math.cos(t), s = Math.sin(t);
  return [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, 0, 0, 0, 1];
};
const rotZ = (t: number): Mat4 => {
  const c = Math.cos(t), s = Math.sin(t);
  return [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
};
/** Inverse of a rigid transform. */
export const inv = (m: Mat4): Mat4 => {
  const [a, b, c, x, d, e, f, y, g, h, i, z] = m as [number, number, number, number, number, number, number, number, number, number, number, number];
  return [a, d, g, -(a * x + d * y + g * z), b, e, h, -(b * x + e * y + h * z), c, f, i, -(c * x + f * y + i * z), 0, 0, 0, 1];
};

export function poseToMat(p: Pose): Mat4 {
  const [x, y, z, a, b, c] = p;
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cc = Math.cos(c), sc = Math.sin(c);
  return [
    cc * cb, cc * sb * sa - sc * ca, cc * sb * ca + sc * sa, x,
    sc * cb, sc * sb * sa + cc * ca, sc * sb * ca - cc * sa, y,
    -sb, cb * sa, cb * ca, z,
    0, 0, 0, 1,
  ];
}
export function matToPose(m: Mat4): Pose {
  const b = Math.asin(Math.max(-1, Math.min(1, -m[8]!)));
  return [m[3]!, m[7]!, m[11]!, Math.atan2(m[9]!, m[10]!), b, Math.atan2(m[4]!, m[0]!)];
}

export function fkFlange(j: ArrayLike<number>): Mat4 {
  const g = GEOMETRY;
  let t = mul(rotZ(j[0]!), trans(0, 0, g.shoulderZ));
  t = mul(t, mul(rotY(j[1]!), trans(0, 0, g.upperArm)));
  t = mul(t, mul(rotY(j[2]!), trans(g.elbowX, 0, 0)));
  t = mul(t, mul(rotZ(j[3]!), trans(0, 0, g.forearm)));
  t = mul(t, mul(rotY(j[4]!), trans(0, 0, g.flange)));
  return mul(t, rotZ(j[5]!));
}

const TAU = 2 * Math.PI;
/** Wrap to (-pi, pi]; values within 1e-6 of -pi are kept as they are. */
export const wrap = (a: number): number => {
  const r = a - TAU * Math.round(a / TAU);
  return r;
};
const nearest = (a: number, ref: number): number => a + TAU * Math.round((ref - a) / TAU);

/** Structure flag 1: bit0 = NonFlip, bit1 = Above, bit2 = Right (7 = normal posture). */
export function structureFlag(j: ArrayLike<number>): number {
  const phi = Math.atan2(GEOMETRY.elbowX, GEOMETRY.forearm);
  const t = j[1]! + j[2]!;
  const r = GEOMETRY.upperArm * Math.sin(j[1]!) + GEOMETRY.elbowX * Math.cos(t) + GEOMETRY.forearm * Math.sin(t);
  return (j[4]! >= 0 ? 1 : 0) | (j[2]! + phi >= 0 ? 2 : 0) | (r >= 0 ? 4 : 0);
}
/** Structure flag 2: signed turn count of each joint, one hex digit per joint (J1 lowest). */
export function turnFlag(j: ArrayLike<number>): number {
  let f = 0;
  for (let i = 0; i < 6; i++) f += (Math.round(j[i]! / TAU - Math.sign(j[i]!) * 1e-9) & 0xf) * 16 ** i;
  return f;
}
const turnsOf = (flag: number, joint: number): number => {
  const n = Math.floor(flag / 16 ** joint) & 0xf;
  return n > 7 ? n - 16 : n;
};

export const withinLimits = (j: ArrayLike<number>, tol = 1e-6): boolean =>
  JOINT_MIN.every((lo, i) => j[i]! >= lo - tol && j[i]! <= JOINT_MAX[i]! + tol);

/** All geometric solutions with J1, J4 and J6 wrapped to one turn. */
export function ikAll(flange: Mat4, ref: ArrayLike<number>): Joints[] {
  const g = GEOMETRY, out: Joints[] = [];
  const wx = flange[3]! - g.flange * flange[2]!, wy = flange[7]! - g.flange * flange[6]!, wz = flange[11]! - g.flange * flange[10]!;
  const L1 = g.upperArm, L2 = Math.hypot(g.elbowX, g.forearm), phi = Math.atan2(g.elbowX, g.forearm);
  const base = Math.hypot(wx, wy) < 1e-6 ? ref[0]! : Math.atan2(wy, wx);
  for (const side of [0, Math.PI]) {
    const j1 = wrap(base + side);
    const r = wx * Math.cos(j1) + wy * Math.sin(j1), h = wz - g.shoulderZ;
    const cb = (r * r + h * h - L1 * L1 - L2 * L2) / (2 * L1 * L2);
    if (Math.abs(cb) > 1 + 1e-9) continue;
    for (const s of [1, -1]) {
      const beta = s * Math.acos(Math.max(-1, Math.min(1, cb)));
      const j3 = beta - phi;
      const j2 = wrap(Math.atan2(r, h) - Math.atan2(L2 * Math.sin(beta), L1 + L2 * Math.cos(beta)));
      const m = mul(inv(mul(rotZ(j1), rotY(j2 + j3))), flange);
      const c5 = Math.max(-1, Math.min(1, m[10]!));
      const s5 = Math.hypot(m[2]!, m[6]!);
      if (s5 < 1e-6) {
        const j4 = ref[3]!;
        const sum = Math.atan2(m[4]!, m[0]!);
        out.push([j1, j2, j3, j4, c5 > 0 ? 0 : Math.PI, wrap(sum - j4)]);
        continue;
      }
      for (const f of [1, -1])
        out.push([j1, j2, j3, Math.atan2(m[6]! * f, m[2]! * f), f * Math.atan2(s5, c5), Math.atan2(m[9]! * f, -m[8]! * f)]);
    }
  }
  return out;
}

/** Solution for a taught position: posture and turns come from its structure flags. */
export function ikFlags(flange: Mat4, fl1: number, fl2: number, ref: ArrayLike<number>): Joints | null {
  for (const q of ikAll(flange, ref)) {
    if (structureFlag(q) !== (fl1 & 7)) continue;
    const r = q.map((v, i) => v + TAU * turnsOf(fl2, i)) as Joints;
    if (withinLimits(r)) return r;
  }
  return null;
}

/** Solution closest to `ref`; used along straight-line paths and for jogging. */
export function ikNear(flange: Mat4, ref: ArrayLike<number>): Joints | null {
  let best: Joints | null = null, cost = Infinity;
  for (const q of ikAll(flange, ref)) {
    const r = q.map((v, i) => (i === 0 || i === 3 || i === 5 ? nearest(v, ref[i]!) : v)) as Joints;
    if (!withinLimits(r)) continue;
    const c = r.reduce((a, v, i) => a + Math.abs(v - ref[i]!), 0);
    if (c < cost) { cost = c; best = r; }
  }
  return best;
}

type Quat = [number, number, number, number];
export function matToQuat(m: Mat4): Quat {
  const [a, b, c, , d, e, f, , g, h, i] = m as number[] as [number, number, number, number, number, number, number, number, number, number, number];
  const t = a + e + i;
  let q: Quat;
  if (t > 0) { const s = Math.sqrt(t + 1) * 2; q = [s / 4, (h - f) / s, (c - g) / s, (d - b) / s]; }
  else if (a > e && a > i) { const s = Math.sqrt(1 + a - e - i) * 2; q = [(h - f) / s, s / 4, (b + d) / s, (c + g) / s]; }
  else if (e > i) { const s = Math.sqrt(1 + e - a - i) * 2; q = [(c - g) / s, (b + d) / s, s / 4, (f + h) / s]; }
  else { const s = Math.sqrt(1 + i - a - e) * 2; q = [(d - b) / s, (c + g) / s, (f + h) / s, s / 4]; }
  return q;
}
const quatToMat = (q: Quat, x: number, y: number, z: number): Mat4 => {
  const [w, i, j, k] = q;
  return [
    1 - 2 * (j * j + k * k), 2 * (i * j - k * w), 2 * (i * k + j * w), x,
    2 * (i * j + k * w), 1 - 2 * (i * i + k * k), 2 * (j * k - i * w), y,
    2 * (i * k - j * w), 2 * (j * k + i * w), 1 - 2 * (i * i + j * j), z, 0, 0, 0, 1,
  ];
};
/** Rotation angle between two orientations [rad]. */
export function rotationBetween(a: Mat4, b: Mat4): number {
  const p = matToQuat(a), q = matToQuat(b);
  return 2 * Math.acos(Math.min(1, Math.abs(p[0] * q[0] + p[1] * q[1] + p[2] * q[2] + p[3] * q[3])));
}
/** Straight-line position with shortest-path orientation interpolation. */
export function interpolate(a: Mat4, b: Mat4): (s: number) => Mat4 {
  const p = matToQuat(a);
  let q = matToQuat(b);
  let dot = p[0] * q[0] + p[1] * q[1] + p[2] * q[2] + p[3] * q[3];
  if (dot < 0) { q = q.map((v) => -v) as Quat; dot = -dot; }
  const th = Math.acos(Math.min(1, dot)), sn = Math.sin(th);
  return (s) => {
    const wa = sn < 1e-7 ? 1 - s : Math.sin((1 - s) * th) / sn, wb = sn < 1e-7 ? s : Math.sin(s * th) / sn;
    const r = p.map((v, i) => wa * v + wb * q[i]!) as Quat;
    const n = Math.hypot(...r);
    return quatToMat(r.map((v) => v / n) as Quat, a[3]! + (b[3]! - a[3]!) * s, a[7]! + (b[7]! - a[7]!) * s, a[11]! + (b[11]! - a[11]!) * s);
  };
}

const deg = (x: number, y: number, z: number, a = 0, b = 0, c = 0): Pose => [x, y, z, a * D2R, b * D2R, c * D2R];
/** Tool data MEXTL1..4 from the Festo installation manual 8197713, section 4.3. Index 0 is the bare flange. */
export const TOOLS: { name: string; pose: Pose }[] = [
  { name: 'Flange', pose: deg(0, 0, 0) },
  { name: 'Center', pose: deg(0, 0, 115) },
  { name: 'Outer', pose: deg(40, 0, 110.5) },
  { name: 'Spring/Piston', pose: deg(-40, 0, 117.5, 0, 0, 180) },
  { name: 'Rear', pose: deg(46, 0, 102, 0, 90, 0) },
];

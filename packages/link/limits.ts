import { D2R, JOINT_MAX, JOINT_MIN, JOINT_VMAX, TOOLS, fkFlange, ikNear, inv, mul, poseToMat, trans, type Joints, type Mat4 } from '../core/kinematics.ts';

export type JogMode = 'joint' | 'xyz' | 'tool';
export interface JogLimits { /** Lowest height of the tool tip above the robot base [mm]. */ minZ: number; /** Stop this far before a joint limit [deg]. */ jointMargin: number }
export const DEFAULT_LIMITS: JogLimits = { minZ: 40, jointMargin: 3 };

/** Time the arm may still move after the check: one jog period, the reply and the ramp down [s]. */
const REACTION = 0.25;
/** Full jog speeds [mm/s], [rad/s] and share of the joint speed, plus fixed reserves. */
const JOG_MM = 250, JOG_ROT = 90 * D2R, JOG_JOINT = 0.25, RESERVE_MM = 8, RESERVE_ROT = 2 * D2R;
const tipHeight = (q: ArrayLike<number>, tool: Mat4): number => mul(fkFlange(q), tool)[11]!;

/** Says why a jog must not go on in this direction, or null when it may. `speed` is the override [%]. */
export function jogBlocked(q: Joints, toolNo: number, mode: JogMode, dir: number[], lim: JogLimits, speed: number): string | null {
  const t = TOOLS[toolNo];
  if (!t) return `Tool ${toolNo} is unknown to this app, so the height cannot be checked`;
  const tool = poseToMat(t.pose), k = REACTION * Math.min(1, Math.max(0, speed / 100)), start = tipHeight(q, tool), m = lim.jointMargin * D2R;
  let before = q, height = start;
  // Checks points along the way the arm still travels before it can stand still.
  for (const f of [0.25, 0.5, 0.75, 1]) {
    let to: Joints | null;
    if (mode === 'joint') to = q.map((v, i) => v + dir[i]! * f * (RESERVE_ROT + JOINT_VMAX[i]! * JOG_JOINT * k)) as Joints;
    else {
      const at = mul(fkFlange(q), tool), d = dir.map((v, i) => v * f * (i < 3 ? RESERVE_MM + JOG_MM * k : RESERVE_ROT + JOG_ROT * k));
      const r = poseToMat([0, 0, 0, d[3]!, d[4]!, d[5]!]);
      let n: Mat4;
      if (mode === 'tool') n = mul(at, mul(trans(d[0]!, d[1]!, d[2]!), r));
      else {
        const rot = [...at]; rot[3] = rot[7] = rot[11] = 0;
        n = mul(r, rot);
        n[3] = at[3]! + d[0]!; n[7] = at[7]! + d[1]!; n[11] = at[11]! + d[2]!;
      }
      to = ikNear(mul(n, inv(tool)), before);
      if (!to) return 'The robot cannot reach further in this direction';
    }
    for (let i = 0; i < 6; i++) {
      if (to[i]! > JOINT_MAX[i]! - m && to[i]! > q[i]! + 1e-9) return `J${i + 1} is near its upper limit`;
      if (to[i]! < JOINT_MIN[i]! + m && to[i]! < q[i]! - 1e-9) return `J${i + 1} is near its lower limit`;
    }
    const next = tipHeight(to, tool);
    if (next < lim.minZ && next < Math.min(height, start) - 1e-6) return `The tool tip would go below the minimum height (${lim.minZ} mm)`;
    before = to; height = next;
  }
  return null;
}

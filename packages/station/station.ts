import { D2R, R2D, TOOLS, inv, mul, matToPose, poseToMat, type Mat4, type Pose } from '../core/kinematics.ts';
import type { PosValue, ProgramFile } from '../core/program.ts';

/** Signal numbers, as defined in UBP.prg. */
export const IN = { oriCheck: 1, beltFront: 2, start: 3, stop: 4, reset: 5, beltMid1: 6, nextFree: 7, springRetracted: 8, springExtended: 9, springAtPickup: 10, beltMid2: 11, coverRetracted: 12, coverExtended: 13, coverAtPickup: 14, beltEnd: 15, simMode: 30, colour: 900 } as const;
export const OUT = { ledStart: 0, ledReset: 1, ledQ1: 2, ledQ2: 3, stationFree: 4, beltFwd: 5, beltSlow: 7, springExtend: 8, coverExtend: 12, handOpen: 900, handClose: 901 } as const;

/** Conveyor layout along Y [mm]. The stop point is taught (p_Belt); the rest is approximate. */
export const BELT = { start: 480, front: 440, mid1: 154.84, mid2: 60, end: -180, exit: -225, halfWidth: 20, fast: 100, slow: 30 } as const;

export type Colour = 'red' | 'silver' | 'black';
export type Kind = 'body' | 'piston' | 'spring' | 'cover';
export interface Part {
  id: number; kind: Kind; colour: Colour | 'blue' | 'steel';
  /** No orientation notch, so the edge search fails. */
  defective: boolean;
  where: 'belt' | 'table' | 'assembly' | 'pickup' | 'pallet' | 'held' | 'dropped' | 'inside';
  /** Pose of the grip point in the robot base frame, Z pointing down like the tool. */
  pose: Mat4;
  /** Parts assembled into this body, with their pose relative to it. */
  inside: { part: Part; rel: Mat4 }[];
  issues: string[];
}
export interface StationEvent { time: number; level: 'info' | 'good' | 'warn'; text: string }
interface Slide { pos: number; loaded: boolean; count: number; badNext: boolean }
type Places = Record<'belt' | 'assembly' | 'regrip' | 'bodyCheck' | 'coverCheck' | 'reject1' | 'reject2' | 'spring' | 'cover' | 'sil1' | 'sil4' | 'blk1' | 'blk4', number[]>;

const NAMES: Record<keyof Places, string> = {
  belt: 'p_Belt', assembly: 'p_ProductAsm', regrip: 'p_CylinderReGrip', bodyCheck: 'p_CylindOriCheck', coverCheck: 'p_CoverOriCheck', reject1: 'p_Magazine1', reject2: 'p_Magazine2',
  spring: 'p_SpringMagazine', cover: 'p_CoverMagazine', sil1: 'p_SilPistonPal1', sil4: 'p_SilPistonPal4', blk1: 'p_BlkPistonPal1', blk4: 'p_BlkPistonPal4',
};
const SLIDE_TIME = 0.5;
const MAGAZINE_SIZE = 8;
const at = (p: number[], yaw: number): Mat4 => poseToMat([p[0]!, p[1]!, p[2]!, Math.PI, 0, yaw] as Pose);
const near = (m: Mat4, p: number[], xy: number, z: number): boolean => Math.hypot(m[3]! - p[0]!, m[7]! - p[1]!) <= xy && Math.abs(m[11]! - p[2]!) <= z;
/** Rotation of a part about the vertical [deg], folded to its 180° symmetry. */
const yaw180 = (m: Mat4): number => { const y = (matToPose(m)[5]! * R2D) % 180; return y < 0 ? y + 180 : y; };
const off180 = (m: Mat4, want: number): number => { const d = (((yaw180(m) - want) % 180) + 180) % 180; return Math.min(d, 180 - d); };

/** The Festo assembly station around the robot: conveyor, magazines, pallet, sensors and parts. */
export class Station {
  readonly inputs = new Uint8Array(1024);
  readonly outputs = new Uint8Array(1024);
  /** Inputs the user holds at a value (pseudo input). */
  readonly forced = new Map<number, 0 | 1>();
  parts: Part[] = [];
  queue: { colour: Colour; defective: boolean }[] = [];
  spring: Slide = { pos: 0, loaded: true, count: MAGAZINE_SIZE - 1, badNext: false };
  cover: Slide = { pos: 0, loaded: true, count: MAGAZINE_SIZE - 1, badNext: false };
  held: { part: Part; rel: Mat4 } | null = null;
  handClosed = false;
  buttons = { start: false, stop: false, reset: false };
  nextStation: 'auto' | 'free' | 'busy' = 'auto';
  rejected = { bodies: 0, covers: 0 };
  finished: { colour: string; ok: boolean; issues: string[]; time: number }[] = [];
  events: StationEvent[] = [];
  time = 0;
  readonly places: Places;
  private flange: Mat4 = poseToMat([0, 0, 0, 0, 0, 0]);
  private nextId = 1;
  private endTimer = 0;
  private readonly random: () => number;

  constructor(base: ProgramFile, random: () => number = Math.random) {
    this.random = random;
    this.places = Object.fromEntries(Object.entries(NAMES).map(([k, n]) => {
      const p = base.positions.find((x) => x.name === n)?.value as PosValue | undefined;
      if (!p) throw new Error(`UBP.prg has no position ${n}`);
      return [k, p.v];
    })) as Places;
    this.fillPistons();
  }

  private log(level: StationEvent['level'], text: string): void {
    this.events.push({ time: this.time, level, text });
    if (this.events.length > 200) this.events.shift();
  }
  private add(kind: Kind, colour: Part['colour'], where: Part['where'], pose: Mat4, defective = false): Part {
    const p: Part = { id: this.nextId++, kind, colour, where, pose, defective, inside: [], issues: [] };
    this.parts.push(p);
    return p;
  }
  private anyYaw(): number { return (this.random() * 360 - 180) * D2R; }

  // --- What the user can do ---
  /** A body waits outside until the station reports that it is free (Q4). */
  load(colour: Colour, defective = false): void { this.queue.push({ colour, defective }); }
  fillPistons(): void {
    this.parts = this.parts.filter((p) => p.where !== 'pallet');
    const p = this.places;
    for (const [a, b, colour] of [[p.sil1, p.sil4, 'silver'], [p.blk1, p.blk4, 'black']] as const)
      for (let i = 0; i < 4; i++) this.add('piston', colour, 'pallet', at(a.map((v, k) => v + ((b[k]! - v) * i) / 3), 0));
  }
  fillSprings(): void { this.spring.count = MAGAZINE_SIZE - (this.spring.loaded ? 1 : 0); }
  fillCovers(): void { this.cover.count = MAGAZINE_SIZE - (this.cover.loaded ? 1 : 0); }
  emptyMagazine(which: 'spring' | 'cover'): void { this[which].count = 0; this[which].loaded = false; }
  /** The next cover pushed out has no notch. */
  badCover(): void { this.cover.badNext = true; }
  /** Takes away parts that fell or got stuck. */
  clear(): void {
    this.parts = this.parts.filter((p) => p.where === 'pallet' || p.where === 'pickup');
    this.held = null; this.queue = [];
    this.log('info', 'Workpieces removed from the station');
  }

  // --- Signals ---
  readIn(n: number): number { return this.forced.get(n) ?? this.inputs[n] ?? 0; }
  readOut(n: number): number { return this.outputs[n] ?? 0; }
  writeOut(n: number, v: number): void {
    if (n < 0 || n >= this.outputs.length) return;
    const on = v ? 1 : 0, was = this.outputs[n];
    this.outputs[n] = on;
    if (was === on || !on) return;
    if (n === OUT.handClose) { this.outputs[OUT.handOpen] = 0; this.close(); }
    if (n === OUT.handOpen) { this.outputs[OUT.handClose] = 0; this.open(); }
  }
  private tcp(tool: number): Mat4 { return mul(this.flange, poseToMat(TOOLS[tool]!.pose)); }

  private close(): void {
    this.handClosed = true;
    if (this.held) return;
    const centre = [this.tcp(1), this.tcp(2)], small = [this.tcp(3)];
    let best: Part | null = null, bestTcp: Mat4 | null = null, dist = 10;
    for (const p of this.parts)
      for (const t of p.kind === 'body' || p.kind === 'cover' ? centre : small) {
        const d = Math.hypot(t[3]! - p.pose[3]!, t[7]! - p.pose[7]!);
        if (d < dist && Math.abs(t[11]! - p.pose[11]!) <= 8) { best = p; bestTcp = t; dist = d; }
      }
    if (!best || !bestTcp) return;
    // The jaws centre the part; its height and rotation stay as they are.
    best.pose = [...best.pose];
    best.pose[3] = bestTcp[3]!; best.pose[7] = bestTcp[7]!;
    best.where = 'held';
    this.held = { part: best, rel: mul(inv(this.flange), best.pose) };
  }

  private open(): void {
    this.handClosed = false;
    const h = this.held;
    if (!h) return;
    this.held = null;
    const p = h.part, m = p.pose, w = this.places;
    if (near(m, w.reject1, 15, 15) || near(m, w.reject2, 15, 15)) {
      this.parts = this.parts.filter((x) => x !== p);
      if (p.kind === 'cover') this.rejected.covers++; else this.rejected.bodies++;
      this.log('warn', p.kind === 'cover' ? 'Cover rejected into magazine 2' : p.kind === 'body' ? `${cap(p.colour)} cylinder rejected into magazine 1` : `${cap(p.kind)} dropped into a reject magazine`);
      return;
    }
    if (near(m, w.assembly, 8, 8)) { this.assemble(p); return; }
    if (p.kind === 'body' && Math.abs(m[3]! - w.belt[0]!) <= 10 && Math.abs(m[11]! - w.belt[2]!) <= 10 && m[7]! < BELT.start && m[7]! > BELT.exit) { p.where = 'belt'; return; }
    if (p.kind === 'body' && near(m, w.regrip, 8, 8)) { p.where = 'table'; return; }
    this.drop(p);
  }
  private drop(p: Part): void {
    p.where = 'dropped';
    this.log('warn', `${cap(p.colour)} ${p.kind} was dropped at X ${p.pose[3]!.toFixed(0)}, Y ${p.pose[7]!.toFixed(0)}, Z ${p.pose[11]!.toFixed(0)}`);
  }

  private assemble(p: Part): void {
    const body = this.parts.find((x) => x.where === 'assembly');
    if (p.kind === 'body') {
      if (body) { this.drop(p); return; }
      p.where = 'assembly';
      if (p.inside.length === 0 && off180(p.pose, 0) > 6) { p.issues.push('Body not aligned with the retainer'); this.log('warn', 'Cylinder body is not aligned with the assembly retainer'); }
      return;
    }
    const has = (k: Kind): boolean => body!.inside.some((x) => x.part.kind === k);
    const ready = body && !has(p.kind) && (p.kind === 'piston' || (p.kind === 'spring' && has('piston')) || (p.kind === 'cover' && has('spring')));
    if (!body || !ready) { this.drop(p); return; }
    const issue = (t: string): void => { body.issues.push(t); this.log('warn', t); };
    if (p.kind === 'piston' && (p.colour === 'silver') !== (body.colour === 'black')) issue(`Wrong piston: ${p.colour} in a ${body.colour} body`);
    if (p.kind === 'cover' && off180(p.pose, -65) > 8) issue('Cover is not locked');
    p.where = 'inside';
    this.parts = this.parts.filter((x) => x !== p);
    body.inside.push({ part: p, rel: mul(inv(body.pose), p.pose) });
  }

  // --- Time step ---
  tick(dt: number, flange: Mat4): void {
    this.time += dt;
    this.flange = flange;
    if (this.held) this.held.part.pose = mul(flange, this.held.rel);
    this.tickBelt(dt);
    this.tickSlide(this.spring, OUT.springExtend, 'spring', dt);
    this.tickSlide(this.cover, OUT.coverExtend, 'cover', dt);
    this.sense();
  }

  private tickBelt(dt: number): void {
    const o = this.outputs, on = this.parts.filter((p) => p.where === 'belt');
    if (this.queue.length && o[OUT.stationFree] && !on.some((p) => p.pose[7]! > BELT.front - 60)) {
      const n = this.queue.shift()!;
      const z = this.places.belt[2]! - (n.colour === 'black' ? 2 : 0);
      this.add('body', n.colour, 'belt', at([this.places.belt[0]!, BELT.front, z], this.anyYaw()), n.defective);
      this.log('info', `${cap(n.colour)} cylinder arrived${n.defective ? ' (no notch)' : ''}`);
    }
    if (o[OUT.beltFwd])
      for (const p of on) {
        p.pose = [...p.pose];
        p.pose[7]! -= (o[OUT.beltSlow] ? BELT.slow : BELT.fast) * dt;
        if (p.pose[7]! < BELT.exit) this.leave(p);
      }
    const waiting = on.some((p) => Math.abs(p.pose[7]! - BELT.end) <= BELT.halfWidth);
    this.endTimer = waiting ? this.endTimer + dt : on.some((p) => p.pose[7]! < BELT.end) ? this.endTimer : 0;
  }
  private leave(p: Part): void {
    this.parts = this.parts.filter((x) => x !== p);
    const issues = [...p.issues];
    for (const k of ['piston', 'spring', 'cover'] as const) if (!p.inside.some((x) => x.part.kind === k)) issues.push(`No ${k}`);
    this.finished.push({ colour: p.colour, ok: issues.length === 0, issues, time: this.time });
    this.log(issues.length ? 'warn' : 'good', issues.length ? `${cap(p.colour)} product left with faults: ${issues.join(', ')}` : `${cap(p.colour)} product finished`);
  }

  private atPickup(kind: 'spring' | 'cover'): Part | undefined { return this.parts.find((p) => p.kind === kind && p.where === 'pickup'); }
  private tickSlide(s: Slide, out: number, kind: 'spring' | 'cover', dt: number): void {
    const goal = this.outputs[out] ? 1 : 0;
    s.pos = goal > s.pos ? Math.min(1, s.pos + dt / SLIDE_TIME) : Math.max(0, s.pos - dt / SLIDE_TIME);
    if (s.pos < 1e-6) s.pos = 0;
    if (s.pos === 0 && !s.loaded && s.count > 0) { s.loaded = true; s.count--; }
    if (s.pos === 1 && s.loaded && !this.atPickup(kind)) {
      s.loaded = false;
      this.add(kind, kind === 'spring' ? 'steel' : 'blue', 'pickup', at(this.places[kind], kind === 'cover' ? this.anyYaw() : 0), kind === 'cover' && s.badNext);
      if (kind === 'cover') s.badNext = false;
    }
  }

  private sense(): void {
    const i = this.inputs, belt = this.parts.filter((p) => p.where === 'belt');
    const seen = (y: number): boolean => belt.some((p) => Math.abs(p.pose[7]! - y) <= BELT.halfWidth);
    i[IN.beltFront] = seen(BELT.front) ? 0 : 1;
    i[IN.beltMid1] = seen(BELT.mid1) ? 1 : 0;
    i[IN.beltMid2] = seen(BELT.mid2) ? 1 : 0;
    i[IN.beltEnd] = seen(BELT.end) ? 0 : 1;
    i[IN.start] = this.buttons.start ? 1 : 0;
    i[IN.stop] = this.buttons.stop ? 0 : 1; // normally closed contact
    i[IN.reset] = this.buttons.reset ? 1 : 0;
    i[IN.nextFree] = this.nextStation === 'free' || (this.nextStation === 'auto' && this.endTimer > 1) ? 1 : 0;
    i[IN.springRetracted] = this.spring.pos === 0 ? 1 : 0;
    i[IN.springExtended] = this.spring.pos === 1 ? 1 : 0;
    i[IN.springAtPickup] = this.atPickup('spring') ? 1 : 0;
    i[IN.coverRetracted] = this.cover.pos === 0 ? 1 : 0;
    i[IN.coverExtended] = this.cover.pos === 1 ? 1 : 0;
    i[IN.coverAtPickup] = this.atPickup('cover') ? 1 : 0;
    i[IN.simMode] = 1;
    i[IN.oriCheck] = this.orientation() ? 1 : 0;
    const c = this.tcp(1);
    i[IN.colour] = this.parts.some((p) => p.kind === 'body' && p.colour !== 'black' && Math.hypot(c[3]! - p.pose[3]!, c[7]! - p.pose[7]!) <= 72 && Math.abs(c[11]! - p.pose[11]!) <= 25) ? 1 : 0;
  }
  /** Light sensor under the check position: 0 while it looks into the notch. */
  private orientation(): boolean {
    const p = this.held?.part;
    if (!p || (p.kind !== 'body' && p.kind !== 'cover')) return false;
    if (!near(p.pose, p.kind === 'body' ? this.places.bodyCheck : this.places.coverCheck, 4, 6)) return false;
    if (p.defective) return true;
    const y = yaw180(p.pose);
    return p.kind === 'body' ? y < 30 || y > 35 : y > 30;
  }

  snapshot(): StationSnapshot {
    const one = (p: Part): SnapPart => ({ id: p.id, kind: p.kind, colour: p.colour, where: p.where, pose: p.pose.map((v) => Math.round(v * 1e4) / 1e4) });
    return {
      parts: this.parts.flatMap((p) => [one(p), ...p.inside.map((x) => one({ ...x.part, pose: mul(p.pose, x.rel) }))]),
      queue: this.queue, spring: { ...this.spring }, cover: { ...this.cover }, handClosed: this.handClosed, holding: this.held ? `${this.held.part.colour} ${this.held.part.kind}` : '',
      buttons: { ...this.buttons }, nextStation: this.nextStation, rejected: { ...this.rejected }, finished: this.finished.slice(-20), good: this.finished.filter((f) => f.ok).length, total: this.finished.length, events: this.events.slice(-40),
      pistons: { silver: this.parts.filter((p) => p.where === 'pallet' && p.colour === 'silver').length, black: this.parts.filter((p) => p.where === 'pallet' && p.colour === 'black').length }, time: this.time,
    };
  }
}
const cap = (s: string): string => s[0]!.toUpperCase() + s.slice(1);

export interface SnapPart { id: number; kind: Kind; colour: string; where: Part['where']; pose: number[] }
export interface StationSnapshot {
  parts: SnapPart[]; queue: { colour: Colour; defective: boolean }[]; spring: Slide; cover: Slide; handClosed: boolean; holding: string;
  buttons: Station['buttons']; nextStation: Station['nextStation']; rejected: Station['rejected']; finished: Station['finished']; good: number; total: number; events: StationEvent[];
  pistons: { silver: number; black: number }; time: number;
}

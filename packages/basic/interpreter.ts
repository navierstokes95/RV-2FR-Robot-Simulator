import { D2R, R2D, TOOLS, fkFlange, ikFlags, ikNear, inv, matToPose, mul, poseToMat, structureFlag, trans, turnFlag, type Joints, type Pose } from '../core/kinematics.ts';
import type { Motion } from '../core/motion.ts';
import type { JntValue, PosValue, ProgramFile } from '../core/program.ts';
import { BasicError, compile, type Compiled, type Expr, type Stmt, type Target, type VarType } from './parser.ts';

export type Value = number | string | PosValue | JntValue;

/** What the interpreter needs from the controller. */
export interface Host {
  motion: Motion;
  tool: number;
  servo: boolean;
  error: number;
  readIn(n: number): number;
  readOut(n: number): number;
  writeOut(n: number, v: number): void;
  hand(n: number, open: boolean): void;
  program(name: string): ProgramFile | null;
}

interface Speeds { ovrd: number; jovrd: number; spd: number; cnt: boolean }
interface Act { cond: Expr; how: 'gosub' | 'goto'; label: string; on: boolean }
interface Plt { pts: (PosValue | null)[]; na: number; nb: number; dir: number }
interface Scope { vars: Map<string, Value>; types: Map<string, VarType>; io: Map<string, { width: string; signal: number }>; plt: Map<number, Plt>; loops: Map<number, { until: number; step: number }> }
interface Return { pc: number; act: number | null; resume: boolean }
interface Frame { code: Compiled; pc: number; scope: Scope; args: Value[]; sub: Return[]; acts: Map<number, Act>; speeds: Speeds }

/** Controller default for straight-line speed (M_NSpd) [mm/s]. */
const DEFAULT_SPD = 1000;
const newSpeeds = (): Speeds => ({ ovrd: 100, jovrd: 100, spd: DEFAULT_SPD, cnt: false });
const isPos = (v: Value): v is PosValue => typeof v === 'object' && v.t === 'P';
const isJnt = (v: Value): v is JntValue => typeof v === 'object' && v.t === 'J';
const AXES = ['x', 'y', 'z', 'a', 'b', 'c'];
const FUNCS: Record<string, (...a: number[]) => number> = {
  rad: (x) => x * D2R, deg: (x) => x * R2D, abs: Math.abs, sin: Math.sin, cos: Math.cos, tan: Math.tan, atn: Math.atan, atn2: Math.atan2,
  sqr: Math.sqrt, int: Math.floor, fix: Math.trunc, sgn: Math.sign, min: Math.min, max: Math.max, exp: Math.exp, ln: Math.log,
};

export type SlotState = 'idle' | 'running' | 'paused';

/** One task slot. */
class Slot {
  readonly n: number;
  state: SlotState = 'idle';
  program = '';
  repeat = true;
  frames: Frame[] = [];
  /** Remaining delay [s], when the current line is Dly. */
  delay: number | null = null;
  /** The current line started a motion that has not finished. */
  inMotion = false;
  /** Interrupt waiting for the arm to stop. */
  pending: number | null = null;
  /** The current statement set the program counter itself. */
  jumped = false;
  scopes = new Map<string, Scope>();
  constructor(n: number) { this.n = n; }
  get frame(): Frame { return this.frames[this.frames.length - 1]!; }
}

export interface SlotInfo { slot: number; state: SlotState; program: string; line: number; text: string }

/** Runs MELFA-BASIC programs in parallel task slots. */
export class Interpreter {
  readonly slots: Slot[];
  private readonly host: Host;
  private globals = new Map<string, Value>();
  private globalTypes = new Map<string, VarType>();
  private constants = new Set<string>();
  private code = new Map<string, Compiled>();
  private timers = new Map<number, number>();
  /** Simulated time [s]. */
  time = 0;
  /** Program that defines the shared variables (user base program). */
  basePrograms = ['UBP'];

  constructor(host: Host, slotCount = 8) {
    this.host = host;
    this.slots = Array.from({ length: slotCount }, (_, i) => new Slot(i + 1));
  }

  /** Forgets compiled code and variables of one program, or of all. */
  invalidate(name?: string): void {
    if (name) {
      this.code.delete(name);
      for (const s of this.slots) s.scopes.delete(name);
      if (this.basePrograms.includes(name)) this.globals.clear();
    } else { this.code.clear(); this.globals.clear(); for (const s of this.slots) s.scopes.clear(); }
  }

  private load(name: string): Compiled {
    const key = name.toUpperCase();
    let c = this.code.get(key);
    if (!c) {
      const f = this.host.program(key);
      if (!f) throw new BasicError(`Program "${key}" is not in the controller`);
      this.code.set(key, (c = compile(key, f.lines)));
    }
    return c;
  }

  /** Compiles a program and everything it needs, without running it. */
  check(name: string): void { this.load(name); }

  private loadGlobals(): void {
    if (this.globals.size) return;
    this.globalTypes.clear(); this.constants.clear();
    for (const name of this.basePrograms) {
      const file = this.host.program(name);
      if (!file) continue;
      const c = this.load(name), scope = this.newScope(name);
      const f: Frame = { code: c, pc: 0, scope, args: [], sub: [], acts: new Map(), speeds: newSpeeds() };
      for (const l of c.lines)
        for (const st of l.stmts) {
          if (st.s === 'nop') continue;
          if (st.s !== 'def') throw new BasicError('Only variable definitions are allowed in the base program', name, l.no);
          this.define(st, f, this.globals, this.globalTypes);
          if (st.constant) st.names.forEach((n) => this.constants.add(n.name));
        }
      for (const p of file.positions) if (this.globalTypes.has(p.name.toLowerCase())) this.globals.set(p.name.toLowerCase(), structuredClone(p.value));
    }
  }

  private newScope(program: string): Scope {
    const s: Scope = { vars: new Map(), types: new Map(), io: new Map(), plt: new Map(), loops: new Map() };
    for (const p of this.host.program(program)?.positions ?? []) {
      const k = p.name.toLowerCase();
      s.vars.set(k, structuredClone(p.value));
      s.types.set(k, p.value.t === 'P' ? 'pos' : 'jnt');
    }
    return s;
  }

  private newFrame(slot: Slot, program: string, args: Value[]): Frame {
    const code = this.load(program);
    let scope = slot.scopes.get(code.name);
    if (!scope) slot.scopes.set(code.name, (scope = this.newScope(code.name)));
    return { code, pc: 0, scope, args, sub: [], acts: new Map(), speeds: newSpeeds() };
  }

  start(n: number, program: string, repeat: boolean): void {
    const s = this.slots[n - 1];
    if (!s) throw new BasicError(`Slot ${n} does not exist`);
    if (s.state === 'running') throw new BasicError(`Slot ${n} is already running`);
    this.loadGlobals();
    if (s.state === 'paused' && s.program === program.toUpperCase()) { s.state = 'running'; return; }
    this.reset(n);
    s.program = program.toUpperCase();
    s.repeat = repeat;
    s.frames = [this.newFrame(s, program, [])];
    s.state = 'running';
  }
  /** Pauses one slot, or all when `n` is 0. */
  pause(n = 0): void { for (const s of this.slots) if ((n === 0 || s.n === n) && s.state === 'running') s.state = 'paused'; }
  resume(n = 0): void { for (const s of this.slots) if ((n === 0 || s.n === n) && s.state === 'paused') s.state = 'running'; }
  reset(n: number): void {
    const s = this.slots[n - 1];
    if (!s) return;
    if (s.inMotion) this.host.motion.abort();
    s.state = 'idle'; s.frames = []; s.delay = null; s.inMotion = false; s.pending = null;
  }
  get running(): boolean { return this.slots.some((s) => s.state === 'running'); }

  info(n: number): SlotInfo {
    const s = this.slots[n - 1]!, f = s.frames[s.frames.length - 1];
    const l = f?.code.lines[Math.min(f.pc, f.code.lines.length - 1)];
    return { slot: n, state: s.state, program: f?.code.name ?? s.program, line: l?.no ?? 0, text: l?.text ?? '' };
  }

  /** Variables visible in a slot, with shared ones first. */
  variables(n: number): { name: string; value: Value; shared: boolean }[] {
    const out = [...this.globals].filter(([k]) => !this.constants.has(k)).map(([name, value]) => ({ name, value, shared: true }));
    const f = this.slots[n - 1]?.frames.at(-1);
    if (f) for (const [name, value] of f.scope.vars) if (!this.globalTypes.has(name)) out.push({ name, value, shared: false });
    return out;
  }
  readVariable(n: number, name: string): Value | undefined {
    const k = name.toLowerCase();
    return this.globals.get(k) ?? this.slots[n - 1]?.frames.at(-1)?.scope.vars.get(k);
  }

  /** Runs up to `budget` lines in each slot, one line per slot in turn. */
  tick(dt: number, budget: number): { error: BasicError; slot: number } | null {
    this.time += dt;
    for (const s of this.slots) if (s.state === 'running' && s.delay !== null && s.pending === null) s.delay -= dt;
    const waiting = new Set<Slot>();
    for (let i = 0; i < budget; i++)
      for (const s of this.slots) {
        if (s.state !== 'running' || waiting.has(s)) continue;
        try {
          if (!this.step(s)) waiting.add(s);
        } catch (e) {
          const f = s.frames.at(-1);
          const err = new BasicError((e as Error).message, e instanceof BasicError && e.program ? e.program : f?.code.name, e instanceof BasicError && e.line ? e.line : f?.code.lines[f.pc]?.no);
          return { error: err, slot: s.n };
        }
      }
    return null;
  }

  /** Executes one line. Returns false when the slot has to wait for time to pass. */
  private step(s: Slot): boolean {
    const m = this.host.motion;
    if (s.pending !== null) {
      if (!m.stopped) return false;
      this.enterInterrupt(s, s.pending);
      s.pending = null;
      return true;
    }
    const f = s.frame;
    if (!f.sub.some((r) => r.act !== null))
      for (const [n, a] of [...f.acts].sort((x, y) => x[0] - y[0]))
        if (a.on && this.truth(this.eval(a.cond, f))) {
          s.pending = n;
          if (s.inMotion || m.moving) m.setHold(true);
          return true;
        }
    if (s.inMotion) {
      if (!m.lineDone) return false;
      s.inMotion = false;
      f.pc++;
      return true;
    }
    if (s.delay !== null) {
      if (s.delay > 1e-9) return false;
      s.delay = null;
      f.pc++;
      return true;
    }
    const line = f.code.lines[f.pc];
    if (!line) { this.endProgram(s); return true; }
    s.jumped = false;
    let done = true;
    for (const st of line.stmts) {
      done = this.exec(st, f, s);
      if (!done || s.jumped || s.frames.at(-1) !== f) break;
    }
    const waiting = !done || s.inMotion || s.delay !== null;
    if (!waiting && !s.jumped && s.frames.at(-1) === f) f.pc++;
    return !waiting;
  }

  private enterInterrupt(s: Slot, n: number): void {
    const f = s.frame, a = f.acts.get(n)!, m = this.host.motion;
    if (a.how === 'goto') {
      m.abort(); m.setHold(false);
      s.inMotion = false; s.delay = null;
      f.pc = f.code.labels.get(a.label)!;
      return;
    }
    // The held motion stays loaded so that Return 0 can finish it.
    f.sub.push({ pc: f.pc, act: n, resume: s.inMotion });
    s.inMotion = false; s.delay = null;
    f.pc = f.code.labels.get(a.label)!;
  }

  private endProgram(s: Slot): void {
    const f = s.frame, m = this.host.motion;
    if (f.sub.some((r) => r.resume)) m.abort();
    if (f.sub.some((r) => r.act !== null)) m.setHold(false);
    s.frames.pop();
    s.inMotion = false; s.delay = null;
    if (s.frames.length) { s.frame.pc++; return; }
    if (s.repeat) s.frames = [this.newFrame(s, s.program, [])];
    else { s.state = 'idle'; }
  }

  private exec(st: Stmt, f: Frame, s: Slot): boolean {
    const h = this.host, m = h.motion, num = (e: Expr): number => this.num(this.eval(e, f));
    switch (st.s) {
      case 'nop': case 'endif': return true;
      case 'def': this.define(st, f, f.scope.vars, f.scope.types); return true;
      case 'defact': f.acts.set(st.n, { cond: st.cond, how: st.how, label: st.label, on: false }); return true;
      case 'act': {
        const v = num(st.v) > 0;
        if (st.n === 0) return true;
        const a = f.acts.get(st.n);
        if (!a) throw new BasicError(`Interrupt ${st.n} is not defined`);
        a.on = v;
        return true;
      }
      case 'defplt':
        f.scope.plt.set(st.n, { pts: st.pts.map((p) => (p ? this.pos(this.eval(p, f)) : null)), na: num(st.na), nb: num(st.nb), dir: num(st.dir) });
        return true;
      case 'defio': f.scope.io.set(st.name, { width: st.width, signal: num(st.signal) }); return true;
      case 'let': this.assign(st.to, this.eval(st.v, f), f); return true;
      case 'if': {
        const c = this.truth(this.eval(st.cond, f));
        if (st.then === null) { if (!c) this.branch(f, s); return true; }
        for (const x of c ? st.then : st.else ?? []) {
          const r = this.exec(x, f, s);
          if (!r || s.jumped || s.frames.at(-1) !== f) return r;
        }
        return true;
      }
      case 'elseif': case 'else': return this.to(s, f, f.code.jump.get(f.pc)![1]!); // end of the branch that ran
      case 'while': return this.truth(this.eval(st.cond, f)) || this.to(s, f, f.code.jump.get(f.pc)![0]! + 1);
      case 'wend': return this.to(s, f, f.code.jump.get(f.pc)![0]!);
      case 'for': {
        const until = num(st.until), step = st.step ? num(st.step) : 1, from = num(st.from);
        this.assign(st.to, from, f);
        f.scope.loops.set(f.pc, { until, step });
        return (step >= 0 ? from <= until : from >= until) || this.to(s, f, f.code.jump.get(f.pc)![0]! + 1);
      }
      case 'next': {
        const head = f.code.jump.get(f.pc)![0]!, loop = f.scope.loops.get(head)!;
        const to = (f.code.lines[head]!.stmts.find((x) => x.s === 'for') as Extract<Stmt, { s: 'for' }>).to;
        const v = this.num(this.eval(to, f)) + loop.step;
        this.assign(to, v, f);
        return (loop.step >= 0 ? v > loop.until : v < loop.until) || this.to(s, f, head + 1);
      }
      case 'goto': return this.to(s, f, f.code.labels.get(st.label)!);
      case 'gosub': f.sub.push({ pc: f.pc + 1, act: null, resume: false }); return this.to(s, f, f.code.labels.get(st.label)!);
      case 'return': {
        const r = f.sub.pop();
        if (!r) throw new BasicError('Return without GoSub');
        let pc = r.pc;
        if (r.act !== null) {
          const again = (st.v ? num(st.v) : 0) === 0;
          m.setHold(false);
          if (r.resume && again) s.inMotion = true;
          else if (r.resume) m.abort();
          if (!again) pc++;
        }
        return this.to(s, f, pc);
      }
      case 'callp': {
        const name = this.eval(st.prog, f);
        if (typeof name !== 'string') throw new BasicError('CallP needs a program name');
        if (s.frames.length >= 10) throw new BasicError('CallP is nested too deeply');
        s.frames.push(this.newFrame(s, name, st.args.map((a) => structuredClone(this.eval(a, f)))));
        return true;
      }
      case 'fprm':
        st.names.forEach((n, i) => {
          const v = f.args[i];
          if (v === undefined) throw new BasicError(`FPrm: argument ${i + 1} is missing`);
          f.scope.vars.set(n, v);
        });
        return true;
      case 'xrun': {
        const prog = st.prog ? this.eval(st.prog, f) : this.slots[num(st.slot) - 1]?.program;
        if (typeof prog !== 'string' || !prog) throw new BasicError('XRun needs a program name');
        this.start(num(st.slot), prog, st.mode ? num(st.mode) !== 1 : true);
        return true;
      }
      case 'xstp': this.pause(num(st.slot)); return true;
      case 'xrst': this.reset(num(st.slot)); return true;
      case 'wait': return this.truth(this.eval(st.cond, f));
      case 'dly': s.delay = num(st.v); return true;
      case 'cnt': f.speeds.cnt = num(st.v) !== 0; return true;
      case 'spd': f.speeds.spd = num(st.v); return true;
      case 'ovrd': f.speeds.ovrd = num(st.v); return true;
      case 'jovrd': f.speeds.jovrd = num(st.v); return true;
      case 'servo': h.servo = st.on; return true;
      case 'hopen': case 'hclose': h.hand(num(st.hand), st.s === 'hopen'); return true;
      case 'mov': case 'mvs': {
        if (s.n !== 1) throw new BasicError('Only slot 1 may move the robot');
        if (!h.servo) throw new BasicError('The servo is off');
        this.move(st.s, this.eval(st.to, f), st.offset ? num(st.offset) : 0, f.speeds);
        s.inMotion = true;
        return true;
      }
      case 'hlt': s.state = 'paused'; f.pc++; return false;
      case 'end': this.endProgram(s); return true;
    }
  }

  private to(s: Slot, f: Frame, pc: number): true { f.pc = pc; s.jumped = true; return true; }

  /** The If condition was false: go to the matching ElseIf / Else / EndIf. */
  private branch(f: Frame, s: Slot): void {
    let at = f.pc;
    for (;;) {
      const [next, end] = f.code.jump.get(at)! as [number, number];
      const st = f.code.lines[next]!.stmts[0]!;
      if (next === end || st.s === 'else') { this.to(s, f, next + 1); return; }
      if (st.s === 'elseif' && this.truth(this.eval(st.cond, f))) { this.to(s, f, next + 1); return; }
      at = next;
    }
  }

  private move(kind: 'mov' | 'mvs', to: Value, offset: number, sp: Speeds): void {
    const h = this.host, m = h.motion, tool = poseToMat(TOOLS[h.tool]!.pose), ref = m.startPoint;
    let target: number[] | null = null, tcp: number[];
    if (isJnt(to)) { target = to.v; tcp = mul(fkFlange(to.v), tool); }
    else tcp = poseToMat(this.pos(to).v as Pose);
    if (offset !== 0) { tcp = mul(tcp, trans(0, 0, offset)); target = null; }
    if (kind === 'mvs') { m.moveLinear(tcp, h.tool, sp.spd, sp.cnt, sp.ovrd / 100); return; }
    if (!target) {
      const flange = mul(tcp, inv(tool));
      target = isPos(to) ? ikFlags(flange, to.fl1, to.fl2, ref) : ikNear(flange, ref);
      if (!target) throw new BasicError('Position is out of reach');
    }
    m.moveJoint(target as Joints, (sp.jovrd / 100) * (sp.ovrd / 100), sp.cnt);
  }

  private define(st: Extract<Stmt, { s: 'def' }>, f: Frame, vars: Map<string, Value>, types: Map<string, VarType>): void {
    for (const { name, init } of st.names) {
      types.set(name, st.type);
      if (init) vars.set(name, structuredClone(this.eval(init, f)));
      else if (!vars.has(name))
        vars.set(name, st.type === 'str' ? '' : st.type === 'num' ? 0 : st.type === 'jnt' ? { t: 'J', v: [0, 0, 0, 0, 0, 0] } : { t: 'P', v: [0, 0, 0, 0, 0, 0], fl1: 0, fl2: 0 });
    }
  }

  private assign(to: Target, v: Value, f: Frame): void {
    const { name, args, member } = to, h = this.host;
    const io = f.scope.io.get(name);
    if (io) { this.writeIo(io.width, io.signal, this.num(v)); return; }
    if (name === 'm_out' || name === 'm_outb' || name === 'm_outw') {
      this.writeIo(name === 'm_out' ? 'bit' : name === 'm_outb' ? 'byte' : 'word', this.num(this.eval(args![0]!, f)), this.num(v));
      return;
    }
    if (name === 'm_tool') {
      const t = this.num(v);
      if (!TOOLS[t]) throw new BasicError(`Tool ${t} is not defined`);
      h.tool = t;
      return;
    }
    if (name === 'm_timer') { this.timers.set(this.num(this.eval(args![0]!, f)), this.time - this.num(v) / 1000); return; }
    if (args) throw new BasicError(`Cannot assign to "${name}(...)"`);
    if (this.constants.has(name)) throw new BasicError(`"${name}" is a constant`);
    const shared = this.globalTypes.has(name), vars = shared ? this.globals : f.scope.vars;
    if (member) {
      const cur = vars.get(name);
      if (cur === undefined || typeof cur !== 'object') throw new BasicError(`"${name}" is not a position`);
      cur.v[this.axis(cur, member)] = this.num(v);
      return;
    }
    const type = (shared ? this.globalTypes : f.scope.types).get(name);
    const got: VarType = typeof v === 'number' ? 'num' : typeof v === 'string' ? 'str' : v.t === 'P' ? 'pos' : 'jnt';
    if (type && type !== got) throw new BasicError(`Wrong type of value for "${name}"`);
    vars.set(name, structuredClone(v));
  }

  private writeIo(width: string, n: number, v: number): void {
    const bits = width === 'bit' ? 1 : width === 'byte' ? 8 : 16;
    for (let i = 0; i < bits; i++) this.host.writeOut(n + i, (Math.trunc(v) >> i) & 1);
  }

  private axis(v: PosValue | JntValue, m: string): number {
    const i = v.t === 'P' ? AXES.indexOf(m) : /^j[1-6]$/.test(m) ? Number(m[1]) - 1 : -1;
    if (i < 0) throw new BasicError(`Unknown element ".${m}"`);
    return i;
  }
  private num(v: Value): number { if (typeof v !== 'number') throw new BasicError('A number is expected'); return v; }
  private pos(v: Value): PosValue { if (!isPos(v)) throw new BasicError('A position is expected'); return v; }
  private truth(v: Value): boolean { return this.num(v) !== 0; }

  /** Current position with the active tool. */
  currentPos(): PosValue {
    const q = this.host.motion.q;
    return { t: 'P', v: matToPose(mul(fkFlange(q), poseToMat(TOOLS[this.host.tool]!.pose))), fl1: structureFlag(q), fl2: turnFlag(q) };
  }

  private eval(e: Expr, f: Frame): Value {
    switch (e.k) {
      case 'num': case 'str': return e.v;
      case 'pos': return { t: 'P', v: e.items.slice(0, 6).map((x, i) => this.num(this.eval(x, f)) * (i > 2 ? D2R : 1)), fl1: e.flags[0], fl2: e.flags[1] };
      case 'plt': return this.pallet(this.num(this.eval(e.n, f)), this.num(this.eval(e.i, f)), f);
      case 'un': {
        const a = this.eval(e.a, f);
        if (e.op === 'not') return ~Math.trunc(this.num(a));
        if (typeof a === 'object') return { ...a, v: a.v.map((x) => -x) };
        return -this.num(a);
      }
      case 'bin': return this.binary(e.op, this.eval(e.a, f), this.eval(e.b, f));
      case 'name': {
        const v = this.lookup(e, f);
        return e.member ? (typeof v === 'object' ? v.v[this.axis(v, e.member)]! : this.num(v)) : v;
      }
    }
  }

  private lookup(e: Target, f: Frame): Value {
    const { name, args } = e, h = this.host;
    const arg = (i: number, d?: number): number => {
      const a = args?.[i];
      if (!a) { if (d === undefined) throw new BasicError(`"${name}" needs a number in brackets`); return d; }
      return this.num(this.eval(a, f));
    };
    const g = this.globals.get(name);
    if (g !== undefined) return g;
    const local = f.scope.vars.get(name);
    if (local !== undefined && !args) return local;
    const io = f.scope.io.get(name);
    const read = (get: (n: number) => number, n: number, bits: number): number => { let v = 0; for (let i = 0; i < bits; i++) v |= get(n + i) << i; return v; };
    if (io) return read((n) => h.readOut(n), io.signal, io.width === 'bit' ? 1 : io.width === 'byte' ? 8 : 16);
    switch (name) {
      case 'm_in': return h.readIn(arg(0));
      case 'm_inb': return read((n) => h.readIn(n), arg(0), 8);
      case 'm_inw': return read((n) => h.readIn(n), arg(0), 16);
      case 'm_out': return h.readOut(arg(0));
      case 'm_outb': return read((n) => h.readOut(n), arg(0), 8);
      case 'm_outw': return read((n) => h.readOut(n), arg(0), 16);
      case 'm_run': return this.slots[arg(0, 1) - 1]?.state === 'running' ? 1 : 0;
      case 'm_wai': return this.slots[arg(0, 1) - 1]?.state === 'paused' ? 1 : 0;
      case 'm_err': return h.error ? 1 : 0;
      case 'm_svo': return h.servo ? 1 : 0;
      case 'm_tool': return h.tool;
      case 'm_timer': return (this.time - (this.timers.get(arg(0)) ?? 0)) * 1000;
      case 'm_ovrd': return f.speeds.ovrd;
      case 'm_jovrd': return f.speeds.jovrd;
      case 'm_spd': return f.speeds.spd;
      case 'm_novrd': case 'm_njovrd': return 100;
      case 'm_nspd': return DEFAULT_SPD;
      case 'm_pi': return Math.PI;
      case 'm_on': return 1;
      case 'm_off': return 0;
      case 'p_curr': case 'p_fbc': return this.currentPos();
      case 'j_curr': case 'j_fbc': return { t: 'J', v: [...h.motion.q] };
      case 'p_zero': return { t: 'P', v: [0, 0, 0, 0, 0, 0], fl1: 7, fl2: 0 };
      case 'j_zero': return { t: 'J', v: [0, 0, 0, 0, 0, 0] };
      case 'jtop': {
        const q = this.eval(args![0]!, f);
        if (!isJnt(q)) throw new BasicError('JtoP needs a joint value');
        return { t: 'P', v: matToPose(mul(fkFlange(q.v), poseToMat(TOOLS[h.tool]!.pose))), fl1: structureFlag(q.v), fl2: turnFlag(q.v) };
      }
      case 'ptoj': {
        const p = this.pos(this.eval(args![0]!, f));
        const q = ikFlags(mul(poseToMat(p.v as Pose), inv(poseToMat(TOOLS[h.tool]!.pose))), p.fl1, p.fl2, h.motion.q);
        if (!q) throw new BasicError('Position is out of reach');
        return { t: 'J', v: q };
      }
      case 'inv': { const p = this.pos(this.eval(args![0]!, f)); return { ...p, v: matToPose(inv(poseToMat(p.v as Pose))) }; }
      case 'dist': {
        const a = this.pos(this.eval(args![0]!, f)).v, b = this.pos(this.eval(args![1]!, f)).v;
        return Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
      }
      case 'str': return String(arg(0));
      case 'val': return Number(this.eval(args![0]!, f));
    }
    const fn = FUNCS[name];
    if (fn && args) return fn(...args.map((a) => this.num(this.eval(a, f))));
    throw new BasicError(args ? `"${name}(...)" is not supported by the simulator` : `Variable "${name}" is not defined`);
  }

  private pallet(n: number, i: number, f: Frame): PosValue {
    const p = f.scope.plt.get(n);
    if (!p) throw new BasicError(`Pallet ${n} is not defined`);
    if (i < 1 || i > p.na * p.nb) throw new BasicError(`Pallet ${n} has no place ${i}`);
    const row = Math.floor((i - 1) / p.na), k = (i - 1) % p.na;
    const col = p.dir === 1 && row % 2 ? p.na - 1 - k : k; // 1 = zigzag, 2 = same direction
    const [s, a, b, d] = p.pts;
    if (!s || !a || !b) throw new BasicError(`Pallet ${n} is not complete`);
    const u = p.na > 1 ? col / (p.na - 1) : 0, w = p.nb > 1 ? row / (p.nb - 1) : 0;
    const v = s.v.map((x, j) => {
      if (j > 2) return x; // orientation of the start point
      const c = d ? d.v[j]! : a.v[j]! + b.v[j]! - x;
      return (1 - u) * (1 - w) * x + u * (1 - w) * a.v[j]! + (1 - u) * w * b.v[j]! + u * w * c;
    });
    return { t: 'P', v, fl1: s.fl1, fl2: s.fl2 };
  }

  private binary(op: string, a: Value, b: Value): Value {
    if (typeof a === 'string' && typeof b === 'string') {
      if (op === '+') return a + b;
      if (op === '=') return a === b ? 1 : 0;
      if (op === '<>') return a !== b ? 1 : 0;
    }
    if (typeof a === 'object' && typeof b === 'object' && a.t === b.t) {
      if (op === '+' || op === '-') return { ...a, v: a.v.map((x, i) => (op === '+' ? x + b.v[i]! : x - b.v[i]!)) };
      if (isPos(a) && isPos(b) && (op === '*' || op === '/')) {
        const B = poseToMat(b.v as Pose);
        return { ...a, v: matToPose(mul(poseToMat(a.v as Pose), op === '*' ? B : inv(B))) };
      }
    }
    const x = this.num(a), y = this.num(b), B = (c: boolean): number => (c ? 1 : 0);
    switch (op) {
      case '+': return x + y;
      case '-': return x - y;
      case '*': return x * y;
      case '/': if (y === 0) throw new BasicError('Division by zero'); return x / y;
      case '\\': if (y === 0) throw new BasicError('Division by zero'); return Math.trunc(x / y);
      case 'mod': if (y === 0) throw new BasicError('Division by zero'); return x % y;
      case '^': return x ** y;
      case '=': return B(x === y);
      case '<>': case '><': return B(x !== y);
      case '<': return B(x < y);
      case '>': return B(x > y);
      case '<=': case '=<': return B(x <= y);
      case '>=': case '=>': return B(x >= y);
      case 'and': return Math.trunc(x) & Math.trunc(y);
      case 'or': return Math.trunc(x) | Math.trunc(y);
      case 'xor': return Math.trunc(x) ^ Math.trunc(y);
      case '<<': return x << y;
      case '>>': return x >> y;
    }
    throw new BasicError(`Operator "${op}" is not supported`);
  }
}

import { Interpreter, type Host } from '../basic/interpreter.ts';
import { BasicError } from '../basic/parser.ts';
import { D2R, fkFlange, type Joints } from '../core/kinematics.ts';
import { Motion, type JogCommand } from '../core/motion.ts';
import type { JntValue, ProgramFile } from '../core/program.ts';
import { OUT, Station } from '../station/station.ts';

export const TICK = 0.005;
const LINES_PER_TICK = 5;
/** Jogging stops when no jog command arrives for this long [s]. */
export const JOG_TIMEOUT = 0.14;

export interface Alarm { num: number; level: 'H' | 'L' | 'C'; text: string }
/** Alarm numbers of this simulator. They are not Mitsubishi numbers. */
export const ALARM = { estop: 9001, program: 9002, motion: 9003 } as const;

/** Simulated CR800 with the station connected to it. */
export class VirtualController implements Host {
  readonly programs = new Map<string, ProgramFile>();
  readonly motion: Motion;
  readonly station: Station;
  readonly interp: Interpreter;
  tool = 0;
  servo = false;
  estop = false;
  key: 'AUTO' | 'MANUAL' = 'AUTO';
  alarm: Alarm | null = null;
  history: (Alarm & { time: number })[] = [];
  selected = 'MAIN';
  override = 100;
  time = 0;
  private jogAge = Infinity;
  /** Called after a program was stored or deleted. */
  onStore: ((name: string, file: ProgramFile | null) => void) | null = null;

  /** `stationBase` is the UBP program that says where the real station's parts are. */
  constructor(files: ProgramFile[], random?: () => number, stationBase?: ProgramFile) {
    for (const f of files) this.programs.set(f.name.toUpperCase(), f);
    const base = this.programs.get('UBP');
    if (!base) throw new Error('The program folder needs UBP.prg');
    const home = base.positions.find((p) => p.name === 'j_Home')!.value as JntValue;
    this.motion = new Motion([...home.v] as Joints);
    this.station = new Station(structuredClone(stationBase ?? base), random);
    this.interp = new Interpreter(this);
    this.station.writeOut(OUT.handOpen, 1);
    this.station.tick(0, fkFlange(this.motion.q));
  }

  // --- Host for the interpreter ---
  get error(): number { return this.alarm?.num ?? 0; }
  readIn(n: number): number { return this.station.readIn(n); }
  readOut(n: number): number { return this.station.readOut(n); }
  writeOut(n: number, v: number): void { this.station.writeOut(n, v); }
  hand(n: number, open: boolean): void {
    if (n !== 1) throw new BasicError(`Hand ${n} is not fitted`);
    this.station.writeOut(open ? OUT.handClose : OUT.handOpen, 0);
    this.station.writeOut(open ? OUT.handOpen : OUT.handClose, 1);
  }
  program(name: string): ProgramFile | null { return this.programs.get(name.toUpperCase()) ?? null; }

  // --- Operation ---
  get running(): boolean { return this.interp.running; }
  get paused(): boolean { return !this.running && this.interp.slots.some((s) => s.state === 'paused'); }
  private raise(num: number, level: Alarm['level'], text: string): void {
    this.alarm = { num, level, text };
    this.history.push({ ...this.alarm, time: this.time });
    if (this.history.length > 100) this.history.shift();
    this.stop();
    if (level === 'H') this.servo = false;
  }
  setServo(on: boolean): void {
    if (on && this.estop) throw new Error('The emergency stop is pressed');
    if (on && this.alarm) throw new Error('Reset the alarm first');
    if (!on) this.stop();
    this.servo = on;
  }
  setEstop(on: boolean): void {
    if (on && !this.estop) { this.estop = true; this.motion.setJog(null); this.raise(ALARM.estop, 'H', 'Emergency stop is pressed'); }
    if (!on) this.estop = false;
  }
  setKey(k: 'AUTO' | 'MANUAL'): void { if (k !== this.key) { this.stop(); this.key = k; } }
  resetAlarm(): void { if (this.estop) throw new Error('Release the emergency stop first'); this.alarm = null; }
  run(slot = 1, name = '', cycle = false): void {
    if (this.alarm) throw new Error('Reset the alarm first');
    if (this.key !== 'AUTO') throw new Error('Turn the key switch to AUTO');
    if (!this.servo) throw new Error('Switch the servo on first');
    if (this.paused) { this.motion.paused = false; this.interp.resume(); return; }
    this.motion.setJog(null);
    this.motion.paused = false;
    if (slot === 1 && name) this.selected = name.toUpperCase();
    this.interp.start(slot, name || this.selected, !cycle);
  }
  stop(): void { this.interp.pause(); this.motion.paused = true; this.motion.setJog(null); }
  resetProgram(): void {
    if (this.running) throw new Error('Stop the program first');
    for (const s of this.interp.slots) this.interp.reset(s.n);
    this.motion.abort(); this.motion.setHold(false); this.motion.paused = false;
    this.interp.invalidate();
  }
  setOverride(p: number): void { this.override = Math.max(1, Math.min(100, Math.round(p))); this.motion.override = this.override / 100; }

  /** Starts or refreshes a jog. It stops by itself after JOG_TIMEOUT. */
  jog(cmd: Omit<JogCommand, 'speed'>): void {
    if (this.running) throw new Error('A program is running');
    if (this.motion.loaded) throw new Error('Reset the stopped program before jogging');
    if (this.alarm) throw new Error('Reset the alarm first');
    if (!this.servo) throw new Error('Switch the servo on first');
    this.motion.paused = false;
    this.motion.setJog({ ...cmd, speed: this.override / 100 });
    this.jogAge = 0;
  }
  store(f: ProgramFile): void {
    const name = f.name.toUpperCase();
    if (this.interp.slots.some((s) => s.state !== 'idle')) throw new Error('Stop and reset the program first');
    this.programs.set(name, { ...f, name });
    this.interp.invalidate(name);
    this.onStore?.(name, this.programs.get(name)!);
  }
  remove(name: string): void {
    if (this.interp.slots.some((s) => s.state !== 'idle')) throw new Error('Stop and reset the program first');
    if (!this.programs.delete(name.toUpperCase())) throw new Error('Program not found');
    this.interp.invalidate(name.toUpperCase());
    this.onStore?.(name.toUpperCase(), null);
  }

  tick(dt = TICK): void {
    this.time += dt;
    this.jogAge += dt;
    if (this.jogAge > JOG_TIMEOUT) this.motion.setJog(null);
    if (this.interp.running) {
      const r = this.interp.tick(dt, LINES_PER_TICK);
      if (r) this.raise(ALARM.program, 'L', `${r.error.program} line ${r.error.line}: ${r.error.message}`);
    }
    this.motion.tick(dt, this.tool);
    this.station.tick(dt, fkFlange(this.motion.q));
  }
  jointsDeg(): number[] { return this.motion.q.map((v) => v / D2R); }
}

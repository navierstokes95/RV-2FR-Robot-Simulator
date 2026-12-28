import { Emitter } from '../core/emitter.ts';
import { D2R, type Joints } from '../core/kinematics.ts';
import { canonical, parseValue, validName, type ProgramFile } from '../core/program.ts';
import { ControllerError, LinkError, PRIO, RClient } from './client.ts';
import { DEFAULT_LIMITS, jogBlocked, type JogLimits, type JogMode } from './limits.ts';

export type Target = 'virtual' | 'real';
/** Test stages passed on the real robot. */
export interface Stages { A: boolean; B: boolean; C: boolean }
export class Locked extends Error {}

export interface SlotStatus { slot: number; program: string; line: number; text: string; running: boolean; paused: boolean }
export interface Status {
  time: number; joints: number[]; pose: number[]; flags: [number, number]; override: number; tool: number;
  servo: boolean; estop: boolean; teach: boolean; slots: SlotStatus[]; alarm: { num: number; level: string; text: string } | null;
  /** 16 bits each, from signal 0 and from 900. */
  inputs: number[]; outputs: number[]; watch: { name: string; value: string }[];
}
export interface TransferResult { name: string; ok: boolean; backup: string | null; differences: { line: string; controller: string }[] }
/** Stores a copy of a controller program and returns where it is. */
export type BackupStore = (f: ProgramFile, target: Target) => Promise<string>;

export const JOG_PERIOD = 50;
/** Without a sign of life from the screen for this long the jog stops [ms]. */
export const HOLD_TIMEOUT = 250;
/** Joint values older than this may not be used to check a jog [ms]. */
const STALE = 400;
export const REAL_SPEED_CAP = 10;
const SLOTS = 3;

const fields = (s: string): Map<string, string> => { const p = s.split(';'), m = new Map<string, string>(); for (let i = 0; i + 1 < p.length; i += 2) if (/^[A-Z]\d?$/.test(p[i]!)) m.set(p[i]!, p[i + 1]!); return m; };
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const need = (v: number, what: string): number => { if (!Number.isFinite(v)) throw new LinkError(`The controller sent an unreadable ${what}`); return v; };

/**
 * Everything the app may ask of a controller, with the safety limits built in.
 * The same code serves the virtual controller and the real one.
 * Events: 'status' (Status), 'jog' (reason why it stopped), 'close' (Error | null), 'traffic'.
 */
export class RobotLink extends Emitter {
  readonly client: RClient;
  readonly target: Target;
  readonly stages: Stages;
  limits: JogLimits = { ...DEFAULT_LIMITS };
  /** Highest override this app may set [%]. */
  speedCap: number;
  info: Record<string, string> = {};
  status: Status | null = null;
  watch: { name: string; cls: 'M' | 'C' | 'P' | 'J' }[] = [];
  busy: string | null = null;
  private statusAt = 0;
  private polling = false;
  private round = 0;
  private hold: { mode: JogMode; dir: number[]; seen: number; stop: string | null; ended: Promise<void> } | null = null;
  private readonly backup: BackupStore;

  constructor(target: Target, stages: Stages, backup: BackupStore, client: RClient) {
    super();
    this.target = target; this.stages = stages; this.backup = backup; this.client = client;
    this.speedCap = target === 'real' ? REAL_SPEED_CAP : 100;
    client.on('close', (e) => { this.polling = false; this.emit('close', e); });
    client.on('traffic', (t) => this.emit('traffic', t));
  }

  async connect(host: string, port: number): Promise<void> {
    await this.client.open(host, port);
    try {
      const f = (await this.client.request('OPEN=RV2FRSIM')).split(';');
      this.info = { model: f[6] ?? '', controller: f[7] ?? '', series: f[8] ?? '', date: f[9] ?? '', version: f[10] ?? '', language: f[11] ?? '', serial: f[14] ?? '', programType: f[4] ?? '' };
    } catch (e) { this.client.close(); throw e; }
  }
  async disconnect(): Promise<void> {
    await this.jogEnd('Disconnected');
    this.polling = false;
    if (this.client.connected) await this.client.request('CLOSE').catch(() => {});
    this.client.close();
  }

  /** Throws unless the needed stage was passed on the real robot. */
  private unlocked(stage: keyof Stages, what: string): void {
    if (this.target === 'real' && !this.stages[stage]) throw new Locked(`${what} is locked on the real robot until stage ${stage} is passed (see Connection)`);
  }
  private confirmed(yes: boolean, what: string): void {
    if (this.target === 'real' && yes !== true) throw new Locked(`${what} needs your confirmation on the real robot`);
  }
  /** Holds the operation right while `fn` runs. */
  private async withRight<T>(fn: () => Promise<T>, prio: number = PRIO.user): Promise<T> {
    if (this.hold) throw new Locked('Release the jog button first');
    await this.client.request('CNTLON', 1, prio);
    try { return await fn(); } finally { if (this.client.connected) await this.client.request('CNTLOFF', 1, prio).catch(() => {}); }
  }

  // --- Monitoring (read only) ---
  startPolling(period = 100): void {
    if (this.polling) return;
    this.polling = true;
    void (async () => {
      while (this.polling && this.client.connected) {
        const t = performance.now();
        try { await this.poll(); this.emit('status', this.status); } catch (e) {
          if (!this.client.connected) break;
          this.emit('problem', e);
          await wait(500);
        }
        await wait(Math.max(5, period - (performance.now() - t)));
      }
    })();
  }

  async poll(): Promise<Status> {
    const ask = (c: string, s = 1): Promise<string> => this.client.request(c, s, PRIO.poll);
    const j = fields(await ask('JPOSF')), at = performance.now(), pText = await ask('PPOSF'), p = fields(pText);
    const joints = [1, 2, 3, 4, 5, 6].map((i) => need(parseFloat(j.get(`J${i}`) ?? ''), 'joint position'));
    const pose = ['X', 'Y', 'Z', 'A', 'B', 'C'].map((k) => need(parseFloat(p.get(k) ?? ''), 'position'));
    const old = this.status, first = !old;
    const flagText = /;;(\d+),(-?\d+);/.exec(pText);
    const io = [await ask('IOSIGNAL0;0'), await ask('IOSIGNAL900;900')];
    const slots: SlotStatus[] = [];
    let servo = false, estop = false, teach = false, override = old?.override ?? 0;
    for (let s = 1; s <= SLOTS; s++) {
      const m = /^([^;]*);(\d+);(\d+);(\d+);([0-9a-f]{2})([0-9a-f]{2})(\d*)/i.exec(await ask('STATE', s));
      if (!m) throw new LinkError('The controller sent an unreadable status');
      const run = parseInt(m[5]!, 16), stop = parseInt(m[6]!, 16);
      if (s === 1) { servo = (run & 0x20) !== 0; teach = (run & 0x08) !== 0; estop = (stop & 0x01) !== 0; override = Number(m[3]); }
      const running = (run & 0x40) !== 0, paused = !running && (stop & 0x04) !== 0;
      slots.push({ slot: s, program: m[1]!, line: Number(m[2]), running, paused, text: running || paused ? await ask('LINERD', s).catch(() => '') : '' });
    }
    let alarm = old?.alarm ?? null, tool = old?.tool ?? 0, watch: Status['watch'] = old?.watch ?? [];
    if (first || this.round % 3 === 0) {
      tool = Number(await ask('TOOLRD'));
      const e = /^(\d+);(\w+)/.exec(await ask('ERROR'));
      if (!e || Number(e[1]) === 0) alarm = null;
      else if (alarm?.num !== Number(e[1])) alarm = { num: Number(e[1]), level: e[2]!, text: await ask(`ERRORMES${e[1]}`).catch(() => '') };
      watch = [];
      for (const w of this.watch) watch.push({ name: w.name, value: await ask(`VAL${w.name};${w.cls}`).then((r) => r.slice(r.indexOf('=') + 1), () => '–') });
    }
    this.round++;
    const bits = (h: string, from: number): number => { const v = parseInt(h.slice(from, from + 4), 16); return need(v, 'signal state'); };
    this.statusAt = at;
    this.status = { time: Date.now(), joints, pose, flags: flagText ? [Number(flagText[1]), Number(flagText[2])] : [0, 0], override, tool, servo, estop, teach, slots, alarm, inputs: [bits(io[0]!, 0), bits(io[1]!, 0)], outputs: [bits(io[0]!, 4), bits(io[1]!, 4)], watch };
    return this.status;
  }

  // --- Operation ---
  /** Counts STOP, so that a command from before it is not sent after it. */
  private stops = 0;
  /** After STOP a jog starts again only when the button was released in between. */
  private letGo = false;
  private lastJog = -Infinity;
  /** Sends a command that can move something, unless STOP came since `from`. */
  private go(cmd: string, from: number): Promise<string> { return this.client.request(cmd, 1, PRIO.user, () => this.stops === from); }
  /** Always allowed, in every stage, and sent before anything else. */
  async stop(): Promise<void> {
    this.stops++; this.letGo = true;
    if (this.hold) this.hold.stop ??= 'Stop';
    await this.client.request('STOP', 1, PRIO.stop);
  }
  async servo(on: boolean, confirm = false): Promise<void> {
    if (on) { this.unlocked('B', 'Servo on'); this.confirmed(confirm, 'Servo on'); }
    const from = this.stops;
    await this.withRight(() => (on ? this.go('SRVON', from) : this.client.request('SRVOFF')));
  }
  async resetAlarm(): Promise<void> { this.unlocked('B', 'Alarm reset'); await this.withRight(() => this.client.request('RSTALRM')); }
  async resetProgram(): Promise<void> { this.unlocked('C', 'Program reset'); await this.withRight(() => this.client.request('SLOTINIT')); }
  async run(name: string, cycle: boolean, confirm = false): Promise<void> {
    this.unlocked('C', 'Program start'); this.confirmed(confirm, 'Program start');
    if (name && !validName(name)) throw new LinkError('Bad program name');
    const from = this.stops;
    await this.withRight(async () => { await this.capSpeed(); await this.go(`RUN${name.toUpperCase()};${cycle ? 1 : 0}`, from); });
  }
  async setOverride(p: number): Promise<void> {
    this.unlocked('B', 'Changing the speed');
    const v = Math.round(p);
    if (!(v >= 1 && v <= 100)) throw new LinkError('Speed must be 1 to 100 %');
    if (v > this.speedCap) throw new Locked(`Speed is limited to ${this.speedCap} %`);
    await this.withRight(() => this.client.request(`OVRD=${v}`));
  }
  raiseCap(p: number, confirm = false): void {
    if (!(p >= 1 && p <= 100)) throw new LinkError('Speed must be 1 to 100 %');
    if (p > this.speedCap) { this.unlocked('C', 'A higher speed limit'); this.confirmed(confirm, 'A higher speed limit'); }
    this.speedCap = Math.round(p);
  }
  /** Lowers the controller's override to the limit when it is above it. */
  private async capSpeed(): Promise<void> {
    if (Number(await this.client.request('OVRD')) <= this.speedCap) return;
    await this.client.request(`OVRD=${this.speedCap}`);
    if (Number(await this.client.request('OVRD')) > this.speedCap) throw new Locked(`The controller did not accept the ${this.speedCap} % speed limit`);
  }
  async output(n: number, on: boolean, confirm = false): Promise<void> {
    this.unlocked('C', 'Setting outputs'); this.confirmed(confirm, 'Setting an output');
    if (!Number.isInteger(n) || n < 0 || n > 915) throw new LinkError('Bad output number');
    const from = this.stops;
    // The command writes 16 outputs, so the other 15 are read first and kept.
    await this.withRight(async () => {
      const v = parseInt(await this.client.request(`OUT${n}`), 16);
      await this.go(`OUT=${n};${((need(v, 'output state') & ~1) | (on ? 1 : 0)).toString(16).padStart(4, '0')}`, from);
    });
  }
  async hand(open: boolean, confirm = false): Promise<void> { this.unlocked('B', 'The gripper'); this.confirmed(confirm, 'Moving the gripper'); const from = this.stops; await this.withRight(() => this.go(`HND${open ? 'ON' : 'OFF'}1`, from)); }
  async setTool(n: number): Promise<void> { this.unlocked('B', 'Tool selection'); await this.withRight(() => this.client.request(`TOOLSET${n}`)); }

  // --- Jog: moves only while jogStart keeps being called ---
  get jogging(): boolean { return this.hold !== null; }

  /** Starts a jog, or tells a running one that the button is still held. */
  async jogStart(mode: JogMode, dir: number[]): Promise<void> {
    this.unlocked('B', 'Jogging');
    if (!['joint', 'xyz', 'tool'].includes(mode) || dir.length !== 6 || dir.some((d) => d !== 0 && d !== 1 && d !== -1) || dir.every((d) => d === 0)) throw new LinkError('Bad jog command');
    const h = this.hold, now = performance.now(), held = now - this.lastJog < HOLD_TIMEOUT;
    this.lastJog = now;
    if (h) {
      if (h.stop) return;
      if (h.mode === mode && h.dir.every((d, i) => d === dir[i])) h.seen = performance.now(); else h.stop = 'Direction changed';
      return;
    }
    if (this.letGo && held) throw new Locked('Release the button first');
    this.letGo = false;
    this.jogReady();
    const n = { mode, dir: [...dir], seen: performance.now(), stop: null as string | null, ended: Promise.resolve() };
    this.hold = n;
    n.ended = this.jogLoop(n);
    await Promise.resolve();
  }
  private jogReady(): void {
    const s = this.status;
    if (!s) throw new LinkError('No status from the controller yet');
    if (this.busy) throw new Locked(`Wait: ${this.busy}`);
    if (s.slots.some((x) => x.running)) throw new Locked('A program is running');
    if (s.estop) throw new Locked('The emergency stop is pressed');
    if (!s.servo) throw new Locked('The servo is off');
    if (s.alarm) throw new Locked('Reset the alarm first');
  }
  /** Reason to stop now, or null. */
  private jogCheck(h: NonNullable<RobotLink['hold']>): string | null {
    const now = performance.now(), s = this.status;
    if (h.stop) return h.stop;
    if (now - h.seen > HOLD_TIMEOUT) return 'No signal from the screen';
    if (!s || now - this.statusAt > STALE) return 'The robot position is not up to date';
    if (!s.servo || s.estop || s.alarm || s.slots.some((x) => x.running)) return 'The controller is not ready for jogging';
    return jogBlocked(s.joints.map((v) => v * D2R) as Joints, s.tool, h.mode, h.dir, this.limits, s.override);
  }
  private async jogLoop(h: NonNullable<RobotLink['hold']>): Promise<void> {
    const c = this.client, mask = (d: number): string => h.dir.reduce((m, v, i) => m | (v === d ? 1 << i : 0), 0).toString(16).padStart(2, '0');
    const cmd = `JOG${{ joint: '00', xyz: '01', tool: '02' }[h.mode]};00;${mask(-1)};${mask(1)};00`;
    let reason: string | null = null;
    try {
      await c.request('CNTLON', 1, PRIO.jog);
      await this.capSpeed();
      if (this.status) this.status.override = need(Number(await c.request('OVRD', 1, PRIO.jog)), 'speed');
      const refresh = async (): Promise<void> => { // fresh joints between the slower status rounds
        const j = fields(await c.request('JPOSF', 1, PRIO.jog)), v = [1, 2, 3, 4, 5, 6].map((i) => parseFloat(j.get(`J${i}`) ?? ''));
        if (this.status && v.every(Number.isFinite)) { this.status.joints = v; this.statusAt = performance.now(); }
      };
      await refresh();
      let next = performance.now();
      while (!(reason = this.jogCheck(h))) {
        await c.request(cmd, 1, PRIO.jog);
        await refresh();
        next += JOG_PERIOD;
        const d = next - performance.now();
        if (d > 0) await wait(d); else next = performance.now();
      }
    } catch (e) { reason = (e as Error).message; }
    // An empty command ends the motion at once instead of after the controller's 140 ms.
    if (c.connected) { await c.request('JOG00;00;00;00;00', 1, PRIO.jog).catch(() => {}); await c.request('CNTLOFF', 1, PRIO.jog).catch(() => {}); }
    if (this.hold === h) this.hold = null;
    this.emit('jog', reason);
  }
  async jogEnd(why = 'Released'): Promise<void> { const h = this.hold; if (h) { h.stop ??= why; await h.ended; } }

  /** One small step. The controller decides its size. */
  async jogStep(mode: JogMode, dir: number[], size: 'high' | 'low'): Promise<void> {
    this.unlocked('B', 'Jogging');
    if (this.hold) throw new Locked('Release the jog button first');
    this.jogReady();
    if (performance.now() - this.statusAt > STALE) throw new LinkError('The robot position is not up to date');
    const why = jogBlocked(this.status!.joints.map((v) => v * D2R) as Joints, this.status!.tool, mode, dir, this.limits, 1);
    if (why) throw new Locked(why);
    const mask = (d: number): string => dir.reduce((m, v, i) => m | (v === d ? 1 << i : 0), 0).toString(16).padStart(2, '0');
    const from = this.stops;
    await this.withRight(async () => { await this.capSpeed(); await this.go(`JOG${{ joint: '00', xyz: '01', tool: '02' }[mode]};00;${mask(-1)};${mask(1)};${size === 'high' ? '01' : '02'}`, from); });
  }

  // --- Programs ---
  /** Which of these programs exist. The protocol's own directory format is not published. */
  async list(names: string[]): Promise<string[]> {
    const out: string[] = [];
    for (const n of [...new Set(names.map((x) => x.toUpperCase()))].filter(validName).sort()) {
      const r = await this.client.request(`FCHECK${n}`);
      if (r === 'N') out.push(n); else if (r !== 'F') throw new LinkError(`Unexpected file check reply "${r}"`);
    }
    return out;
  }

  private async job<T>(what: string, fn: () => Promise<T>): Promise<T> {
    if (this.busy) throw new LinkError(`Wait: ${this.busy}`);
    if (this.hold) throw new Locked('Release the jog button first');
    this.busy = what;
    try { return await fn(); } finally { this.busy = null; }
  }
  private progress(text: string, done: number, all: number): void { this.emit('progress', { text, done, all }); }

  /** Reads a program from the controller without changing it. */
  read(name: string): Promise<ProgramFile> { return this.job(`reading ${name}`, () => this.readNow(name)); }
  private async readNow(name: string): Promise<ProgramFile> {
    const c = this.client;
    if (!validName(name)) throw new LinkError('Bad program name');
    if ((await c.request(`FCHECK${name}`)) !== 'N') throw new LinkError(`${name} is not in the controller`);
    await c.request(`LOAD=${name}`);
    try {
      const f: ProgramFile = { name: name.toUpperCase(), lines: [], positions: [] };
      const n = need(Number(await c.request('LISTCNT0;2147483647')), 'line count');
      for (let i = 0; i < n; i++) { f.lines.push(await c.request(i ? 'LISTI+1' : 'LISTITOP')); if (i % 10 === 0) this.progress(`Reading ${name}`, i, n); }
      const seen = new Set<string>();
      for (let i = 0; i < 5000; i++) {
        let r: string;
        try { r = await c.request(i ? 'LISTP+1' : 'LISTPTOP'); } catch (e) { if (e instanceof ControllerError) break; throw e; } // end of the list
        const m = /^\s*(\w+)\s*=\s*(\(.*)$/.exec(r);
        if (!m || seen.has(m[1]!.toUpperCase())) break;
        const value = parseValue(m[2]!);
        if (!value) throw new LinkError(`Position ${m[1]} cannot be read: ${m[2]}`);
        seen.add(m[1]!.toUpperCase());
        f.positions.push({ name: m[1]!, raw: m[2]!.trim(), value });
      }
      this.progress(`Reading ${name}`, n, n);
      return f;
    } finally { if (c.connected) await c.request('NEW').catch(() => {}); }
  }

  /** Sends a program: checks, saves the controller's version, writes, reads back and compares. */
  write(f: ProgramFile): Promise<TransferResult> {
    this.unlocked('A', 'Program transfer to the controller');
    return this.job(`sending ${f.name}`, async () => {
      const c = this.client, name = f.name.toUpperCase();
      if (!validName(name)) throw new LinkError('Program names have 1 to 12 letters, digits or _');
      if (f.lines.length === 0) throw new LinkError('The program is empty');
      const lines = f.lines.map((l) => /^\s*(\d+) ?(.*?)\s*$/.exec(l)).map((m, i) => { if (!m) throw new LinkError(`Line ${i + 1} has no line number`); return { no: Number(m[1]), text: m[2]! }; });
      lines.forEach((l, i) => {
        if (i && l.no <= lines[i - 1]!.no) throw new LinkError(`Line numbers must increase (${l.no} after ${lines[i - 1]!.no})`);
        // eslint-disable-next-line no-control-regex
        if (/[^\x20-\x7e]/.test(l.text)) throw new LinkError(`Line ${l.no} contains a character the controller cannot store`);
        if (`1;1;EDATA${l.no} ${l.text}`.length > 255) throw new LinkError(`Line ${l.no} is too long for the controller`);
      });
      await this.notRunning();
      const backup = (await c.request(`FCHECK${name}`)) === 'N' ? await this.backup(await this.readNow(name), this.target) : null;
      await c.request(`LOAD=${name}`);
      try {
        await c.request('ECLR');
        for (const [i, l] of lines.entries()) { await c.request(`EDATA${l.no} ${l.text}`); if (i % 10 === 0) this.progress(`Sending ${name}`, i, lines.length); }
        for (const p of f.positions) await c.request(`VAL=${p.name}=${p.raw}`);
        await this.notRunning();
        await c.request('SAVE');
      } catch (e) { if (c.connected) await c.request('NEW').catch(() => {}); throw e; } // nothing was saved
      let copy: ProgramFile;
      try { copy = await this.readNow(name); } catch (e) { throw new LinkError(`${name} was saved, but reading it back failed: ${(e as Error).message}. Compare it before you run it.`); }
      const differences = compare(f, copy);
      return { name, ok: differences.length === 0, backup, differences };
    });
  }
  private async notRunning(): Promise<void> {
    const all = Math.max(SLOTS, 8);
    for (let s = 1; s <= all; s++) {
      const m = /^[^;]*;\d+;\d+;\d+;([0-9a-f]{2})/i.exec(await this.client.request('STATE', s));
      if (!m) throw new LinkError('The controller sent an unreadable status');
      if (parseInt(m[1]!, 16) & 0x40) throw new Locked('Stop the running program before you send a program');
    }
  }
}

/** Lines that differ between the PC program (`line`) and the controller's (`controller`). */
export function compare(pc: ProgramFile, ctl: ProgramFile): { line: string; controller: string }[] {
  const key = (l: string): string => /^\d+ ?|^[^=]+/.exec(l)![0].trim();
  const lines = (f: ProgramFile): Map<string, string> => new Map(canonical(f).split('\n').filter(Boolean).map((l) => [key(l), l])), a = lines(pc), b = lines(ctl);
  return [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)).map((k) => ({ line: a.get(k) ?? '', controller: b.get(k) ?? '' }));
}

import { cpSync, createWriteStream, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join, relative } from 'node:path';
import type { ProgramFile } from '../../packages/core/program.ts';
import { Host, type Args, type Screen } from '../../packages/host/host.ts';
import { RClient } from '../../packages/link/client.ts';
import { compare, type Stages } from '../../packages/link/link.ts';
import { tcp } from '../../packages/link/tcp.ts';
import { Folder, stamp, writeSafe } from './store.ts';

/** Settings of one robot, in robots.json. `serial` belongs to the controller that was found at this address first. */
export interface RobotSettings { id: number; name: string; colour: string; host: string; port: number; serial: string | null }
interface StageRecord { passed: boolean; date: string; note: string }
type StageLog = Record<keyof Stages, StageRecord | null>;

export const DEFAULTS: RobotSettings[] = ['#1b64be', '#0a7d33', '#8a3ffc', '#b35900'].map((colour, i) => ({ id: i + 1, name: `Robot ${i + 1}`, colour, host: `192.168.0.${21 + i}`, port: 10001, serial: null }));
/** Some controllers may send nothing useful, such as 0. Then a person has to say which robot it is. */
export const usable = (serial: string): boolean => serial.trim().length >= 4 && !/^[0\s-]+$/.test(serial);

export interface AddressChange { id?: unknown; host?: unknown; port?: unknown; newController?: unknown }
/** Where the administrator reads and sets the address of each robot. */
export interface AddressBook {
  list(): { robots: (RobotSettings & { connected: boolean })[]; /** Addresses for the next real start, not for the robots that are open now. */ later: boolean };
  change(list: unknown): void;
}

const readRobots = (file: string): RobotSettings[] => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as RobotSettings[] : DEFAULTS.map((r) => ({ ...r })));
const saveRobots = (file: string, list: RobotSettings[]): void => writeSafe(file, JSON.stringify(list, null, 2), 'utf8');
function unique(list: RobotSettings[]): void { if (new Set(list.map((r) => `${r.host}:${r.port}`)).size < list.length) throw new Error('Two robots cannot have the same address'); }
/** The settings after the change, or an error if any part of it is wrong. */
function changed(now: RobotSettings[], list: unknown, thisPc: boolean): (RobotSettings & { replaced: boolean })[] {
  if (!Array.isArray(list)) throw new Error('Bad list of addresses');
  const next = now.map((r) => ({ ...r, replaced: false }));
  for (const c of list as AddressChange[]) {
    const r = next.find((x) => x.id === c?.id);
    if (!r) throw new Error('Unknown robot');
    const host = String(c.host ?? '').trim(), port = Number(c.port);
    try { checkAddress(host, port, thisPc); } catch (e) { throw new Error(`${r.name}: ${(e as Error).message}`); }
    r.host = host.split('.').map(Number).join('.'); r.port = port; r.replaced = c.newController === true;
  }
  unique(next);
  return next;
}
/** The addresses of the real robots while only simulated ones are open. */
export function laterAddresses(file: string): AddressBook {
  return {
    list: () => ({ robots: readRobots(file).map((r) => ({ ...r, connected: false })), later: true }),
    change: (list) => {
      const next = changed(readRobots(file), list, false);
      if (next.some((r) => r.replaced)) throw new Error('A replaced controller can be entered only while the real robots are in use, because its stages are locked then');
      saveRobots(file, next.map(({ replaced: _, ...r }) => r));
    },
  };
}

export function checkAddress(host: string, port: number, thisPc: boolean): void {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.split('.').some((x) => Number(x) > 255)) throw new Error('Enter the IP address of the controller, for example 192.168.0.21');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Enter a port number from 1 to 65535');
  if (thisPc) return;
  const ip = host.split('.').map(Number), own = Object.values(networkInterfaces()).flat().some((a) => a?.address === ip.join('.'));
  if (ip[0] === 127 || ip[0] === 0 || own) throw new Error('This address is this PC, not a robot.');
  if (ip[0]! >= 224 || ip[3] === 0 || ip[3] === 255) throw new Error('This cannot be the address of one controller.');
}

/** One robot with its own connection, programs, backups, limits and commissioning stages. */
export class Robot {
  readonly set: RobotSettings;
  readonly host: Host;
  readonly stages: Stages;
  readonly stageLog: StageLog;
  /** The connected controller is known to be this robot. */
  known = false;
  connecting = false;
  private readonly pc: Folder;
  private readonly stageFile: string;
  /** What was last shown before sending a program. */
  private shown: { by: Screen; name: string; text: string } | null = null;

  constructor(set: RobotSettings, dir: string, root: string, originals: string, first: string | null, extra: object) {
    this.set = set;
    // Robot 1 starts with a copy of the programs that were edited before there were four robots.
    if (first && !existsSync(dir)) for (const d of ['programs', 'backups', 'logs']) if (existsSync(join(first, d))) cpSync(join(first, d), join(dir, d), { recursive: true });
    this.pc = new Folder(join(dir, 'programs'), originals);
    const backups = { pc: new Folder(join(dir, 'backups', 'pc')), real: new Folder(join(dir, 'backups', 'real-controller')) };
    mkdirSync(join(dir, 'logs'), { recursive: true });
    this.stageFile = join(dir, 'stages.json');
    this.stageLog = existsSync(this.stageFile) ? JSON.parse(readFileSync(this.stageFile, 'utf8')) as StageLog : { A: null, B: null, C: null };
    this.stages = { A: !!this.stageLog.A?.passed, B: !!this.stageLog.B?.passed, C: !!this.stageLog.C?.passed };
    const pc = this.pc;
    this.host = new Host({
      stages: this.stages, known: [],
      pc: { names: () => pc.names(), has: (n) => pc.has(n), text: (n) => pc.text(n), read: (n) => pc.read(n), store: (f) => pc.store(f), backup: (f) => relative(root, backups.pc.backup(f)) },
      backup: (f: ProgramFile) => relative(root, backups.real.backup(f)),
      openLog: () => { const path = join(dir, 'logs', `${stamp()}.csv`), file = createWriteStream(path); file.on('error', (e) => console.error(`The log of ${set.name} could not be written: ${e.message}`)); return { path: relative(root, path), write: (l) => { file.write(l); }, close: () => { file.end(); } }; },
      extra: () => ({ robot: this.set.id, address: { host: this.set.host, port: this.set.port }, stageLog: this.stageLog, known: this.known, ...extra }),
    });
    Object.assign(this.host.ops, {
      stage: (a: Args) => this.stage(a),
      sendCheck: (a: Args, s: Screen) => this.sendCheck(String(a.name), s),
      download: (a: Args, s: Screen) => {
        const c = this.shown, name = String(a.name);
        this.shown = null;
        if (!c || c.by !== s || c.name !== name || c.text !== pc.text(name)) throw new Error('Look at the differences first, then send the program');
        return this.link().write(pc.read(name));
      },
    });
    this.host.start();
  }
  private link(): NonNullable<Host['link']> { if (!this.host.link) throw new Error('Not connected to a controller'); return this.host.link; }

  /** Connects, and makes sure that the controller is the one that belongs to this robot. `others` have their own serial numbers. */
  async connect(others: Robot[]): Promise<boolean> {
    if (this.connecting) throw new Error('A connection attempt is already running');
    this.known = false; this.connecting = true;
    try { return await this.reach(others); } finally { this.connecting = false; }
  }
  private async reach(others: Robot[]): Promise<boolean> {
    // Someone may have lowered the height limit in the last session.
    this.host.limits = { ...this.host.limits, minZ: Math.max(this.host.limits.minZ, 40) };
    await this.host.connect('real', new RClient(tcp), this.set.host, this.set.port);
    const serial = (this.link().info.serial ?? '').trim();
    let changed = false;
    const other = usable(serial) ? others.find((r) => r !== this && r.set.serial === serial) : undefined;
    if (other || (this.set.serial !== null && this.set.serial !== serial)) {
      await this.disconnect();
      this.host.message = other ? `This is the controller of ${other.set.name}. Check the addresses.` : `Another controller answers at ${this.set.host} (serial number ${serial || 'missing'}). Check the addresses.`;
      this.host.pushState();
      throw new Error(this.host.message);
    }
    if (usable(serial)) { this.known = true; if (this.set.serial === null) { this.set.serial = serial; changed = true; } }
    this.host.pushState();
    return changed;
  }
  /** A person confirmed at the station that this is the right robot, because its controller sends no serial number. */
  confirmKnown(): void { this.link(); this.known = true; this.host.pushState(); }
  async disconnect(): Promise<void> { this.known = false; await this.host.ops.disconnect!({}, { send: () => {} }); }
  /** Stops a jog and a program. */
  async stop(): Promise<void> { if (!this.host.link) throw new Error(`${this.set.name} is not connected`); await this.host.link.stop(); }
  /** Ends what an operator was doing. The next one starts with the careful limits. */
  async endTurn(reason: string): Promise<void> {
    const l = this.host.link;
    this.shown = null;
    void this.host.ops.log!({ on: false }, { send: () => {} });
    this.host.limits = { ...this.host.limits, minZ: Math.max(this.host.limits.minZ, 40) };
    if (l) { l.limits = this.host.limits; l.speedCap = Math.min(l.speedCap, 10); }
    this.host.pushState();
    if (l) { const jog = l.jogEnd(reason); await l.stop(); await jog; }
  }

  private stage(a: Args): void {
    const s = a.stage as keyof Stages, link = this.host.link;
    if (!['A', 'B', 'C'].includes(s)) throw new Error('Unknown stage');
    if (a.passed) {
      if (!link?.client.connected) throw new Error('Connect to the real robot first');
      if ((s === 'B' && !this.stages.A) || (s === 'C' && !this.stages.B)) throw new Error('Pass the stage before this one first');
      if (a.confirm !== true) throw new Error('Confirm that all tests of this stage were done');
      this.stages[s] = true;
      this.stageLog[s] = { passed: true, date: new Date().toISOString(), note: String(a.note ?? '').slice(0, 500) };
    } else this.lockStages(s);
    this.saveStages();
  }
  private lockStages(from: keyof Stages): void {
    for (const x of ['A', 'B', 'C'] as const) if (x >= from) { this.stages[x] = false; if (this.stageLog[x]) this.stageLog[x] = { ...this.stageLog[x]!, passed: false }; } // later stages depend on it
    const link = this.host.link;
    if (link) link.speedCap = Math.min(link.speedCap, 10);
  }
  private saveStages(): void { writeSafe(this.stageFile, JSON.stringify(this.stageLog, null, 2), 'utf8'); this.host.pushState(); }
  /** Another controller will be used: it has to be tested again. */
  newController(): void { this.set.serial = null; this.known = false; this.lockStages('A'); this.saveStages(); }

  /** Lists what sending a program would change in the controller. */
  private async sendCheck(name: string, by: Screen): Promise<{ isNew: boolean; lines: number; positions: { name: string; from: string; to: string }[] }> {
    const l = this.link(), f = this.pc.read(name), text = this.pc.text(name), isNew = !(await l.list([name])).length;
    const d = compare(f, isNew ? { ...f, lines: [], positions: [] } : await l.read(name)), pos = d.filter((x) => !/^\s*\d/.test(x.line || x.controller));
    const value = (s: string): string => s.slice(s.indexOf('=') + 1);
    this.shown = { by, name, text };
    return { isNew, lines: d.length - pos.length, positions: pos.map((x) => ({ name: (x.line || x.controller).split('=')[0]!, from: x.controller ? value(x.controller) : '', to: x.line ? value(x.line) : '' })) };
  }
}

/** All robots of the lab. */
export class Robots implements AddressBook {
  readonly all: Robot[];
  private readonly file: string;
  private readonly thisPc: boolean;

  constructor(dir: string, o: { root: string; originals: string; first: string | null; thisPc: boolean; extra?: object; settings?: RobotSettings[] }) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, 'robots.json'); this.thisPc = o.thisPc;
    const list = o.settings ?? readRobots(this.file);
    const ids = new Set<number>();
    for (const r of list) { if (!Number.isInteger(r.id) || r.id < 1 || ids.has(r.id)) throw new Error('robots.json: every robot needs its own number'); ids.add(r.id); checkAddress(r.host, r.port, o.thisPc); }
    unique(list);
    this.all = list.map((r, i) => new Robot({ ...r }, join(dir, 'robots', String(r.id)), o.root, o.originals, i === 0 ? o.first : null, o.extra ?? {}));
    if (!existsSync(this.file)) this.save();
  }
  save(): void { saveRobots(this.file, this.all.map((r) => r.set)); }
  get(id: unknown): Robot { const r = this.all.find((x) => x.set.id === id); if (!r) throw new Error('Unknown robot'); return r; }
  async connect(r: Robot): Promise<void> { if (await r.connect(this.all)) this.save(); }
  list(): ReturnType<AddressBook['list']> { return { robots: this.all.map((r) => ({ ...r.set, connected: !!r.host.link || r.connecting })), later: false }; }
  /** Changes addresses, all or none. A replaced controller has to pass all stages again. */
  change(list: unknown): void {
    const next = changed(this.all.map((r) => r.set), list, this.thisPc), todo = this.all.map((r, i) => ({ r, n: next[i]! })).filter(({ r, n }) => n.replaced || n.host !== r.set.host || n.port !== r.set.port);
    for (const { r } of todo) if (r.host.link || r.connecting) throw new Error(`Disconnect ${r.set.name} first`);
    for (const { r, n } of todo) { r.set.host = n.host; r.set.port = n.port; if (n.replaced) r.newController(); }
    this.save();
    for (const { r } of todo) r.host.pushState();
  }
}

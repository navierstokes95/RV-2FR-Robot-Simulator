import { compile } from '../basic/parser.ts';
import type { VirtualController } from '../controller/controller.ts';
import { D2R } from '../core/kinematics.ts';
import { formatValue, parseProgram, untaught, type JntValue, type PosValue, type ProgramFile } from '../core/program.ts';
import type { RClient } from '../link/client.ts';
import type { JogMode } from '../link/limits.ts';
import { compare, RobotLink, type Stages, type Target } from '../link/link.ts';
import type { Colour } from '../station/station.ts';

/** One open window. */
export interface Screen { send(m: object): void }
/** The programs a person edits: files on the PC, or the account on the website. */
export interface ProgramStore {
  names(): string[]; has(name: string): boolean; text(name: string): string; read(name: string): ProgramFile;
  /** Resolves when the program is safely stored. */
  store(f: ProgramFile): void | Promise<void>;
  /** Keeps the stored version of a program before it is replaced. Returns where, or null when there are no backups. */
  backup(f: ProgramFile): string | null;
}
export interface CsvLog { path: string; write(line: string): void; close(): void }
export interface HostParts {
  pc: ProgramStore;
  /** The virtual robot and the way to reach it. Missing for a real robot. */
  vc?: VirtualController;
  virtual?: { client: () => RClient; host: string; port: number };
  /** Keeps the controller's version of a program before it is replaced. */
  backup: (f: ProgramFile, target: Target) => string;
  openLog: () => CsvLog;
  /** Names to look for in the controller, besides those in `pc`. */
  known: string[];
  stages: Stages;
  /** More values for the 'state' message. */
  extra: () => object;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Args = any;
export type Op = (a: Args, screen: Screen) => unknown;

/**
 * Runs the virtual controller in real time and answers what the screens ask for.
 * The gateway runs one for each real robot, the website one with a virtual robot.
 */
export class Host {
  readonly ops: Record<string, Op>;
  /** Screens that get live data. */
  readonly live = new Set<Screen>();
  /** Every connected screen. They all get 'state', so that STOP keeps working. */
  readonly all = new Set<Screen>();
  link: RobotLink | null = null;
  jogOwner: Screen | null = null;
  message = '';
  limits = { minZ: 40, jointMargin: 3 };
  private readonly trace = new Set<Screen>();
  private readonly p: HostParts;
  private readonly known: Set<string>;
  private connecting = false;
  private simSpeed = 1;
  private csv: (CsvLog & { rows: number }) | null = null;
  private watch: RobotLink['watch'] = [{ name: 'M_SILCNT', cls: 'M' }, { name: 'M_BLKCNT', cls: 'M' }, { name: 'M_RETURN', cls: 'M' }, { name: 'M_EDGEDIR', cls: 'M' }, { name: 'P_EDGEPOS', cls: 'P' }];

  constructor(p: HostParts) {
    this.p = p;
    this.known = new Set([...p.pc.names(), ...p.known]);
    this.ops = this.makeOps();
  }

  /** Starts the simulation and the live data. */
  start(): void {
    const vc = this.p.vc;
    if (!vc) return;
    let last = performance.now(), carry = 0;
    setInterval(() => {
      const now = performance.now();
      let lag = Math.min(now - last, 100);
      last = now;
      // Faster simulation only while a program runs, so that jogging feels like the real robot.
      if (vc.running) lag *= this.simSpeed;
      carry += lag;
      for (; carry >= 5; carry -= 5) vc.tick(0.005);
    }, 5);
    setInterval(() => {
      if (!this.live.size || this.link?.target === 'real') return;
      this.push({ t: 'station', joints: vc.jointsDeg().map((v) => Math.round(v * 1000) / 1000), estop: vc.estop, key: vc.key, forced: [...vc.station.forced], ...vc.station.snapshot() });
    }, 33);
  }

  // --- Screens ---
  push(m: object): void { for (const s of this.live) s.send(m); }
  state(): object {
    const l = this.link;
    return {
      t: 'state', target: l?.target ?? null, connected: !!l?.client.connected, connecting: this.connecting, message: this.message, info: l?.info ?? {}, virtualPort: this.p.virtual?.port ?? 0, stages: this.p.stages,
      speedCap: l?.speedCap ?? 100, limits: this.limits, watch: this.watch, simSpeed: this.simSpeed, logging: this.csv ? { path: this.csv.path, rows: this.csv.rows } : null, ...this.p.extra(),
    };
  }
  pushState(): void { const m = this.state(); for (const s of this.all) s.send(m); }
  join(s: Screen): void { this.all.add(s); this.live.add(s); s.send(this.state()); }
  /** Ends what a screen was doing: live data, a jog, buttons held on the virtual panel. */
  quiet(s: Screen, reason: string): void {
    this.live.delete(s); this.trace.delete(s);
    this.endJog(s, reason);
    // Buttons on the virtual panel spring back when their screen closes.
    const b = this.p.vc?.station.buttons;
    if (b && !this.live.size) b.start = b.reset = b.stop = false;
  }
  leave(s: Screen, reason: string): void { this.all.delete(s); this.quiet(s, reason); }
  endJog(s: Screen, reason: string): void { if (this.jogOwner === s) { this.jogOwner = null; void this.link?.jogEnd(reason); } }

  /** Runs one request and sends the answer. `allow` throws when this screen may not do it. */
  async handle(s: Screen, m: { id: number; op: string; a?: Args }, allow?: (op: string, a: Args) => void): Promise<void> {
    try {
      const a = m.a ?? {};
      allow?.(m.op, a);
      if (!Object.hasOwn(this.ops, m.op)) throw new Error('Unknown request');
      s.send({ t: 'reply', id: m.id, ok: true, r: (await this.ops[m.op]!(a, s)) ?? null });
    } catch (e) { s.send({ t: 'reply', id: m?.id, ok: false, e: (e as Error).message }); }
  }

  // --- Connection to the chosen controller ---
  connectVirtual(): Promise<void> { const v = this.p.virtual; if (!v) throw new Error('There is no virtual controller here'); return this.connect('virtual', v.client(), v.host, v.port); }
  async connect(target: Target, client: RClient, host: string, port: number): Promise<void> {
    if (this.connecting) throw new Error('A connection attempt is already running');
    this.connecting = true; this.message = ''; this.pushState();
    try {
      await this.drop();
      const l = new RobotLink(target, this.p.stages, async (f, t) => this.p.backup(f, t), client);
      l.limits = this.limits; l.watch = this.watch;
      l.on('traffic', (x: { cmd: string; slot: number; reply: string; ms: number }) => { if (this.trace.size) for (const s of this.trace) s.send({ t: 'traffic', ...x, ms: Math.round(x.ms * 10) / 10, time: Date.now() }); });
      l.on('status', (s: object) => { this.push({ t: 'status', ...s }); this.logRow(l); });
      l.on('jog', (reason: string) => { this.jogOwner = null; this.push({ t: 'jog', reason }); });
      l.on('progress', (p: object) => this.push({ t: 'progress', ...p }));
      l.on('problem', (e: Error) => this.push({ t: 'problem', text: e.message }));
      l.on('close', (e: Error | null) => { if (this.link === l) { this.link = null; this.message = e?.message ?? ''; this.pushState(); } });
      await l.connect(host, port);
      this.link = l;
      await l.poll();
      l.startPolling(100);
    } catch (e) { this.link?.client.close(); this.link = null; this.message = (e as Error).message; throw e; } finally { this.connecting = false; this.pushState(); }
  }
  private async drop(): Promise<void> { const l = this.link; if (l) { await l.disconnect(); this.link = null; } }
  private robot(): RobotLink { if (!this.link) throw new Error('Not connected to a controller'); return this.link; }
  private virtual(): VirtualController { if (!this.p.vc || this.link?.target === 'real') throw new Error('Only possible with the virtual controller'); return this.p.vc; }

  private logRow(l: RobotLink): void {
    const s = l.status;
    if (!this.csv || !s) return;
    const n = (v: number): string => v.toFixed(2);
    this.csv.write([new Date(s.time).toISOString(), l.target, ...s.joints.map(n), ...s.pose.map(n), s.override, s.servo ? 1 : 0, s.slots[0]?.program ?? '', s.slots[0]?.line ?? '', s.inputs[0]!.toString(16).padStart(4, '0'), s.outputs[0]!.toString(16).padStart(4, '0'), s.alarm?.num ?? ''].join(',') + '\r\n');
    this.csv.rows++;
  }

  // --- What the screens can ask for ---
  private makeOps(): Record<string, Op> {
    const pc = this.p.pc, robot = (): RobotLink => this.robot(), virtual = (): VirtualController => this.virtual();
    return {
      connect: (a) => { if (a.target !== 'virtual') throw new Error('Unknown target'); return this.connectVirtual(); },
      disconnect: async () => { await this.drop(); this.message = ''; this.pushState(); },
      trace: (a, s) => { if (a.on) this.trace.add(s); else this.trace.delete(s); },
      stop: () => robot().stop(),
      servo: (a) => robot().servo(!!a.on, a.confirm),
      resetAlarm: () => robot().resetAlarm(),
      resetProgram: () => robot().resetProgram(),
      run: (a) => robot().run(String(a.name ?? ''), !!a.cycle, a.confirm),
      override: (a) => robot().setOverride(Number(a.value)),
      cap: (a) => { robot().raiseCap(Number(a.value), a.confirm); this.pushState(); },
      output: (a) => robot().output(Number(a.n), !!a.on, a.confirm),
      hand: (a) => robot().hand(!!a.open, a.confirm),
      tool: (a) => robot().setTool(Number(a.n)),
      jog: async (a, s) => {
        const l = robot();
        if (l.jogging && this.jogOwner !== s) throw new Error('Another window is jogging');
        this.jogOwner = s;
        await l.jogStart(a.mode as JogMode, a.dir);
      },
      jogEnd: (_a, s) => { if (this.jogOwner === s) return this.link?.jogEnd(); },
      step: (a) => robot().jogStep(a.mode as JogMode, a.dir, a.size === 'low' ? 'low' : 'high'),
      limits: (a) => {
        const z = Number(a.minZ);
        if (!(z >= 0 && z <= 600)) throw new Error('The minimum height must be 0 to 600 mm');
        this.limits = { ...this.limits, minZ: z };
        if (this.link) this.link.limits = this.limits;
        this.pushState();
      },
      watch: (a) => {
        this.watch = (a.list as string[]).slice(0, 20).map((n) => { if (!/^[A-Za-z]\w{0,30}$/.test(n)) throw new Error(`"${n}" is not a variable name`); const c = n[0]!.toUpperCase(); return { name: n.toUpperCase(), cls: c === 'P' || c === 'J' || c === 'C' ? c : 'M' }; });
        if (this.link) this.link.watch = this.watch;
        this.pushState();
      },

      // Programs
      pcList: () => pc.names().map((n) => ({ name: n, lines: pc.read(n).lines.length })),
      pcRead: (a) => pc.text(a.name),
      pcSave: async (a) => {
        const f = parseProgram(a.name, String(a.text)); // refuses text that is not a program
        if (pc.has(a.name)) pc.backup(pc.read(a.name));
        await pc.store(f); this.known.add(f.name);
      },
      check: (a) => { try { const f = parseProgram('CHECK', String(a.text)); compile(a.name, f.lines); return null; } catch (e) { return { line: (e as { line?: number }).line ?? 0, text: (e as Error).message }; } },
      ctlList: async (a) => { for (const n of (a.extra as string[] | undefined) ?? []) this.known.add(n.toUpperCase()); return robot().list([...this.known]); },
      ctlRead: async (a) => { const f = await robot().read(a.name); return [...f.lines, ...f.positions.map((p) => `${p.name}=${p.raw}`)].join('\r\n') + '\r\n'; },
      upload: async (a) => {
        const f = await robot().read(a.name), old = pc.has(a.name) ? pc.backup(pc.read(a.name)) : null;
        await pc.store(f);
        return { name: f.name, lines: f.lines.length, positions: f.positions.length, backup: old };
      },
      download: (a) => robot().write(pc.read(a.name)),
      compare: async (a) => compare(pc.read(a.name), await robot().read(a.name)),
      positions: (a) => { const f = pc.read(a.program); return { saved: f.positions.map((p) => p.name), untaught: untaught(f) }; },
      teach: async (a) => {
        const l = robot(), s = l.status, f = pc.read(a.program), fresh = untaught(f).find((n) => n === a.position);
        let p = f.positions.find((x) => x.name === a.position);
        if (!s || Date.now() - s.time > 1000) throw new Error('The robot position is not up to date');
        if (!p && !fresh) throw new Error('Position not found');
        pc.backup(f);
        const joint = p ? p.value.t === 'J' : /^j/i.test(fresh!);
        const v: PosValue | JntValue = joint ? { t: 'J', v: s.joints.map((x) => x * D2R) } : { t: 'P', v: s.pose.map((x, i) => (i > 2 ? x * D2R : x)), fl1: s.flags[0], fl2: s.flags[1] };
        const raw = formatValue(v);
        if (p) { p.value = v; p.raw = raw; } else f.positions.push(p = { name: fresh!, raw, value: v });
        await pc.store(f);
        return raw;
      },

      // CSV log
      log: (a) => {
        if (a.on && !this.csv) {
          this.csv = Object.assign(this.p.openLog(), { rows: 0 });
          this.csv.write('time,target,J1,J2,J3,J4,J5,J6,X,Y,Z,A,B,C,override,servo,program,line,inputs_0_15_hex,outputs_0_15_hex,alarm\r\n');
        } else if (!a.on && this.csv) { this.csv.close(); this.csv = null; }
        this.pushState();
      },

      // Virtual station
      load: (a) => { if (!['red', 'silver', 'black'].includes(a.colour)) throw new Error('Unknown colour'); virtual().station.load(a.colour as Colour, !!a.defective); },
      button: (a) => { const b = virtual().station.buttons; if (!Object.hasOwn(b, a.name)) throw new Error('Unknown button'); b[a.name as keyof typeof b] = !!a.on; },
      estop: (a) => virtual().setEstop(!!a.on),
      key: (a) => virtual().setKey(a.pos === 'MANUAL' ? 'MANUAL' : 'AUTO'),
      nextStation: (a) => { if (!['auto', 'free', 'busy'].includes(a.mode)) throw new Error('Unknown mode'); virtual().station.nextStation = a.mode; },
      refill: (a) => { const s = virtual().station; if (a.what === 'pistons') s.fillPistons(); else if (a.what === 'springs') s.fillSprings(); else s.fillCovers(); },
      empty: (a) => virtual().station.emptyMagazine(a.what === 'springs' ? 'spring' : 'cover'),
      badCover: () => virtual().station.badCover(),
      clear: () => virtual().station.clear(),
      forceInput: (a) => { const f = virtual().station.forced, n = Number(a.n); if (!Number.isInteger(n) || n < 0 || n > 915) throw new Error('Bad input number'); if (a.value === null) f.delete(n); else f.set(n, a.value ? 1 : 0); },
      simSpeed: (a) => { if (![1, 2, 5, 10].includes(a.value)) throw new Error('Unknown speed'); this.simSpeed = a.value; this.pushState(); },
    };
  }
}

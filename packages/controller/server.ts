import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { D2R, R2D, TOOLS, fkFlange, ikNear, inv, mul, poseToMat, trans, withinLimits, type Joints } from '../core/kinematics.ts';
import { formatValue, parseValue, validName, type ProgramFile } from '../core/program.ts';
import type { VirtualController } from './controller.ts';

/** Reply to a refused command. Error numbers belong to this simulator, not to Mitsubishi. */
class Refused extends Error { num: number; constructor(num: number, msg: string) { super(msg); this.num = num; } }
const ERR = { command: 9100, state: 9101, right: 9102, program: 9103, value: 9104, noEdit: 9105 } as const;
const TASKS = 8;
const VT = '\x0b';

interface Edit { name: string; lines: Map<number, string>; positions: ProgramFile['positions']; line: number; pos: number }
/** State of one connected client. */
interface Session { open: boolean; edit: Edit | null }

const hex = (v: number, n: number): string => v.toString(16).toUpperCase().padStart(n, '0');
const num = (s: string | undefined): number => { const v = Number(s); if (!s || !Number.isFinite(v)) throw new Refused(ERR.value, `Bad number "${s}"`); return v; };

/** Answers R-protocol commands for the virtual controller. */
export class ControllerServer {
  private readonly c: VirtualController;
  private readonly server: Server;
  private readonly sockets = new Set<Socket>();
  /** Session that holds the operation right (CNTLON). */
  private right: Session | null = null;
  private messages = new Map<number, string>();

  constructor(c: VirtualController) {
    this.c = c;
    this.server = createServer((s) => this.accept(s));
  }
  listen(port: number, host = '127.0.0.1'): Promise<number> {
    return new Promise((ok, fail) => {
      this.server.once('error', fail);
      this.server.listen(port, host, () => ok((this.server.address() as AddressInfo).port));
    });
  }
  close(): Promise<void> { for (const s of this.sockets) s.destroy(); return new Promise((ok) => this.server.close(() => ok())); }
  /** Cuts all connections, as an unplugged cable would. */
  dropAll(): void { for (const s of this.sockets) s.destroy(); }

  private accept(sock: Socket): void {
    const session: Session = { open: false, edit: null };
    this.sockets.add(sock);
    sock.setNoDelay(true);
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString('latin1');
      for (let i = buf.indexOf('\r'); i >= 0; i = buf.indexOf('\r')) {
        const line = buf.slice(0, i).replace(/^\n/, '');
        buf = buf.slice(i + 1);
        sock.write(this.answer(session, line) + '\r', 'latin1');
      }
      if (buf.length > 1024) sock.destroy();
    });
    const end = (): void => { this.sockets.delete(sock); if (this.right === session) this.right = null; };
    sock.on('close', end);
    sock.on('error', () => sock.destroy());
  }

  private answer(s: Session, line: string): string {
    try {
      const m = /^(\d*);(\d*);([\s\S]*)$/.exec(line);
      if (!m) throw new Refused(ERR.command, 'Bad request');
      if (line.length > 255) throw new Refused(ERR.value, 'Request is too long');
      return 'QoK' + this.command(s, Number(m[2] || 1), m[3]!);
    } catch (e) {
      const n = e instanceof Refused ? e.num : ERR.state;
      this.messages.set(n, (e as Error).message);
      return `QeR${n}`;
    }
  }

  private needRight(s: Session): void { if (this.right !== s) throw new Refused(ERR.right, 'The operation right is not active (CNTLON)'); }
  private edit(s: Session): Edit { if (!s.edit) throw new Refused(ERR.noEdit, 'No program is open for editing'); return s.edit; }

  private command(s: Session, slot: number, cmd: string): string {
    const c = this.c;
    if (cmd.startsWith('OPEN=')) { s.open = true; return '3F;3F;7,0;3,5,A,1E,32,46,64;PRG;PRM;RV-2FR-D;CR800-D;SIMULATOR;24-01-01;Ver.SIM;ENG;RV-2FR SIMULATOR;1;0;8;'; }
    if (cmd === 'CLOSE') { s.open = false; s.edit = null; if (this.right === s) this.right = null; return ''; }
    if (!s.open) throw new Refused(ERR.state, 'Send OPEN first');
    if (slot < 1 || slot > TASKS + 1) throw new Refused(ERR.value, 'Bad slot');
    switch (cmd) {
      case 'CNTLON':
        if (this.right && this.right !== s) throw new Refused(ERR.right, 'Another connection holds the operation right');
        this.right = s; return '';
      case 'CNTLOFF': if (this.right === s) this.right = null; return '';
      case 'SRVON': this.needRight(s); c.setServo(true); return '';
      case 'SRVOFF': this.needRight(s); c.setServo(false); return '';
      case 'OVRD': return String(c.override);
      case 'STOP': c.stop(); return '';
      case 'RSTALRM': this.needRight(s); c.resetAlarm(); return '';
      case 'SLOTINIT': case 'RSTPRG': this.needRight(s); c.resetProgram(); return '';
      case 'PRGRD': return `${c.interp.info(slot).program || (slot === 1 ? c.selected : '')}`;
      case 'LINENO': return String(c.interp.info(slot).line);
      case 'LINERD': { const i = c.interp.info(slot); return i.line ? `${i.line} ${i.text}` : ''; }
      case 'TOOLRD': return String(c.tool);
      case 'STATE': return this.state(slot);
      case 'JPOSF': return c.jointsDeg().map((v, i) => `J${i + 1};${v.toFixed(2)};`).join('') + `J7;0.00;J8;0.00;;****,****;${c.override};0.00;00000000`;
      case 'PPOSF': {
        const p = c.interp.currentPos();
        return ['X', 'Y', 'Z', 'A', 'B', 'C'].map((k, i) => `${k};${(p.v[i]! * (i > 2 ? R2D : 1)).toFixed(2)};`).join('') + `L1;0.00;L2;0.00;;${p.fl1},${p.fl2};${c.override};0.00;00000000`;
      }
      case 'ERROR': return c.alarm ? `${c.alarm.num};${{ H: 1, L: 2, C: 3 }[c.alarm.level]}` : '';
      case 'SAVE': { const e = this.edit(s); c.store(this.toFile(e)); s.edit = null; return ''; }
      case 'NEW': s.edit = null; return '';
      case 'ECLR': { const e = this.edit(s); e.lines.clear(); e.positions = []; return ''; }
    }
    let m: RegExpExecArray | null;
    const is = (re: RegExp): boolean => (m = re.exec(cmd)) !== null;
    if (is(/^OVRD=(\d+)$/)) { this.needRight(s); c.setOverride(num(m![1])); return ''; }
    if (is(/^RUN([^;]*);([01])$/)) { this.needRight(s); if (m![1] && !c.program(m![1]!)) throw new Refused(ERR.program, `Program ${m![1]} does not exist`); c.run(slot, m![1], m![2] === '1'); return ''; }
    if (is(/^PRGLOAD=(.+)$/)) {
      this.needRight(s);
      if (!c.program(m![1]!)) throw new Refused(ERR.program, `Program ${m![1]} does not exist`);
      if (c.running || c.paused) throw new Refused(ERR.state, 'Stop and reset the program first');
      c.selected = m![1]!.toUpperCase(); return '';
    }
    if (is(/^JOG([0-9a-f]{2});([0-9a-f]{2});([0-9a-f]{2});([0-9a-f]{2});([0-9a-f]{2})$/i)) { this.needRight(s); this.jog(m!.slice(1).map((h) => parseInt(h, 16))); return ''; }
    if (is(/^HND(ON|OFF)(\d)$/)) { this.needRight(s); this.idle(); c.hand(num(m![2]), m![1] === 'ON'); return ''; }
    if (is(/^TOOLSET(\d+)$/)) { this.needRight(s); this.idle(); if (!TOOLS[num(m![1])]) throw new Refused(ERR.value, 'Unknown tool'); c.tool = num(m![1]); return ''; }
    if (is(/^IOSIGNAL(\d+);(\d+)$/)) return hex(this.word((n) => c.readIn(n), num(m![1])), 4) + hex(this.word((n) => c.readOut(n), num(m![2])), 4);
    if (is(/^IN(\d+)$/)) return hex(this.word((n) => c.readIn(n), num(m![1])), 4);
    if (is(/^OUT(\d+)$/)) return hex(this.word((n) => c.readOut(n), num(m![1])), 4);
    if (is(/^OUT=(\d+);([0-9a-f]{1,4})$/i)) { this.needRight(s); const v = parseInt(m![2]!, 16), n = num(m![1]); for (let i = 0; i < 16; i++) c.writeOut(n + i, (v >> i) & 1); return ''; }
    if (is(/^ERRORMES(\d+)$/)) { const n = num(m![1]); return c.alarm?.num === n ? c.alarm.text : this.messages.get(n) ?? 'Unknown error'; }
    if (is(/^VAL=([^=]+)=(.*)$/)) {
      const e = this.edit(s), value = parseValue(m![2]!);
      if (!value) throw new Refused(ERR.value, 'Only positions can be set in the edit slot');
      const old = e.positions.find((p) => p.name.toLowerCase() === m![1]!.toLowerCase());
      if (old) { old.raw = m![2]!; old.value = value; } else e.positions.push({ name: m![1]!, raw: m![2]!, value });
      return '';
    }
    if (is(/^VAL([A-Za-z]\w*);([MCPJ])$/)) {
      const v = c.interp.readVariable(slot, m![1]!);
      if (v === undefined) throw new Refused(ERR.value, `Variable ${m![1]} is not defined`);
      return `${m![1]!.toUpperCase()}=${typeof v === 'object' ? formatValue(v) : v}`;
    }
    if (is(/^LOAD=(.+)$/)) {
      const name = m![1]!.toUpperCase();
      if (!validName(name)) throw new Refused(ERR.program, 'Bad program name');
      const f = c.program(name);
      s.edit = { name, lines: new Map(f?.lines.map((l) => this.split(l))), positions: structuredClone(f?.positions ?? []), line: 0, pos: 0 };
      return '';
    }
    if (is(/^EDATA(\d+ ?[\s\S]*)$/)) { const [n, t] = this.split(m![1]!); this.edit(s).lines.set(n, t); return ''; }
    if (is(/^EMDAT([\s\S]*)$/)) { for (const l of m![1]!.split(VT)) { const [n, t] = this.split(l); this.edit(s).lines.set(n, t); } return ''; }
    if (is(/^DELETE(\d+);(\d+)$/)) { const e = this.edit(s); for (const n of [...e.lines.keys()]) if (n >= num(m![1]) && n <= num(m![2])) e.lines.delete(n); return ''; }
    if (is(/^LISTCNT(\d+);(\d+)$/)) return String([...this.edit(s).lines.keys()].filter((n) => n >= num(m![1]) && n <= num(m![2])).length);
    if (is(/^LISTI(TOP|END|\+1|-1|\d+)$/)) {
      const e = this.edit(s), keys = [...e.lines.keys()].sort((a, b) => a - b), w = m![1]!;
      const i = w === 'TOP' ? 0 : w === 'END' ? keys.length - 1 : w === '+1' ? e.line + 1 : w === '-1' ? e.line - 1 : keys.indexOf(Number(w));
      if (keys[i] === undefined) throw new Refused(ERR.value, 'No such line');
      e.line = i;
      return `${keys[i]} ${e.lines.get(keys[i]!)}`;
    }
    if (is(/^LISTP(TOP|END|\+1|-1|\w+)$/)) {
      const e = this.edit(s), w = m![1]!;
      const i = w === 'TOP' ? 0 : w === 'END' ? e.positions.length - 1 : w === '+1' ? e.pos + 1 : w === '-1' ? e.pos - 1 : e.positions.findIndex((p) => p.name.toLowerCase() === w.toLowerCase());
      const p = e.positions[i];
      if (!p) throw new Refused(ERR.value, 'No such position');
      e.pos = i;
      return `${p.name}=${p.raw}`;
    }
    if (is(/^FCHECK(.+)$/)) return c.program(m![1]!.replace(/\.\w+$/, '')) ? 'N' : 'F';
    if (is(/^FDEL(.+)$/)) { this.needRight(s); c.remove(m![1]!.replace(/\.\w+$/, '')); return ''; }
    throw new Refused(ERR.command, `Command "${cmd.slice(0, 20)}" is not known to the simulator`);
  }

  private idle(): void { if (this.c.running) throw new Refused(ERR.state, 'A program is running'); }
  private split(l: string): [number, string] {
    const m = /^\s*(\d+) ?([\s\S]*)$/.exec(l);
    if (!m) throw new Refused(ERR.value, 'Line number missing');
    return [Number(m[1]), m[2]!];
  }
  private toFile(e: Edit): ProgramFile {
    return { name: e.name, lines: [...e.lines].sort((a, b) => a[0] - b[0]).map(([n, t]) => `${n} ${t}`), positions: e.positions };
  }
  private word(get: (n: number) => number, from: number): number { let v = 0; for (let i = 0; i < 16; i++) v |= (get(from + i) & 1) << i; return v; }

  private state(slot: number): string {
    const c = this.c, i = c.interp.info(Math.min(slot, TASKS)), s = c.interp.slots[Math.min(slot, TASKS) - 1]!;
    const run = (s.repeat ? 0x01 : 0) | (c.key === 'MANUAL' ? 0x08 : 0) | (c.servo ? 0x20 : 0) | (i.state === 'running' ? 0x40 : 0) | (this.right ? 0x80 : 0);
    const stop = (c.estop ? 0x01 : 0) | (i.state === 'paused' ? 0x04 : 0) | (i.state === 'idle' ? 0x10 : 0);
    const main = s.program || (slot === 1 ? c.selected : '');
    return `${i.program || main};${i.line};${c.override};0;${hex(run, 2)}${hex(stop, 2)}${c.error};0;1;;;;;;;;${main};${s.repeat ? 'REP' : 'CYC'};START;1;${slot === 1 ? 1 : 0}`;
  }

  private jog([mode, , neg, pos, inch]: number[]): void {
    const c = this.c, dir = [0, 1, 2, 3, 4, 5].map((i) => ((pos! >> i) & 1) - ((neg! >> i) & 1));
    const kind = mode === 0 ? 'joint' : mode === 1 ? 'xyz' : mode === 2 ? 'tool' : null;
    if (!kind) throw new Refused(ERR.value, 'This jog mode is not simulated');
    if (!inch) { c.jog({ mode: kind, dir }); return; }
    // Step size of this simulator: 1 mm or 1 degree (high), 0.1 (low).
    const d = dir.map((v, i) => v * (inch === 1 ? 1 : 0.1) * (kind === 'joint' || i > 2 ? D2R : 1));
    c.jog({ mode: kind, dir: [0, 0, 0, 0, 0, 0] });
    c.motion.setJog(null);
    const q = c.motion.q, tool = poseToMat(TOOLS[c.tool]!.pose), t = mul(fkFlange(q), tool);
    let to: Joints | null = null;
    if (kind === 'joint') to = q.map((v, i) => v + d[i]!) as Joints;
    else {
      const r = poseToMat([0, 0, 0, d[3]!, d[4]!, d[5]!]), rot = [...t]; rot[3] = rot[7] = rot[11] = 0;
      const n = kind === 'tool' ? mul(t, mul(trans(d[0]!, d[1]!, d[2]!), r)) : mul(r, rot);
      if (kind === 'xyz') { n[3] = t[3]! + d[0]!; n[7] = t[7]! + d[1]!; n[11] = t[11]! + d[2]!; }
      to = ikNear(mul(n, inv(tool)), q);
    }
    if (!to || !withinLimits(to)) throw new Refused(ERR.value, 'The step leaves the joint limits');
    c.motion.moveJoint(to, 0.05, false);
  }
}

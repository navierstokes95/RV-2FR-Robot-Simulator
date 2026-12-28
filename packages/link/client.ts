import { Emitter } from '../core/emitter.ts';

/** The controller answered QeR. */
export class ControllerError extends Error {
  code: string; command: string;
  constructor(code: string, command: string, text = '') { super(text ? `${text} (controller error ${code})` : `Controller error ${code}`); this.code = code; this.command = command; }
}
export class LinkError extends Error {}

/** An open connection. Text goes out and comes in as latin1. */
export interface Transport { write(text: string): void; close(): void }
/** Opens a connection. The returned function starts it: from then on data and a loss are reported. */
export type Dial = (host: string, port: number, timeout: number) => Promise<(data: (text: string) => void, lost: (e: Error) => void) => Transport>;
type Timer = ReturnType<typeof setTimeout>;

export const PRIO = { stop: 3, jog: 2, user: 1, poll: 0 } as const;
interface Job { cmd: string; slot: number; prio: number; done: (r: string) => void; fail: (e: Error) => void; sent: number; /** Asked right before sending. */ valid?: () => boolean }
/** A reply without a CR counts as complete after this silence [ms]. */
const SILENCE = 20;

/**
 * One connection that speaks the R-protocol. Requests go one at a time;
 * a higher priority goes first. Events: 'close' (Error | null), 'traffic' ({cmd, reply, ms}).
 */
export class RClient extends Emitter {
  private sock: Transport | null = null;
  private queue: Job[] = [];
  private active: Job | null = null;
  private buf = '';
  private silence: Timer | null = null;
  private limit: Timer | null = null;
  timeout: number;
  private readonly dial: Dial;
  constructor(dial: Dial, timeout = 5000) { super(); this.dial = dial; this.timeout = timeout; }

  get connected(): boolean { return this.sock !== null; }

  async open(host: string, port: number): Promise<void> {
    if (this.sock) throw new LinkError('Already connected');
    const attach = await this.dial(host, port, this.timeout);
    this.buf = '';
    this.sock = attach((d) => this.receive(d), (e) => this.drop(e));
  }

  close(): void { this.drop(null); }

  private drop(e: Error | null): void {
    const s = this.sock;
    if (!s) return;
    this.sock = null;
    this.clearTimers();
    s.close();
    const jobs = [...(this.active ? [this.active] : []), ...this.queue];
    this.active = null; this.queue = [];
    for (const j of jobs) j.fail(e ?? new LinkError('Disconnected'));
    this.emit('close', e);
  }
  private clearTimers(): void { if (this.silence) clearTimeout(this.silence); if (this.limit) clearTimeout(this.limit); this.silence = this.limit = null; }

  /** `valid` is asked right before the command is sent. If it says no, the command is not sent. */
  request(cmd: string, slot = 1, prio: number = PRIO.user, valid?: () => boolean): Promise<string> {
    return new Promise((done, fail) => {
      if (!this.sock) { fail(new LinkError('Not connected')); return; }
      // eslint-disable-next-line no-control-regex
      if (/[^\x0b\x20-\xff]/.test(cmd)) { fail(new LinkError('The command contains a character that cannot be sent')); return; }
      if (`1;${slot};${cmd}`.length > 255) { fail(new LinkError(`Command is too long for the controller (${cmd.length} characters)`)); return; }
      const job: Job = { cmd, slot, prio, done, fail, sent: 0, valid };
      const i = this.queue.findIndex((q) => q.prio < prio);
      if (i < 0) this.queue.push(job); else this.queue.splice(i, 0, job);
      this.next();
    });
  }

  private next(): void {
    if (this.active || !this.sock) return;
    const j = this.queue.shift();
    if (!j) return;
    if (j.valid && !j.valid()) { j.fail(new LinkError('STOP was pressed before this command was sent')); this.next(); return; }
    this.active = j; this.buf = ''; j.sent = performance.now();
    this.limit = setTimeout(() => this.drop(new LinkError(`The controller did not answer "${j.cmd.slice(0, 20)}"`)), this.timeout);
    this.sock.write(`1;${j.slot};${j.cmd}\r`);
  }

  private receive(s: string): void {
    if (!this.active) return; // late data after a finished reply
    this.buf += s;
    if (this.silence) clearTimeout(this.silence);
    if (this.buf.endsWith('\r') || this.buf.endsWith('\r\n')) { this.finish(); return; }
    const enough = this.buf.startsWith('QeR') ? this.buf.length >= 7 : this.buf.length >= 3;
    if (enough) this.silence = setTimeout(() => this.finish(), SILENCE);
  }

  private finish(): void {
    const j = this.active!, reply = this.buf.replace(/[\r\n]+$/, '');
    this.active = null; this.buf = '';
    this.clearTimers();
    this.emit('traffic', { cmd: j.cmd, slot: j.slot, reply, ms: performance.now() - j.sent });
    if (/^qok/i.test(reply)) j.done(reply.slice(3));
    else if (/^qer/i.test(reply)) j.fail(new ControllerError(reply.slice(3), j.cmd));
    else { const e = new LinkError(`Unexpected reply "${reply.slice(0, 40)}"`); j.fail(e); this.drop(e); return; }
    this.next();
  }
}

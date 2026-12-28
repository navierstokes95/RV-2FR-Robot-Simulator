import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer as createHttp, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { extname, join, resolve, sep } from 'node:path';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { validName } from '../../packages/core/program.ts';
import type { Args, Screen } from '../../packages/host/host.ts';
import { Refused, SESSION_MS, type Auth, type Session } from './auth.ts';
import { Desk, TURN_MS, type Operator } from './operator.ts';
import { SCRIPT_HASH, signInPage } from './pages.ts';
import type { AddressBook, Robot, Robots } from './robots.ts';

export interface GatewayOptions {
  auth: Auth; robots: Robots;
  /** Address that people open. The gateway also answers on this PC itself, as localhost. */
  address: URL;
  /** Address of the website, the only one that may hand over a sign-in. */
  site: string;
  tls?: { key: string; cert: string };
  /** Folders with the built screens and the robot models. */
  dist: string; models: string;
  /** Simulated controllers, for trying out the gateway. */
  standIn?: boolean;
  /** Addresses that the administrator sets. Without it, those of `robots`. */
  addresses?: AddressBook;
  clock?: () => number;
}
/** One open window. It belongs to one robot, or to none (the overview). */
interface Win { id: number; ws: WebSocket; session: Session; screen: Screen; robot: Robot | null; /** Opened on this PC. */ station: boolean; heard: number; second: number; count: number }
interface Request { id: number; op: string; a?: Args; robot?: unknown }

/** After this silence the window counts as lost [ms]. */
export const SILENCE = 3000;
const DEAD = 30_000, RECHECK = 30_000, MAX_WINDOWS = 100, MAX_PER_PERSON = 8, MAX_PER_SECOND = 200;
/** What still works in an open window after the sign-in has ended. */
const ALWAYS = new Set(['stop', 'stopAll', 'jogEnd']);
/** What everybody may do in the window of a robot. Everything else needs an unlock. */
const WATCHING = new Set(['jogEnd', 'trace', 'pcList', 'pcRead', 'check', 'positions', 'ctlList']);
/** What an operator may do before it is certain which robot answers. */
const UNKNOWN = new Set(['connect', 'disconnect', 'confirmRobot', 'pcSave', 'limits', 'watch', 'log', 'ctlRead', 'compare']);
const NOT_REAL = 'You are not approved to operate a robot. Ask the administrator.';
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.stl': 'model/stl', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.json': 'application/json', '.wasm': 'application/wasm' };

/** Lets signed-in people watch the robots, and the unlocked ones operate one of them. */
export class Gateway {
  readonly desk: Desk;
  private readonly o: GatewayOptions;
  private readonly clock: () => number;
  private readonly wins = new Map<WebSocket, Win>();
  private readonly servers: Server[] = [];
  private readonly timers: ReturnType<typeof setInterval>[] = [];
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 1e6 });
  private readonly tries = new Map<string, { n: number; until: number }>();
  private readonly hosts: Set<string>;
  private readonly port: number;
  private readonly cookieName: string;
  private readonly keyName: string;
  private next = 1;
  private lobbyText = '';

  constructor(o: GatewayOptions) {
    this.o = o; this.clock = o.clock ?? Date.now;
    this.port = Number(o.address.port) || (o.tls ? 443 : 80);
    const end = o.address.port ? `:${o.address.port}` : '';
    this.hosts = new Set([o.address.host, `localhost${end}`, `127.0.0.1${end}`]);
    // Cookies are shared by all ports of an address, so the name includes the port.
    this.cookieName = `rv2fr_${this.port}`; this.keyName = `rv2fr_key_${this.port}`;
    this.desk = new Desk(o.robots.all.map((r) => r.set.id), (id, who, reason) => this.ended(id, who, reason), this.clock);
  }

  // --- Start and stop ---
  async start(): Promise<void> {
    await this.listen('127.0.0.1');
    this.timers.push(setInterval(() => this.beat(), 500), setInterval(() => this.pushLobby(), 200), setInterval(() => void this.recheck(), RECHECK));
  }
  /** Answers on one more address of this PC. */
  listen(host: string): Promise<void> {
    const handler = (q: IncomingMessage, r: ServerResponse): void => this.http(q, r);
    const s: Server = this.o.tls ? createHttps({ ...this.o.tls, minVersion: 'TLSv1.2' }, handler) as unknown as Server : createHttp(handler);
    s.maxConnections = 400; s.headersTimeout = 10_000; s.requestTimeout = 20_000;
    s.on('upgrade', (q, sock, head) => this.upgrade(q, sock, head));
    return new Promise((ok, fail) => {
      s.once('error', fail);
      s.listen(this.port, host, () => { s.off('error', fail); s.on('error', (e) => console.error(e.message)); this.servers.push(s); ok(); });
    });
  }
  async close(): Promise<void> {
    for (const t of this.timers) clearInterval(t);
    for (const w of this.wins.values()) w.ws.terminate();
    await Promise.all(this.servers.map((s) => { s.closeAllConnections(); return new Promise((ok) => s.close(ok)); }));
  }
  /** Something unexpected happened: nothing may go on moving. */
  async stopEverything(reason: string): Promise<void> {
    for (const r of this.o.robots.all) this.desk.end(r.set.id, reason);
    await this.stopAll();
  }

  // --- Turns ---
  private ended(id: number, who: Operator, reason: string): void {
    const r = this.o.robots.get(id);
    console.log(`${new Date().toISOString()}  ${r.set.name}: ${who.email} finished (${reason})`);
    r.endTurn(reason).catch((e: Error) => console.error(`${r.set.name} could not be stopped: ${e.message}`));
    for (const w of this.wins.values()) if (w.id === who.id) w.screen.send({ t: 'turn', robot: id, on: false, reason });
    this.pushLobby();
  }
  private async stopAll(): Promise<{ failed: string[] }> {
    const on = this.o.robots.all.filter((r) => r.host.link);
    const done = await Promise.allSettled(on.map((r) => r.stop()));
    return { failed: on.filter((_r, i) => done[i]!.status === 'rejected').map((r) => r.set.name) };
  }

  /** Twice a second: asks every window for a sign of life and ends what is over. */
  private beat(): void {
    const now = performance.now();
    this.desk.tick();
    for (const [ws, w] of this.wins) {
      const st = this.o.auth.status(w.session);
      if (st === 'gone') { this.gone(ws, 'Signed out'); ws.close(4401, 'Signed out'); continue; }
      if (st === 'expired') { this.desk.leave(w.id, 'The sign-in has ended'); if (w.robot?.host.live.has(w.screen)) w.robot.host.quiet(w.screen, 'The sign-in has ended'); }
      else if (!w.session.real) this.desk.leave(w.id, 'No longer approved to operate');
      const silent = now - w.heard, id = this.desk.operates(w.id);
      if (id !== null && silent > SILENCE) this.desk.end(id, 'The connection to the operator was lost');
      if (silent > DEAD) { ws.terminate(); continue; }
      if (ws.readyState === 1) ws.send('{"t":"ping"}');
    }
    this.o.auth.idle(new Set([...this.wins.values()].map((w) => w.session.id)));
    for (const [ip, t] of this.tries) if (t.until <= this.clock()) this.tries.delete(ip);
  }
  /** Asks the website's list again for everybody who has a window open. */
  async recheck(): Promise<void> {
    await Promise.all([...new Set([...this.wins.values()].map((w) => w.session))].map(async (s) => {
      if (!(await this.o.auth.recheck(s).catch((e: Error) => { console.error(e.message); return false; }))) return;
      for (const w of this.wins.values()) if (w.session === s) w.screen.send(this.me(w));
      this.beat();
    }));
  }

  // --- What the screens are told ---
  private me(w: Win): object {
    const s = w.session;
    return { t: 'me', email: s.email, admin: s.admin, real: s.real, expires: s.expires, window: w.id, station: w.station, robot: w.robot?.set.id ?? null, site: this.o.site, standIn: !!this.o.standIn, time: this.clock() };
  }
  private lobby(): object {
    return { t: 'lobby', robots: this.o.robots.all.map((r) => {
      const l = r.host.link, s = l?.status, id = r.set.id, op = this.desk.operator(id);
      return { id, name: r.set.name, colour: r.set.colour, connected: !!l?.client.connected, message: r.host.message, known: r.known, servo: !!s?.servo, program: s?.slots.find((x) => x.running)?.program ?? null, jogging: !!l?.jogging, estop: !!s?.estop, alarm: s?.alarm ? `${s.alarm.num}: ${s.alarm.text}` : null, operator: op && { id: op.id, email: op.email, until: op.until }, waiting: this.desk.waiting(id).map((p) => ({ id: p.id, email: p.email })) };
    }) };
  }
  private pushLobby(): void {
    const m = this.lobby(), text = JSON.stringify(m);
    if (text === this.lobbyText) return;
    this.lobbyText = text;
    for (const w of this.wins.values()) if (this.o.auth.status(w.session) === 'ok') w.screen.send(m);
  }

  // --- Requests from the screens ---
  /** Throws when this window may not make this request now. */
  private mayDo(w: Win, m: Request): void {
    const s = w.session, st = this.o.auth.status(s);
    if (st === 'gone' || (st === 'expired' && !ALWAYS.has(m.op))) throw new Error('Your sign-in has ended. Sign in again.');
    if (Object.hasOwn(this.free, m.op)) return;
    if (!w.robot || m.robot !== w.robot.set.id) throw new Error('This request belongs to another robot. Reload the page.');
    if (WATCHING.has(m.op)) return;
    if (!s.real) throw new Error(NOT_REAL);
    if (this.desk.operator(w.robot.set.id)?.id !== w.id) throw new Error(`You are watching ${w.robot.set.name}. Select Ask to operate first.`);
    if (!w.robot.known && !UNKNOWN.has(m.op) && !(m.op === 'servo' && !m.a?.on)) throw new Error(w.robot.host.link ? `First confirm on Connection that this is ${w.robot.set.name}` : 'Not connected to a controller');
    if (m.op === 'download' && String(m.a?.name).toUpperCase() === 'UBP' && !s.admin) throw new Error('Only the administrator can send UBP, because it holds the positions of this station');
  }
  /** Requests that need no unlock. Each one makes its own checks. */
  private readonly free: Record<string, (a: Args, w: Win) => unknown> = {
    stop: (a) => this.o.robots.get(a.robot).stop(),
    stopAll: () => this.stopAll(),
    ask: (_a, w) => {
      if (!w.robot) throw new Error('Open a robot first');
      if (!w.session.real) throw new Error(NOT_REAL);
      this.desk.ask(w.robot.set.id, { id: w.id, email: w.session.email });
      this.pushLobby();
    },
    finish: (_a, w) => { this.desk.leave(w.id, 'Finished'); this.pushLobby(); },
    unlock: (a, w) => {
      this.instructor(w);
      if (a.confirm !== true) throw new Error('Check the station first and confirm it');
      const minutes = a.minutes, most = TURN_MS / 60_000;
      if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > most) throw new Error(`Choose a time from 1 to ${most} minutes`);
      const r = this.o.robots.get(a.robot), p = [...this.wins.values()].find((x) => x.id === a.person);
      if (!p || !p.session.real || performance.now() - p.heard > SILENCE || this.o.auth.status(p.session) !== 'ok') throw new Error('This person is no longer waiting');
      this.desk.unlock(r.set.id, p.id, minutes * 60_000, p.session.expires);
      console.log(`${new Date().toISOString()}  ${r.set.name}: unlocked for ${p.session.email} by ${w.session.email}, ${minutes} min`);
      p.screen.send({ t: 'turn', robot: r.set.id, on: true, reason: '' });
      this.pushLobby();
    },
    lock: (a, w) => { this.instructor(w); this.desk.end(this.o.robots.get(a.robot).set.id, 'Locked by the instructor'); },
    addresses: (_a, w) => this.book(w).list(),
    setAddresses: (a, w) => {
      const b = this.book(w);
      b.change(a.list);
      console.log(`${new Date().toISOString()}  Addresses${b.list().later ? ' for the real robots' : ''} set by ${w.session.email}: ${b.list().robots.map((r) => `${r.name} ${r.host}:${r.port}`).join(', ')}`);
    },
    siteList: (_a, w) => this.o.auth.programs(w.session),
    siteRead: (a, w) => { if (!validName(String(a.name))) throw new Error('Bad program name'); return this.o.auth.program(w.session, String(a.name).toUpperCase()); },
  };
  private book(w: Win): AddressBook {
    if (!w.session.admin) throw new Error('Only the administrator can see and change the addresses');
    return this.o.addresses ?? this.o.robots;
  }
  private instructor(w: Win): void {
    if (!w.station) throw new Error('This works only on the robot PC, where you can see the robots');
    if (!w.session.real) throw new Error(NOT_REAL);
  }
  /** Requests of the operator that concern more than the connected robot itself. */
  private readonly turn: Record<string, (a: Args, r: Robot) => unknown> = {
    connect: (a, r) => { if (a.confirm !== true) throw new Error('Connecting to the real robot needs your confirmation'); return this.o.robots.connect(r); },
    disconnect: (_a, r) => r.disconnect(),
    confirmRobot: (a, r) => { if (a.confirm !== true) throw new Error('Confirm that you checked the robot'); r.confirmKnown(); },
  };
  private async request(w: Win, m: Request): Promise<void> {
    const own = Object.hasOwn(this.free, m.op) ? () => this.free[m.op]!({ robot: m.robot, ...m.a }, w) : Object.hasOwn(this.turn, m.op) ? () => this.turn[m.op]!(m.a ?? {}, w.robot!) : null;
    if (!own && w.robot) { await w.robot.host.handle(w.screen, m, () => this.mayDo(w, m)); return; }
    try {
      this.mayDo(w, m);
      if (!own) throw new Error('Unknown request');
      w.screen.send({ t: 'reply', id: m.id, ok: true, r: (await own()) ?? null });
    } catch (e) { w.screen.send({ t: 'reply', id: m.id, ok: false, e: (e as Error).message }); }
  }

  // --- Windows ---
  private upgrade(q: IncomingMessage, sock: Duplex, head: Buffer): void {
    sock.on('error', () => sock.destroy());
    const s = this.sameOrigin(q) ? this.session(q) : null, u = new URL(q.url ?? '/', 'http://x');
    const mine = [...this.wins.values()].filter((w) => w.session.email === s?.email).length;
    const code = !s || u.pathname !== '/ws' ? '401 Unauthorized' : this.wins.size >= MAX_WINDOWS || mine >= MAX_PER_PERSON ? '429 Too Many Requests' : null;
    if (code) { sock.end(`HTTP/1.1 ${code}\r\nConnection: close\r\n\r\n`); return; }
    this.wss.handleUpgrade(q, sock, head, (ws) => this.join(ws, q, s!, u.searchParams.get('robot')));
  }
  private join(ws: WebSocket, q: IncomingMessage, session: Session, id: string | null): void {
    const robot = this.o.robots.all.find((r) => String(r.set.id) === id) ?? null, from = plain(q.socket.remoteAddress);
    // Live data is skipped for a screen that cannot keep up. Answers are not.
    const screen: Screen = { send: (m) => { if (ws.readyState === 1 && (!LIVE.has((m as { t: string }).t) || ws.bufferedAmount < 2e6)) ws.send(JSON.stringify(m)); } };
    // Only a connection that starts on this PC has the same address at both ends.
    const w: Win = { id: this.next++, ws, session, screen, robot, station: from === '127.0.0.1' || from === plain(q.socket.localAddress), heard: performance.now(), second: 0, count: 0 };
    this.wins.set(ws, w);
    screen.send(this.me(w)); screen.send(this.lobby());
    robot?.host.join(screen);
    ws.on('message', (d) => {
      const now = performance.now();
      w.heard = now;
      if (now - w.second > 1000) { w.second = now; w.count = 0; }
      if (++w.count > MAX_PER_SECOND) { ws.close(1008, 'Too many requests'); this.gone(ws, 'Too many requests'); return; }
      let m: Request & { t?: string };
      try { m = JSON.parse(String(d)); if (typeof m !== 'object' || !m) throw new Error(); } catch { ws.close(1007); return; }
      if (m.t !== 'pong' && this.wins.has(ws)) void this.request(w, { id: m.id, op: String(m.op), a: m.a, robot: m.robot });
    });
    const gone = (): void => this.gone(ws, 'The window was closed or lost its connection');
    ws.on('close', gone); ws.on('error', gone);
  }
  private gone(ws: WebSocket, reason: string): void {
    const w = this.wins.get(ws);
    if (!w) return;
    this.wins.delete(ws);
    this.desk.leave(w.id, reason);
    w.robot?.host.leave(w.screen, reason);
    this.pushLobby();
  }

  // --- Pages ---
  private known(q: IncomingMessage): boolean { return this.hosts.has((q.headers.host ?? '').toLowerCase()); }
  /** Other websites open in the browser must not be able to reach the robots. */
  private sameOrigin(q: IncomingMessage): boolean { return this.known(q) && q.headers.origin === `${this.o.tls ? 'https' : 'http'}://${q.headers.host}`; }
  private cookie(q: IncomingMessage, name: string): string | undefined { return q.headers.cookie?.split(/; */).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1); }
  private setCookie(name: string, value: string, path: string, ms: number): string { return `${name}=${value}; Path=${path}; Max-Age=${Math.floor(ms / 1000)}; HttpOnly; SameSite=Lax${this.o.tls ? '; Secure' : ''}`; }
  private session(q: IncomingMessage): Session | null { return this.o.auth.find(this.cookie(q, this.cookieName)); }
  /** Limits how often one PC can try to sign in. */
  private tooMany(q: IncomingMessage): boolean {
    const ip = q.socket.remoteAddress ?? '', t = this.tries.get(ip) ?? { n: 0, until: this.clock() + 5 * 60_000 };
    this.tries.set(ip, t);
    return ++t.n > 60;
  }
  private http(q: IncomingMessage, r: ServerResponse): void {
    r.setHeader('x-content-type-options', 'nosniff'); r.setHeader('x-frame-options', 'DENY'); r.setHeader('referrer-policy', 'no-referrer');
    const end = (code: number, text: string): void => { r.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }).end(text); };
    if (!this.known(q)) return end(403, 'Unknown address');
    let path: string;
    try { path = decodeURIComponent(new URL(q.url!, 'http://x').pathname); } catch { return end(400, 'Bad address'); }
    const post = path === '/auth/logout' || path === '/auth/finish';
    if (post ? q.method !== 'POST' : q.method !== 'GET' && q.method !== 'HEAD') return end(405, 'Not allowed');
    if (post && !this.sameOrigin(q)) return end(403, 'Not allowed');
    const s = this.session(q);
    if (path === '/auth/' || (path === '/' && !s)) return this.signIn(q, r, s, end);
    if (path === '/auth/me') { r.writeHead(s ? 200 : 401, { 'content-type': TYPES['.json'], 'cache-control': 'no-store' }).end(JSON.stringify(s && { email: s.email })); return; }
    if (path === '/auth/finish') { this.finish(q, r, s, end).catch((e: Error) => { if (!(e instanceof Refused)) console.error(e.message); if (!r.headersSent) end(403, e instanceof Refused ? e.message : 'The sign-in failed. See the program window.'); }); return; }
    if (path === '/auth/logout') {
      if (s) { this.o.auth.end(s); this.beat(); }
      r.writeHead(204, { 'set-cookie': this.setCookie(this.cookieName, '', '/', 0) }).end();
      return;
    }
    if (!s) return end(401, 'Sign in first');
    const model = path.startsWith('/robot/'), base = model ? this.o.models : this.o.dist;
    const file = resolve(base, '.' + (model ? path.slice(6) : path === '/' ? '/index.html' : path));
    if (!file.startsWith(base + sep) || !existsSync(file) || !statSync(file).isFile()) return end(404, path === '/' ? 'Run "npm run build" first' : 'Not found');
    r.writeHead(200, { 'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', 'cross-origin-opener-policy': 'same-origin', 'cache-control': path.startsWith('/assets/') ? 'private, max-age=31536000' : 'no-store' });
    createReadStream(file).pipe(r);
  }
  private signIn(q: IncomingMessage, r: ServerResponse, s: Session | null, end: (code: number, text: string) => void): void {
    if (this.tooMany(q)) return end(429, 'Too many attempts from this PC. Wait five minutes.');
    const key = this.o.auth.begin();
    r.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': 'no-store', 'set-cookie': this.setCookie(this.keyName, key, '/auth/', 600_000), 'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; script-src ${SCRIPT_HASH}; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` });
    r.end(signInPage({ site: this.o.site, key, signed: !!s }));
  }
  private async finish(q: IncomingMessage, r: ServerResponse, old: Session | null, end: (code: number, text: string) => void): Promise<void> {
    if (this.tooMany(q)) return end(429, 'Too many attempts from this PC. Wait five minutes.');
    let text = '';
    for await (const d of q) { text += d; if (text.length > 20_000) return end(413, 'Too large'); }
    let b: { key?: unknown; token?: unknown; refresh?: unknown };
    try { b = JSON.parse(text); if (typeof b !== 'object' || !b) throw new Error(); } catch { return end(400, 'Bad request'); }
    const fresh = await this.o.auth.finish(b.key, this.cookie(q, this.keyName), b.token, b.refresh, old);
    if (fresh && old) { this.o.auth.end(old); this.beat(); } // somebody else sits here now
    for (const w of this.wins.values()) if (!fresh && w.session === old) w.screen.send(this.me(w));
    r.writeHead(204, { 'set-cookie': [this.setCookie(this.cookieName, fresh ?? this.cookie(q, this.cookieName)!, '/', SESSION_MS), this.setCookie(this.keyName, '', '/auth/', 0)] }).end();
  }
}
const LIVE = new Set(['status', 'station', 'traffic']);
const plain = (ip: string | undefined): string => (ip ?? '').replace(/^::ffff:/, '');
export const paths = (root: string, dist = join(root, 'apps', 'web', 'dist')): { dist: string; models: string; originals: string } => ({ dist: resolve(dist), models: join(root, 'assets', 'rv2fr'), originals: join(root, 'programs', 'backup') });

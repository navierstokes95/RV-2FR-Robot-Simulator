import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, statSync, type WriteStream } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import { compile } from '../../packages/basic/parser.ts';
import { VirtualController } from '../../packages/controller/controller.ts';
import { ControllerServer } from '../../packages/controller/server.ts';
import { D2R } from '../../packages/core/kinematics.ts';
import { formatValue, parseProgram, untaught, type JntValue, type PosValue, type ProgramFile } from '../../packages/core/program.ts';
import { compare, RobotLink, type Stages, type Target } from '../../packages/link/link.ts';
import type { JogMode } from '../../packages/link/limits.ts';
import type { Colour } from '../../packages/station/station.ts';
import { Auth, Refused, SESSION_MS, type Session } from './auth.ts';
import { setupPage, signInPage } from './pages.ts';
import { Folder, stamp, writeSafe } from './store.ts';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const DATA = resolve(process.env.RV2FR_DATA ?? join(ROOT, 'data'));
const PORT = Number(process.env.RV2FR_PORT ?? 4380);
/** Only for automated tests: lets the "real" target reach this PC. */
const TEST_REAL = process.env.RV2FR_TEST_REAL === '1';
const HOST = '127.0.0.1';

const originals = join(ROOT, 'programs', 'backup');
const pc = new Folder(join(DATA, 'programs'), originals);
const virtualStore = new Folder(join(DATA, 'virtual'), originals);
const backups = { virtual: new Folder(join(DATA, 'backups', 'virtual-controller')), real: new Folder(join(DATA, 'backups', 'real-controller')), pc: new Folder(join(DATA, 'backups', 'pc')) };
mkdirSync(join(DATA, 'logs'), { recursive: true });
const auth = new Auth(DATA);

// --- Virtual controller, running in real time ---
const read = (f: Folder): ProgramFile[] => f.names().map((n) => f.read(n));
const vc = new VirtualController(read(virtualStore), undefined, parseProgram('UBP', readFileSync(join(originals, 'UBP.prg'), 'latin1')));
vc.onStore = (_n, f) => { if (f) virtualStore.store(f); };
const server = new ControllerServer(vc);
const virtualPort = await server.listen(Number(process.env.RV2FR_VIRTUAL_PORT ?? 10001)).catch(() => server.listen(0));
let simSpeed = 1;
let last = performance.now();
setInterval(() => {
  const now = performance.now();
  let lag = Math.min(now - last, 100);
  last = now;
  // Faster simulation only while a program runs, so that jogging feels like the real robot.
  if (vc.running) lag *= simSpeed;
  carry += lag;
  for (; carry >= 5; carry -= 5) vc.tick(0.005);
}, 5);
let carry = 0;

// --- Connection to the chosen controller ---
interface StageRecord { passed: boolean; date: string; note: string }
const stageFile = join(DATA, 'stages.json');
const stageLog: Record<keyof Stages, StageRecord | null> = existsSync(stageFile) ? JSON.parse(readFileSync(stageFile, 'utf8')) : { A: null, B: null, C: null };
const stages: Stages = { A: !!stageLog.A?.passed, B: !!stageLog.B?.passed, C: !!stageLog.C?.passed };
const known = new Set([...pc.names(), ...virtualStore.names()]);
let link: RobotLink | null = null;
let address = { host: '192.168.0.20', port: 10001 };
let connecting = false;
let message = '';
let jogOwner: WebSocket | null = null;
let limits = { minZ: 40, jointMargin: 3 };
let watch: RobotLink['watch'] = [{ name: 'M_SILCNT', cls: 'M' }, { name: 'M_BLKCNT', cls: 'M' }, { name: 'M_RETURN', cls: 'M' }, { name: 'M_EDGEDIR', cls: 'M' }, { name: 'P_EDGEPOS', cls: 'P' }];
let csv: { file: WriteStream; path: string; rows: number } | null = null;

/** Screens that get live data. */
const clients = new Set<WebSocket>();
/** Everyone who is connected. After 12 hours a screen leaves `clients` but stays here, so that its STOP still works. */
const signedIn = new Map<WebSocket, Session>();
const send = (to: Iterable<WebSocket>, m: object): void => { const s = JSON.stringify(m); for (const c of to) if (c.readyState === 1 && c.bufferedAmount < 2e6) c.send(s); };
const push = (m: object): void => send(clients, m);
const state = (): object => ({
  t: 'state', target: link?.target ?? null, connected: !!link?.client.connected, connecting, message, info: link?.info ?? {}, address, virtualPort, stages, stageLog,
  speedCap: link?.speedCap ?? 100, limits, watch, simSpeed, logging: csv ? { path: relative(ROOT, csv.path), rows: csv.rows } : null,
});
const pushState = (): void => send(signedIn.keys(), state());

async function connect(target: Target, host: string, port: number): Promise<void> {
  if (connecting) throw new Error('A connection attempt is already running');
  connecting = true; message = ''; pushState();
  try {
    await drop();
    const l = new RobotLink(target, stages, async (f, t) => relative(ROOT, backups[t].backup(f)));
    l.limits = limits; l.watch = watch;
    l.on('traffic', (x: { cmd: string; slot: number; reply: string; ms: number }) => { if (trace.size) for (const c of trace) if (c.readyState === 1) c.send(JSON.stringify({ t: 'traffic', ...x, ms: Math.round(x.ms * 10) / 10, time: Date.now() })); });
    l.on('status', (s: object) => { push({ t: 'status', ...s }); logRow(l); });
    l.on('jog', (reason: string) => { if (jogOwner) { jogOwner = null; } push({ t: 'jog', reason }); });
    l.on('progress', (p: object) => push({ t: 'progress', ...p }));
    l.on('problem', (e: Error) => push({ t: 'problem', text: e.message }));
    l.on('close', (e: Error | null) => { if (link === l) { link = null; message = e?.message ?? ''; pushState(); } });
    await l.connect(host, port);
    link = l;
    await l.poll();
    l.startPolling(100);
  } catch (e) { link?.client.close(); link = null; message = (e as Error).message; throw e; } finally { connecting = false; pushState(); }
}
async function drop(): Promise<void> { const l = link; if (l) { await l.disconnect(); link = null; } }
const robot = (): RobotLink => { if (!link) throw new Error('Not connected to a controller'); return link; };
const virtual = (): VirtualController => { if (link?.target === 'real') throw new Error('Only possible with the virtual controller'); return vc; };

function logRow(l: RobotLink): void {
  const s = l.status;
  if (!csv || !s) return;
  const n = (v: number): string => v.toFixed(2);
  csv.file.write([new Date(s.time).toISOString(), l.target, ...s.joints.map(n), ...s.pose.map(n), s.override, s.servo ? 1 : 0, s.slots[0]?.program ?? '', s.slots[0]?.line ?? '', s.inputs[0]!.toString(16).padStart(4, '0'), s.outputs[0]!.toString(16).padStart(4, '0'), s.alarm?.num ?? ''].join(',') + '\r\n');
  csv.rows++;
}

// --- What the screens can ask for ---
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Args = any;
const trace = new Set<WebSocket>();
const admin = (ws: WebSocket): void => { if (!auth.isAdmin(signedIn.get(ws)?.email ?? '')) throw new Error('Only the administrator can do this'); };
/** What still works in an open window after the sign-in has ended. */
const ALWAYS = new Set(['stop', 'jogEnd']);
const ops: Record<string, (a: Args, ws: WebSocket) => unknown> = {
  connect: (a) => {
    if (a.target === 'virtual') return connect('virtual', HOST, virtualPort); // never an address from the screen
    if (a.target !== 'real') throw new Error('Unknown target');
    if (a.confirm !== true) throw new Error('Connecting to the real robot needs your confirmation');
    const host = String(a.host).trim(), port = Number(a.port);
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.split('.').some((x) => Number(x) > 255)) throw new Error('Enter the IP address of the controller, for example 192.168.0.20');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Enter a port number from 1 to 65535');
    if (/^(127\.|0\.)/.test(host) && !TEST_REAL) throw new Error('This address is this PC. Choose Virtual to use the simulator.');
    address = { host, port };
    return connect('real', host, port);
  },
  disconnect: async () => { await drop(); message = ''; pushState(); },
  trace: (a, ws) => { if (a.on) trace.add(ws); else trace.delete(ws); },
  stop: () => robot().stop(),
  servo: (a) => robot().servo(!!a.on, a.confirm),
  resetAlarm: () => robot().resetAlarm(),
  resetProgram: () => robot().resetProgram(),
  run: (a) => robot().run(String(a.name ?? ''), !!a.cycle, a.confirm),
  override: (a) => robot().setOverride(Number(a.value)),
  cap: (a) => { robot().raiseCap(Number(a.value), a.confirm); pushState(); },
  output: (a) => robot().output(Number(a.n), !!a.on, a.confirm),
  hand: (a) => robot().hand(!!a.open, a.confirm),
  tool: (a) => robot().setTool(Number(a.n)),
  jog: async (a, ws) => {
    const l = robot();
    if (l.jogging && jogOwner !== ws) throw new Error('Another window is jogging');
    jogOwner = ws;
    await l.jogStart(a.mode as JogMode, a.dir);
  },
  jogEnd: (_a, ws) => { if (jogOwner === ws) return link?.jogEnd(); },
  step: (a) => robot().jogStep(a.mode as JogMode, a.dir, a.size === 'low' ? 'low' : 'high'),
  limits: (a) => {
    const z = Number(a.minZ);
    if (!(z >= 0 && z <= 600)) throw new Error('The minimum height must be 0 to 600 mm');
    limits = { ...limits, minZ: z };
    if (link) link.limits = limits;
    pushState();
  },
  watch: (a) => {
    watch = (a.list as string[]).slice(0, 20).map((n) => { if (!/^[A-Za-z]\w{0,30}$/.test(n)) throw new Error(`"${n}" is not a variable name`); const c = n[0]!.toUpperCase(); return { name: n.toUpperCase(), cls: c === 'P' || c === 'J' || c === 'C' ? c : 'M' }; });
    if (link) link.watch = watch;
    pushState();
  },
  stage: (a) => {
    const s = a.stage as keyof Stages;
    if (!['A', 'B', 'C'].includes(s)) throw new Error('Unknown stage');
    if (a.passed) {
      if (link?.target !== 'real' || !link.client.connected) throw new Error('Connect to the real robot first');
      if ((s === 'B' && !stages.A) || (s === 'C' && !stages.B)) throw new Error('Pass the stage before this one first');
      if (a.confirm !== true) throw new Error('Confirm that all tests of this stage were done');
      stages[s] = true;
      stageLog[s] = { passed: true, date: new Date().toISOString(), note: String(a.note ?? '').slice(0, 500) };
    } else for (const x of ['A', 'B', 'C'] as const) if (x >= s) { stages[x] = false; if (stageLog[x]) stageLog[x] = { ...stageLog[x]!, passed: false }; } // later stages depend on it
    if (link && !stages.C) link.speedCap = Math.min(link.speedCap, link.target === 'real' ? 10 : 100);
    writeSafe(stageFile, JSON.stringify(stageLog, null, 2));
    pushState();
  },

  // Programs
  pcList: () => pc.names().map((n) => ({ name: n, lines: pc.read(n).lines.length })),
  pcRead: (a) => pc.text(a.name),
  pcSave: (a) => {
    const f = parseProgram(a.name, String(a.text)); // refuses text that is not a program
    if (pc.has(a.name)) backups.pc.backup(pc.read(a.name));
    pc.store(f); known.add(f.name);
  },
  check: (a) => { try { const f = parseProgram('CHECK', String(a.text)); compile(a.name, f.lines); return null; } catch (e) { return { line: (e as { line?: number }).line ?? 0, text: (e as Error).message }; } },
  ctlList: async (a) => { for (const n of (a.extra as string[] | undefined) ?? []) known.add(n.toUpperCase()); return robot().list([...known]); },
  ctlRead: async (a) => { const f = await robot().read(a.name); return [...f.lines, ...f.positions.map((p) => `${p.name}=${p.raw}`)].join('\r\n') + '\r\n'; },
  upload: async (a) => {
    const f = await robot().read(a.name);
    const old = pc.has(a.name) ? relative(ROOT, backups.pc.backup(pc.read(a.name))) : null;
    pc.store(f);
    return { name: f.name, lines: f.lines.length, positions: f.positions.length, backup: old };
  },
  download: (a) => robot().write(pc.read(a.name)),
  compare: async (a) => compare(pc.read(a.name), await robot().read(a.name)),
  positions: (a) => { const f = pc.read(a.program); return { saved: f.positions.map((p) => p.name), untaught: untaught(f) }; },
  teach: (a) => {
    const l = robot(), s = l.status, f = pc.read(a.program), fresh = untaught(f).find((n) => n === a.position);
    let p = f.positions.find((x) => x.name === a.position);
    if (!s || Date.now() - s.time > 1000) throw new Error('The robot position is not up to date');
    if (!p && !fresh) throw new Error('Position not found');
    backups.pc.backup(f);
    const joint = p ? p.value.t === 'J' : /^j/i.test(fresh!);
    const v: PosValue | JntValue = joint ? { t: 'J', v: s.joints.map((x) => x * D2R) } : { t: 'P', v: s.pose.map((x, i) => (i > 2 ? x * D2R : x)), fl1: s.flags[0], fl2: s.flags[1] };
    const raw = formatValue(v);
    if (p) { p.value = v; p.raw = raw; } else f.positions.push(p = { name: fresh!, raw, value: v });
    pc.store(f);
    return raw;
  },

  // CSV log
  log: (a) => {
    if (a.on && !csv) {
      const path = join(DATA, 'logs', `${stamp()}.csv`);
      csv = { file: createWriteStream(path), path, rows: 0 };
      csv.file.write('time,target,J1,J2,J3,J4,J5,J6,X,Y,Z,A,B,C,override,servo,program,line,inputs_0_15_hex,outputs_0_15_hex,alarm\r\n');
    } else if (!a.on && csv) { csv.file.end(); csv = null; }
    pushState();
  },

  // Approved emails
  users: (_a, ws) => { admin(ws); return auth.list(); },
  userAdd: (a, ws) => { admin(ws); auth.add(a.email); },
  userRemove: (a, ws) => { admin(ws); auth.remove(a.email); checkSessions(); },

  // Virtual station
  load: (a) => { if (!['red', 'silver', 'black'].includes(a.colour)) throw new Error('Unknown colour'); virtual().station.load(a.colour as Colour, !!a.defective); },
  button: (a) => { const b = virtual().station.buttons; if (!(a.name in b)) throw new Error('Unknown button'); b[a.name as keyof typeof b] = !!a.on; },
  estop: (a) => virtual().setEstop(!!a.on),
  key: (a) => virtual().setKey(a.pos === 'MANUAL' ? 'MANUAL' : 'AUTO'),
  nextStation: (a) => { if (!['auto', 'free', 'busy'].includes(a.mode)) throw new Error('Unknown mode'); virtual().station.nextStation = a.mode; },
  refill: (a) => { const s = virtual().station; if (a.what === 'pistons') s.fillPistons(); else if (a.what === 'springs') s.fillSprings(); else s.fillCovers(); },
  empty: (a) => virtual().station.emptyMagazine(a.what === 'springs' ? 'spring' : 'cover'),
  badCover: () => virtual().station.badCover(),
  clear: () => virtual().station.clear(),
  forceInput: (a) => { const f = virtual().station.forced, n = Number(a.n); if (!Number.isInteger(n) || n < 0 || n > 915) throw new Error('Bad input number'); if (a.value === null) f.delete(n); else f.set(n, a.value ? 1 : 0); },
  simSpeed: (a) => { if (![1, 2, 5, 10].includes(a.value)) throw new Error('Unknown speed'); simSpeed = a.value; pushState(); },
};

setInterval(() => {
  if (!clients.size || link?.target === 'real') return;
  push({ t: 'station', joints: vc.jointsDeg().map((v) => Math.round(v * 1000) / 1000), estop: vc.estop, key: vc.key, forced: [...vc.station.forced], ...vc.station.snapshot() });
}, 33);

// --- Web server for this PC only ---
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.stl': 'model/stl', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.json': 'application/json', '.wasm': 'application/wasm' };
const local = (h: string | undefined): boolean => /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(h ?? '');
const sameOrigin = (q: IncomingMessage): boolean => { try { return local(q.headers.host) && local(new URL(q.headers.origin ?? '').host); } catch { return false; } };
// Cookies are shared by all ports of localhost, so the name includes the port.
const COOKIE = `rv2fr_${PORT}`, LOGIN_COOKIE = `rv2fr_login_${PORT}`;
const cookie = (q: IncomingMessage, name: string): string | undefined => q.headers.cookie?.split(/; */).find((c) => c.startsWith(name + '='))?.slice(name.length + 1);
const setCookie = (name: string, value: string, path: string, ms: number): string => `${name}=${value}; Path=${path}; Max-Age=${Math.floor(ms / 1000)}; HttpOnly; SameSite=Lax`;
const session = (q: IncomingMessage): Session | null => auth.find(cookie(q, COOKIE));
const me = (s: Session): object => ({ email: s.email, admin: auth.isAdmin(s.email), expires: s.expires });
const html = (r: ServerResponse, code: number, body: string): void => { r.writeHead(code, { 'content-type': TYPES['.html'], 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'" }).end(body); };
const go = (r: ServerResponse, to: string, cookies: string[] = []): void => { r.writeHead(302, { location: to, 'cache-control': 'no-store', 'set-cookie': cookies }).end(); };
const signInOrSetup = (r: ServerResponse): void => { const p = auth.setupProblem(); html(r, 200, p ? setupPage(p) : signInPage()); };
async function authPath(path: string, q: IncomingMessage, r: ServerResponse): Promise<void> {
  if (path === '/auth/') { if (session(q)) go(r, '/'); else signInOrSetup(r); }
  else if (path === '/auth/me') { const s = session(q); r.writeHead(s ? 200 : 401, { 'content-type': TYPES['.json'], 'cache-control': 'no-store' }).end(JSON.stringify(s && me(s))); }
  else if (path === '/auth/login') {
    try { const l = auth.begin(`http://${q.headers.host}/auth/callback`); go(r, l.url, [setCookie(LOGIN_COOKIE, l.state, '/auth/', 600_000)]); } catch (e) { if (!(e instanceof Refused)) throw e; signInOrSetup(r); }
  } else if (path === '/auth/callback') {
    try {
      const fresh = await auth.finish(new URL(q.url!, 'http://localhost').searchParams, cookie(q, LOGIN_COOKIE));
      const old = session(q);
      if (old) { auth.end(old); checkSessions(); } // other windows reconnect with the new sign-in
      go(r, '/', [setCookie(COOKIE, fresh, '/', SESSION_MS), setCookie(LOGIN_COOKIE, '', '/auth/', 0)]);
    } catch (e) { if (!(e instanceof Refused)) throw e; html(r, 403, signInPage(e.message)); }
  } else if (path === '/auth/logout') {
    const s = session(q);
    if (s) { auth.end(s); checkSessions(); }
    r.writeHead(204, { 'set-cookie': setCookie(COOKIE, '', '/', 0) }).end();
  } else r.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
}
const http = createServer((q, r) => {
  const end = (code: number, text: string): void => { r.writeHead(code, { 'content-type': 'text/plain' }).end(text); };
  if (!local(q.headers.host)) return end(403, 'Only from this PC');
  let path: string;
  try { path = decodeURIComponent(new URL(q.url!, 'http://localhost').pathname); } catch { return end(400, 'Bad address'); }
  if (path === '/auth/logout' ? q.method !== 'POST' : q.method !== 'GET' && q.method !== 'HEAD') return end(405, 'Not allowed');
  if (q.method === 'POST' && !sameOrigin(q)) return end(403, 'Not allowed');
  if (path.startsWith('/auth/')) { authPath(path, q, r).catch((e: Error) => { console.error(e.message); if (!r.headersSent) end(500, 'The sign-in failed. See the program window.'); }); return; }
  if (!session(q)) { if (path === '/') signInOrSetup(r); else end(401, 'Sign in first'); return; }
  const base = path.startsWith('/robot/') ? join(ROOT, 'assets', 'rv2fr') : join(ROOT, 'apps', 'web', 'dist');
  const file = resolve(base, '.' + (path.startsWith('/robot/') ? path.slice(6) : path === '/' ? '/index.html' : path));
  if (!file.startsWith(base + sep) || !existsSync(file) || !statSync(file).isFile()) return end(404, path === '/' ? 'Run "npm run build" first' : 'Not found');
  r.writeHead(200, { 'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'cache-control': path.startsWith('/assets/') ? 'private, max-age=31536000' : 'no-store' });
  createReadStream(file).pipe(r);
});
// Other web sites open in the browser must not be able to reach the robot.
const wss = new WebSocketServer({ server: http, path: '/ws', maxPayload: 4e6, verifyClient: (i: { req: IncomingMessage }) => sameOrigin(i.req) && !!session(i.req) });
/** Ends what a screen was doing: live data, a jog, buttons held on the virtual panel. */
function leave(ws: WebSocket, reason: string): void {
  clients.delete(ws); trace.delete(ws);
  if (jogOwner === ws) { jogOwner = null; void link?.jogEnd(reason); }
  // Buttons on the virtual panel spring back when their screen closes.
  if (!clients.size) { vc.station.buttons.start = vc.station.buttons.reset = vc.station.buttons.stop = false; }
}
/** Closes the windows of people who signed out or were removed, and limits those whose 12 hours are over. */
function checkSessions(): void {
  for (const [ws, s] of signedIn) {
    const st = auth.status(s);
    if (st === 'gone') { signedIn.delete(ws); leave(ws, 'Signed out'); ws.close(4401, 'Signed out'); }
    else if (st === 'expired' && clients.has(ws)) leave(ws, 'The sign-in has ended');
  }
}
setInterval(checkSessions, 1000);
wss.on('connection', (ws, q) => {
  const s = session(q);
  if (!s) { ws.close(4401, 'Signed out'); return; }
  signedIn.set(ws, s); clients.add(ws);
  ws.send(JSON.stringify({ t: 'me', ...me(s) }));
  ws.send(JSON.stringify(state()));
  ws.on('message', async (d) => {
    let id: number | undefined;
    try {
      const m = JSON.parse(String(d)) as { id: number; op: string; a?: Args };
      id = m.id;
      const st = signedIn.has(ws) ? auth.status(s) : 'gone';
      if (st === 'gone' || (st === 'expired' && !ALWAYS.has(m.op))) throw new Error('Your sign-in has ended. Sign in again.');
      if (!Object.hasOwn(ops, m.op)) throw new Error('Unknown request');
      ws.send(JSON.stringify({ t: 'reply', id, ok: true, r: (await ops[m.op]!(m.a ?? {}, ws)) ?? null }));
    } catch (e) { ws.send(JSON.stringify({ t: 'reply', id, ok: false, e: (e as Error).message })); }
  });
  const gone = (): void => { signedIn.delete(ws); leave(ws, 'The screen was closed'); };
  ws.on('close', gone); ws.on('error', gone);
});
const failed = (e: NodeJS.ErrnoException): void => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is in use. Is the simulator already running?` : e.code === 'EACCES' ? `Windows does not allow port ${PORT}.` : e.message);
  console.error('To use another port, set RV2FR_PORT, for example: $env:RV2FR_PORT = 4390; npm start');
  process.exit(1);
};
http.on('error', failed); wss.on('error', failed);
http.listen(PORT, HOST, () => {
  console.log(`RV-2FR simulator: http://localhost:${PORT}`);
  if (auth.setupProblem()) console.log('Sign-in is not set up yet. Open the address above to see what to do.');
  console.log(`Virtual controller: ${HOST}:${virtualPort}`);
  connect('virtual', HOST, virtualPort).catch((e: Error) => console.error(e.message));
});

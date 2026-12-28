import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import { VirtualController } from '../../packages/controller/controller.ts';
import { ControllerServer } from '../../packages/controller/server.ts';
import { parseProgram, type ProgramFile } from '../../packages/core/program.ts';
import { Host, type Args, type Screen } from '../../packages/host/host.ts';
import { RClient } from '../../packages/link/client.ts';
import type { Stages } from '../../packages/link/link.ts';
import { tcp } from '../../packages/link/tcp.ts';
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

// --- Virtual controller and its Ethernet server ---
const read = (f: Folder): ProgramFile[] => f.names().map((n) => f.read(n));
const vc = new VirtualController(read(virtualStore), undefined, parseProgram('UBP', readFileSync(join(originals, 'UBP.prg'), 'latin1')));
vc.onStore = (_n, f) => { if (f) virtualStore.store(f); };
const server = new ControllerServer(vc);
const virtualPort = await server.listen(Number(process.env.RV2FR_VIRTUAL_PORT ?? 10001)).catch(() => server.listen(0));

// --- Test stages passed on the real robot ---
interface StageRecord { passed: boolean; date: string; note: string }
const stageFile = join(DATA, 'stages.json');
const stageLog: Record<keyof Stages, StageRecord | null> = existsSync(stageFile) ? JSON.parse(readFileSync(stageFile, 'utf8')) : { A: null, B: null, C: null };
const stages: Stages = { A: !!stageLog.A?.passed, B: !!stageLog.B?.passed, C: !!stageLog.C?.passed };
let address = { host: '192.168.0.20', port: 10001 };

const host = new Host({
  vc, stages, known: virtualStore.names(),
  pc: { names: () => pc.names(), has: (n) => pc.has(n), text: (n) => pc.text(n), read: (n) => pc.read(n), store: (f) => pc.store(f), backup: (f) => relative(ROOT, backups.pc.backup(f)) },
  virtual: { client: () => new RClient(tcp), host: HOST, port: virtualPort },
  backup: (f, target) => relative(ROOT, backups[target].backup(f)),
  openLog: () => { const path = join(DATA, 'logs', `${stamp()}.csv`), file = createWriteStream(path); return { path: relative(ROOT, path), write: (l) => { file.write(l); }, close: () => { file.end(); } }; },
  extra: () => ({ address, stageLog }),
});

// --- Requests that only the local app has ---
/** Who is signed in on each connected screen. */
const signedIn = new Map<WebSocket, { session: Session; screen: Screen }>();
const byScreen = (s: Screen): string => { for (const x of signedIn.values()) if (x.screen === s) return x.session.email; return ''; };
const admin = (s: Screen): void => { if (!auth.isAdmin(byScreen(s))) throw new Error('Only the administrator can do this'); };
/** What still works in an open window after the sign-in has ended. */
const ALWAYS = new Set(['stop', 'jogEnd']);
/** What people without the Real robot tick may do while the real robot is connected. Everything else is refused. */
const WATCHING = new Set(['stop', 'jogEnd', 'trace', 'pcList', 'pcRead', 'pcSave', 'check', 'positions', 'ctlList', 'users', 'userAdd', 'userRemove', 'userReal']);
const NOT_REAL = 'You are not approved for the real robot. Ask the administrator.';

const connectVirtual = host.ops.connect!;
Object.assign(host.ops, {
  connect: (a: Args, s: Screen) => {
    if (a.target !== 'real') return connectVirtual(a, s); // never an address from the screen
    if (!auth.mayUseReal(byScreen(s))) throw new Error(NOT_REAL);
    if (a.confirm !== true) throw new Error('Connecting to the real robot needs your confirmation');
    const to = String(a.host).trim(), port = Number(a.port);
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(to) || to.split('.').some((x) => Number(x) > 255)) throw new Error('Enter the IP address of the controller, for example 192.168.0.20');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Enter a port number from 1 to 65535');
    if (/^(127\.|0\.)/.test(to) && !TEST_REAL) throw new Error('This address is this PC. Choose Virtual to use the simulator.');
    address = { host: to, port };
    // Someone may have lowered the height limit for the virtual robot.
    host.limits = { ...host.limits, minZ: Math.max(host.limits.minZ, 40) };
    return host.connect('real', new RClient(tcp), to, port);
  },
  stage: (a: Args, screen: Screen) => {
    if (!auth.mayUseReal(byScreen(screen))) throw new Error(NOT_REAL);
    const s = a.stage as keyof Stages, link = host.link;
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
    host.pushState();
  },

  // Approved emails
  users: (_a: Args, s: Screen) => { admin(s); return auth.list(); },
  userAdd: (a: Args, s: Screen) => { admin(s); auth.add(a.email); },
  userRemove: (a: Args, s: Screen) => { admin(s); auth.remove(a.email); checkSessions(); },
  userReal: (a: Args, s: Screen) => {
    admin(s); auth.setReal(a.email, a.on === true);
    for (const x of signedIn.values()) {
      x.screen.send({ t: 'me', ...me(x.session) });
      if (host.link?.target === 'real' && !auth.mayUseReal(x.session.email)) host.endJog(x.screen, 'No longer approved for the real robot');
    }
  },
});
/** Throws when this person may not make this request now. */
function mayDo(s: Session, op: string): void {
  const st = auth.status(s);
  if (st === 'gone' || (st === 'expired' && !ALWAYS.has(op))) throw new Error('Your sign-in has ended. Sign in again.');
  if (host.link?.target === 'real' && !auth.mayUseReal(s.email) && !WATCHING.has(op)) throw new Error(NOT_REAL);
}
host.start();

// --- Web server for this PC only ---
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.stl': 'model/stl', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.json': 'application/json', '.wasm': 'application/wasm' };
const local = (h: string | undefined): boolean => /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(h ?? '');
const sameOrigin = (q: IncomingMessage): boolean => { try { return local(q.headers.host) && local(new URL(q.headers.origin ?? '').host); } catch { return false; } };
// Cookies are shared by all ports of localhost, so the name includes the port.
const COOKIE = `rv2fr_${PORT}`, LOGIN_COOKIE = `rv2fr_login_${PORT}`;
const cookie = (q: IncomingMessage, name: string): string | undefined => q.headers.cookie?.split(/; */).find((c) => c.startsWith(name + '='))?.slice(name.length + 1);
const setCookie = (name: string, value: string, path: string, ms: number): string => `${name}=${value}; Path=${path}; Max-Age=${Math.floor(ms / 1000)}; HttpOnly; SameSite=Lax`;
const session = (q: IncomingMessage): Session | null => auth.find(cookie(q, COOKIE));
const me = (s: Session): object => ({ email: s.email, admin: auth.isAdmin(s.email), real: auth.mayUseReal(s.email), expires: s.expires });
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
/** Closes the windows of people who signed out or were removed, and limits those whose 12 hours are over. */
function checkSessions(): void {
  for (const [ws, { session: s, screen }] of signedIn) {
    const st = auth.status(s);
    if (st === 'gone') { signedIn.delete(ws); host.leave(screen, 'Signed out'); ws.close(4401, 'Signed out'); }
    else if (st === 'expired' && host.live.has(screen)) host.quiet(screen, 'The sign-in has ended');
  }
}
setInterval(checkSessions, 1000);
wss.on('connection', (ws, q) => {
  const s = session(q);
  if (!s) { ws.close(4401, 'Signed out'); return; }
  // Live data is skipped for a screen that cannot keep up. Answers are not.
  const screen: Screen = { send: (m) => { if (ws.readyState === 1 && ((m as { t: string }).t === 'reply' || ws.bufferedAmount < 2e6)) ws.send(JSON.stringify(m)); } };
  signedIn.set(ws, { session: s, screen });
  screen.send({ t: 'me', ...me(s) });
  host.join(screen);
  ws.on('message', (d) => {
    let m: { id: number; op: string; a?: Args };
    try { m = JSON.parse(String(d)); } catch { ws.close(1007); return; }
    void host.handle(screen, m, (op) => { if (!signedIn.has(ws)) throw new Error('Your sign-in has ended. Sign in again.'); mayDo(s, op); });
  });
  const gone = (): void => { signedIn.delete(ws); host.leave(screen, 'The screen was closed'); };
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
  host.connectVirtual().catch((e: Error) => console.error(e.message));
});

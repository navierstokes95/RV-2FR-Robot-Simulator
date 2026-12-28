import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { Auth } from '../apps/server/auth.ts';
import { Gateway, paths } from '../apps/server/gateway.ts';
import { DEFAULTS, Robots } from '../apps/server/robots.ts';
import { StandIn } from '../apps/server/standin.ts';
import { PROJECT, makeToken, standInCloud } from './people.ts';

export const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
export async function until(what: string, fn: () => boolean, ms = 5000): Promise<void> { const t = performance.now(); while (!fn()) { if (performance.now() - t > ms) throw new Error(`Did not happen: ${what}`); await wait(5); } }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Msg = any;
/** An address of this PC that does not count as "on the robot PC": it looks like another PC. */
const ELSEWHERE = '127.0.0.2';
export const SITE = 'https://site.test';

export interface Page { ws: WebSocket; last: Record<string, Msg>; all: Msg[]; id: number; call: (op: string, a?: object, robot?: number) => Promise<Msg>; closed: Promise<number>; /** Stops answering, like a frozen or unplugged PC. */ mute: () => void; close: () => void }

/** A whole lab: four stand-in controllers, the gateway, and people at other PCs. */
export async function lab(port: number, o: { tls?: { key: string; cert: string }; serials?: string[] } = {}) {
  const root = resolve(fileURLToPath(new URL('..', import.meta.url))), dir = mkdtempSync(join(tmpdir(), 'rv2fr-lab-')), p = paths(root);
  const robots = DEFAULTS.map((r, i) => new StandIn(join(dir, 'controllers', String(r.id)), p.originals, o.serials?.[i] ?? `TEST-${r.id}`));
  const ports = await Promise.all(robots.map((r) => r.start()));
  const time = { add: 0 }, clock = (): number => Date.now() + time.add, fake = standInCloud(clock), auth = new Auth(fake.cloud, PROJECT, clock);
  const all = new Robots(dir, { root, originals: p.originals, first: null, thisPc: true, settings: DEFAULTS.map((r, i) => ({ ...r, host: '127.0.0.1', port: ports[i]! })) });
  const scheme = o.tls ? 'https' : 'http', host = `127.0.0.1:${port}`, origin = `${scheme}://${host}`;
  const gateway = new Gateway({ auth, robots: all, address: new URL(origin), site: SITE, dist: p.dist, models: p.models, clock, ...(o.tls ? { tls: o.tls } : {}) });
  await gateway.start();

  const ask = async (path: string, q: { method?: string; cookie?: string; origin?: string | null; host?: string; body?: string; type?: string } = {}) => {
    const method = q.method ?? 'GET', headers = { host: q.host ?? host, ...(q.cookie ? { cookie: q.cookie } : {}), ...(q.origin === null || method === 'GET' && !q.origin ? {} : { origin: q.origin ?? origin }) };
    const r = (o.tls ? httpsRequest : httpRequest)({ host: '127.0.0.1', port, path, method, headers, ...(o.tls ? { ca: o.tls.cert } : {}) }).end(q.body);
    const [a] = await once(r, 'response'); let text = '';
    for await (const d of a) text += d;
    return { code: a.statusCode as number, text, headers: a.headers as Record<string, string | string[] | undefined>, cookies: ((a.headers['set-cookie'] ?? []) as string[]).map((c) => c.split(';')[0]!).join('; ') };
  };
  /** Signs in the way the browser does and returns the cookie. */
  const signIn = async (who: string, old = '', token = makeToken(`${who}@test.example`, { exp: clock() / 1000 + 3600 })) => {
    const a = await ask('/auth/', { cookie: old }), key = /data-key="([^"]+)"/.exec(a.text)![1]!;
    const b = await ask('/auth/finish', { method: 'POST', cookie: [old, a.cookies].filter(Boolean).join('; '), body: JSON.stringify({ key, token, refresh: `refresh ${who}@test.example` }) });
    return { ...b, cookie: /rv2fr_\d+=[^;]+/.exec(b.cookies)?.[0] ?? '' };
  };
  const open: Page[] = [], cookies = new Map<string, string>();
  const socket = (cookie: string, robot: number | null, at: 'lab' | 'station' = 'lab', from = origin): WebSocket => new WebSocket(`${scheme === 'https' ? 'wss' : 'ws'}://${host}/ws${robot ? `?robot=${robot}` : ''}`, { origin: from, headers: { cookie }, localAddress: at === 'lab' ? ELSEWHERE : '127.0.0.1', ...(o.tls ? { ca: o.tls.cert } : {}) });
  /** Opens a window. `robot: null` is the overview. */
  const page = async (who: string, robot: number | null, at: 'lab' | 'station' = 'lab'): Promise<Page> => {
    if (!auth.find(cookies.get(who)?.split('=')[1])) cookies.set(who, (await signIn(who)).cookie);
    const ws = socket(cookies.get(who)!, robot, at), last: Record<string, Msg> = {}, all: Msg[] = [], waiting = new Map<number, (m: Msg) => void>(); let id = 0, mute = false;
    ws.on('message', (d) => { if (mute) return; const m = JSON.parse(String(d)); if (m.t === 'ping') ws.send('{"t":"pong"}'); else if (m.t === 'reply') { waiting.get(m.id)?.(m); waiting.delete(m.id); } else { last[m.t] = m; if (m.t === 'turn') all.push(m); } });
    const closed = new Promise<number>((ok) => { ws.on('close', (c) => ok(c)); });
    await once(ws, 'open'); await until('the window is ready', () => !!last.lobby && (!robot || !!last.state));
    const w: Page = { ws, last, all, id: last.me.window, closed, mute: () => { mute = true; }, close: () => ws.close(), call: (op, a = {}, r = robot ?? undefined) => new Promise((ok, no) => { const n = ++id; waiting.set(n, (m) => (m.ok ? ok(m.r) : no(new Error(m.e)))); ws.send(JSON.stringify({ id: n, op, a, robot: r })); }) };
    open.push(w);
    return w;
  };
  /** Gives a robot to a waiting window, connects it and passes the stages. */
  const operate = async (boss: Page, w: Page, robot: number, stages = 'ABC'): Promise<void> => {
    await w.call('ask'); await boss.call('unlock', { robot, person: w.id, minutes: 720, confirm: true });
    if (!w.last.state.connected) await w.call('connect', { confirm: true });
    for (const s of stages) if (!w.last.state.stages[s]) await w.call('stage', { stage: s, passed: true, confirm: true });
  };
  /** Holds a jog button. */
  const jog = (w: Page, dir: number): (() => void) => { const send = (): void => { if (w.ws.readyState === 1) w.call('jog', { mode: 'joint', dir: [dir, 0, 0, 0, 0, 0] }).catch(() => {}); }; const t = setInterval(send, 60); send(); return () => clearInterval(t); };
  const j1 = (robot: number): number => robots[robot - 1]!.vc.jointsDeg()[0]!;
  const moving = async (robot: number): Promise<boolean> => { const a = robots[robot - 1]!.vc.jointsDeg(); await wait(250); return robots[robot - 1]!.vc.jointsDeg().some((v, i) => Math.abs(v - a[i]!) > 0.001); };
  /** Closes every window except these. */
  const tidy = async (...keep: Page[]): Promise<void> => { for (const w of open) if (!keep.includes(w)) w.ws.terminate(); await until('all robots are free', () => all.all.every((r) => !gateway.desk.operator(r.set.id))); await wait(100); };
  const close = async (): Promise<void> => { for (const w of open) w.ws.terminate(); await gateway.close(); await Promise.all(robots.map((r) => r.close())); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); };
  return { dir, robots, all, gateway, auth, fake, time, ask, signIn, socket, page, operate, jog, j1, moving, tidy, close, cookies, origin };
}
/** Moves J1 to and fro without end. */
export const SWING = '1 Ovrd 100\r\n2 *L\r\n3 Mov JA\r\n4 Mov JB\r\n5 GoTo *L\r\n6 End\r\nJA=(+10.00,+0.00,+90.00,+0.00,+90.00,+0.00)\r\nJB=(+60.00,+0.00,+90.00,+0.00,+90.00,+0.00)\r\n';

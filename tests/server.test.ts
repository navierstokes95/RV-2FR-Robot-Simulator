import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const PORT = 4397, VPORT = 10097, data = mkdtempSync(join(tmpdir(), 'rv2fr-'));
const start = (real: string, port = PORT, vport = VPORT) => spawn(process.execPath, [fileURLToPath(new URL('../apps/server/main.ts', import.meta.url))], { env: { ...process.env, RV2FR_PORT: String(port), RV2FR_VIRTUAL_PORT: String(vport), RV2FR_DATA: join(data, String(port)), RV2FR_TEST_REAL: real }, stdio: 'pipe' });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
// People who are already signed in when the servers start. The third server has no settings for sign-in.
const LATE_ENDS = Date.now() + 12_000;
for (const port of [PORT, PORT + 1, PORT + 2]) {
  const dir = join(data, String(port)), put = (name: string, v: object) => writeFileSync(join(dir, `${name}.json`), JSON.stringify(v));
  mkdirSync(dir);
  if (port !== PORT + 2) put('auth', { clientId: '1-test.apps.googleusercontent.com', clientSecret: 'test-secret', admin: 'admin@test.example' });
  put('users', ['user', 'late', 'leaver', 'operator'].map((n) => ({ email: `${n}@test.example`, added: new Date().toISOString() })));
  put('sessions', ['admin', 'user', 'late', 'leaver', 'stranger', 'operator'].map((n) => ({ id: createHash('sha256').update(n).digest('hex'), email: `${n}@test.example`, expires: n === 'late' ? LATE_ENDS : Date.now() + 3600_000 })));
}
const cookie = (who: string, port = PORT) => (who ? { cookie: `rv2fr_${port}=${who}` } : {});
const procs = [start('1'), start('0', PORT + 1, VPORT + 1), start('0', PORT + 2, VPORT + 2)];
let late: Awaited<ReturnType<typeof page>>;
before(async () => { for (const p of procs) { for await (const d of p.stdout!) if (String(d).includes('Virtual controller')) break; } await wait(300); late = await page(PORT + 1, 'late'); }, { timeout: 15000 });
after(async () => { for (const p of procs) if (p.exitCode === null) { const e = once(p, 'exit'); p.kill(); await e; } rmSync(data, { recursive: true, force: true }); });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Msg = any;
async function page(port = PORT, who = 'admin') {
  const ws = new WebSocket(`ws://localhost:${port}/ws`, { origin: `http://localhost:${port}`, headers: cookie(who, port) });
  const last: Record<string, Msg> = {}, wait4 = new Map<number, (m: Msg) => void>(); let id = 0;
  ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.t === 'reply') wait4.get(m.id)?.(m); else last[m.t] = m; });
  await once(ws, 'open'); while (!last.state) await wait(5);
  return { ws, last, call: (op: string, a: object = {}) => new Promise<Msg>((ok, no) => { const n = ++id; wait4.set(n, (m) => (m.ok ? ok(m.r) : no(new Error(m.e)))); ws.send(JSON.stringify({ id: n, op, a })); }) };
}
async function ask(path: string, o: { host?: string; port?: number; who?: string; method?: string; origin?: string } = {}) {
  const port = o.port ?? PORT, q = request({ host: '127.0.0.1', port, path, method: o.method ?? 'GET', headers: { host: o.host ?? `localhost:${port}`, ...cookie(o.who ?? '', port), ...(o.origin ? { origin: o.origin } : {}) } }).end();
  const [r] = await once(q, 'response'); let text = '';
  for await (const d of r) text += d;
  return { code: r.statusCode as number, text, headers: r.headers as Record<string, string | string[] | undefined> };
}
const get = async (path: string, host?: string) => (await ask(path, { host, who: 'admin' })).code;
const jogging = (p: { call: (op: string, a: object) => Promise<Msg> }, d: number) => setInterval(() => void p.call('jog', { mode: 'joint', dir: [d, 0, 0, 0, 0, 0] }).catch(() => {}), 50);
const refusedSocket = async (who: string, port = PORT) => { const [e] = await once(new WebSocket(`ws://localhost:${port}/ws`, { origin: `http://localhost:${port}`, headers: cookie(who, port) }), 'error'); return String(e); };

test('other web sites and host names are refused', async () => {
  for (const origin of ['http://evil.example', undefined]) {
    const ws = new WebSocket(`ws://localhost:${PORT}/ws`, { ...(origin ? { origin } : {}), headers: cookie('admin') });
    const [e] = await once(ws, 'error');
    assert.match(String(e), /401/);
  }
  assert.equal(await get('/robot/base.STL', 'evil.example'), 403);
  assert.equal(await get('/robot/base.STL'), 200);
  assert.equal(await get('/robot/..%2f..%2fpackage.json'), 404);
  assert.equal(await get('/robot/..%5c..%5cpackage.json'), 404);
});

test('starts on the virtual controller; the real target needs a confirmation and a sensible address', async () => {
  const p = await page(PORT + 1);
  assert.equal(p.last.state.target, 'virtual');
  await assert.rejects(p.call('connect', { target: 'real', host: '192.168.0.20', port: 10001 }), /confirmation/);
  await assert.rejects(p.call('connect', { target: 'real', host: '127.0.0.1', port: 10001, confirm: true }), /this PC/);
  await assert.rejects(p.call('connect', { target: 'real', host: 'robot', port: 10001, confirm: true }), /IP address/);
  await assert.rejects(p.call('stage', { stage: 'A', passed: true, confirm: true }), /real robot first/);
  await assert.rejects(p.call('constructor'), /Unknown request/);
  await assert.rejects(p.call('pcRead', { name: '..\\..\\x' }), /names/);
  p.ws.close();
});

test('jog stops when the page that holds the button goes away', async () => {
  const p = await page(), watch = await page();
  await p.call('servo', { on: true }); await wait(300);
  const t = setInterval(() => void p.call('jog', { mode: 'joint', dir: [1, 0, 0, 0, 0, 0] }).catch(() => {}), 50);
  await wait(500);
  await assert.rejects(watch.call('jog', { mode: 'joint', dir: [1, 0, 0, 0, 0, 0] }), /Another window/);
  const a = watch.last.station.joints[0];
  clearInterval(t); p.ws.terminate(); await wait(400);
  const b = watch.last.station.joints[0]; await wait(300);
  assert.ok(a > 26); assert.equal(watch.last.station.joints[0], b);
  watch.ws.close();
});

test('upload keeps the old PC copy; teach writes the current position', async () => {
  const p = await page();
  const r = await p.call('upload', { name: 'MOVEHOME' });
  assert.ok(existsSync(join(data, String(PORT), 'backups', 'pc')) && r.backup);
  const raw = await p.call('teach', { program: 'UBP', position: 'j_Home' });
  assert.match(await p.call('pcRead', { name: 'UBP' }), new RegExp(`j_Home=${raw.replace(/[()+.]/g, '\\$&')}`));
  const d = await p.call('compare', { name: 'UBP' });
  assert.equal(d.length, 1);
  await p.call('pcSave', { name: 'TEST', text: '1 Mov P1\r\n2 Mov J1\r\n3 End\r\n' });
  assert.deepEqual(await p.call('positions', { program: 'TEST' }), { saved: [], untaught: ['P1', 'J1'] });
  await p.call('teach', { program: 'TEST', position: 'P1' }); await p.call('teach', { program: 'TEST', position: 'J1' });
  assert.match(await p.call('pcRead', { name: 'TEST' }), /3 End\r\nP1=\(.+\)\(7,0\)\r\nJ1=\([^()]+\)\r\n$/);
  await assert.rejects(p.call('teach', { program: 'TEST', position: 'P9' }), /not found/);
  p.ws.close();
});

test('real target against a stand-in: locks, stages, records, and a clean return to virtual', async () => {
  const p = await page();
  await p.call('connect', { target: 'real', host: '127.0.0.1', port: VPORT, confirm: true });
  assert.equal(p.last.state.target, 'real'); assert.equal(p.last.state.speedCap, 10);
  await assert.rejects(p.call('download', { name: 'UBP' }), /stage A/);
  await assert.rejects(p.call('load', { colour: 'red' }), /virtual/);
  await assert.rejects(p.call('stage', { stage: 'B', passed: true, confirm: true }), /before this one/);
  await assert.rejects(p.call('stage', { stage: 'A', passed: true }), /Confirm/);
  await p.call('stage', { stage: 'A', passed: true, confirm: true, note: 'test' });
  const r = await p.call('download', { name: 'UBP' });
  assert.equal(r.ok, true);
  assert.equal(readdirSync(join(data, String(PORT), 'backups', 'real-controller')).length, 1);
  await assert.rejects(p.call('servo', { on: true, confirm: true }), /stage B/);
  assert.equal(JSON.parse(readFileSync(join(data, String(PORT), 'stages.json'), 'utf8')).A.passed, true);
  await p.call('stage', { stage: 'A', passed: false });
  await assert.rejects(p.call('download', { name: 'UBP' }), /stage A/);
  await p.call('connect', { target: 'virtual' });
  assert.equal(p.last.state.target, 'virtual');
  p.ws.close();
});

test('without a valid sign-in only the sign-in page opens', async () => {
  for (const who of ['', 'wrong', 'stranger']) {
    const r = await ask('/', { who });
    assert.equal(r.code, 200); assert.match(r.text, /Sign in with Google/); assert.doesNotMatch(r.text, /<script/);
    for (const p of ['/index.html', '/assets/index.js', '/robot/base.STL', '/auth/me']) assert.equal((await ask(p, { who })).code, 401, p);
    assert.match(await refusedSocket(who), /401/);
  }
  assert.deepEqual(JSON.parse((await ask('/auth/me', { who: 'user' })).text).admin, false);
});

test('without settings for sign-in nobody gets in', async () => {
  const r = await ask('/', { port: PORT + 2, who: 'admin' });
  assert.match(r.text, /not set up yet/);
  assert.equal((await ask('/robot/base.STL', { port: PORT + 2, who: 'admin' })).code, 401);
  assert.equal((await ask('/auth/login', { port: PORT + 2 })).code, 200); // shows the steps, does not go to Google
  assert.match(await refusedSocket('admin', PORT + 2), /401/);
});

test('sign-in goes to Google and returns to the address in use; a made-up return is refused', async () => {
  const r = await ask('/auth/login', { host: `127.0.0.1:${PORT}` }), to = new URL(String(r.headers.location));
  assert.equal(r.code, 302); assert.equal(to.host, 'accounts.google.com');
  assert.equal(to.searchParams.get('redirect_uri'), `http://127.0.0.1:${PORT}/auth/callback`);
  assert.match(String(r.headers['set-cookie']), /HttpOnly; SameSite=Lax/);
  const back = await ask(`/auth/callback?code=x&state=${to.searchParams.get('state')}`);
  assert.equal(back.code, 403); assert.equal(back.headers['set-cookie'], undefined);
  assert.equal((await ask('/auth/login', { host: 'evil.example' })).code, 403);
});

test('only the administrator can see and change the approved emails', async () => {
  const u = await page(PORT, 'user'), a = await page();
  assert.equal(u.last.me.admin, false); assert.equal(a.last.me.admin, true);
  for (const op of ['users', 'userAdd', 'userRemove']) await assert.rejects(u.call(op, { email: 'x@test.example' }), /Only the administrator/);
  await a.call('userAdd', { email: 'New@Test.example' });
  assert.ok((await a.call('users')).users.some((x: { email: string }) => x.email === 'new@test.example'));
  u.ws.close(); a.ws.close();
});

test('removing a person who is jogging closes the window and stops the arm', async () => {
  const p = await page(PORT, 'leaver'), a = await page();
  await a.call('servo', { on: true }); await wait(300);
  const t = setInterval(() => void p.call('jog', { mode: 'joint', dir: [-1, 0, 0, 0, 0, 0] }).catch(() => {}), 50);
  const from = a.last.station.joints[0]; await wait(500);
  const closed = once(p.ws, 'close');
  await a.call('userRemove', { email: 'leaver@test.example' });
  const [code] = await closed; clearInterval(t);
  assert.equal(code, 4401);
  await wait(300); const stopped = a.last.station.joints[0]; await wait(300);
  assert.ok(stopped < from - 1); assert.equal(a.last.station.joints[0], stopped);
  assert.match(await refusedSocket('leaver'), /401/);
  a.ws.close();
});

test('signing out closes the windows of that sign-in; other web sites cannot do it', async () => {
  const p = await page(PORT, 'user');
  assert.equal((await ask('/auth/logout', { who: 'user' })).code, 405);
  for (const origin of ['http://evil.example', undefined]) assert.equal((await ask('/auth/logout', { who: 'user', method: 'POST', origin })).code, 403);
  assert.equal((await ask('/auth/me', { who: 'user' })).code, 200);
  const closed = once(p.ws, 'close');
  assert.equal((await ask('/auth/logout', { who: 'user', method: 'POST', origin: `http://localhost:${PORT}` })).code, 204);
  assert.equal((await closed)[0], 4401); assert.equal((await ask('/auth/me', { who: 'user' })).code, 401);
});

test('after the sign-in has ended an open window can stop the robot and nothing else', async () => {
  const a = await page(PORT + 1);
  await a.call('servo', { on: true }); await wait(300);
  const from = a.last.station.joints[0], jog = (dir: number) => late.call('jog', { mode: 'joint', dir: [dir, 0, 0, 0, 0, 0] });
  const t = setInterval(() => void jog(a.last.station.joints[0] > 60 ? -1 : 1).catch(() => {}), 50);
  await wait(500); assert.ok(Math.abs(a.last.station.joints[0] - from) > 1);
  await wait(Math.max(0, LATE_ENDS - Date.now()) + 1500);
  const stopped = a.last.station.joints[0], seen = late.last.station; await wait(300);
  assert.equal(a.last.station.joints[0], stopped); assert.equal(late.last.station, seen); // no movement, no live data
  clearInterval(t);
  for (const op of ['jog', 'servo', 'run', 'pcRead', 'connect']) await assert.rejects(late.call(op, { mode: 'joint', dir: [1, 0, 0, 0, 0, 0] }), /sign-in has ended/);
  await late.call('stop');
  assert.match(await refusedSocket('late', PORT + 1), /401/);
  late.ws.close(); a.ws.close();
});

test('only people with the Real robot tick can use the real robot; others can watch and stop', async () => {
  const a = await page(), o = await page(PORT, 'operator'), real = { target: 'real', host: '127.0.0.1', port: VPORT, confirm: true };
  assert.equal(a.last.me.real, true); assert.equal(o.last.me.real, false); // nobody has the tick at first
  await assert.rejects(o.call('connect', real), /not approved for the real robot/);
  await assert.rejects(o.call('stage', { stage: 'A', passed: false }), /not approved/);
  await assert.rejects(o.call('userReal', { email: 'operator@test.example', on: true }), /Only the administrator/);
  await a.call('limits', { minZ: 0 });
  await a.call('connect', real);
  assert.equal(a.last.state.limits.minZ, 40); // a lower limit for the virtual robot is not taken over
  for (const op of Object.keys({ connect: 0, disconnect: 0, servo: 0, resetAlarm: 0, resetProgram: 0, run: 0, override: 0, cap: 0, output: 0, hand: 0, tool: 0, jog: 0, step: 0, limits: 0, watch: 0, ctlRead: 0, upload: 0, download: 0, compare: 0, teach: 0, log: 0, stage: 0 })) await assert.rejects(o.call(op, { target: 'virtual', name: 'UBP' }), /not approved for the real robot/, op);
  await o.call('stop'); await o.call('pcList');

  for (const stage of ['A', 'B']) await a.call('stage', { stage, passed: true, confirm: true });
  await a.call('userReal', { email: 'operator@test.example', on: true });
  const sent = Date.now(); while (!o.last.me.real && Date.now() - sent < 2000) await wait(5); // another connection, so it can arrive after the reply
  assert.equal(o.last.me.real, true);
  await o.call('servo', { on: true, confirm: true }); await wait(300);
  const from = a.last.status.joints[0], t = jogging(o, -1);
  await wait(900); assert.ok(a.last.status.joints[0] < from - 0.5, 'did not move');
  await a.call('userReal', { email: 'operator@test.example', on: false });
  await wait(400); const at = a.last.status.joints[0]; await wait(300); clearInterval(t);
  assert.equal(a.last.status.joints[0], at); assert.equal(o.last.me.real, false);
  await assert.rejects(o.call('servo', { on: false }), /not approved/);
  await a.call('stage', { stage: 'A', passed: false }); await a.call('connect', { target: 'virtual' });
  await o.call('servo', { on: true }); // the virtual robot is for everyone
  a.ws.close(); o.ws.close();
});

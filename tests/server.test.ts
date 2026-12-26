import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const PORT = 4397, VPORT = 10097, data = mkdtempSync(join(tmpdir(), 'rv2fr-'));
const start = (real: string, port = PORT, vport = VPORT) => spawn(process.execPath, [fileURLToPath(new URL('../apps/server/main.ts', import.meta.url))], { env: { ...process.env, RV2FR_PORT: String(port), RV2FR_VIRTUAL_PORT: String(vport), RV2FR_DATA: join(data, String(port)), RV2FR_TEST_REAL: real }, stdio: 'pipe' });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const procs = [start('1'), start('0', PORT + 1, VPORT + 1)];
before(async () => { for (const p of procs) { for await (const d of p.stdout!) if (String(d).includes('Virtual controller')) break; } await wait(300); }, { timeout: 15000 });
after(async () => { for (const p of procs) if (p.exitCode === null) { const e = once(p, 'exit'); p.kill(); await e; } rmSync(data, { recursive: true, force: true }); });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Msg = any;
async function page(port = PORT) {
  const ws = new WebSocket(`ws://localhost:${port}/ws`, { origin: `http://localhost:${port}` });
  const last: Record<string, Msg> = {}, wait4 = new Map<number, (m: Msg) => void>(); let id = 0;
  ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.t === 'reply') wait4.get(m.id)?.(m); else last[m.t] = m; });
  await once(ws, 'open'); while (!last.state) await wait(5);
  return { ws, last, call: (op: string, a: object = {}) => new Promise<Msg>((ok, no) => { const n = ++id; wait4.set(n, (m) => (m.ok ? ok(m.r) : no(new Error(m.e)))); ws.send(JSON.stringify({ id: n, op, a })); }) };
}
const get = (path: string, host = `localhost:${PORT}`) => new Promise<number>((ok) => request({ host: '127.0.0.1', port: PORT, path, headers: { host } }, (r) => { r.resume(); ok(r.statusCode!); }).end());

test('other web sites and host names are refused', async () => {
  for (const origin of ['http://evil.example', undefined]) {
    const ws = new WebSocket(`ws://localhost:${PORT}/ws`, origin ? { origin } : {});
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

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { fromBytes, nameOf, toBytes } from '../apps/web/src/files.ts';
import { Commands } from '../packages/controller/commands.ts';
import { VirtualController } from '../packages/controller/controller.ts';
import { parseProgram, serializeProgram, type ProgramFile } from '../packages/core/program.ts';
import { Host, type Screen } from '../packages/host/host.ts';
import { RClient } from '../packages/link/client.ts';
import { memory } from '../packages/link/memory.ts';

const dir = new URL('../programs/backup/', import.meta.url);
const files = (): ProgramFile[] => readdirSync(dir).map((f) => parseProgram(f.replace(/\.prg$/i, ''), readFileSync(new URL(f, dir), 'latin1')));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
after(() => setTimeout(() => process.exit(), 200).unref());

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Msg = any;
/** The host as the website runs it: programs in memory, no network. */
function setup(store: (f: ProgramFile) => Promise<void> = async () => {}) {
  const texts = new Map(files().map((f) => [f.name, serializeProgram(f)])), csv: string[] = [], vc = new VirtualController(files()), commands = new Commands(vc);
  const host = new Host({
    vc, known: [], stages: { A: false, B: false, C: false }, virtual: { client: () => new RClient(memory(commands)), host: '', port: 0 }, backup: () => '', extra: () => ({}),
    pc: { names: () => [...texts.keys()], has: (n) => texts.has(n), text: (n) => texts.get(n)!, read: (n) => parseProgram(n, texts.get(n)!), store: async (f) => { await store(f); texts.set(f.name, serializeProgram(f)); }, backup: () => null },
    openLog: () => ({ path: 'x.csv', write: (l) => { csv.push(l); }, close: () => { csv.push('closed'); } }),
  });
  host.start();
  const page = () => {
    const last: Record<string, Msg> = {}, wait4 = new Map<number, (m: Msg) => void>(); let id = 0;
    const screen: Screen = { send: (m: Msg) => { if (m.t === 'reply') wait4.get(m.id)?.(m); else last[m.t] = m; } };
    host.join(screen);
    return { screen, last, call: (op: string, a: object = {}) => new Promise<Msg>((ok, no) => { const n = ++id; wait4.set(n, (m) => (m.ok ? ok(m.r) : no(new Error(m.e)))); void host.handle(screen, { id: n, op, a }); }) };
  };
  return { host, vc, csv, texts, page };
}

test('MAIN makes a part in the host without a network', { timeout: 60_000 }, async () => {
  const s = setup(), p = s.page();
  await s.host.connectVirtual();
  assert.equal(p.last.state.target, 'virtual');
  await assert.rejects(p.call('connect', { target: 'real', host: '192.168.0.20', port: 10001, confirm: true }), /Unknown target/);
  await p.call('simSpeed', { value: 10 }); await p.call('log', { on: true });
  await p.call('servo', { on: true }); await p.call('button', { name: 'reset', on: true }); await p.call('load', { colour: 'red' });
  await p.call('run', { name: 'MAIN' });
  for (let i = 0; i < 500 && !p.last.station?.total; i++) { // the person presses Start when the lamp blinks
    const s1 = p.last.status?.slots[0];
    if (s1?.program === 'MAIN' && s1.line === 49) { await p.call('button', { name: 'reset', on: false }); await p.call('button', { name: 'start', on: true }); await wait(60); await p.call('button', { name: 'start', on: false }); }
    await wait(50);
  }
  assert.equal(p.last.station.good, 1); assert.equal(p.last.status.alarm, null);
  await p.call('stop'); await p.call('log', { on: false });
  assert.ok(s.csv.length > 10); assert.equal(s.csv.at(-1), 'closed');
});

test('a program counts as saved only after the store confirms it', async () => {
  let fail = true;
  const s = setup(async () => { await wait(20); if (fail) throw new Error('Not saved: offline'); }), p = s.page();
  await assert.rejects(p.call('pcSave', { name: 'TEST', text: '1 End\r\n' }), /offline/);
  assert.equal(s.texts.has('TEST'), false);
  fail = false;
  await p.call('pcSave', { name: 'TEST', text: '1 End\r\n' });
  assert.equal(await p.call('pcRead', { name: 'TEST' }), '1 End\r\n');
});

test('a jog stops when its screen leaves', async () => {
  const s = setup(), p = s.page(), other = s.page();
  await s.host.connectVirtual(); await p.call('servo', { on: true }); await wait(250);
  const from = s.vc.motion.q[0]!, t = setInterval(() => void p.call('jog', { mode: 'joint', dir: [1, 0, 0, 0, 0, 0] }).catch(() => {}), 50);
  await wait(400); assert.ok(s.vc.motion.q[0]! > from);
  await assert.rejects(other.call('jog', { mode: 'joint', dir: [1, 0, 0, 0, 0, 0] }), /Another window/);
  clearInterval(t); s.host.leave(p.screen, 'closed'); await wait(250);
  const at = s.vc.motion.q[0]; await wait(200); assert.equal(s.vc.motion.q[0], at);
});

test('a .prg file is the same after download and upload', () => {
  for (const f of readdirSync(dir)) {
    const b = new Uint8Array(readFileSync(new URL(f, dir)));
    assert.deepEqual(toBytes(fromBytes(b)), b);
  }
  assert.deepEqual([...toBytes('a\xe9\u0995')], [97, 233, 63]);
  assert.equal(nameOf('main.PRG'), 'MAIN'); assert.equal(nameOf('MAIN (2).prg'), 'MAIN');
  for (const bad of ['main.txt', 'MAIN', 'a name.prg', '.prg', 'ABCDEFGHIJKLM.prg']) assert.throws(() => nameOf(bad));
});

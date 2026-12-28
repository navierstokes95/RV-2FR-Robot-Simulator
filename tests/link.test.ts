import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { after, test, type TestContext } from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { VirtualController } from '../packages/controller/controller.ts';
import { ControllerServer } from '../packages/controller/server.ts';
import { D2R, type Joints } from '../packages/core/kinematics.ts';
import { canonical, parseProgram, type ProgramFile } from '../packages/core/program.ts';
import { RClient } from '../packages/link/client.ts';
import { jogBlocked } from '../packages/link/limits.ts';
import { RobotLink, type Stages, type Target } from '../packages/link/link.ts';
import { memory } from '../packages/link/memory.ts';
import { tcp } from '../packages/link/tcp.ts';

const dir = new URL('../programs/backup/', import.meta.url);
const files = (): ProgramFile[] => readdirSync(dir).map((f) => parseProgram(f.replace(/\.prg$/i, ''), readFileSync(new URL(f, dir), 'latin1')));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
after(() => setTimeout(() => process.exit(), 200).unref());

/** Virtual controller in real time on a free port, with a link connected to it. */
async function setup(t: TestContext, target: Target = 'virtual', stages: Stages = { A: false, B: false, C: false }) {
  const c = new VirtualController(files()), server = new ControllerServer(c), port = await server.listen(0);
  let last = performance.now();
  const timer = setInterval(() => { const n = performance.now(); for (; last < n; last += 5) c.tick(0.005); }, 5);
  const saved: ProgramFile[] = [];
  const link = new RobotLink(target, stages, async (f) => { saved.push(f); return `backup/${f.name}`; }, new RClient(tcp));
  await link.connect('127.0.0.1', port);
  await link.poll();
  link.startPolling(60);
  t.after(async () => { link.client.close(); clearInterval(timer); await server.close(); });
  return { c, server, link, saved, port };
}
const hold = (link: RobotLink, mode: 'joint' | 'xyz' | 'tool', d: number[]) => { void link.jogStart(mode, d).catch(() => {}); return setInterval(() => void link.jogStart(mode, d).catch(() => {}), 60); };

test('status over TCP agrees with the virtual controller', async (t) => {
  const { c, link } = await setup(t);
  assert.match(link.info.model!, /RV-2FR/);
  const s = await link.poll();
  c.jointsDeg().forEach((v, i) => assert.ok(Math.abs(v - s.joints[i]!) < 0.006));
  assert.equal(s.servo, false);
  assert.equal(s.inputs[0]! >> 4 & 1, 1); // stop button is normally closed
  assert.equal(s.outputs[1]! & 1, 1); // hand open
});

test('all 14 programs go down and come back unchanged, with a backup each', async (t) => {
  const { c, link, saved } = await setup(t);
  for (const f of files()) {
    const r = await link.write(f);
    assert.deepEqual(r.differences, []);
    assert.equal(r.ok, true);
    assert.ok(r.backup);
    assert.equal(canonical(await link.read(f.name)), canonical(f));
  }
  assert.equal(saved.length, 14);
  assert.deepEqual(await link.list([...files().map((f) => f.name), 'NOTHERE']), files().map((f) => f.name).sort());
  c.setServo(true); c.run(); await wait(100);
  assert.equal(c.alarm, null);
});

test('download is refused while a program runs, and nothing changes', async (t) => {
  const { c, link } = await setup(t);
  c.setServo(true); c.run(1, 'LIGHTS');
  await assert.rejects(link.write(parseProgram('MAIN', '1 End\r\n')), /Stop the running program/);
  assert.ok(c.program('MAIN')!.lines.length > 50);
});

test('a connection lost during a download leaves the old program in place', async (t) => {
  const { c, server, link, saved } = await setup(t);
  const before = canonical(c.program('MAIN')!), f = files().find((x) => x.name === 'MAIN')!;
  f.lines[0] = "1 'changed";
  link.on('progress', (p: { text: string; done: number }) => { if (p.text.startsWith('Sending') && p.done >= 20) server.dropAll(); });
  await assert.rejects(link.write(f), /Connection lost|Not connected/);
  await wait(30);
  assert.equal(canonical(c.program('MAIN')!), before);
  assert.equal(canonical(saved[0]!), before);
  assert.equal(link.busy, null);
});

test('a copy that differs after the download is reported', async (t) => {
  const { c, link } = await setup(t);
  c.onStore = (n, f) => { if (f) f.lines[1] = '2 Dly 9'; void n; };
  const r = await link.write(parseProgram('TEST1', '1 Dly 1\r\n2 Dly 2\r\n'));
  assert.equal(r.ok, false);
  assert.deepEqual(r.differences, [{ line: '2 Dly 2', controller: '2 Dly 9' }]);
});

test('jog moves while held and stops after release', async (t) => {
  const { c, link } = await setup(t);
  await link.servo(true); await link.setOverride(50); await wait(200);
  for (const [mode, d, read] of [['joint', [-1, 0, 0, 0, 0, 0], () => -c.motion.q[0]!], ['xyz', [0, 0, 1, 0, 0, 0], () => c.interp.currentPos().v[2]!], ['tool', [0, 0, 1, 0, 0, 0], () => -c.interp.currentPos().v[2]!]] as const) {
    const a = read(), h = hold(link, mode, [...d]);
    await wait(500);
    clearInterval(h);
    assert.ok(read() > a, `${mode} did not move`);
    await link.jogEnd(); await wait(150);
    const q = [...c.motion.q]; await wait(150);
    assert.deepEqual([...c.motion.q], q);
  }
});

test('jog stops when the screen goes silent', async (t) => {
  const { c, link } = await setup(t);
  await link.servo(true); await wait(200);
  await link.jogStart('joint', [1, 0, 0, 0, 0, 0]);
  const why = await new Promise<string>((r) => link.once('jog', r));
  assert.equal(why, 'No signal from the screen');
  await wait(150);
  const q = c.motion.q[0]; await wait(150);
  assert.equal(c.motion.q[0], q);
});

test('jog stops at the controller when the connection is lost', async (t) => {
  const { c, server, link } = await setup(t);
  await link.servo(true); await wait(200);
  const h = hold(link, 'joint', [1, 0, 0, 0, 0, 0]);
  await wait(400);
  assert.ok(c.motion.moving);
  server.dropAll();
  await wait(300);
  clearInterval(h);
  const q = c.motion.q[0]; await wait(200);
  assert.equal(c.motion.q[0], q);
  assert.equal(c.motion.moving, false);
  assert.equal(link.jogging, false);
});

test('jog keeps clear of the table and the joint limits', async (t) => {
  const { c, link } = await setup(t);
  await link.servo(true); await link.setTool(1); await link.setOverride(100);
  for (const speed of [100, 40, 10]) {
    await link.setOverride(speed);
    link.limits.minZ = c.interp.currentPos().v[2]! - 100;
    await wait(400);
    const h = hold(link, 'xyz', [0, 0, -1, 0, 0, 0]);
    const why = await new Promise<string>((r) => link.once('jog', r));
    clearInterval(h);
    assert.match(why, /minimum height/);
    await wait(300);
    const left = c.interp.currentPos().v[2]! - link.limits.minZ;
    assert.ok(left >= 0 && left < 80, `${left} mm above the limit at ${speed} %`);
  }
  const q = [0, 0, 90, 0, 0, 0].map((v) => v * D2R) as Joints;
  q[0] = 236 * D2R;
  assert.match(jogBlocked(q, 0, 'joint', [1, 0, 0, 0, 0, 0], link.limits, 10)!, /J1/);
  assert.equal(jogBlocked(q, 0, 'joint', [-1, 0, 0, 0, 0, 0], link.limits, 10), null);
});

test('stop is sent ahead of queued work', async (t) => {
  const { c, link } = await setup(t);
  c.setServo(true); c.run(1, 'LIGHTS'); await wait(50);
  const order: string[] = [];
  link.on('traffic', (x: { cmd: string }) => order.push(x.cmd));
  const many = Array.from({ length: 30 }, () => link.client.request('OVRD'));
  await link.stop();
  assert.ok(order.length <= 3, `stop came after ${order.length} commands`);
  assert.equal(c.running, false);
  await Promise.all(many);
});

test('real target: every stage is locked until the one before is passed', async (t) => {
  const stages: Stages = { A: false, B: false, C: false };
  const { c, link } = await setup(t, 'real', stages);
  const f = parseProgram('TEST1', '1 End\r\n');
  await link.read('MAIN'); // reading is always possible
  await assert.rejects((async () => link.write(f))(), /stage A/);
  await assert.rejects(link.servo(true, true), /stage B/);
  await assert.rejects(link.jogStart('joint', [1, 0, 0, 0, 0, 0]), /locked/);
  stages.A = true;
  assert.equal((await link.write(f)).ok, true);
  await assert.rejects(link.servo(true, true), /stage B/);
  stages.B = true;
  await assert.rejects(link.servo(true), /confirmation/);
  await link.servo(true, true);
  c.setOverride(100);
  await wait(250);
  const h = hold(link, 'joint', [1, 0, 0, 0, 0, 0]);
  await wait(300);
  clearInterval(h); await link.jogEnd();
  assert.equal(c.override, 10); // speed limit
  await assert.rejects(link.setOverride(20), /limited to 10/);
  assert.throws(() => link.raiseCap(30, true), /stage C/);
  await assert.rejects(link.run('MAIN', true, true), /stage C/);
  await assert.rejects(link.output(5, true, true), /stage C/);
  stages.C = true;
  assert.throws(() => link.raiseCap(30), /confirmation/);
  await assert.rejects(link.output(5, true), /confirmation/);
  await link.stop(); // stop needs no stage and no confirmation
});

test('forcing one output leaves its neighbours alone', async (t) => {
  const { c, link } = await setup(t);
  c.writeOut(6, 1); c.writeOut(8, 1);
  await link.output(5, true);
  assert.deepEqual([5, 6, 7, 8].map((n) => c.readOut(n)), [1, 1, 0, 1]);
});

test('replies without a terminator, split in pieces, or missing are handled', async () => {
  const srv = createServer((s) => s.on('data', async (d) => {
    const m = d.toString();
    if (m.includes('OVRD')) { s.write('Qo'); await wait(5); s.write('K'); await wait(5); s.write('100'); }
    else if (m.includes('ERROR')) s.write('QeR1234');
    else if (m.includes('BAD')) s.write('garbage');
  }));
  srv.listen(0, '127.0.0.1'); await once(srv, 'listening');
  const port = (srv.address() as { port: number }).port;
  const c = new RClient(tcp, 300);
  await c.open('127.0.0.1', port);
  assert.equal(await c.request('OVRD'), '100');
  await assert.rejects(c.request('ERROR'), /1234/);
  await assert.rejects(c.request('BAD'), /Unexpected reply/);
  assert.equal(c.connected, false);
  await c.open('127.0.0.1', port);
  await assert.rejects(c.request('SILENT'), /did not answer/);
  assert.equal(c.connected, false);
  srv.close();
});

test('the connection inside the browser gives the same answers as Ethernet', async (t) => {
  const { c, server, link, port } = await setup(t);
  link.client.close(); await wait(20);
  const a = new RClient(tcp), b = new RClient(memory(server.commands));
  await a.open('127.0.0.1', port); await b.open('', 0);
  const both = async (cmd: string) => { const [x, y] = await Promise.all([a, b].map((r) => r.request(cmd).catch((e: Error) => e.message))); assert.equal(x, y, cmd); };
  for (const cmd of ['OVRD', 'OPEN=TEST', 'JPOSF', 'PPOSF', 'STATE', 'ERROR', 'TOOLRD', 'IOSIGNAL0;0', 'FCHECKMAIN', 'LOAD=UBP', 'LISTCNT0;2147483647', 'LISTITOP', 'LISTPTOP', 'LISTP+1', 'NEW', 'SRVON', 'NOTHING']) await both(cmd);
  // The operation right is freed when a connection ends without CLOSE.
  await b.request('CNTLON'); await assert.rejects(a.request('CNTLON'), /9102/);
  b.close(); await a.request('CNTLON'); await a.request('CNTLOFF');
  const m = new RobotLink('virtual', { A: false, B: false, C: false }, async () => '', new RClient(memory(server.commands)));
  await m.connect('', 0);
  for (const f of files()) assert.equal((await m.write(f)).ok, true);
  await m.servo(true); assert.equal(c.servo, true);
  a.close(); m.client.close();
});

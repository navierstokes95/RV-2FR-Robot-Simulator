import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Robots } from '../apps/server/robots.ts';
import { SWING, lab, until, wait, type Page } from './lab.ts';

let l: Awaited<ReturnType<typeof lab>>, boss: Page;
before(async () => { l = await lab(4396); boss = await l.page('boss', null, 'station'); });
afterEach(() => l.tidy(boss));
after(() => l.close());

test('every robot has its own programs, stages, limits and logs', async () => {
  const a = await l.page('ann', 1), b = await l.page('boss', 2);
  await l.operate(boss, a, 1); await l.operate(boss, b, 2, 'A');
  await a.call('pcSave', { name: 'ONLYONE', text: '1 End\r\n' }); await assert.rejects(b.call('pcRead', { name: 'ONLYONE' }));
  await b.call('stage', { stage: 'B', passed: false });
  assert.deepEqual(a.last.state.stages, { A: true, B: true, C: true }); assert.deepEqual(b.last.state.stages, { A: true, B: false, C: false });
  await assert.rejects(b.call('servo', { on: true, confirm: true }), /stage B/);
  await a.call('limits', { minZ: 0 }); assert.equal(b.last.state.limits.minZ, 40);
  await a.call('log', { on: true }); await wait(300); await a.call('finish');
  await until('the limits are careful again', () => a.last.state.limits.minZ === 40 && a.last.state.speedCap === 10 && a.last.state.logging === null);
  assert.equal(readdirSync(join(l.dir, 'robots', '1', 'logs')).length, 1); assert.equal(existsSync(join(l.dir, 'robots', '1', 'programs', 'ONLYONE.prg')), true);
  const two = JSON.parse(readFileSync(join(l.dir, 'robots', '2', 'stages.json'), 'utf8')); assert.equal(two.A.passed, true); assert.ok(!two.B?.passed);
  a.close(); b.close();
});

test('sending shows every changed position first; only the administrator sends UBP', async () => {
  const p = await l.page('ann', 1); await l.operate(boss, p, 1);
  await p.call('pcSave', { name: 'SWING', text: SWING }); assert.equal((await p.call('sendCheck', { name: 'SWING' })).isNew, true); await p.call('download', { name: 'SWING' });
  await p.call('pcSave', { name: 'SWING', text: SWING.replace('+60.00', '+55.00') });
  await assert.rejects(p.call('download', { name: 'SWING' }), /Look at the differences/);
  const d = await p.call('sendCheck', { name: 'SWING' });
  assert.equal(d.isNew, false); assert.equal(d.lines, 0); assert.equal(d.positions.length, 1); assert.equal(d.positions[0].name.trim(), 'JB'); assert.match(d.positions[0].from, /60\.00/); assert.match(d.positions[0].to, /55\.00/);
  await p.call('pcSave', { name: 'SWING', text: SWING }); await assert.rejects(p.call('download', { name: 'SWING' }), /Look at the differences/); // changed after the look
  await p.call('sendCheck', { name: 'SWING' }); assert.equal((await p.call('download', { name: 'SWING' })).ok, true);
  for (const name of ['UBP', 'ubp']) { await p.call('sendCheck', { name }); await assert.rejects(p.call('download', { name }), /Only the administrator/); }
  await p.call('finish');
  const b = await l.page('boss', 1); await l.operate(boss, b, 1); await b.call('sendCheck', { name: 'UBP' }); assert.equal((await b.call('download', { name: 'UBP' })).ok, true);
  assert.deepEqual(await b.call('siteList'), [{ name: 'MYPROG', saved: '' }]); assert.equal(await b.call('siteRead', { name: 'myprog' }), '1 End\r\n'); await assert.rejects(b.call('siteRead', { name: '../x' }), /Bad program name/);
  p.close(); b.close();
});

test('a controller with another serial number is refused, also after its address was changed', async () => {
  const p = await l.page('boss', 1), s = l.all.get(1).set, two = l.all.get(2).set.port; await l.operate(boss, p, 1);
  assert.equal(s.serial, 'TEST-1');
  await assert.rejects(p.call('editRobot', { host: s.host, port: 5 }), /Disconnect/); await p.call('disconnect');
  await assert.rejects(p.call('editRobot', { host: s.host, port: two }), /same address/); await assert.rejects(p.call('editRobot', { host: 'x', port: 1 }), /IP address/);
  const own = l.all.get(1).set.port; l.all.get(1).set.port = two; // the cables were swapped
  await assert.rejects(p.call('connect', { confirm: true }), /controller of Robot 2/); assert.equal(p.last.state.connected, false); await assert.rejects(p.call('servo', { on: true, confirm: true }), /Not connected/);
  l.all.get(1).set.port = own; l.all.get(1).set.serial = 'OLD-9';
  await assert.rejects(p.call('connect', { confirm: true }), /Another controller answers/);
  await p.call('editRobot', { host: s.host, port: own, newController: true }); assert.deepEqual(p.last.state.stages, { A: false, B: false, C: false }); // has to be tested again
  await p.call('connect', { confirm: true }); assert.equal(s.serial, 'TEST-1');
  const saved = JSON.parse(readFileSync(join(l.dir, 'robots.json'), 'utf8')); assert.equal(saved[0].serial, 'TEST-1');
  await p.call('finish'); const a = await l.page('ann', 1); await l.operate(boss, a, 1, ''); await assert.rejects(a.call('editRobot', { host: s.host, port: own }), /Only the administrator/);
  p.close(); a.close();
});

test('a controller without a serial number must be confirmed by hand at every connection', async () => {
  const x = await lab(4398, { serials: ['0', '0', 'TEST-3', 'TEST-4'] });
  try {
    const b = await x.page('boss', null, 'station'), p = await x.page('ann', 1);
    await x.operate(b, p, 1, ''); assert.equal(p.last.state.connected, true); assert.equal(p.last.state.known, false);
    for (const op of ['servo', 'stage', 'jog', 'run', 'download', 'upload', 'teach']) await assert.rejects(p.call(op, { on: true, confirm: true, stage: 'A', passed: true }), /confirm on Connection that this is Robot 1/, op);
    await p.call('servo', { on: false }); await assert.rejects(p.call('confirmRobot'), /Confirm/);
    await p.call('confirmRobot', { confirm: true }); await p.call('stage', { stage: 'A', passed: true, confirm: true });
    await p.call('disconnect'); await p.call('connect', { confirm: true }); assert.equal(p.last.state.known, false); assert.equal(p.last.state.stages.A, true);
  } finally { await x.close(); }
});

test('Robot 1 starts with a copy of the earlier programs, and the old files stay', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rv2fr-old-')), originals = fileURLToPath(new URL('../programs/backup', import.meta.url));
  try {
    mkdirSync(join(dir, 'programs')); writeFileSync(join(dir, 'programs', 'MINE.prg'), '1 End\r\n');
    const make = () => new Robots(dir, { root: dir, originals, first: dir, thisPc: false });
    const r = make(); assert.deepEqual(r.all.map((x) => x.set.host), ['192.168.0.21', '192.168.0.22', '192.168.0.23', '192.168.0.24']);
    assert.deepEqual(readdirSync(join(dir, 'robots', '1', 'programs')), ['MINE.prg']); assert.equal(readdirSync(join(dir, 'robots', '2', 'programs')).length, 14);
    writeFileSync(join(dir, 'robots', '1', 'programs', 'MINE.prg'), '1 Hlt\r\n'); make(); // a restart does not copy again
    assert.equal(readFileSync(join(dir, 'robots', '1', 'programs', 'MINE.prg'), 'latin1'), '1 Hlt\r\n'); assert.equal(readFileSync(join(dir, 'programs', 'MINE.prg'), 'latin1'), '1 End\r\n');
    writeFileSync(join(dir, 'robots.json'), JSON.stringify(r.all.map((x) => ({ ...x.set, host: '127.0.0.1' })))); assert.throws(make, /this PC/);
    writeFileSync(join(dir, 'robots.json'), JSON.stringify(r.all.map((x) => ({ ...x.set, host: '192.168.0.20' })))); assert.throws(make, /same address/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

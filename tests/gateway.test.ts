import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { SWING, lab, until, wait, type Page } from './lab.ts';

let l: Awaited<ReturnType<typeof lab>>, boss: Page;
before(async () => { l = await lab(4397); boss = await l.page('boss', null, 'station'); });
afterEach(() => l.tidy(boss));
after(() => l.close());
const names = ['ann', 'cem', 'dia', 'eva'];

test('four people operate four robots at once, and each command reaches only its own robot', { timeout: 60_000 }, async () => {
  const w = await Promise.all(names.map((n, i) => l.page(n, i + 1)));
  await Promise.all(w.map((p, i) => l.operate(boss, p, i + 1)));
  assert.deepEqual(boss.last.lobby.robots.map((r: { operator: { email: string } }) => r.operator.email), names.map((n) => `${n}@test.example`));
  await Promise.all(w.map((p) => p.call('servo', { on: true, confirm: true })));
  // One by one: only this arm moves.
  for (let i = 0; i < 4; i++) {
    const from = names.map((_n, k) => l.j1(k + 1)), stop = l.jog(w[i]!, 1);
    await wait(700); stop(); await wait(400);
    names.forEach((_n, k) => (k === i ? assert.ok(l.j1(k + 1) > from[k]! + 0.2, `robot ${k + 1} did not move`) : assert.equal(l.j1(k + 1), from[k])));
  }
  // All together, then STOP on one of them.
  for (const p of w) { await p.call('pcSave', { name: 'SWING', text: SWING }); await p.call('sendCheck', { name: 'SWING' }); assert.equal((await p.call('download', { name: 'SWING' })).ok, true); }
  await Promise.all(w.map((p) => p.call('run', { name: 'SWING', cycle: false, confirm: true })));
  await wait(300); assert.deepEqual(await Promise.all([1, 2, 3, 4].map(l.moving)), [true, true, true, true]);
  const ben = await l.page('ben', null);
  await ben.call('stop', { robot: 2 }); // everybody may stop any robot
  await wait(300); assert.deepEqual(await Promise.all([1, 2, 3, 4].map(l.moving)), [true, false, true, true]);
  // One controller drops out. The others go on.
  l.robots[2]!.server.dropAll();
  await until('robot 3 is reported as lost', () => !boss.last.lobby.robots[2].connected);
  assert.deepEqual([await l.moving(1), await l.moving(4)], [true, true]);
  assert.deepEqual(await ben.call('stopAll'), { failed: [] });
  await wait(300); assert.deepEqual([await l.moving(1), await l.moving(4)], [false, false]);
  l.robots[2]!.vc.stop();
  for (const p of w) p.close();
  ben.close();
  await until('all robots are free', () => boss.last.lobby.robots.every((r: { operator: unknown }) => !r.operator));
});

test('nobody operates without an unlock, and only at the robot PC can somebody unlock', async () => {
  const ann = await l.page('ann', 1), ben = await l.page('ben', 1), cem = await l.page('cem', 1), far = await l.page('boss', null, 'lab');
  assert.equal(boss.last.me.station, true); assert.equal(far.last.me.station, false);
  const ops = ['connect', 'disconnect', 'servo', 'resetAlarm', 'resetProgram', 'run', 'override', 'cap', 'output', 'hand', 'tool', 'jog', 'step', 'limits', 'watch', 'pcSave', 'ctlRead', 'compare', 'upload', 'sendCheck', 'download', 'teach', 'log', 'stage', 'confirmRobot', 'simSpeed', 'load', 'estop'];
  for (const op of ops) { await assert.rejects(ann.call(op, { name: 'UBP', confirm: true }), /Ask to operate first/, op); await assert.rejects(ben.call(op, { name: 'UBP', confirm: true }), /not approved to operate/, op); }
  await assert.rejects(ann.call('constructor'), /Ask to operate|Unknown/); await assert.rejects(boss.call('servo', { on: true }), /another robot/);
  await assert.rejects(ben.call('ask'), /not approved/);
  await ann.call('ask');
  await assert.rejects(ann.call('ask'), /already waiting/);
  const give = { robot: 1, person: ann.id, minutes: 30, confirm: true };
  for (const minutes of [undefined, 0, -5, 1.5, 721, '30', null, NaN]) await assert.rejects(boss.call('unlock', { ...give, minutes }), /Choose a time/);
  await assert.rejects(ann.call('unlock', give), /only on the robot PC/); await assert.rejects(far.call('unlock', give), /only on the robot PC/);
  await assert.rejects(far.call('lock', { robot: 1 }), /only on the robot PC/);
  const benHere = await l.page('ben', null, 'station'); await assert.rejects(benHere.call('unlock', give), /not approved/);
  await assert.rejects(boss.call('unlock', { ...give, confirm: undefined }), /Check the station/);
  await assert.rejects(boss.call('unlock', { ...give, person: ben.id }), /no longer waiting/);
  await boss.call('unlock', give);
  await until('ann is told', () => ann.last.turn?.on === true);
  await ann.call('connect', { confirm: true });

  // A second person waits; another robot is refused; the next one needs a new unlock.
  await assert.rejects(ann.call('servo', { on: true, confirm: true }, 2), /another robot/);
  const ann2 = await l.page('ann', 2); await assert.rejects(ann2.call('ask'), /already operate Robot 1/);
  await cem.call('ask'); await assert.rejects(cem.call('servo', { on: false }), /Ask to operate first/);
  await assert.rejects(boss.call('unlock', { ...give, person: cem.id }), /still operates/);
  await cem.call('pcList'); await cem.call('ctlList'); // watching is allowed
  await ann.call('finish');
  await until('robot 1 is free', () => boss.last.lobby.robots[0].operator === null);
  await assert.rejects(ann.call('servo', { on: false }), /Ask to operate first/); await assert.rejects(cem.call('servo', { on: false }), /Ask to operate first/);
  assert.equal(boss.last.lobby.robots[0].waiting[0].email, 'cem@test.example');
  await boss.call('unlock', { ...give, person: cem.id }); await cem.call('servo', { on: false });
  await boss.call('lock', { robot: 1 }); await assert.rejects(cem.call('servo', { on: false }), /Ask to operate first/);
  assert.equal(cem.all.at(-1).reason, 'Locked by the instructor');
  for (const p of [ann, ben, cem, far, ann2, benHere]) p.close();
});

test('a lost operator, a removed tick and the time limit each stop the arm and lock the robot', { timeout: 60_000 }, async () => {
  const start = async (who: string): Promise<Page> => { const p = await l.page(who, 1); await l.operate(boss, p, 1); await p.call('servo', { on: true, confirm: true }); await p.call('run', { name: 'SWING', cycle: false, confirm: true }); await wait(200); assert.equal(await l.moving(1), true); return p; };
  const over = async (why: RegExp, p: Page | null, ms = 1500): Promise<void> => { await until('the turn ends', () => boss.last.lobby.robots[0].operator === null, ms); await wait(400); assert.equal(await l.moving(1), false); if (p) assert.match(p.all.at(-1).reason, why); };
  const frozen = await start('ann'); frozen.mute();
  const t = performance.now(); await over(/lost/, null, 5000); assert.ok(performance.now() - t < 4500); frozen.close();
  const cut = await start('ann'); cut.ws.terminate(); await over(/lost/, null);
  const removed = await start('cem'); l.fake.people.set('cem@test.example', { admin: false, approved: true, real: false }); await l.gateway.recheck(); await over(/No longer approved/, removed); assert.equal(removed.last.me.real, false); removed.close();
  const long = await start('dia'); l.time.add += 3600_000; await wait(700); assert.equal(boss.last.lobby.robots[0].operator?.email, 'dia@test.example'); await l.signIn('boss', l.cookies.get('boss')); l.time.add += 11 * 3600_000; await over(/time is over|sign-in has ended/, long); long.close(); l.time.add = 0;

  // The time that was chosen at the unlock.
  const short = await l.page('ann', 1); await short.call('ask'); await boss.call('unlock', { robot: 1, person: short.id, minutes: 15, confirm: true }); if (!short.last.state.connected) await short.call('connect', { confirm: true });
  await short.call('servo', { on: true, confirm: true }); await short.call('resetProgram'); await short.call('run', { name: 'SWING', cycle: false, confirm: true }); await wait(200); assert.equal(await l.moving(1), true);
  l.time.add += 14 * 60_000; await wait(700); assert.equal(boss.last.lobby.robots[0].operator?.id, short.id); l.time.add += 60_000; await over(/The time is over/, short); short.close(); l.time.add = 0;

  // A jog ends at once when the window goes away.
  const j = await l.page('eva', 1); await l.operate(boss, j, 1); await j.call('resetProgram'); const stop = l.jog(j, 1); await wait(500); assert.equal(await l.moving(1), true);
  j.ws.terminate(); stop(); await wait(300); assert.equal(await l.moving(1), false);

  // The internet is lost: the person goes on.
  const k = await l.page('eva', 1); await l.operate(boss, k, 1); l.fake.down = true; l.fake.people.delete('eva@test.example'); await l.gateway.recheck(); await k.call('servo', { on: false });
  l.fake.down = false; await l.gateway.recheck(); assert.equal(await k.closed, 4401); // now it is certain
});

test('STOP by somebody else ends a jog until the button is released, and cancels a start on its way', async () => {
  const p = await l.page('ann', 1), ben = await l.page('ben', 1); await l.operate(boss, p, 1); await p.call('servo', { on: true, confirm: true });
  const release = l.jog(p, -1); await wait(500); assert.equal(await l.moving(1), true);
  await ben.call('stop'); await wait(300); assert.equal(await l.moving(1), false); assert.equal(await l.moving(1), false); // still held
  release(); await wait(300); const again = l.jog(p, -1); await wait(300); assert.equal(await l.moving(1), true); again(); await wait(400);
  for (let i = 0; i < 20; i++) { const run = p.call('run', { name: 'SWING', cycle: false, confirm: true }).catch(() => {}); if (i % 4) await wait(i % 4); await Promise.all([run, ben.call('stop')]); assert.equal(l.robots[0]!.vc.running, false, `start ${i} came after STOP`); }
  await p.call('resetProgram'); p.close(); ben.close();
});


test('after an unexpected error in the program nothing goes on moving', async () => {
  const a = await l.page('ann', 1), c = await l.page('cem', 2); l.fake.people.set('cem@test.example', { admin: false, approved: true, real: true }); await l.gateway.recheck();
  for (const [p, r] of [[a, 1], [c, 2]] as const) { await l.operate(boss, p, r); await p.call('servo', { on: true, confirm: true }); await p.call('resetProgram'); await p.call('run', { name: 'SWING', cycle: false, confirm: true }); }
  await wait(200); assert.deepEqual([await l.moving(1), await l.moving(2)], [true, true]);
  await l.gateway.stopEverything('An error in the gateway program');
  await wait(300); assert.deepEqual([await l.moving(1), await l.moving(2)], [false, false]);
  await assert.rejects(a.call('run', { name: 'SWING', confirm: true }), /Ask to operate first/);
});

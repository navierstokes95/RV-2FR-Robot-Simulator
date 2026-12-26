import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compile } from '../packages/basic/parser.ts';
import { VirtualController } from '../packages/controller/controller.ts';
import { parseProgram } from '../packages/core/program.ts';
import { IN, OUT } from '../packages/station/station.ts';

const dir = new URL('../programs/backup/', import.meta.url);
export const files = () => readdirSync(dir).map((f) => parseProgram(f.replace(/\.prg$/i, ''), readFileSync(new URL(f, dir), 'latin1')));
/** Repeatable random numbers. */
const seeded = (s: number) => () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };

function until(c: VirtualController, cond: () => boolean, seconds: number, what: string): void {
  const end = c.time + seconds;
  while (!cond()) {
    c.tick();
    if (c.alarm) assert.fail(`${what}: ${c.alarm.text}`);
    if (c.time > end) assert.fail(`${what}: not reached. Slot 1 at ${JSON.stringify(c.interp.info(1))}, slot 3 ${JSON.stringify(c.interp.info(3))}, events ${JSON.stringify(c.station.events.slice(-5))}`);
  }
}
function started(seed = 1): VirtualController {
  const c = new VirtualController(files(), seeded(seed));
  c.setServo(true);
  c.run();
  until(c, () => c.station.readOut(OUT.ledReset) === 1, 3, 'reset lamp');
  c.station.buttons.reset = true;
  until(c, () => c.interp.info(1).program === 'MAIN' && c.interp.info(1).line === 49, 60, 'homing');
  c.station.buttons.reset = false;
  c.station.buttons.start = true;
  until(c, () => c.station.readOut(OUT.stationFree) === 1, 5, 'station free');
  c.station.buttons.start = false;
  return c;
}

test('all 14 programs compile', () => { for (const f of files()) compile(f.name, f.lines); });

for (const colour of ['red', 'silver', 'black'] as const)
  for (const seed of [1, 2, 3])
    test(`MAIN assembles a ${colour} cylinder (start angle ${seed})`, () => {
      const c = started(seed);
      c.station.load(colour);
      until(c, () => c.station.finished.length === 1, 240, colour);
      assert.deepEqual(c.station.finished[0]!.issues, []);
      assert.equal(c.station.snapshot().pistons[colour === 'black' ? 'silver' : 'black'], 3);
      until(c, () => c.station.readOut(OUT.stationFree) === 1, 20, 'ready for the next part');
    });

test('a cylinder without a notch goes to magazine 1, then the next one is made', () => {
  const c = started();
  c.station.load('red', true);
  c.station.load('silver');
  until(c, () => c.station.rejected.bodies === 1, 120, 'reject');
  until(c, () => c.station.finished.length === 1, 240, 'next part');
  assert.equal(c.station.finished[0]!.ok, true);
});

test('a bad cover goes to magazine 2 and a new one is fitted', () => {
  const c = started();
  c.station.badCover();
  c.station.load('red');
  until(c, () => c.station.finished.length === 1, 300, 'product');
  assert.equal(c.station.rejected.covers, 1);
  assert.equal(c.station.finished[0]!.ok, true);
});

test('five parts in a row: the pallet runs empty and Start confirms the refill', () => {
  const c = started(7);
  for (let i = 0; i < 5; i++) c.station.load('red');
  until(c, () => c.station.readOut(OUT.ledQ1) === 1 && c.station.readOut(OUT.ledQ2) === 1, 900, 'pallet empty');
  assert.equal(c.station.finished.length, 4);
  c.station.fillPistons();
  c.station.buttons.start = true;
  until(c, () => c.station.readOut(OUT.ledQ1) === 0, 5, 'confirmed');
  c.station.buttons.start = false;
  until(c, () => c.station.finished.length === 5, 240, 'fifth part');
  assert.ok(c.station.finished.every((f) => f.ok));
});

test('an empty cover magazine lights Q2 and waits for Start', () => {
  const c = started();
  c.station.emptyMagazine('cover');
  c.station.load('red');
  until(c, () => c.station.readOut(OUT.ledQ2) === 1, 240, 'Q2 lamp');
  c.station.fillCovers();
  c.station.buttons.start = true;
  until(c, () => c.station.readOut(OUT.ledQ2) === 0, 5, 'confirmed');
  c.station.buttons.start = false;
  until(c, () => c.station.finished.length === 1, 240, 'product');
  assert.equal(c.station.finished[0]!.ok, true);
});

test('the Stop button pauses the arm at many moments and Start continues without faults', () => {
  const c = started(3);
  c.station.load('black');
  let stops = 0;
  while (c.station.finished.length === 0) {
    for (let i = 0; i < 700 && !c.station.finished.length; i++) { c.tick(); assert.equal(c.alarm, null); }
    c.station.buttons.stop = true;
    for (let i = 0; i < 60; i++) c.tick();
    c.station.buttons.stop = false;
    const q = [...c.motion.q], m = c.motion.moving && c.motion.holding;
    for (let i = 0; i < 100; i++) c.tick();
    if (m) { assert.deepEqual([...c.motion.q], q); stops++; }
    c.station.buttons.start = true;
    for (let i = 0; i < 60; i++) c.tick();
    c.station.buttons.start = false;
    assert.ok(c.time < 600, `stuck at ${JSON.stringify(c.interp.info(1))}`);
  }
  assert.ok(stops > 3, `only ${stops} stops during motion`);
  assert.deepEqual(c.station.finished[0]!.issues, []);
});

test('controller stop, emergency stop and restart continue the same cycle', () => {
  const c = started(2);
  c.station.load('silver');
  for (let i = 0; i < 5000; i++) c.tick();
  c.stop();
  for (let i = 0; i < 50; i++) c.tick();
  const q = [...c.motion.q];
  for (let i = 0; i < 200; i++) c.tick();
  assert.deepEqual([...c.motion.q], q);
  c.run();
  for (let i = 0; i < 1000; i++) c.tick();
  c.setEstop(true);
  assert.equal(c.servo, false);
  assert.throws(() => c.setServo(true));
  assert.throws(() => c.run());
  for (let i = 0; i < 50; i++) c.tick();
  c.setEstop(false); c.resetAlarm(); c.setServo(true); c.run();
  until(c, () => c.station.finished.length === 1, 240, 'product');
  assert.deepEqual(c.station.finished[0]!.issues, []);
});

test('releasing Reset stops the homing motion', () => {
  const c = new VirtualController(files(), seeded(1));
  c.motion.q[0]! += 1; c.motion.q[1]! += 0.4;
  c.setServo(true); c.run();
  c.station.buttons.reset = true;
  for (let i = 0; i < 300; i++) c.tick();
  assert.ok(c.motion.moving);
  c.station.buttons.reset = false;
  for (let i = 0; i < 40; i++) c.tick();
  const q = [...c.motion.q];
  for (let i = 0; i < 100; i++) c.tick();
  assert.deepEqual([...c.motion.q], q);
  c.station.buttons.reset = true;
  until(c, () => c.interp.info(1).program === 'MAIN', 60, 'home');
});

test('an unknown command stops with program and line number', () => {
  const c = new VirtualController(files());
  c.programs.set('BAD', parseProgram('BAD', '1 M_Out(0) = 1\r\n2 Mxt 1, pX\r\n'));
  c.setServo(true);
  assert.throws(() => c.run(1, 'BAD'), /Mxt.*not supported/);
  c.programs.set('BAD2', parseProgram('BAD2', "1 M_Out(0) = 1\r\n2 mUnknown = mNope + 1\r\n"));
  c.run(1, 'BAD2');
  c.tick();
  assert.match(c.alarm!.text, /BAD2 line 2/);
});

test('jogging stops 140 ms after the last command', () => {
  const c = new VirtualController(files());
  c.setServo(true);
  const y0 = c.motion.q[0]!;
  c.jog({ mode: 'joint', dir: [1, 0, 0, 0, 0, 0] });
  for (let i = 0; i < 20; i++) c.tick();
  assert.ok(c.motion.q[0]! > y0);
  for (let i = 0; i < 60; i++) c.tick();
  const q = c.motion.q[0];
  for (let i = 0; i < 60; i++) c.tick();
  assert.equal(c.motion.q[0], q);
});
void IN;

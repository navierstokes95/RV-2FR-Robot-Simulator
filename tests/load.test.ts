import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { lab, wait } from './lab.ts';

let l: Awaited<ReturnType<typeof lab>>;
before(async () => { l = await lab(4395); });
after(() => l.close());

test('jog and STOP stay quick with four operators and 30 watching windows', { timeout: 60_000 }, async (t) => {
  const boss = await l.page('boss', null, 'station'), who = ['ann', 'cem', 'dia', 'eva'];
  const w = await Promise.all(who.map((n, i) => l.page(n, i + 1)));
  for (const [i, p] of w.entries()) { await l.operate(boss, p, i + 1); await p.call('servo', { on: true, confirm: true }); }
  const watchers = ['ben', 'fay', 'ann', 'cem', 'dia'].flatMap((n) => Array.from({ length: 6 }, (_x, i) => [n, (i % 4) + 1] as const));
  for (const [n, r] of watchers) await l.page(n, r);
  const waits: number[] = [];
  for (let round = 0; round < 5; round++) {
    const from = [1, 2, 3, 4].map(l.j1), stop = w.map((p) => l.jog(p, round % 2 ? -1 : 1));
    await wait(1000);
    [1, 2, 3, 4].forEach((r, i) => assert.ok(Math.abs(l.j1(r) - from[i]!) > 0.5, `robot ${r} stood still`));
    await Promise.all(w.map(async (p) => { const t0 = performance.now(); await p.call('stop'); waits.push(performance.now() - t0); }));
    for (const s of stop) s();
    await wait(400);
  }
  waits.sort((a, b) => a - b);
  t.diagnostic(`STOP answered after ${waits[waits.length >> 1]!.toFixed(1)} ms (middle), ${waits.at(-1)!.toFixed(1)} ms (slowest)`);
  assert.ok(waits[waits.length >> 1]! < 50 && waits.at(-1)! < 250, waits.join(' '));
});

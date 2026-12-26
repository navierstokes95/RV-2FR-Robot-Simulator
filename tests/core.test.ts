import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { D2R, R2D, TOOLS, fkFlange, ikFlags, ikNear, inv, matToPose, mul, poseToMat, structureFlag, type Joints, type Pose } from '../packages/core/kinematics.ts';
import { canonical, numberLines, parseProgram, serializeProgram, untaught } from '../packages/core/program.ts';

const dir = new URL('../programs/backup/', import.meta.url);
const load = (n: string) => parseProgram(n, readFileSync(new URL(`${n}.prg`, dir), 'latin1'));

test('forward kinematics matches the taught pair in COVERASMB', () => {
  const f = load('COVERASMB');
  const j = [...f.positions.find((p) => p.name === 'jCoverScrewedOn')!.value.v] as Joints;
  j[5] -= 65 * D2R;
  const want = f.positions.find((p) => p.name === 'pCoverWithAngle')!.value.v;
  const got = matToPose(mul(fkFlange(j), poseToMat(TOOLS[1]!.pose)));
  assert.ok(Math.hypot(got[0] - want[0]!, got[1] - want[1]!, got[2] - want[2]!) < 0.5);
  for (const i of [3, 4, 5]) assert.ok(Math.abs(got[i]! - want[i]!) < 0.05 * D2R, `axis ${i}: ${got[i]! * R2D}`);
});

test('inverse then forward returns every taught station position', () => {
  const tool: Record<string, number> = { p_Belt: 2, p_SilPistonPal1: 3, p_SilPistonPal4: 3, p_BlkPistonPal1: 3, p_BlkPistonPal4: 3, p_SpringMagazine: 3, p_ProductOutput: 2 };
  const f = load('UBP');
  const home = f.positions.find((p) => p.name === 'j_Home')!.value.v;
  assert.equal(structureFlag(home), 7);
  for (const p of f.positions) {
    if (p.value.t !== 'P') continue;
    const T = poseToMat(TOOLS[tool[p.name] ?? 1]!.pose), M = poseToMat(p.value.v as Pose);
    const q = ikFlags(mul(M, inv(T)), p.value.fl1, p.value.fl2, home);
    assert.ok(q, `${p.name} is reachable`);
    const back = mul(fkFlange(q), T);
    back.forEach((v, i) => assert.ok(Math.abs(v - M[i]!) < 1e-6, `${p.name} element ${i}`));
  }
});

test('nearest solution follows random poses', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let n = 0; n < 500; n++) {
    const q = [(rnd() - 0.5) * 4, (rnd() - 0.5) * 2, 0.3 + rnd() * 2, (rnd() - 0.5) * 3, 0.2 + rnd() * 1.5, (rnd() - 0.5) * 8] as Joints;
    const r = ikNear(fkFlange(q), q)!;
    q.forEach((v, i) => assert.ok(Math.abs(v - r[i]!) < 1e-6, `joint ${i + 1}`));
  }
});

test('all 14 programs load and save back unchanged', () => {
  const files = readdirSync(dir).filter((f) => f.endsWith('.prg'));
  assert.equal(files.length, 14);
  for (const file of files) {
    const text = readFileSync(new URL(file, dir), 'latin1');
    const p = parseProgram(file.slice(0, -4), text);
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    assert.equal(serializeProgram(p, eol).trimEnd(), text.trimEnd(), file);
    assert.equal(canonical(parseProgram('X', serializeProgram(p))), canonical(p));
  }
});

test('missing, repeated or mixed-up line numbers are corrected; good programs stay unchanged', () => {
  assert.equal(numberLines("1 'New program\nMov j_Home \n2 End\n"), "1 'New program\n2 Mov j_Home\n3 End\n");
  assert.equal(numberLines('1 Dly 1\n1 End'), '1 Dly 1\n2 End');
  assert.equal(numberLines('5 Dly 1\n2 End'), '1 Dly 1\n2 End');
  assert.equal(numberLines('10 Dly 1\n20 End'), '10 Dly 1\n20 End');
  assert.equal(numberLines('    Dly 1\nEnd\np1=(1,2,3,4,5,6)(7,0)'), '1     Dly 1\n2 End\np1=(1,2,3,4,5,6)(7,0)');
  assert.throws(() => parseProgram('TEST', 'Mov j_Home '), /no line number/);
  for (const n of readdirSync(dir)) { const t = readFileSync(new URL(n, dir), 'latin1'); assert.equal(numberLines(t), t, n); }
});

test('finds the positions a program uses but does not have yet', () => {
  const f = parseProgram('TEST', "1 Mov P1 'not P9\n2 Mov p1\n3 P2 = P_Curr\n4 P2.Z = P3.Z + 10\n5 Mov J1\n6 Mov p_Belt\n7 CallP \"PROG\"\n8 JOvrd 20\n9 Def Pos pX\n10 GoTo *P7\n11 Mov P4\n12 Mov pArr(1)\nP4=(1,2,3,4,5,6)(7,0)");
  assert.deepEqual(untaught(f), ['P1', 'P2', 'P3', 'J1', 'pX']);
});

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { SESSION_MS } from '../apps/server/auth.ts';
import { makeCertificate, openssl } from '../scripts/certificate.ts';
import { SITE, lab, until, wait } from './lab.ts';
import { makeToken } from './people.ts';

let l: Awaited<ReturnType<typeof lab>>;
before(async () => { l = await lab(4399); });
after(() => l.close());
const refused = async (ws: ReturnType<typeof l.socket>): Promise<string> => String((await once(ws, 'error'))[0]);

test('without a sign-in only the sign-in page opens', async () => {
  for (const cookie of ['', 'rv2fr_4399=wrong']) {
    for (const p of ['/', '/auth/']) { const r = await l.ask(p, { cookie }); assert.equal(r.code, 200); assert.match(r.text, /Open the website/); assert.ok(r.text.includes(`data-site="${SITE}"`)); assert.match(String(r.headers['content-security-policy']), /script-src 'sha256-/); assert.match(String(r.headers['set-cookie']), /HttpOnly; SameSite=Lax/); }
    for (const p of ['/index.html', '/assets/index.js', '/robot/base.STL', '/auth/me']) assert.equal((await l.ask(p, { cookie })).code, 401, p);
    assert.match(await refused(l.socket(cookie, 1)), /401/);
  }
});

test('other websites, host names and paths are refused', async () => {
  const { cookie } = await l.signIn('ann');
  assert.equal((await l.ask('/robot/base.STL', { cookie })).code, 200);
  assert.equal((await l.ask('/robot/base.STL', { cookie, host: 'evil.example' })).code, 403);
  for (const p of ['/robot/..%2f..%2fpackage.json', '/robot/..%5c..%5cpackage.json']) assert.equal((await l.ask(p, { cookie })).code, 404, p);
  for (const from of ['http://evil.example', SITE, 'http://127.0.0.1:1']) assert.match(await refused(l.socket(cookie, 1, 'lab', from)), /401/, from);
  for (const path of ['/auth/finish', '/auth/logout']) { for (const origin of ['http://evil.example', SITE, null]) assert.equal((await l.ask(path, { method: 'POST', cookie, origin })).code, 403); assert.equal((await l.ask(path, { cookie })).code, 405); }
  assert.equal(JSON.parse((await l.ask('/auth/me', { cookie })).text).email, 'ann@test.example');
});

test('the hand-over gives a clear answer for everybody', async () => {
  assert.equal((await l.signIn('ann')).code, 204);
  const no = await l.signIn('stranger'); assert.equal(no.code, 403); assert.match(no.text, /not approved/); assert.equal(no.cookie, '');
  assert.match((await l.signIn('ann', '', makeToken('ann@test.example', { forged: true }))).text, /does not accept/);
  l.fake.down = true; assert.match((await l.signIn('ann')).text, /could not be reached/); l.fake.down = false;
  assert.equal((await l.ask('/auth/finish', { method: 'POST', body: '{' })).code, 400); assert.equal((await l.ask('/auth/finish', { method: 'POST', body: 'null' })).code, 400);
  assert.equal((await l.ask('/auth/finish', { method: 'POST', body: 'x'.repeat(30_000) })).code, 413);
});

test('signing in again keeps the windows; another person or signing out closes them', async () => {
  const p = await l.page('cem', 1), cookie = l.cookies.get('cem')!, ends = p.last.me.expires;
  await wait(20); assert.equal((await l.signIn('cem', cookie)).code, 204); await until('the new end is shown', () => p.last.me.expires > ends); await p.call('pcList');
  const other = await l.signIn('dia', cookie); assert.equal(await p.closed, 4401); assert.equal((await l.ask('/auth/me', { cookie })).code, 401);
  l.cookies.set('dia', other.cookie); const q = await l.page('dia', 1);
  assert.equal((await l.ask('/auth/logout', { method: 'POST', cookie: other.cookie })).code, 204); assert.equal(await q.closed, 4401);
});

test('after 12 hours an open window can stop a robot and nothing else', async () => {
  const boss = await l.page('boss', null, 'station'), p = await l.page('eva', 1); await l.operate(boss, p, 1); await p.call('servo', { on: true, confirm: true });
  l.time.add = SESSION_MS + 1000; await until('the turn ends', () => p.all.at(-1)?.on === false);
  for (const op of ['servo', 'jog', 'pcRead', 'ask', 'finish', 'siteList']) await assert.rejects(p.call(op), /sign-in has ended/, op);
  await p.call('stop'); await p.call('stopAll'); l.time.add = 0;
  boss.close(); p.close();
});

test('too many windows, requests and sign-in attempts are refused', async () => {
  const many = await Promise.all(Array.from({ length: 8 }, () => l.page('fay', 2)));
  assert.match(await refused(l.socket(l.cookies.get('fay')!, 2)), /429/);
  for (let i = 0; i < 400; i++) many[0]!.ws.send('{"t":"pong"}');
  assert.equal(await many[0]!.closed, 1008);
  many[1]!.ws.send('no json'); assert.equal(await many[1]!.closed, 1007);
  for (const m of many) m.close();
  let code = 0; for (let i = 0; i < 70; i++) code = (await l.ask('/auth/')).code;
  assert.equal(code, 429);
});

test('HTTPS with our own certificate works, and the cookie is only sent with encryption', { skip: !openssl() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rv2fr-cert-')), f = makeCertificate(dir, '172.16.0.9');
  assert.throws(() => makeCertificate(dir, '172.16.0.9'), /already a certificate/);
  const x = await lab(4400, { tls: { key: readFileSync(f.key, 'utf8'), cert: readFileSync(f.cert, 'utf8') } });
  try {
    const r = await x.signIn('ann'); assert.equal(r.code, 204); assert.match(String(r.headers['set-cookie']), /Secure/);
    const p = await x.page('ann', 1); assert.equal(p.last.me.station, false);
  } finally { await x.close(); rmSync(dir, { recursive: true, force: true }); }
});

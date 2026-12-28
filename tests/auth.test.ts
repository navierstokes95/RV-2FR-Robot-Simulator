import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Auth, IDLE_MS, SESSION_MS } from '../apps/server/auth.ts';
import { firebase, Unclear } from '../apps/server/cloud.ts';
import { readSettings, type Settings } from '../apps/server/settings.ts';
import { PROJECT, makeToken, standInCloud } from './people.ts';

/** `fake` stands in for the website's database. */
function setup() {
  const t = { now: Date.now() }, fake = standInCloud(() => t.now), auth = new Auth(fake.cloud, PROJECT, () => t.now);
  const signIn = (email: string, claims: object = {}, old: Parameters<Auth['finish']>[4] = null) => { const k = auth.begin(); return auth.finish(k, k, makeToken(email, { exp: t.now / 1000 + 3600, ...claims }), `refresh ${email}`, old); };
  return { t, fake, auth, signIn };
}

test('approved people get in, in any letter case; others do not', async () => {
  const s = setup();
  const ann = s.auth.find((await s.signIn('Ann@Test.example'))!)!;
  assert.deepEqual([ann.email, ann.admin, ann.real], ['ann@test.example', false, true]);
  assert.equal(s.auth.find((await s.signIn('ben@test.example'))!)!.real, false);
  assert.equal(s.auth.find((await s.signIn('boss@test.example'))!)!.admin, true);
  await assert.rejects(s.signIn('stranger@test.example'), /stranger@test\.example is not approved/);
});

test('forged, foreign, old and incomplete sign-ins are refused', async () => {
  const s = setup();
  await assert.rejects(s.signIn('ann@test.example', { forged: true }), /does not accept/); // the database checks the signature
  for (const wrong of [{ aud: 'other' }, { iss: 'https://securetoken.google.com/other' }]) await assert.rejects(s.signIn('ann@test.example', wrong), /another website/);
  await assert.rejects(s.signIn('ann@test.example', { exp: s.t.now / 1000 - 1 }), /too old/);
  for (const wrong of [{ email_verified: false }, { email: undefined }, { email: 'a/b@test.example' }, { firebase: { sign_in_provider: 'password' } }]) await assert.rejects(s.signIn('ann@test.example', wrong), /with Google/);
  const k = s.auth.begin();
  for (const bad of [undefined, 7, 'x', 'a.b.c', 'x'.repeat(6000)]) { const n = s.auth.begin(); await assert.rejects(s.auth.finish(n, n, bad, 'r'), /unreadable/); }
  await assert.rejects(s.auth.finish(k, 'other', makeToken('ann@test.example'), 'r'), /too old or was already used/);
  await assert.rejects(s.auth.finish(k, undefined, makeToken('ann@test.example'), 'r'), /already used/);
});

test('a hand-over works once and for ten minutes', async () => {
  const s = setup(), k = s.auth.begin();
  assert.ok(await s.auth.finish(k, k, makeToken('ann@test.example'), 'r'));
  await assert.rejects(s.auth.finish(k, k, makeToken('ann@test.example'), 'r'), /already used/);
  const l = s.auth.begin(); s.t.now += 11 * 60_000;
  await assert.rejects(s.auth.finish(l, l, makeToken('ann@test.example', { exp: s.t.now / 1000 + 60 }), 'r'), /too old/);
});

test('a sign-in lasts 12 hours; signing in again renews it without closing windows', async () => {
  const s = setup(), cookie = (await s.signIn('ann@test.example'))!, ann = s.auth.find(cookie)!;
  s.t.now += SESSION_MS - 1000;
  assert.equal(s.auth.find(cookie), ann);
  assert.equal(await s.signIn('ann@test.example', {}, ann), null);
  s.t.now += SESSION_MS - 1000; assert.equal(s.auth.find(cookie), ann);
  s.t.now += 1000; assert.equal(s.auth.find(cookie), null); assert.equal(s.auth.status(ann), 'expired');
  const ben = s.auth.find((await s.signIn('ben@test.example'))!)!;
  assert.ok(await s.signIn('ann@test.example', {}, ben)); // another person gets their own sign-in
  assert.equal(s.auth.find(undefined), null); assert.equal(s.auth.find('x'), null);
});

test('a sign-in without an open window ends', async () => {
  const s = setup(), cookie = (await s.signIn('ann@test.example'))!, ann = s.auth.find(cookie)!;
  s.t.now += IDLE_MS; s.auth.idle(new Set([ann.id]));
  s.t.now += IDLE_MS; s.auth.idle(new Set()); assert.equal(s.auth.find(cookie), ann);
  s.t.now += 1; s.auth.idle(new Set()); assert.equal(s.auth.find(cookie), null); assert.equal(s.auth.status(ann), 'gone');
});

test('changes in the list count at once; a lost internet connection removes nobody', async () => {
  const s = setup(), ann = s.auth.find((await s.signIn('ann@test.example'))!)!;
  assert.equal(await s.auth.recheck(ann), false);
  s.fake.people.set('ann@test.example', { admin: false, approved: true, real: false });
  assert.equal(await s.auth.recheck(ann), true); assert.equal(ann.real, false);
  s.fake.people.delete('ann@test.example'); s.fake.down = true;
  assert.equal(await s.auth.recheck(ann), false); assert.equal(s.auth.status(ann), 'ok');
  s.fake.down = false;
  assert.equal(await s.auth.recheck(ann), true); assert.equal(s.auth.status(ann), 'gone');
});

test('the sign-in at Google is renewed every hour, and ends when Google says so', async () => {
  const s = setup(), ann = s.auth.find((await s.signIn('ann@test.example'))!)!;
  s.t.now += 58 * 60_000; await s.auth.recheck(ann); assert.equal(s.fake.renewed, 1);
  assert.deepEqual(await s.auth.programs(ann), [{ name: 'MYPROG', saved: '' }]); assert.equal(s.fake.renewed, 1);
  s.t.now += 58 * 60_000; s.fake.disabled = true; await s.auth.recheck(ann);
  assert.equal(s.auth.status(ann), 'gone');
});

test('answers of the database are read correctly', async () => {
  const asked: string[] = [], reply = { status: 200, body: {} as object };
  const settings: Settings = { projectId: PROJECT, apiKey: 'k', site: 'https://site.test', address: new URL('https://10.0.0.1:4380'), emulator: false };
  const c = firebase(settings, (async (u: string) => { asked.push(u); if (reply.status === 0) throw new TypeError('fetch failed'); return new Response(JSON.stringify(reply.body), { status: reply.status }); }) as typeof fetch);
  reply.status = 404; assert.deepEqual(await c.access('t', 'a@b.c'), { admin: false, approved: false, real: false });
  assert.match(asked[0]!, /^https:\/\/firestore\.googleapis\.com\/v1\/projects\/demo-rv2fr\/databases\/\(default\)\/documents\/admins\/a%40b\.c$/);
  for (const status of [0, 403, 429, 500]) { reply.status = status; await assert.rejects(c.access('t', 'a@b.c'), Unclear, String(status)); await assert.rejects(c.refresh('r'), Unclear, String(status)); }
  reply.status = 400; reply.body = { error: { message: 'USER_DISABLED' } }; await assert.rejects(c.refresh('r'), /not valid any more/);
  reply.status = 200; reply.body = { documents: [{ name: 'x/programs/MAIN', fields: { saved: { timestampValue: '2027-01-01T00:00:00Z' } } }] };
  assert.deepEqual(await c.programs('t', 'a@b.c'), [{ name: 'MAIN', saved: '2027-01-01T00:00:00Z' }]);
});

test('settings without encryption or with a wrong address are refused', () => {
  const ok = { VITE_FIREBASE_PROJECT_ID: 'p', VITE_FIREBASE_API_KEY: 'k', VITE_SITE: 'https://site.web.app', VITE_ROBOT_ADDRESS: 'https://172.16.0.9:4380' };
  assert.equal(typeof readSettings('', ok), 'object');
  assert.equal(typeof readSettings('', { ...ok, VITE_ROBOT_ADDRESS: 'http://localhost:4380' }), 'object');
  for (const bad of [{ VITE_ROBOT_ADDRESS: 'http://172.16.0.9:4380' }, { VITE_ROBOT_ADDRESS: '172.16.0.9' }, { VITE_ROBOT_ADDRESS: 'https://172.16.0.9:4380/x' }, { VITE_SITE: 'http://site.web.app' }, { VITE_SITE: undefined }, { VITE_FIREBASE_API_KEY: '' }]) assert.equal(typeof readSettings('', { ...ok, ...bad }), 'string', JSON.stringify(bad));
});

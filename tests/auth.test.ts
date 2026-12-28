import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Auth, SESSION_MS, type Provider } from '../apps/server/auth.ts';

const CLIENT = '1-test.apps.googleusercontent.com', BACK = 'http://localhost:4380/auth/callback';
const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

/** An Auth with a stand-in for Google. `reply` changes what "Google" puts in the token. */
function setup(config: string | null = JSON.stringify({ clientId: CLIENT, clientSecret: 'test-secret', admin: 'Boss@Gmail.com' })) {
  const dir = mkdtempSync(join(tmpdir(), 'rv2fr-auth-')); dirs.push(dir);
  if (config !== null) writeFileSync(join(dir, 'auth.json'), config);
  const t = { now: Date.now() }, sent: URLSearchParams[] = [], token: { claims: object; status: number; down: boolean } = { claims: {}, status: 200, down: false };
  let asked = new URLSearchParams();
  const google: Provider = {
    authorize: 'https://google.test/auth', token: 'https://google.test/token', issuers: ['https://accounts.google.com'],
    fetch: (async (_u: string, o: { body: URLSearchParams }) => {
      if (token.down) throw new TypeError('fetch failed');
      sent.push(o.body);
      const claims = { iss: 'https://accounts.google.com', aud: CLIENT, nonce: asked.get('nonce'), exp: t.now / 1000 + 3600, email: 'boss@gmail.com', email_verified: true, ...token.claims };
      return new Response(JSON.stringify(token.status === 200 ? { id_token: `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.x` } : { error: 'invalid_client' }), { status: token.status });
    }) as unknown as Provider['fetch'],
  };
  const make = () => new Auth(dir, google, () => t.now);
  const auth = make();
  const begin = () => { const b = auth.begin(BACK); asked = new URL(b.url).searchParams; return b; };
  const signIn = (claims: object = {}) => { token.claims = claims; const b = begin(); return auth.finish(new URLSearchParams({ state: b.state, code: 'c' }), b.state); };
  return { dir, t, sent, token, make, auth, begin, signIn, asked: () => asked };
}

test('approved emails get in, in any letter case; others do not', async () => {
  const s = setup();
  assert.equal(s.auth.find(await s.signIn({ email: 'BOSS@gmail.com' }))?.email, 'boss@gmail.com');
  await assert.rejects(s.signIn({ email: 'ann@gmail.com' }), /ann@gmail\.com is not approved/);
  s.auth.add(' Ann@Gmail.com ');
  const ann = s.auth.find(await s.signIn({ email: 'ann@gmail.com' }))!;
  assert.equal(s.auth.isAdmin(ann.email), false);
  await assert.rejects(s.signIn({ email: 'ann@gmail.com', email_verified: false }), /not verified/);
  await assert.rejects(s.signIn({ email: undefined }), /not verified/);
});

test('sign-in uses PKCE, and always asks which account', async () => {
  const s = setup();
  await s.signIn();
  const q = s.asked(), body = s.sent[0]!;
  assert.equal(q.get('prompt'), 'select_account'); assert.equal(q.get('scope'), 'openid email'); assert.equal(q.get('redirect_uri'), BACK);
  assert.equal(q.get('code_challenge'), createHash('sha256').update(body.get('code_verifier')!).digest('base64url'));
  assert.equal(body.get('redirect_uri'), BACK);
});

test('a reply that was not meant for this sign-in is refused', async () => {
  const s = setup();
  for (const wrong of [{ nonce: 'other' }, { aud: 'other' }, { iss: 'https://evil.example' }, { exp: s.t.now / 1000 - 1 }, { exp: undefined }]) await assert.rejects(s.signIn(wrong), /not valid/);
  s.token.claims = {};
  const a = s.begin(), q = new URLSearchParams({ state: a.state, code: 'c' });
  await assert.rejects(s.auth.finish(q, undefined), /another browser/);
  await assert.rejects(s.auth.finish(q, 'other'), /another browser/);
  await assert.rejects(s.auth.finish(new URLSearchParams({ state: 'x', code: 'c' }), 'x'), /another browser/);
  await s.auth.finish(q, a.state);
  await assert.rejects(s.auth.finish(q, a.state), /too old/); // works once
  const b = s.begin(); s.t.now += 11 * 60_000;
  await assert.rejects(s.auth.finish(new URLSearchParams({ state: b.state, code: 'c' }), b.state), /too old/);
});

test('cancelled, offline and refused sign-ins give a clear message', async () => {
  const s = setup(), b = s.begin();
  await assert.rejects(s.auth.finish(new URLSearchParams({ state: b.state, error: 'access_denied' }), b.state), /cancelled/);
  s.token.down = true; await assert.rejects(s.signIn(), /internet connection/); s.token.down = false;
  s.token.status = 401; await assert.rejects(s.signIn(), /clientSecret/);
});

test('a sign-in survives a restart, lasts 12 hours, and the cookie is not on the disk', async () => {
  const s = setup(), cookie = await s.signIn();
  assert.ok(!readFileSync(join(s.dir, 'sessions.json'), 'utf8').includes(cookie));
  s.t.now += SESSION_MS - 1000;
  const again = s.make(), open = again.find(cookie)!;
  assert.equal(open.email, 'boss@gmail.com');
  s.t.now += 1000;
  assert.equal(again.find(cookie), null); assert.equal(again.status(open), 'expired');
  assert.equal(s.make().find(cookie), null);
  assert.equal(again.find(undefined), null); assert.equal(again.find('x'), null);
});

test('removing an email ends its sessions, also after a restart; the administrator stays', async () => {
  const s = setup(); s.auth.add('ann@gmail.com');
  const cookie = await s.signIn({ email: 'ann@gmail.com' }), ann = s.auth.find(cookie)!;
  s.auth.remove('ANN@gmail.com');
  assert.equal(s.auth.status(ann), 'gone'); assert.equal(s.auth.find(cookie), null); assert.equal(s.make().find(cookie), null);
  s.auth.add('ann@gmail.com'); assert.equal(s.auth.find(cookie), null); // approved again: must sign in again
  assert.throws(() => s.auth.remove('boss@gmail.com'), /not in the list/);
  assert.throws(() => s.auth.add('boss@gmail.com'), /already/); assert.throws(() => s.auth.add('ann@gmail.com'), /already/);
  for (const bad of ['', 'ann', 'a@b', 'a b@c.de', '<a@b.cd>', null]) assert.throws(() => s.auth.add(bad), /complete email/);
});

test('without complete settings nobody gets in', () => {
  for (const c of [null, '{', 'null', '{}', readFileSync(new URL('../auth.example.json', import.meta.url), 'utf8')]) {
    const s = setup(c);
    assert.ok(s.auth.setupProblem()); assert.throws(() => s.begin(), /not set up/);
  }
  assert.equal(setup('\uFEFF' + JSON.stringify({ clientId: CLIENT, clientSecret: 's', admin: 'a@b.cd' })).auth.setupProblem(), null);
});

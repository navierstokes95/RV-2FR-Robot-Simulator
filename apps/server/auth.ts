import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeSafe } from './store.ts';

export const SESSION_MS = 12 * 3600_000;
const LOGIN_MS = 10 * 60_000;
const GOOGLE = { authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', issuers: ['https://accounts.google.com', 'accounts.google.com'], fetch: globalThis.fetch };
export type Provider = typeof GOOGLE;

interface Config { clientId: string; clientSecret: string; admin: string }
/** `real`: may use the real robot. */
export interface User { email: string; added: string; real?: boolean }
/** `id` is the hash of the cookie. The cookie itself is never stored. */
export interface Session { id: string; email: string; expires: number; ended?: boolean }
interface Login { verifier: string; nonce: string; redirect: string; expires: number }
/** A refusal that the person at the screen may read. */
export class Refused extends Error {}

const random = (): string => randomBytes(32).toString('base64url');
const sha = (s: string, form: 'hex' | 'base64url'): string => createHash('sha256').update(s).digest(form);
const clean = (email: unknown): string => String(email ?? '').trim().toLowerCase();
const isEmail = (s: string): boolean => s.length <= 254 && /^[\x21-\x7e]+$/.test(s) && /^[^@<>"]+@[^@<>"]+\.[^@<>"]+$/.test(s);
// Notepad may put a byte order mark at the start.
const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));

/** Sign-in with Google, the list of approved emails, and the sessions. */
export class Auth {
  private readonly dir: string;
  private readonly google: Provider;
  private readonly clock: () => number;
  private config: Config | null = null;
  private users: User[];
  private readonly sessions = new Map<string, Session>();
  private readonly logins = new Map<string, Login>();

  constructor(dir: string, google: Provider = GOOGLE, clock: () => number = Date.now) {
    this.dir = dir; this.google = google; this.clock = clock;
    mkdirSync(dir, { recursive: true });
    this.users = existsSync(this.file('users')) ? readJson(this.file('users')) as User[] : [];
    if (existsSync(this.file('sessions'))) for (const s of readJson(this.file('sessions')) as Session[]) if (s.expires > clock()) this.sessions.set(s.id, s);
    this.setupProblem();
  }
  private file(name: string): string { return join(this.dir, `${name}.json`); }
  private saveSessions(): void {
    for (const s of this.sessions.values()) if (s.expires <= this.clock()) this.sessions.delete(s.id);
    writeSafe(this.file('sessions'), JSON.stringify([...this.sessions.values()], null, 2));
  }

  /** Reads the settings again. Returns what is missing, or null when sign-in is ready. */
  setupProblem(): string | null {
    this.config = null;
    if (!existsSync(this.file('auth'))) return 'The file data/auth.json does not exist yet.';
    let c: Partial<Config> | null;
    try { c = readJson(this.file('auth')) as Partial<Config> | null; } catch { return 'The file data/auth.json is not valid JSON. Compare it with auth.example.json.'; }
    const clientId = String(c?.clientId ?? '').trim(), clientSecret = String(c?.clientSecret ?? '').trim(), admin = clean(c?.admin);
    if (!clientId.endsWith('.apps.googleusercontent.com') || clientId.startsWith('YOUR')) return 'In data/auth.json, clientId is missing or still the example.';
    if (!clientSecret || clientSecret.startsWith('YOUR')) return 'In data/auth.json, clientSecret is missing or still the example.';
    if (!isEmail(admin) || admin.endsWith('@example.com')) return 'In data/auth.json, admin must be your email address.';
    this.config = { clientId, clientSecret, admin };
    return null;
  }

  // --- Approved emails ---
  isAdmin(email: string): boolean { return !!this.config && email === this.config.admin; }
  private allowed(email: string): boolean { return !!this.config && (this.isAdmin(email) || this.users.some((u) => u.email === email)); }
  mayUseReal(email: string): boolean { return this.isAdmin(email) || (this.allowed(email) && this.users.some((u) => u.email === email && u.real === true)); }
  setReal(text: unknown, on: boolean): void {
    const email = clean(text);
    if (!this.users.some((u) => u.email === email)) throw new Error('This email is not in the list');
    this.saveUsers(this.users.map((u) => (u.email === email ? { ...u, real: on } : u)));
  }
  list(): { admin: string; users: User[] } { return { admin: this.config?.admin ?? '', users: this.users }; }
  add(text: unknown): void {
    const email = clean(text);
    if (!isEmail(email)) throw new Error('Enter a complete email address');
    if (this.allowed(email)) throw new Error(`${email} is already approved`);
    this.saveUsers([...this.users, { email, added: new Date(this.clock()).toISOString() }]);
  }
  remove(text: unknown): void {
    const email = clean(text);
    if (!this.users.some((u) => u.email === email)) throw new Error('This email is not in the list');
    this.saveUsers(this.users.filter((u) => u.email !== email));
    for (const s of this.sessions.values()) if (s.email === email && !this.isAdmin(email)) this.end(s);
  }
  private saveUsers(users: User[]): void { writeSafe(this.file('users'), JSON.stringify(users, null, 2)); this.users = users; }

  // --- Sessions ---
  /** `expired`: may still use STOP in an open window. `gone`: signed out or no longer approved. */
  status(s: Session): 'ok' | 'expired' | 'gone' { return s.ended || !this.allowed(s.email) ? 'gone' : s.expires <= this.clock() ? 'expired' : 'ok'; }
  find(cookie: string | undefined): Session | null {
    const s = cookie ? this.sessions.get(sha(cookie, 'hex')) : undefined;
    return s && this.status(s) === 'ok' ? s : null;
  }
  end(s: Session): void { s.ended = true; this.sessions.delete(s.id); this.saveSessions(); }

  // --- Google ---
  /** `state` goes into a cookie, so that only the same browser can finish this sign-in. */
  begin(redirect: string): { url: string; state: string } {
    if (this.setupProblem()) throw new Refused('Sign-in is not set up yet.');
    for (const [k, l] of this.logins) if (l.expires <= this.clock() || this.logins.size >= 50) this.logins.delete(k);
    const state = random(), l: Login = { verifier: random(), nonce: random(), redirect, expires: this.clock() + LOGIN_MS };
    this.logins.set(state, l);
    const q = new URLSearchParams({ client_id: this.config!.clientId, redirect_uri: redirect, response_type: 'code', scope: 'openid email', state, nonce: l.nonce, code_challenge: sha(l.verifier, 'base64url'), code_challenge_method: 'S256', prompt: 'select_account' });
    return { url: `${this.google.authorize}?${q}`, state };
  }

  /** Finishes a sign-in and returns the new cookie. */
  async finish(query: URLSearchParams, stateCookie: string | undefined): Promise<string> {
    const state = query.get('state') ?? '', l = this.logins.get(state);
    if (!l || state !== stateCookie || l.expires <= this.clock()) throw new Refused('This sign-in is too old or was started in another browser. Try again.');
    this.logins.delete(state); // works once
    const code = query.get('code'), c = this.config;
    if (!code) throw new Refused('The sign-in was cancelled.');
    if (!c) throw new Refused('Sign-in is not set up yet.');
    let r: Response;
    try {
      r = await this.google.fetch(this.google.token, { method: 'POST', body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, code, code_verifier: l.verifier, grant_type: 'authorization_code', redirect_uri: l.redirect }), signal: AbortSignal.timeout(15000) });
    } catch { throw new Refused('Google could not be reached. Signing in needs an internet connection.'); }
    const body = await r.json().catch(() => null) as { id_token?: string; error?: string } | null;
    if (!r.ok || !body?.id_token) {
      console.error(`Google refused the sign-in: ${r.status} ${body?.error ?? ''}`);
      throw new Refused('Google refused the sign-in. Check clientId and clientSecret in data/auth.json.');
    }
    const email = this.verify(body.id_token, c.clientId, l.nonce);
    if (!this.allowed(email)) throw new Refused(`${email} is not approved. Ask the administrator.`);
    const cookie = random(), id = sha(cookie, 'hex');
    this.sessions.set(id, { id, email, expires: this.clock() + SESSION_MS });
    this.saveSessions();
    return cookie;
  }
  /** The token comes straight from Google over HTTPS, so its signature needs no second check. The contents do. */
  private verify(token: string, clientId: string, nonce: string): string {
    let t: Record<string, unknown>;
    try { t = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as Record<string, unknown>; } catch { throw new Refused('The reply from Google could not be read.'); }
    if (!this.google.issuers.includes(String(t.iss)) || t.aud !== clientId || t.nonce !== nonce || !(Number(t.exp) * 1000 > this.clock())) throw new Refused('The reply from Google is not valid. Check the clock of this PC and try again.');
    if (t.email_verified !== true || !t.email) throw new Refused('Google has not verified this email address.');
    return clean(t.email);
  }
}

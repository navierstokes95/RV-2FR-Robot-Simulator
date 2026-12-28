import { createHash, randomBytes } from 'node:crypto';
import { NotValid, Unclear, type Cloud } from './cloud.ts';

export const SESSION_MS = 12 * 3600_000;
/** Lab PCs are shared, so a sign-in without an open window ends. */
export const IDLE_MS = 15 * 60_000;
const LOGIN_MS = 10 * 60_000;

/** `id` is the hash of the cookie. The cookie itself is never stored. */
export interface Session { id: string; email: string; admin: boolean; real: boolean; expires: number; ended?: boolean }
interface Tokens { token: string; until: number; refresh: string }
/** A refusal that the person at the screen may read. */
export class Refused extends Error {}

const random = (): string => randomBytes(32).toString('base64url');
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

/**
 * Sign-ins that the website hands over, and what the website's list allows each person.
 * Everything is only in memory: after a restart nobody's permission could be checked again without a new sign-in.
 */
export class Auth {
  private readonly cloud: Cloud;
  private readonly projectId: string;
  private readonly clock: () => number;
  private readonly sessions = new Map<string, Session>();
  private readonly seen = new Map<string, number>();
  private readonly logins = new Map<string, number>();
  /** With these the website's database can be read as that person. */
  private readonly tokens = new Map<string, Tokens>();

  constructor(cloud: Cloud, projectId: string, clock: () => number = Date.now) {
    this.cloud = cloud; this.projectId = projectId; this.clock = clock;
  }
  private forget(s: Session): void { this.sessions.delete(s.id); this.tokens.delete(s.id); this.seen.delete(s.id); }

  // --- Sessions ---
  /** `expired`: may still use STOP in an open window. `gone`: signed out or no longer approved. */
  status(s: Session): 'ok' | 'expired' | 'gone' { return s.ended ? 'gone' : s.expires <= this.clock() ? 'expired' : 'ok'; }
  find(cookie: string | undefined): Session | null {
    const s = cookie ? this.sessions.get(sha(cookie)) : undefined;
    return s && this.status(s) === 'ok' ? s : null;
  }
  end(s: Session): void { s.ended = true; this.forget(s); }
  /** Called regularly with the sign-ins that have an open window. Ends the forgotten ones. */
  idle(open: Set<string>): void {
    const now = this.clock();
    for (const s of [...this.sessions.values()]) if (s.expires <= now) this.forget(s); else if (open.has(s.id)) this.seen.set(s.id, now); else if (now - (this.seen.get(s.id) ?? now) > IDLE_MS) this.end(s);
  }

  // --- Hand-over from the website ---
  /** The returned value goes into the page and into a cookie, so that only this page can finish the sign-in, once. */
  begin(): string {
    const now = this.clock();
    for (const [k, until] of this.logins) if (until <= now || this.logins.size >= 200) this.logins.delete(k);
    const k = random();
    this.logins.set(k, now + LOGIN_MS);
    return k;
  }
  /**
   * Finishes a sign-in and returns the new cookie. If the same person is already signed in here,
   * that sign-in is renewed and there is no new cookie, so that their open windows go on.
   */
  async finish(key: unknown, keyCookie: string | undefined, token: unknown, refresh: unknown, old: Session | null = null): Promise<string | null> {
    if (typeof key !== 'string' || typeof token !== 'string' || typeof refresh !== 'string' || token.length > 5000 || refresh.length > 5000) throw new Refused('The website sent an unreadable sign-in.');
    const until = this.logins.get(key);
    if (!until || key !== keyCookie || until <= this.clock()) throw new Refused('This sign-in is too old or was already used. Select Real robots on the website again.');
    this.logins.delete(key);
    const { email, exp } = this.claims(token);
    let a;
    // Google checks the signature here: the database accepts only a genuine sign-in, and gives only this person's own entry.
    try { a = await this.cloud.access(token, email); } catch (e) { if (e instanceof Unclear || e instanceof NotValid) throw new Refused(e.message); throw e; }
    if (!a.approved) throw new Refused(`${email} is not approved. Ask the administrator.`);
    const now = this.clock(), same = old && old.email === email && this.status(old) === 'ok' ? old : null;
    const cookie = random(), s: Session = same ?? { id: sha(cookie), email, admin: false, real: false, expires: 0 };
    s.admin = a.admin; s.real = a.real; s.expires = now + SESSION_MS;
    this.sessions.set(s.id, s); this.tokens.set(s.id, { token, refresh, until: exp * 1000 }); this.seen.set(s.id, now);
    return same ? null : cookie;
  }
  private claims(token: string): { email: string; exp: number } {
    let t: Record<string, unknown>;
    try { t = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as Record<string, unknown>; } catch { throw new Refused('The website sent an unreadable sign-in.'); }
    if (t.aud !== this.projectId || t.iss !== `https://securetoken.google.com/${this.projectId}`) throw new Refused('This sign-in belongs to another website.');
    if (!(Number(t.exp) * 1000 > this.clock())) throw new Refused('This sign-in is too old. Check the clock of this PC and try again.');
    const email = String(t.email ?? '').toLowerCase();
    if (t.email_verified !== true || !email || /[/\s]/.test(email) || (t.firebase as { sign_in_provider?: string } | undefined)?.sign_in_provider !== 'google.com') throw new Refused('Sign in on the website with Google.');
    return { email, exp: Number(t.exp) };
  }

  // --- The website's list, while people are signed in ---
  /** A valid token of this person. */
  private async token(s: Session): Promise<string> {
    const t = this.tokens.get(s.id);
    if (!t) throw new Unclear('Select Real robots on the website again to do this.');
    if (t.until - this.clock() < 5 * 60_000) { const n = await this.cloud.refresh(t.refresh); t.token = n.token; t.until = this.clock() + n.seconds * 1000; }
    return t.token;
  }
  /** Asks the list again. Only a clear answer changes something. Returns true when something changed. */
  async recheck(s: Session): Promise<boolean> {
    if (!this.tokens.has(s.id) || s.ended) return false;
    try {
      const a = await this.cloud.access(await this.token(s), s.email);
      if (s.ended) return false;
      if (!a.approved) { this.end(s); return true; }
      if (a.admin === s.admin && a.real === s.real) return false;
      s.admin = a.admin; s.real = a.real;
      return true;
    } catch (e) {
      if (e instanceof NotValid) { this.end(s); return true; }
      if (e instanceof Unclear) return false;
      throw e;
    }
  }
  async programs(s: Session): Promise<{ name: string; saved: string }[]> { return this.cloud.programs(await this.token(s), s.email); }
  async program(s: Session, name: string): Promise<string> { return this.cloud.program(await this.token(s), s.email, name); }
}

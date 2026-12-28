import type { Settings } from './settings.ts';

/** What the website's list says about a person. */
export interface Access { admin: boolean; approved: boolean; real: boolean }
/** Google or Firebase could not be reached, or gave no clear answer. Nobody loses access because of this. */
export class Unclear extends Error {}
/** Google says that this sign-in is not valid (any more). */
export class NotValid extends Error {}

interface Doc { name: string; fields?: Record<string, { stringValue?: string; booleanValue?: boolean; timestampValue?: string }> }
export interface Cloud {
  access(token: string, email: string): Promise<Access>;
  refresh(refreshToken: string): Promise<{ token: string; seconds: number }>;
  programs(token: string, email: string): Promise<{ name: string; saved: string }[]>;
  program(token: string, email: string, name: string): Promise<string>;
}

/**
 * Reads the website's database as the person who signed in. So Google checks the sign-in,
 * and firestore.rules decide what the person may see. The gateway has no rights of its own.
 */
export function firebase(s: Settings, get: typeof fetch = fetch): Cloud {
  const store = `${s.emulator ? 'http://127.0.0.1:8085' : 'https://firestore.googleapis.com'}/v1/projects/${s.projectId}/databases/(default)/documents`;
  const renew = `${s.emulator ? 'http://127.0.0.1:9099/securetoken.googleapis.com' : 'https://securetoken.googleapis.com'}/v1/token?key=${encodeURIComponent(s.apiKey)}`;
  const ask = async (url: string, o: RequestInit): Promise<Response> => {
    try { return await get(url, { ...o, signal: AbortSignal.timeout(10_000) }); } catch { throw new Unclear('Google could not be reached. This needs an internet connection.'); }
  };
  /** The document, or null when it does not exist. */
  const read = async (token: string, path: string): Promise<Doc | null> => {
    const r = await ask(`${store}/${path}`, { headers: { authorization: `Bearer ${token}` } });
    if (r.status === 404) return null;
    if (r.status === 401) throw new NotValid('Google does not accept this sign-in. Sign in on the website again.');
    if (!r.ok) throw new Unclear(`The website's database did not answer as expected (${r.status}).`);
    return await r.json().catch(() => { throw new Unclear("The website's database sent an unreadable answer."); }) as Doc;
  };
  const id = encodeURIComponent;
  return {
    async access(token, email) {
      if (await read(token, `admins/${id(email)}`)) return { admin: true, approved: true, real: true };
      const d = await read(token, `approved/${id(email)}`);
      return { admin: false, approved: !!d, real: d?.fields?.real?.booleanValue === true };
    },
    async refresh(refreshToken) {
      const r = await ask(renew, { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }) });
      const b = await r.json().catch(() => null) as { id_token?: string; expires_in?: string; error?: { message?: string } } | null;
      if (r.status === 400 && /USER_DISABLED|USER_NOT_FOUND|TOKEN_EXPIRED|INVALID_REFRESH_TOKEN/.test(b?.error?.message ?? '')) throw new NotValid('This sign-in is not valid any more.');
      if (!r.ok || !b?.id_token) throw new Unclear('Google did not renew the sign-in.');
      return { token: b.id_token, seconds: Number(b.expires_in) || 3600 };
    },
    async programs(token, email) {
      const d = await read(token, `users/${id(email)}/programs?pageSize=300&mask.fieldPaths=saved`) as { documents?: Doc[] } | null;
      return (d?.documents ?? []).map((x) => ({ name: x.name.slice(x.name.lastIndexOf('/') + 1), saved: x.fields?.saved?.timestampValue ?? '' }));
    },
    async program(token, email, name) {
      const t = (await read(token, `users/${id(email)}/programs/${id(name)}`))?.fields?.text?.stringValue;
      if (t === undefined) throw new Error(`${name} is not in your website account`);
      return t;
    },
  };
}

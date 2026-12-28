import { NotValid, Unclear, type Access, type Cloud } from '../apps/server/cloud.ts';

export const PROJECT = 'demo-rv2fr';
/** A sign-in as Firebase makes it. The signature is not real, so only a stand-in accepts it. */
export const makeToken = (email: string, claims: object = {}): string => `x.${Buffer.from(JSON.stringify({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, exp: Date.now() / 1000 + 3600, email, email_verified: true, firebase: { sign_in_provider: 'google.com' }, ...claims })).toString('base64url')}.x`;

/** Stands in for Google and the website's database. boss is the administrator, ben may only watch. */
export function standInCloud(clock: () => number = Date.now) {
  const may = (admin: boolean, real: boolean): Access => ({ admin, approved: true, real });
  const f = { people: new Map([['boss@test.example', may(true, true)], ['ben@test.example', may(false, false)], ...['ann', 'cem', 'dia', 'eva', 'fay'].map((n): [string, Access] => [`${n}@test.example`, may(false, true)])]), down: false, disabled: false, renewed: 0, program: '1 End\r\n' };
  const check = (): void => { if (f.down) throw new Unclear('Google could not be reached.'); };
  const cloud: Cloud = {
    access: async (token, email) => { check(); if (JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()).forged) throw new NotValid('Google does not accept this sign-in.'); return f.people.get(email) ?? { admin: false, approved: false, real: false }; },
    refresh: async (r) => { check(); if (f.disabled) throw new NotValid('disabled'); f.renewed++; return { token: makeToken(r.slice(8), { exp: clock() / 1000 + 3600 }), seconds: 3600 }; },
    programs: async () => { check(); return [{ name: 'MYPROG', saved: '' }]; },
    program: async () => { check(); return f.program; },
  };
  return Object.assign(f, { cloud });
}

import type { Me } from '../../web/src/api.ts';
import { leave, onUser, signIn, watchAccess } from './cloud.ts';

// The sign-in page. The simulator is loaded only after the person is approved.
const get = (id: string): HTMLElement => document.getElementById(id)!;
const button = get('go') as HTMLButtonElement, text = get('text');
const NOTE = 'rv2fr-note';
function say(message: string, bad = false): void { text.textContent = message; text.className = bad ? 'bad' : ''; text.setAttribute('role', bad ? 'alert' : 'status'); }
function ready(message?: string): void { button.disabled = false; button.hidden = false; if (message) say(message, true); }

const reasons: Record<string, string> = {
  'auth/popup-blocked': 'The browser blocked the Google window. Allow pop-ups for this site, then try again.',
  'auth/popup-closed-by-user': 'The Google window was closed. Try again.',
  'auth/cancelled-popup-request': 'The Google window was closed. Try again.',
  'auth/network-request-failed': 'Google could not be reached. Check your internet connection.',
};
button.addEventListener('click', () => {
  button.disabled = true; say('Choose your account in the Google window.');
  signIn().catch((e: Error & { code?: string }) => { console.error(e); ready(reasons[e.code ?? ''] ?? 'The sign-in failed. Try again.'); });
});

let shown: string | null = null, update: ((m: Me) => void) | null = null, starting = false, leaving = false;
/** Leaves the simulator and explains why on the sign-in page. */
async function out(message: string): Promise<void> {
  if (leaving) return;
  leaving = true; // the note is for the page after the reload
  sessionStorage.setItem(NOTE, message);
  await leave().catch(() => {});
  location.reload();
}
onUser((email) => {
  if (leaving) return;
  if (!email) {
    if (update || starting) { location.reload(); return; } // signed out in the middle
    const note = sessionStorage.getItem(NOTE);
    sessionStorage.removeItem(NOTE);
    if (!note) say('Sign in to use the simulator.');
    ready(note ?? undefined);
    return;
  }
  if (shown === email) return;
  if (shown) { location.reload(); return; } // another account: start fresh
  shown = email; button.hidden = true; say('Checking your access…');
  const failed = (e: Error): void => { console.error(e); if (!update) void out('Your access could not be checked. Check your internet connection and try again.'); };
  watchAccess(email, (a) => {
    if (!a.approved) { void out(update || starting ? `${email} is no longer approved. Ask the administrator.` : `${email} is not approved. Ask the administrator.`); return; }
    const me: Me = { email, admin: a.admin, real: a.real };
    if (update) { update(me); return; }
    if (starting) return;
    starting = true; say('Loading the simulator…');
    import('./app.ts').then((m) => m.startApp(me)).then((f) => { update = f; }).catch(failed);
  }, failed).catch(failed);
});

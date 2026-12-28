import { createHash } from 'node:crypto';

// The only page that people see before they are signed in.
const text = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (title: string, body: string, script: string): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} - RV-2FR robots</title>
<style>
:root { color-scheme: light dark; --page: #f1f3f4; --surface: #fff; --ink: #191919; --ink2: #5c6166; --line: #d5d9dc; --bad: #b02122; }
@media (prefers-color-scheme: dark) { :root { --page: #0f1113; --surface: #191919; --ink: #efefef; --ink2: #a4a8ac; --line: #3a3f44; --bad: #f08a8a; } }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px; background: var(--page); color: var(--ink); font: 15px/1.5 "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; }
main { width: 100%; max-width: 480px; padding: 28px; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; }
h1 { margin: 0 0 8px; font-size: 20px; } p, ol { margin: 0 0 16px; } ol { padding-left: 22px; } li { margin-bottom: 6px; } main > :last-child { margin-bottom: 0; }
.hint { color: var(--ink2); font-size: 13px; } .bad { color: var(--bad); font-weight: 600; overflow-wrap: anywhere; } code { font-family: "Cascadia Mono", Consolas, monospace; font-size: 13px; }
.go { display: inline-block; padding: 9px 18px; border-radius: 6px; background: #1b64be; color: #fff; text-decoration: none; font-weight: 600; } .go:hover { background: #1757ac; } .go:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
</style>
</head>
<body><main>${body}</main><script>${script}</script></body>
</html>`;

/**
 * Runs in the sign-in page. The website opened this page, so it is window.opener. Both sides accept
 * messages only from each other's exact address, and the key works once.
 */
const SCRIPT = `
const d = document.getElementById('d').dataset, text = document.getElementById('text'), site = window.opener;
const say = (t, bad) => { text.textContent = t; text.className = bad ? 'bad' : ''; };
if (!site) { if (d.signed) location.replace('/'); }
else {
  say('Signing in\u2026');
  const late = setTimeout(() => say('The website did not answer. Close this tab and select Real robots on the website again.', true), 15000);
  addEventListener('message', async (e) => {
    if (e.origin !== d.site || e.source !== site || !e.data || e.data.t !== 'rv2fr-sign-in' || e.data.key !== d.key) return;
    clearTimeout(late);
    try {
      const r = await fetch('/auth/finish', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: d.key, token: e.data.token, refresh: e.data.refresh }) });
      if (r.ok) { window.opener = null; location.replace('/'); } else say(await r.text(), true);
    } catch { say('The robot PC did not answer. Try again.', true); }
  }, { once: false });
  site.postMessage({ t: 'rv2fr-ready', key: d.key }, d.site);
}`;
export const SCRIPT_HASH = `'sha256-${createHash('sha256').update(SCRIPT).digest('base64')}'`;

export const signInPage = (o: { site: string; key: string; signed: boolean }): string => page('Sign in', `<h1>RV-2FR robots</h1>
<p id="text" role="status">Open the website, sign in there and select <b>Real robots</b>.</p>
<p><a class="go" href="${text(o.site)}">Open the website</a></p>
<p class="hint">You don't need to sign in twice. Only approved people can get in.</p>
<div id="d" hidden data-site="${text(o.site)}" data-key="${text(o.key)}" data-signed="${o.signed ? '1' : ''}"></div>`, SCRIPT);

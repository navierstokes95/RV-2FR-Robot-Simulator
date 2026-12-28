// The only pages that people see before they are signed in.
const text = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (title: string, body: string): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} - RV-2FR simulator</title>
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
<body><main>${body}</main></body>
</html>`;

export const signInPage = (problem = ''): string => page('Sign in', `<h1>RV-2FR station</h1>
${problem ? `<p class="bad" role="alert">${text(problem)}</p>` : '<p>Sign in to use the simulator.</p>'}
<p><a class="go" href="/auth/login">Sign in with Google</a></p>
<p class="hint">Only approved email addresses can get in. Signing in needs an internet connection and lasts 12 hours.</p>`);

export const setupPage = (problem: string): string => page('Set up sign-in', `<h1>Sign-in is not set up yet</h1>
<p class="bad">${text(problem)}</p>
<ol>
<li>In Google Cloud Console, create an OAuth client ID of type <b>Desktop app</b>.</li>
<li>Copy <code>auth.example.json</code> to <code>data/auth.json</code>.</li>
<li>Fill in the client ID, the client secret and the administrator's email.</li>
<li>Reload this page.</li>
</ol>
<p class="hint">README.md describes each step.</p>`);

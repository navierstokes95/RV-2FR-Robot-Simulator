import './style.css';
import { call, now, on, reconnect, start, whoAmI } from './api.ts';
import { connectionScreen } from './connection.ts';
import { jogScreen, stopJog } from './jog.ts';
import { monitorScreen } from './monitor.ts';
import { programsScreen } from './programs.ts';
import { stationScreen } from './station.ts';
import { ask, button, flag, h, problem, put } from './ui.ts';
import { usersScreen } from './users.ts';

const SCREENS = { station: ['Station', stationScreen], jog: ['Jog', jogScreen], programs: ['Programs', programsScreen], monitor: ['Monitor', monitorScreen], connection: ['Connection', connectionScreen], users: ['Users', usersScreen] } as const;
type Name = keyof typeof SCREENS;
const made = new Map<Name, { el: HTMLElement; show: () => void }>();
const main = h('main');
const links = new Map(Object.entries(SCREENS).map(([k, [t]]) => [k as Name, h('a', { href: `#${k}` }, t)]));
const chips = { target: h('span', { class: 'chip' }), servo: h('span', { class: 'chip' }), prog: h('span', { class: 'chip' }), alarm: h('span', { class: 'chip bad', hidden: true }) };
const stop = h('button', { type: 'button', class: 'stop', onclick: () => { stopJog(); call('stop').catch(problem); } }, 'STOP');
const banner = h('div', { class: 'realbanner', role: 'alert', hidden: true }, 'REAL ROBOT. The arm can move. Use the emergency stop at the station for safety, not this app.');
const lost = h('div', { class: 'lost', role: 'alert', hidden: true }, 'No connection to the simulator program. Start it again with "npm start". This page reconnects by itself.');

const account = h('span', { class: 'account small' });
const signOut = button('Sign out', async () => {
  if (now.status?.slots.some((s) => s.running) && !(await ask('Sign out?', 'A program is running. It continues after you sign out.', 'Sign out'))) return;
  stopJog();
  try { if (!(await fetch('/auth/logout', { method: 'POST' })).ok) throw new Error('Signing out failed. Try again.'); location.href = '/auth/'; } catch (e) { problem(e); }
});
const endText = h('span'), ending = h('div', { class: 'lost', role: 'alert', hidden: true }, endText, ' ', h('a', { href: '/auth/login', target: '_blank' }, 'Sign in again'), ' (opens a new tab, this page stays as it is).');

const chosen = (): Name => { const n = location.hash.slice(1); return n in SCREENS && (n !== 'users' || now.me?.admin) ? n as Name : 'station'; };
function go(): void {
  stopJog();
  const n = chosen();
  if (!made.has(n)) made.set(n, SCREENS[n][1]());
  main.replaceChildren(made.get(n)!.el);
  for (const [k, a] of links) if (k === n) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  made.get(n)!.show();
}
function update(): void {
  const s = now.status, st = now.state, real = st?.target === 'real';
  put(chips.target, !st?.connected ? 'Not connected' : real ? `Real robot ${st.address.host}` : 'Virtual controller'); flag(chips.target, 'real', real);
  chips.servo.hidden = chips.prog.hidden = !s;
  if (s) {
    put(chips.servo, s.servo ? 'Servo on' : 'Servo off'); flag(chips.servo, 'on', s.servo);
    const m = s.slots.find((x) => x.running) ?? s.slots.find((x) => x.paused);
    put(chips.prog, m ? `${m.program} ${m.running ? 'running' : 'stopped'}` : 'No program running'); flag(chips.prog, 'on', !!m?.running);
  }
  chips.alarm.hidden = !s?.alarm; if (s?.alarm) put(chips.alarm, `Alarm ${s.alarm.num}`);
  stop.disabled = !st?.connected; banner.hidden = !real; document.body.classList.toggle('is-real', real);
}
document.body.append(h('header', null, h('h1', null, 'RV-2FR station'), h('nav', { 'aria-label': 'Screens' }, ...links.values()), h('div', { class: 'chips' }, ...Object.values(chips)), account, signOut, stop), banner, lost, ending, main);
/** Warns one hour before the 12 hours are over. */
function checkEnd(): void {
  const left = (now.me?.expires ?? Infinity) - Date.now(), over = left <= 0;
  ending.hidden = left > 3600_000 || !now.online;
  put(endText, over ? 'Your sign-in has ended. Only STOP still works.' : `Your sign-in ends in ${Math.ceil(left / 60_000)} min. Signing in needs an internet connection.`);
  if (over && now.online) { stopJog(); void whoAmI().then((w) => { if (w === 'in') reconnect(); }); }
}
setInterval(checkEnd, 3000);
links.get('users')!.hidden = true;
on('me', (m) => { put(account, m.email); links.get('users')!.hidden = !m.admin; if (location.hash === '#users') go(); checkEnd(); });
on('state', update); on('status', update);
let first = true;
on('online', (o) => { lost.hidden = o; if (o && first) { first = false; addEventListener('hashchange', go); go(); } else if (o) made.get(chosen())?.show(); update(); checkEnd(); });
start();

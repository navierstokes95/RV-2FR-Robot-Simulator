import './style.css';
import { call, now, on, start } from './api.ts';
import { connectionScreen } from './connection.ts';
import { jogScreen, stopJog } from './jog.ts';
import { monitorScreen } from './monitor.ts';
import { programsScreen } from './programs.ts';
import { stationScreen } from './station.ts';
import { flag, h, problem, put } from './ui.ts';

const SCREENS = { station: ['Station', stationScreen], jog: ['Jog', jogScreen], programs: ['Programs', programsScreen], monitor: ['Monitor', monitorScreen], connection: ['Connection', connectionScreen] } as const;
type Name = keyof typeof SCREENS;
const made = new Map<Name, { el: HTMLElement; show: () => void }>();
const main = h('main');
const links = new Map(Object.entries(SCREENS).map(([k, [t]]) => [k as Name, h('a', { href: `#${k}` }, t)]));
const chips = { target: h('span', { class: 'chip' }), servo: h('span', { class: 'chip' }), prog: h('span', { class: 'chip' }), alarm: h('span', { class: 'chip bad', hidden: true }) };
const stop = h('button', { type: 'button', class: 'stop', onclick: () => { stopJog(); call('stop').catch(problem); } }, 'STOP');
const banner = h('div', { class: 'realbanner', role: 'alert', hidden: true }, 'REAL ROBOT. The arm can move. Use the emergency stop at the station for safety, not this app.');
const lost = h('div', { class: 'lost', role: 'alert', hidden: true }, 'No connection to the simulator program. Start it again with "npm start". This page reconnects by itself.');

function go(): void {
  stopJog();
  const n = (location.hash.slice(1) in SCREENS ? location.hash.slice(1) : 'station') as Name;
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
document.body.append(h('header', null, h('h1', null, 'RV-2FR station'), h('nav', { 'aria-label': 'Screens' }, ...links.values()), h('div', { class: 'chips' }, ...Object.values(chips)), stop), banner, lost, main);
on('state', update); on('status', update);
let first = true;
on('online', (o) => { lost.hidden = o; if (o && first) { first = false; addEventListener('hashchange', go); go(); } else if (o) made.get((location.hash.slice(1) || 'station') as Name)?.show(); update(); });
start();

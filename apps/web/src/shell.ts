import './style.css';
import { ROBOT, call, now, on, robotName } from './api.ts';
import { stopJog } from './jog.ts';
import { ask, button, flag, h, problem, put } from './ui.ts';

export interface ScreenEl { el: HTMLElement; show: () => void }
export interface ScreenDef { title: string; make: () => ScreenEl; admin?: boolean }
export interface ShellParts {
  screens: Record<string, ScreenDef>;
  /** More elements for the header. */
  tools?: HTMLElement[];
  /** Messages under the header. */
  banners?: HTMLElement[];
  /** Shown when the simulator does not answer. */
  lost: string;
  /** Asked before signing out while a program runs. */
  runningNote: string;
  signOut: () => Promise<void>;
  title?: string;
  /** Another meaning for the red button. */
  stop?: { text: string; run: () => unknown };
}

/** The frame around the screens. The local app and the website both use it. */
export function startShell(p: ShellParts): void {
  const made = new Map<string, ScreenEl>(), first = Object.keys(p.screens)[0]!, main = h('main');
  const links = new Map(Object.entries(p.screens).map(([k, s]) => [k, h('a', { href: `#${k}`, hidden: !!s.admin }, s.title)]));
  const chips = { target: h('span', { class: 'chip' }), servo: h('span', { class: 'chip' }), prog: h('span', { class: 'chip' }), alarm: h('span', { class: 'chip bad', hidden: true }) };
  const stop = h('button', { type: 'button', class: 'stop', onclick: () => { stopJog(); if (p.stop) p.stop.run(); else call('stop').catch(problem); } }, p.stop?.text ?? 'STOP');
  const bannerText = h('span'), banner = h('div', { class: 'realbanner', role: 'alert', hidden: true }, bannerText);
  const lost = h('div', { class: 'lost', role: 'alert', hidden: true }, p.lost);
  const account = h('span', { class: 'account small' });
  const signOut = button('Sign out', async () => {
    if (now.status?.slots.some((s) => s.running) && !(await ask('Sign out?', p.runningNote, 'Sign out'))) return;
    stopJog();
    try { await p.signOut(); } catch (e) { problem(e); }
  });

  const chosen = (): string => { const n = location.hash.slice(1), s = Object.hasOwn(p.screens, n) ? p.screens[n] : undefined; return s && (!s.admin || now.me?.admin) ? n : first; };
  const go = (): void => {
    stopJog();
    const n = chosen();
    if (!made.has(n)) made.set(n, p.screens[n]!.make());
    main.replaceChildren(made.get(n)!.el);
    for (const [k, a] of links) if (k === n) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    made.get(n)!.show();
  };
  const update = (): void => {
    const s = now.status, st = now.state, real = st?.target === 'real';
    put(chips.target, ROBOT ? `${robotName()}${st?.connected ? '' : ': not connected'}` : st?.connected ? 'Virtual controller' : 'Not connected'); flag(chips.target, 'robot', !!ROBOT); chips.target.hidden = !!p.stop;
    chips.servo.hidden = chips.prog.hidden = !s;
    if (s) {
      put(chips.servo, s.servo ? 'Servo on' : 'Servo off'); flag(chips.servo, 'on', s.servo);
      const m = s.slots.find((x) => x.running) ?? s.slots.find((x) => x.paused);
      put(chips.prog, m ? `${m.program} ${m.running ? 'running' : 'stopped'}` : 'No program running'); flag(chips.prog, 'on', !!m?.running);
    }
    chips.alarm.hidden = !s?.alarm; if (s?.alarm) put(chips.alarm, `Alarm ${s.alarm.num}`);
    put(bannerText, `REAL ROBOT. The arm of ${robotName()} can move. Use the emergency stop at the station for safety, not this app.`);
    stop.disabled = p.stop ? !now.online : !st?.connected; banner.hidden = !real || !!now.me?.standIn; document.body.classList.toggle('is-real', real);
  };
  document.body.replaceChildren(h('header', null, h('h1', null, p.title ?? 'RV-2FR station'), h('nav', { 'aria-label': 'Screens' }, ...links.values()), h('div', { class: 'chips' }, ...Object.values(chips)), ...(p.tools ?? []), account, signOut, stop), banner, lost, ...(p.banners ?? []), main);
  on('state', update); on('status', update); on('lobby', update);
  on('me', (m) => {
    put(account, m.email); account.title = m.email;
    for (const [k, a] of links) a.hidden = !!p.screens[k]!.admin && !m.admin;
    if (p.screens[location.hash.slice(1)]?.admin) go();
    update();
  });
  let started = false;
  on('online', (o) => { lost.hidden = o; if (o && !started) { started = true; addEventListener('hashchange', go); go(); } else if (o) made.get(chosen())?.show(); update(); });
}

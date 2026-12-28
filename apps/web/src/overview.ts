import { call, now, on, type LobbyRobot } from './api.ts';
import type { ScreenEl } from './shell.ts';
import { minutesTo } from './turn.ts';
import { ask, button, card, h, problem, put } from './ui.ts';

/** All robots. On the robot PC the instructor also unlocks and locks them here. */
export function overviewScreen(): ScreenEl {
  const grid = h('div', { class: 'robots' }), intro = h('p', { class: 'hint' });
  const send = (op: string, a: object): void => { call(op, a).catch(problem); };
  const unlock = async (r: LobbyRobot, p: { id: number; email: string }): Promise<void> => {
    const text = h('div', null, h('p', null, h('b', null, p.email), ` can then move the arm of ${r.name} for up to 30 minutes. Check now:`),
      h('ul', null, ...[`The enclosure of ${r.name} is closed and nobody is inside.`, 'You can see the arm and reach its emergency stop quickly.', 'You stay here while the robot is unlocked.'].map((t) => h('li', null, t))));
    if (await ask(`Unlock ${r.name}?`, text, `Unlock ${r.name}`, true)) send('unlock', { robot: r.id, person: p.id, confirm: true });
  };
  let shown = '';
  const draw = (): void => {
    const l = now.lobby, me = now.me;
    if (!l || !me) return;
    const boss = me.station && me.real, key = JSON.stringify([l, boss, l.robots.map((r) => r.operator && minutesTo(r.operator.until))]);
    if (key === shown) return; // so that a button does not change while somebody clicks it
    shown = key;
    put(intro, boss ? 'You are at the robot PC. Unlock a robot only while you can see it. STOP here is not a safety function: use the emergency stop at the station.' : me.real ? 'Open a robot and select Ask to operate. The instructor unlocks it at the robot PC.' : 'Open a robot to watch it. Everybody can press STOP.');
    grid.replaceChildren(...l.robots.map((r) => {
      const stop = button('STOP', () => send('stop', { robot: r.id }), 'stop'); stop.disabled = !r.connected; stop.setAttribute('aria-label', `STOP ${r.name}`);
      const state = !r.connected ? `Not connected.${r.message ? ` ${r.message}` : ''}` : r.estop ? 'Emergency stop pressed' : r.alarm ? `Alarm ${r.alarm}` : r.program ? `${r.program} is running` : r.jogging ? 'Jogging' : r.servo ? 'Servo on, standing still' : 'Servo off';
      return h('section', { class: 'card robotcard', style: `--robot: ${r.colour}` },
        h('div', { class: 'head' }, h('span', { class: 'badge' }, String(r.id)), h('h2', null, r.name), h('span', { class: 'grow' }), stop),
        h('p', { class: r.alarm || r.estop ? 'alarmtext' : '' }, state),
        h('p', null, r.operator ? h('span', null, 'Operated by ', h('b', null, r.operator.email), `, ${minutesTo(r.operator.until)} min left`) : 'Free'),
        r.waiting.length > 0 && h('ol', { class: 'waiting' }, ...r.waiting.map((p) => h('li', null, h('span', null, p.email), boss && !r.operator ? button(`Unlock ${r.name}`, () => unlock(r, p), 'primary') : ''))),
        h('div', { class: 'row' }, h('a', { class: 'btn', href: `/?robot=${r.id}`, target: boss ? '_blank' : '' }, `Open ${r.name}`), boss && r.operator ? button('Lock', () => send('lock', { robot: r.id })) : ''));
    }));
  };
  on('lobby', draw); on('me', draw); setInterval(draw, 5000);
  return { el: h('div', { class: 'screen' }, intro, grid), show: draw };
}

/** The list of people is kept on the website. */
export function peopleScreen(): ScreenEl {
  return { el: h('div', { class: 'screen grid' }, card('Users', h('p', null, 'Approved people and the Real robot tick are managed on the website. A change counts here within half a minute.'), h('p', null, h('a', { class: 'btn', href: `${now.me?.site ?? ''}/#users`, target: '_blank', rel: 'noopener' }, 'Open the website')))), show: () => {} };
}

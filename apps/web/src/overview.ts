import { call, now, on, type LobbyRobot } from './api.ts';
import type { ScreenEl } from './shell.ts';
import { minutesTo, timeLeft } from './turn.ts';
import { ask, button, card, h, problem, put, toast } from './ui.ts';

interface Addresses { robots: { id: number; name: string; colour: string; host: string; port: number; serial: string | null; connected: boolean }[]; later: boolean }

const TIMES: [string, string][] = [['15', '15 minutes'], ['30', '30 minutes'], ['60', '1 hour'], ['120', '2 hours'], ['240', '4 hours'], ['480', '8 hours'], ['720', '12 hours'], ['', 'Other']];

/** All robots. On the robot PC the instructor also unlocks and locks them here. */
export function overviewScreen(): ScreenEl {
  const grid = h('div', { class: 'robots' }), intro = h('p', { class: 'hint' });
  const send = (op: string, a: object): void => { call(op, a).catch(problem); };
  let last = '720'; // the choice stays for the next person
  const unlock = async (r: LobbyRobot, p: { id: number; email: string }): Promise<void> => {
    const known = TIMES.some(([v]) => v === last), pick = h('select', { 'aria-label': 'Time' }, ...TIMES.map(([v, t]) => h('option', { value: v }, t)));
    const own = h('input', { type: 'number', min: 1, max: 720, step: 1, value: known ? '45' : last, 'aria-label': 'Minutes' }), other = h('label', { class: 'field' }, 'Minutes (1 to 720)', own);
    const show = (): void => { other.hidden = pick.value !== ''; own.disabled = other.hidden; own.required = true; };
    pick.value = known ? last : ''; pick.addEventListener('change', show); show();
    const text = h('div', null, h('p', null, h('b', null, p.email), ` can then move the arm of ${r.name}.`),
      h('div', { class: 'row' }, h('label', { class: 'field' }, 'Unlock for', pick), other), h('p', null, 'It ends earlier if they finish or close the window, or if you lock it. Check now:'),
      h('ul', null, ...[`The enclosure of ${r.name} is closed and nobody is inside.`, 'You can see the arm and reach its emergency stop quickly.', 'You stay here while the robot is unlocked.'].map((t) => h('li', null, t))));
    if (await ask(`Unlock ${r.name}?`, text, `Unlock ${r.name}`, true)) { last = pick.value || own.value; send('unlock', { robot: r.id, person: p.id, minutes: Number(last), confirm: true }); }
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
        h('p', null, r.operator ? h('span', null, 'Operated by ', h('b', null, r.operator.email), `, ${timeLeft(r.operator.until)} left`) : 'Free'),
        r.waiting.length > 0 && h('ol', { class: 'waiting' }, ...r.waiting.map((p) => h('li', null, h('span', null, p.email), boss && !r.operator ? button(`Unlock ${r.name}`, () => unlock(r, p), 'primary') : ''))),
        h('div', { class: 'row' }, h('a', { class: 'btn', href: `/?robot=${r.id}`, target: boss ? '_blank' : '' }, `Open ${r.name}`), boss && r.operator ? button('Lock', () => send('lock', { robot: r.id })) : ''));
    }));
  };
  on('lobby', draw); on('me', draw); setInterval(draw, 5000);
  return { el: h('div', { class: 'screen' }, intro, grid), show: draw };
}

/** Fixed address of each robot. Only the administrator sees this. */
export function addressScreen(): ScreenEl {
  const rows = h('tbody'), note = h('p', { class: 'hint' }), save = button('Save addresses', () => void store(), 'primary');
  let get: () => { id: number; host: string; port: number; newController: boolean }[] = () => [], edited = false, robots: Addresses['robots'] = [];
  const load = async (): Promise<void> => {
    let a: Addresses;
    try { a = await call<Addresses>('addresses'); } catch (e) { problem(e); return; }
    robots = a.robots; edited = false; save.disabled = true;
    put(note, a.later ? 'These are the addresses of the real robots. They are used when the gateway is started with "npm start". This tryout goes on with simulated robots.' : 'Each controller needs its own fixed address, which is set in the controller with RT ToolBox. Enter the same address here. Disconnect a robot before you change it.');
    const all = robots.map((r) => {
      const label = (t: string): string => `${t} of ${r.name}`, change = (): void => { edited = true; save.disabled = false; };
      const host = h('input', { type: 'text', size: 15, value: r.host, 'aria-label': label('IP address'), disabled: r.connected, oninput: change }), port = h('input', { type: 'number', min: 1, max: 65535, value: String(r.port), 'aria-label': label('Port'), disabled: r.connected, oninput: change });
      const fresh = h('input', { type: 'checkbox', 'aria-label': label('Another controller'), disabled: r.connected || !r.serial, onchange: change });
      return { row: h('tr', null, h('td', null, h('b', { style: `color: ${r.colour}` }, r.name)), h('td', null, host), h('td', null, port), h('td', null, r.serial ?? 'Not connected yet'), h('td', null, a.later ? '' : fresh), h('td', null, r.connected ? 'Connected' : '')), value: () => ({ id: r.id, host: host.value, port: Number(port.value), newController: fresh.checked }) };
    });
    rows.replaceChildren(...all.map((x) => x.row)); get = () => all.map((x) => x.value());
    replaced.hidden = a.later;
  };
  const store = async (): Promise<void> => {
    const list = get(), other = list.filter((x) => x.newController).map((x) => robots.find((r) => r.id === x.id)!.name);
    if (other.length && !(await ask('Another controller?', `All stages of ${other.join(' and ')} are locked and have to be tested again.`, 'Save', true))) return;
    try { await call('setAddresses', { list }); toast('Addresses saved.'); } catch (e) { problem(e); return; }
    await load();
  };
  const replaced = h('p', { class: 'small' }, 'Tick "Replaced" only if another controller was built in. A robot belongs to the serial number of its controller, so a wrong address cannot move the wrong robot unnoticed.');
  const table = h('table', { class: 'addresses' }, h('thead', null, h('tr', null, ...['Robot', 'IP address', 'Port', 'Serial number', 'Replaced', ''].map((t) => h('th', null, t)))), rows);
  return { el: h('div', { class: 'screen' }, h('section', { class: 'card' }, h('h2', null, 'Addresses of the robots'), note, table, h('div', { class: 'row' }, save), replaced)), show: () => { if (!edited) void load(); } };
}

/** The list of people is kept on the website. */
export function peopleScreen(): ScreenEl {
  return { el: h('div', { class: 'screen grid' }, card('Users', h('p', null, 'Approved people and the Real robot tick are managed on the website. A change counts here within half a minute.'), h('p', null, h('a', { class: 'btn', href: `${now.me?.site ?? ''}/#users`, target: '_blank', rel: 'noopener' }, 'Open the website')))), show: () => {} };
}

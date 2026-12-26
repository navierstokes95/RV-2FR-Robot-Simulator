import { call, isReal, now, on, type StationMsg } from './api.ts';
import { bit } from './io.ts';
import { operateCard } from './operate.ts';
import { act, button, card, choice, flag, h, problem, put } from './ui.ts';
import { view3d } from './view3d.ts';

export function stationScreen(): { el: HTMLElement; show: () => void } {
  const slot = h('div', { class: 'viewslot' });

  // Control panel
  const lamps = { start: h('button', { type: 'button', class: 'panelbtn green' }, 'Start'), stop: h('button', { type: 'button', class: 'panelbtn plain' }, 'Stop'), reset: h('button', { type: 'button', class: 'panelbtn amber' }, 'Reset') };
  for (const [name, b] of Object.entries(lamps)) {
    let since = 0;
    // A quick click still lasts long enough for the program to see it.
    const press = (v: boolean): void => {
      if (v) since = performance.now();
      setTimeout(() => { call('button', { name, on: v }).catch(problem); }, v ? 0 : Math.max(0, 250 - (performance.now() - since)));
    };
    b.addEventListener('pointerdown', (e) => { if (e.button === 0) { b.setPointerCapture(e.pointerId); press(true); } });
    b.addEventListener('lostpointercapture', () => press(name === 'reset' && latch.checked));
    b.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); press(true); } });
    b.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); press(name === 'reset' && latch.checked); } });
  }
  const latch = h('input', { type: 'checkbox', onchange: () => { call('button', { name: 'reset', on: latch.checked }).catch(problem); } });
  const q1 = h('span', { class: 'lamp' }, 'Q1'), q2 = h('span', { class: 'lamp' }, 'Q2');
  const key = choice('Key switch', [['MANUAL', 'Manual'], ['AUTO', 'Auto']], (pos) => act('key', { pos }));
  const estop = h('button', { type: 'button', class: 'estop', onclick: () => act('estop', { on: !now.station?.estop }) }, 'Emergency stop');
  const hint = h('p', { class: 'hint' });
  const panel = card('Control panel', hint, h('div', { class: 'row panel' }, lamps.start, lamps.stop, lamps.reset, q1, q2), h('label', { class: 'check' }, latch, 'Keep Reset pressed (the robot homes only while it is held)'), h('div', { class: 'row' }, key.el, estop));

  // Workpieces
  const bad = h('input', { type: 'checkbox' });
  const load = (c: string, t: string): HTMLElement => h('button', { type: 'button', class: 'part', onclick: () => act('load', { colour: c, defective: bad.checked }) }, h('span', { class: `dot ${c}` }), t);
  const counts = { silver: h('b'), black: h('b'), springs: h('b'), covers: h('b') };
  const queue = h('p', { class: 'small' });
  const next = choice('Next station', [['auto', 'Automatic'], ['free', 'Free'], ['busy', 'Busy']], (mode) => act('nextStation', { mode }));
  const speed = choice('Simulation speed', [['1', '1×'], ['2', '2×'], ['5', '5×'], ['10', '10×']], (v) => act('simSpeed', { value: Number(v) }));
  const supply = card('Workpieces', h('div', { class: 'row' }, load('red', 'Red'), load('silver', 'Silver'), load('black', 'Black')), h('label', { class: 'check' }, bad, 'Without notch (will be rejected)'), queue,
    h('table', { class: 'stock' }, h('tbody', null,
      h('tr', null, h('td', null, 'Pistons'), h('td', null, counts.silver, ' silver, ', counts.black, ' black'), h('td', null, button('Refill', () => act('refill', { what: 'pistons' })))),
      h('tr', null, h('td', null, 'Springs'), h('td', null, counts.springs), h('td', null, button('Refill', () => act('refill', { what: 'springs' })), button('Empty', () => act('empty', { what: 'springs' })))),
      h('tr', null, h('td', null, 'Covers'), h('td', null, counts.covers), h('td', null, button('Refill', () => act('refill', { what: 'covers' })), button('Empty', () => act('empty', { what: 'covers' })))))),
    h('div', { class: 'row' }, button('Next cover is bad', () => act('badCover')), button('Remove all workpieces', () => act('clear'))),
    h('div', { class: 'field' }, 'Next station', next.el), h('div', { class: 'field' }, 'Simulation speed', speed.el));
  const result = h('p', { class: 'result' }), events = h('ol', { class: 'events' });
  const log = card('Results', result, events);
  const realNote = card('Station', h('p', null, 'The app shows the arm of the real robot here. Workpieces and the control panel belong to the virtual station, so use the real panel.'));

  const say = (s: StationMsg): string => {
    const st = now.status, m = st?.slots[0];
    if (!st) return 'Not connected.';
    if (s.estop) return 'The emergency stop is pressed. Click it again to release it.';
    if (st.alarm) return 'There is an alarm. Correct the cause, then select Reset alarm.';
    if (!st.servo) return 'Select Servo on, then Start program.';
    if (m?.paused) return 'The program is stopped. Select Continue program, or Reset program to start over.';
    if (!m?.running) return 'Select Start program.';
    if (m.program === 'MOVEHOME') return s.buttons.reset ? 'The robot moves home.' : 'Hold Reset until the robot is home.';
    if (m.program === 'MAIN' && m.line === 49) return 'Press Start to begin.';
    if (/^\d+\s+Wait M_In\(i_StartButton\)/i.test(m.text)) return bit(st.outputs, 2) || bit(st.outputs, 3) ? 'A magazine or the pallet is empty. Refill it, then press Start.' : 'Stopped at the panel. Press Start to continue.';
    if (m.program === 'CYLINDERIN' && s.queue.length === 0 && !s.parts.some((p) => p.where === 'belt')) return 'Waiting for a cylinder. Add one under Workpieces.';
    return 'Running.';
  };
  const update = (): void => {
    const s = now.station;
    if (!s || isReal()) return;
    const i = (n: number): boolean => (now.status ? bit(now.status.outputs, n) : false);
    flag(lamps.start, 'lit', i(0)); flag(lamps.reset, 'lit', i(1)); flag(q1, 'lit', i(2)); flag(q2, 'lit', i(3));
    for (const k of ['start', 'stop', 'reset'] as const) flag(lamps[k], 'down', s.buttons[k]);
    if (!s.buttons.reset && latch.checked && document.activeElement !== latch) latch.checked = false;
    key.set(s.key); next.set(s.nextStation); flag(estop, 'down', s.estop); put(estop, s.estop ? 'Release emergency stop' : 'Emergency stop');
    put(hint, say(s));
    put(counts.silver, String(s.pistons.silver)); put(counts.black, String(s.pistons.black));
    put(counts.springs, String(s.spring.count + (s.spring.loaded ? 1 : 0))); put(counts.covers, String(s.cover.count + (s.cover.loaded ? 1 : 0)));
    put(queue, s.queue.length ? `Waiting outside: ${s.queue.map((x) => x.colour).join(', ')}` : 'No cylinder is waiting outside.');
    put(result, `${s.good} good of ${s.total} finished. Rejected: ${s.rejected.bodies} cylinders, ${s.rejected.covers} covers.`);
    const k = s.events.length ? `${s.events.length}/${s.events.at(-1)!.time}` : '';
    if (events.dataset.k !== k) { events.dataset.k = k; events.replaceChildren(...s.events.slice(-12).reverse().map((e) => h('li', { class: e.level }, h('time', null, `${Math.floor(e.time / 60)}:${String(Math.floor(e.time % 60)).padStart(2, '0')}`), ' ', e.text))); }
  };
  const mode = (): void => { const r = isReal(); panel.hidden = supply.hidden = log.hidden = r; realNote.hidden = !r; speed.set(String(now.state?.simSpeed ?? 1) as '1'); };
  on('station', update); on('state', mode); mode();
  const el = h('div', { class: 'screen split' }, slot, h('div', { class: 'side' }, realNote, panel, operateCard(true), supply, log));
  return { el, show: () => slot.append(view3d().el) };
}

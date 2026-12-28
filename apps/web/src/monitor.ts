import { call, isReal, now, on } from './api.ts';
import { Trend } from './chart.ts';
import { INPUTS, OUTPUTS, bit } from './io.ts';
import { SITE } from './place.ts';
import { act, button, card, choice, flag, h, needsTurn, problem, put } from './ui.ts';

export function monitorScreen(): { el: HTMLElement; show: () => void } {
  const vals = (names: string[], unit: (i: number) => string): { rows: HTMLElement[]; set: (v: number[] | undefined) => void } => {
    const tds = names.map(() => h('td', { class: 'num' }));
    return { rows: names.map((n, i) => h('tr', null, h('th', { scope: 'row' }, n), tds[i]!)), set: (v) => tds.forEach((t, i) => put(t, v ? `${v[i]!.toFixed(2)} ${unit(i)}` : '–')) };
  };
  const j = vals(['J1', 'J2', 'J3', 'J4', 'J5', 'J6'], () => '°'), p = vals(['X', 'Y', 'Z', 'A', 'B', 'C'], (i) => (i < 3 ? 'mm' : '°'));
  const facts = h('p', { class: 'small' });
  const slots = h('tbody');
  const trend = new Trend();
  type What = 'joints' | 'xyz' | 'abc';
  let what = 'joints' as What;
  const pick = choice<What>('Values', [['joints', 'Joints'], ['xyz', 'X Y Z'], ['abc', 'A B C']], (v) => { what = v; pick.set(v); trend.series(v === 'joints' ? ['J1', 'J2', 'J3', 'J4', 'J5', 'J6'] : v === 'xyz' ? ['X', 'Y', 'Z'] : ['A', 'B', 'C'], v === 'xyz' ? 'mm' : '°'); });
  pick.set('joints'); trend.series(['J1', 'J2', 'J3', 'J4', 'J5', 'J6'], '°');

  const list = (items: [number, string][], kind: 'in' | 'out'): { el: HTMLElement; set: () => void } => {
    const rows = items.map(([n, t]) => {
      const lamp = h('i', { class: 'led' }), value = h('span', { class: 'num' });
      const b = kind === 'out' ? button('Change', () => act('output', { n, on: !(now.status && bit(now.status.outputs, n)) }, `Switch output ${n} (${t})? Parts of the station may move.`))
        : button('Force', () => { const f = now.station?.forced.find((x) => x[0] === n); act('forceInput', { n, value: f ? null : now.status && bit(now.status.inputs, n) ? 0 : 1 }); });
      return { n, lamp, value, b, el: h('tr', null, h('td', null, lamp), h('td', { class: 'num' }, String(n)), h('td', null, t), h('td', null, value), h('td', null, b)) };
    });
    return { el: h('table', { class: 'io' }, h('tbody', null, rows.map((r) => r.el))), set: () => { for (const r of rows) {
      const s = now.status, v = !!s && bit(kind === 'in' ? s.inputs : s.outputs, r.n), f = kind === 'in' && !isReal() && now.station?.forced.some((x) => x[0] === r.n);
      flag(r.lamp, 'on', v); put(r.value, s ? (v ? '1' : '0') : '–');
      if (kind === 'in') { r.b.hidden = isReal(); put(r.b, f ? 'Release' : 'Force'); flag(r.el, 'forced', !!f); }
    } } };
  };
  const ins = list(INPUTS, 'in'), outs = list(OUTPUTS, 'out');
  const vars = h('tbody'), names = h('input', { type: 'text', 'aria-label': 'Variables to watch', spellcheck: false });
  const alarms = h('ol', { class: 'events' }); let lastAlarm = 0;
  const logBtn = button('Start CSV log', () => act('log', { on: !now.state?.logging })), logText = h('span', { class: 'small' });

  on('status', (s) => {
    trend.add(s.time, what === 'joints' ? s.joints : what === 'xyz' ? s.pose.slice(0, 3) : s.pose.slice(3));
    if (s.alarm && s.alarm.num !== lastAlarm) { alarms.querySelector('.none')?.remove(); alarms.prepend(h('li', { class: 'warn' }, h('time', null, new Date(s.time).toLocaleTimeString()), ` ${s.alarm.num}: ${s.alarm.text}`)); }
    lastAlarm = s.alarm?.num ?? 0;
    if (!el.isConnected) return;
    j.set(s.joints); p.set(s.pose);
    put(facts, `Tool ${s.tool}, speed ${s.override} %, structure flags ${s.flags.join(', ')}, servo ${s.servo ? 'on' : 'off'}${s.teach ? ', manual mode' : ''}`);
    slots.replaceChildren(...s.slots.map((x) => h('tr', { class: x.running ? 'run' : '' }, h('td', null, String(x.slot)), h('td', null, x.program || '–'), h('td', null, x.running ? 'Running' : x.paused ? 'Stopped' : 'Idle'), h('td', { class: 'mono' }, x.text || ''))));
    ins.set(); outs.set();
    vars.replaceChildren(...s.watch.map((w) => h('tr', null, h('td', { class: 'mono' }, w.name), h('td', { class: 'mono' }, w.value))));
  });
  const state = (): void => { const l = now.state?.logging; put(logBtn, l ? 'Stop CSV log' : 'Start CSV log'); put(logText, SITE ? (l ? 'Recording' : 'Downloaded when you stop the log') : l ? `Writing ${l.path}` : 'Saved on the robot PC'); if (document.activeElement !== names) names.value = now.state?.watch.map((w) => w.name).join(', ') ?? ''; };
  on('state', state); state();
  alarms.append(h('li', { class: 'none' }, 'No alarms since this page was opened.'));
  const setVars = (): void => { call('watch', { list: names.value.split(/[\s,]+/).filter(Boolean) }).catch(problem); };
  const el = h('div', { class: 'screen grid' },
    h('section', { class: 'card wide' }, h('div', { class: 'head' }, h('h2', null, 'Trend, last 60 seconds'), pick.el, h('span', { class: 'grow' }), logText, needsTurn(h('span', null, logBtn))), trend.el),
    card('Position', h('div', { class: 'pair' }, h('table', { class: 'values' }, h('tbody', null, j.rows)), h('table', { class: 'values' }, h('tbody', null, p.rows))), facts),
    card('Program slots', h('table', { class: 'slots' }, h('thead', null, h('tr', null, ...['Slot', 'Program', 'State', 'Current line'].map((t) => h('th', null, t)))), slots)),
    card('Inputs', ins.el), needsTurn(card('Outputs', outs.el)),
    needsTurn(card('Variables', h('form', { class: 'row', onsubmit: (e: Event) => { e.preventDefault(); names.blur(); setVars(); } }, names, h('button', { type: 'submit' }, 'Watch')), h('table', { class: 'values' }, vars))),
    card('Alarms', alarms));
  return { el, show: () => {} };
}

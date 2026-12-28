import { call, now, on } from './api.ts';
import { act, button, card, h, needsTurn, put, toast } from './ui.ts';

/** Servo, program start and speed. Used on the Station and Jog screens. */
export function operateCard(withProgram: boolean): HTMLElement {
  const servo = button('Servo on', () => act('servo', { on: !now.status?.servo }, now.status?.servo ? undefined : 'Switch the servo on? Check that nobody is inside the enclosure and that someone stands at the emergency stop.'));
  const alarm = h('p', { class: 'alarmtext', hidden: true });
  const speed = h('input', { type: 'range', min: 1, max: 100, 'aria-label': 'Speed in percent', oninput: () => put(speedText, `${speed.value} %`), onchange: () => act('override', { value: Number(speed.value) }) });
  const speedText = h('output', null, '');
  const name = h('select', { 'aria-label': 'Program' }, h('option', null, 'MAIN'));
  const cycle = h('input', { type: 'checkbox' });
  const start = button('Start program', () => act('run', { name: name.value, cycle: cycle.checked }, `Start ${name.value} on the real robot? The arm will move. Check that the enclosure is closed and that someone stands at the emergency stop.`), 'primary');
  const reset = button('Reset program', () => act('resetProgram'));
  const line = h('p', { class: 'mono small line' });
  void call<{ name: string }[]>('pcList').then((l) => { const v = name.value; name.replaceChildren(...l.map((x) => h('option', null, x.name))); name.value = v; }, () => {});
  const update = (): void => {
    const s = now.status, run = !!s?.slots.some((x) => x.running), paused = !run && !!s?.slots.some((x) => x.paused);
    put(servo, s?.servo ? 'Servo off' : 'Servo on');
    servo.disabled = !s || (!s.servo && (!!s.alarm || s.estop));
    start.disabled = !s?.servo || run || !!s.alarm; put(start, paused ? 'Continue program' : 'Start program');
    reset.disabled = !s || run; name.disabled = run || paused; cycle.disabled = run || paused;
    alarm.hidden = !s?.alarm;
    if (s?.alarm) put(alarm, `Alarm ${s.alarm.num}: ${s.alarm.text}`);
    if (s && document.activeElement !== speed) { speed.value = String(s.override); put(speedText, `${s.override} %`); }
    speed.disabled = !s;
    const m = s?.slots[0];
    put(line, m && (m.running || m.paused) ? `${m.program}  ${m.text}` : ' ');
  };
  on('status', update); on('state', () => { speed.max = String(now.state?.speedCap ?? 100); update(); }); on('online', update);
  update();
  return needsTurn(card('Operation', alarm,
    h('div', { class: 'row' }, servo, button('Reset alarm', () => act('resetAlarm')), !withProgram && reset),
    withProgram && [h('div', { class: 'row' }, name, h('label', { class: 'check' }, cycle, 'One cycle')), h('div', { class: 'row' }, start, reset), line],
    h('label', { class: 'range' }, 'Speed', speed, speedText)));
}
export { toast };

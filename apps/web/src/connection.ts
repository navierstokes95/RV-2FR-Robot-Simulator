import { call, isReal, now, on, type Traffic } from './api.ts';
import { act, ask, button, card, h, problem, put } from './ui.ts';

export const STAGES = {
  A: { title: 'Stage A: monitor (read only)', unlocks: 'Program transfer', tests: ['The robot model and controller shown here match the type plates.', 'Joint and XYZ values match the teaching box in three different poses.', 'Each named input and output changes here when it changes at the station.', 'The program list matches the teaching box.'] },
  B: { title: 'Stage B: program transfer', unlocks: 'Servo, jog at up to 10 % and the gripper', tests: ['All programs are copied from the controller to the PC and kept in a safe place.', 'A harmless test program was sent and compared without differences.', 'The teaching box shows the test program unchanged.', 'Sending is refused while a program runs.'] },
  C: { title: 'Stage C: low-speed jog', unlocks: 'Program start, outputs and a higher speed limit', tests: ['One joint moves the right way at low speed in free space, then XYZ and Tool.', 'The arm stops when the button is released.', 'The arm stops when the network cable is unplugged.', 'The emergency stop works while the app is jogging.', 'The size of a large and a small step was measured.'] },
} as const;

export function connectionScreen(): { el: HTMLElement; show: () => void } {
  const host = h('input', { type: 'text', 'aria-label': 'IP address', size: 15 }), port = h('input', { type: 'number', 'aria-label': 'Port', min: 1, max: 65535 });
  const virtualBtn = button('Connect to virtual controller', () => act('connect', { target: 'virtual' }));
  const notAllowed = h('p', { class: 'small' }, 'You cannot connect to the real robot. The administrator can allow it on the Users screen.');
  const realBtn = button('Connect to real robot', async () => {
    const text = h('div', null, h('p', null, 'This app is not a safety device. Before you go on:'), h('ul', null, ...['The enclosure is closed and nobody is inside.', 'Someone stands at the emergency stop.', 'The teaching box is ready to use.'].map((t) => h('li', null, t))));
    if (await ask('Connect to the real robot?', text, 'Connect to real robot', true)) await act('connect', { target: 'real', host: host.value, port: Number(port.value), confirm: true });
  }, 'danger');
  const off = button('Disconnect', () => act('disconnect'));
  const text = h('p', { class: 'hint' }), info = h('dl');
  const stages = h('div', { class: 'stages' });
  const minZ = h('input', { type: 'number', min: 0, max: 600, 'aria-label': 'Lowest tool height in mm' }), cap = h('input', { type: 'number', min: 1, max: 100, 'aria-label': 'Speed limit in percent' });
  const log = h('ol', { class: 'traffic mono' });
  const follow = h('input', { type: 'checkbox', checked: true }), polls = h('input', { type: 'checkbox' });

  const pass = async (s: 'A' | 'B' | 'C'): Promise<void> => {
    const boxes = STAGES[s].tests.map((t) => ({ t, c: h('input', { type: 'checkbox' }) })), noteBox = h('input', { type: 'text', placeholder: 'Who tested, and remarks', 'aria-label': 'Who tested, and remarks' });
    const body = h('div', null, h('p', null, 'Tick every test that you did on the real robot:'), ...boxes.map((b) => h('label', { class: 'check' }, b.c, b.t)), noteBox);
    if (!(await ask(STAGES[s].title, body, 'Record as passed'))) return;
    if (!boxes.every((b) => b.c.checked)) { problem(new Error('Every test must be done before the stage is passed.')); return; }
    await act('stage', { stage: s, passed: true, confirm: true, note: noteBox.value });
  };
  const state = (): void => {
    const s = now.state;
    if (!s) return;
    put(text, s.connecting ? 'Connecting…' : s.connected ? (s.target === 'real' ? 'Connected to the real robot.' : `Connected to the virtual controller (127.0.0.1:${s.virtualPort}).`) : `Not connected. ${s.message}`);
    if (document.activeElement !== host && document.activeElement !== port && !host.dataset.edited) { host.value = s.address.host; port.value = String(s.address.port); }
    virtualBtn.disabled = s.connecting || (s.connected && s.target === 'virtual'); notAllowed.hidden = !!now.me?.real; realBtn.disabled = !now.me?.real || s.connecting || (s.connected && s.target === 'real'); off.disabled = !s.connected;
    const rows: [string, string | undefined][] = [['Robot', s.info.model], ['Controller', s.info.controller], ['Software', s.info.version], ['Date', s.info.date], ['Series', s.info.series]];
    info.replaceChildren(...(s.connected ? rows.flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v || '–')]) : []));
    stages.replaceChildren(...(['A', 'B', 'C'] as const).map((k, i) => {
      const done = s.stages[k], before = i === 0 || s.stages[(['A', 'B'] as const)[i - 1]!], rec = s.stageLog[k];
      const b = done ? button('Lock again', async () => { if (await ask('Lock again?', `${STAGES[k].unlocks} and all later stages will be locked on the real robot.`, 'Lock')) await act('stage', { stage: k, passed: false }); }) : button('Record result', () => pass(k));
      b.disabled = !now.me?.real || !done && (!before || !isReal() || !s.connected);
      return h('div', { class: `stage ${done ? 'done' : ''}` }, h('div', null, h('b', null, STAGES[k].title), h('span', { class: 'small' }, done ? `Passed ${new Date(rec!.date).toLocaleString()}${rec!.note ? `, ${rec!.note}` : ''}` : `Not passed. Unlocks: ${STAGES[k].unlocks[0]!.toLowerCase()}${STAGES[k].unlocks.slice(1)}`)), b);
    }));
    if (document.activeElement !== minZ) minZ.value = String(s.limits.minZ);
    if (document.activeElement !== cap) cap.value = String(s.speedCap);
    cap.disabled = !s.connected;
  };
  host.addEventListener('input', () => { host.dataset.edited = '1'; }); port.addEventListener('input', () => { host.dataset.edited = '1'; });
  minZ.addEventListener('change', () => act('limits', { minZ: Number(minZ.value) }));
  cap.addEventListener('change', async () => { await act('cap', { value: Number(cap.value) }, `Set the speed limit to ${cap.value} %?`); state(); });
  const POLL = /^(JPOSF|PPOSF|IOSIGNAL|STATE|LINERD|TOOLRD|ERROR$|VAL[A-Z])/;
  on('traffic', (t: Traffic) => {
    if (!follow.checked || (!polls.checked && POLL.test(t.cmd))) return;
    log.prepend(h('li', { class: /^qer/i.test(t.reply) ? 'warn' : '' }, `${new Date(t.time).toLocaleTimeString()}  1;${t.slot};${t.cmd.replaceAll('\x0b', ' | ')}  →  ${t.reply.slice(0, 160)}  (${t.ms} ms)`));
    while (log.children.length > 200) log.lastChild!.remove();
  });
  on('state', state); on('me', state); state();
  const el = h('div', { class: 'screen grid' },
    card('Controller', text, h('div', { class: 'row' }, virtualBtn, off), h('div', { class: 'row' }, h('label', { class: 'field' }, 'IP address', host), h('label', { class: 'field' }, 'Port', port), realBtn), notAllowed, info),
    card('Limits', h('label', { class: 'field' }, 'Lowest tool height while jogging (mm above the robot base)', minZ), h('label', { class: 'field' }, 'Speed limit (%)', cap), h('p', { class: 'small' }, 'On the real robot the limit starts at 10 % at every connection.')),
    h('section', { class: 'card wide' }, h('h2', null, 'Real robot: unlocked functions'), h('p', { class: 'small' }, 'Reading and Stop are always possible. Everything else opens one stage at a time, after the tests at the station.'), stages),
    h('section', { class: 'card wide' }, h('div', { class: 'head' }, h('h2', null, 'Command log'), h('span', { class: 'grow' }), h('label', { class: 'check' }, polls, 'Show status requests'), h('label', { class: 'check' }, follow, 'Record'), button('Clear', () => log.replaceChildren())), log));
  return { el, show: () => { call('trace', { on: true }).catch(() => {}); } };
}

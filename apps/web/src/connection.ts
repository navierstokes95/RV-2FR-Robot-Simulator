import { call, mayOperate, now, on, robotName, type Traffic } from './api.ts';
import { act, ask, button, card, h, needsTurn, problem, put } from './ui.ts';

export const STAGES = {
  A: { title: 'Stage A: monitor (read only)', unlocks: 'Program transfer', tests: ['The number on the station is the number of the robot shown in this app.', 'The robot model and controller shown here match the type plates.', 'Joint and XYZ values match the teaching box in three different poses.', 'Each named input and output changes here when it changes at the station.', 'The program list matches the teaching box.'] },
  B: { title: 'Stage B: program transfer', unlocks: 'Servo, jog at up to 10 % and the gripper', tests: ['All programs are copied from the controller to the PC and kept in a safe place.', 'A harmless test program was sent and compared without differences.', 'The teaching box shows the test program unchanged.', 'Sending is refused while a program runs.'] },
  C: { title: 'Stage C: low-speed jog', unlocks: 'Program start, outputs and a higher speed limit', tests: ['One joint moves the right way at low speed in free space, then XYZ and Tool.', 'The arm stops when the button is released.', 'The arm stops when the network cable of the operating PC is unplugged.', 'The arm stops when the network cable of the controller is unplugged.', 'The emergency stop works while the app is jogging.', 'The size of a large and a small step was measured.'] },
} as const;

export function connectionScreen(): { el: HTMLElement; show: () => void } {
  const connect = button('Connect to real robot', async () => {
    const text = h('div', null, h('p', null, 'This app is not a safety device. Before you go on:'), h('ul', null, ...[`The enclosure of ${robotName()} is closed and nobody is inside.`, 'The instructor can reach the emergency stop.', 'The teaching box is ready to use.'].map((t) => h('li', null, t))));
    if (await ask(`Connect to ${robotName()}?`, text, 'Connect', true)) await act('connect', { confirm: true });
  }, 'danger');
  const off = button('Disconnect', () => act('disconnect'));
  const text = h('p', { class: 'hint' }), info = h('dl');
  const known = h('div', { hidden: true }, h('p', { class: 'warntext' }, 'This controller sends no serial number, so the app cannot tell which robot it is.'), h('p', null, 'Move or watch the arm with the teaching box and compare the values on Monitor.'),
    button('This is the right robot', async () => { if (await ask(`Is this ${robotName()}?`, `The joint values on Monitor follow the arm at the station with the number of ${robotName()}. You have to confirm this at every connection.`, 'Yes, I checked it', true)) await act('confirmRobot', { confirm: true }); }, 'danger'));
  const host = h('input', { type: 'text', 'aria-label': 'IP address', size: 15 }), port = h('input', { type: 'number', 'aria-label': 'Port', min: 1, max: 65535 }), fresh = h('input', { type: 'checkbox' });
  const save = button('Save address', async () => {
    if (fresh.checked && !(await ask('Another controller?', `All stages of ${robotName()} are locked and have to be tested again.`, 'Save', true))) return;
    if (await act('editRobot', { host: host.value, port: Number(port.value), newController: fresh.checked })) { delete host.dataset.edited; fresh.checked = false; }
  });
  const address = needsTurn(card('Address', h('div', { class: 'row' }, h('label', { class: 'field' }, 'IP address', host), h('label', { class: 'field' }, 'Port', port)), h('label', { class: 'check' }, fresh, 'The controller was replaced'), h('div', { class: 'row' }, save), h('p', { class: 'small' }, 'Only for the administrator, while the robot is not connected.')));
  const stages = h('div', { class: 'stages' });
  const minZ = h('input', { type: 'number', min: 0, max: 600, 'aria-label': 'Lowest tool height in mm' }), cap = h('input', { type: 'number', min: 1, max: 100, 'aria-label': 'Speed limit in percent' });
  const log = h('ol', { class: 'traffic mono' });
  const follow = h('input', { type: 'checkbox', checked: true }), polls = h('input', { type: 'checkbox' });

  const pass = async (s: 'A' | 'B' | 'C'): Promise<void> => {
    const boxes = STAGES[s].tests.map((t) => ({ t, c: h('input', { type: 'checkbox' }) })), noteBox = h('input', { type: 'text', placeholder: 'Who tested, and remarks', 'aria-label': 'Who tested, and remarks' });
    const body = h('div', null, h('p', null, `Tick every test that you did on ${robotName()} itself:`), ...boxes.map((b) => h('label', { class: 'check' }, b.c, b.t)), noteBox);
    if (!(await ask(`${robotName()}, ${STAGES[s].title}`, body, 'Record as passed'))) return;
    if (!boxes.every((b) => b.c.checked)) { problem(new Error('Every test must be done before the stage is passed.')); return; }
    await act('stage', { stage: s, passed: true, confirm: true, note: noteBox.value });
  };
  const state = (): void => {
    const s = now.state, mine = mayOperate();
    if (!s) return;
    put(text, s.connecting ? 'Connecting…' : s.connected ? `Connected to ${robotName()} at ${s.address.host}:${s.address.port}.` : `Not connected. ${s.message}`);
    connect.disabled = !mine || s.connecting || s.connected; off.disabled = !mine || !s.connected; known.hidden = !s.connected || s.known !== false; known.inert = !mine;
    address.hidden = !now.me?.admin; save.disabled = s.connected || s.connecting;
    if (!host.dataset.edited) { host.value = s.address.host; port.value = String(s.address.port); }
    const rows: [string, string | undefined][] = [['Robot', s.info.model], ['Controller', s.info.controller], ['Serial number', s.info.serial], ['Software', s.info.version], ['Date', s.info.date], ['Series', s.info.series]];
    info.replaceChildren(...(s.connected ? rows.flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v || '–')]) : []));
    stages.replaceChildren(...(['A', 'B', 'C'] as const).map((k, i) => {
      const done = s.stages[k], before = i === 0 || s.stages[(['A', 'B'] as const)[i - 1]!], rec = s.stageLog[k];
      const b = done ? button('Lock again', async () => { if (await ask('Lock again?', `${STAGES[k].unlocks} and all later stages will be locked on ${robotName()}.`, 'Lock')) await act('stage', { stage: k, passed: false }); }) : button('Record result', () => pass(k));
      b.disabled = !mine || !s.connected || s.known === false || !done && !before;
      return h('div', { class: `stage ${done ? 'done' : ''}` }, h('div', null, h('b', null, STAGES[k].title), h('span', { class: 'small' }, done ? `Passed ${new Date(rec!.date).toLocaleString()}${rec!.note ? `, ${rec!.note}` : ''}` : `Not passed. Unlocks: ${STAGES[k].unlocks[0]!.toLowerCase()}${STAGES[k].unlocks.slice(1)}`)), b);
    }));
    if (document.activeElement !== minZ) minZ.value = String(s.limits.minZ);
    if (document.activeElement !== cap) cap.value = String(s.speedCap);
    cap.disabled = !s.connected;
  };
  host.addEventListener('input', () => { host.dataset.edited = '1'; }); port.addEventListener('input', () => { host.dataset.edited = '1'; });
  minZ.addEventListener('change', async () => { await act('limits', { minZ: Number(minZ.value) }); state(); });
  cap.addEventListener('change', async () => { await act('cap', { value: Number(cap.value) }, `Set the speed limit to ${cap.value} %?`); state(); });
  const POLL = /^(JPOSF|PPOSF|IOSIGNAL|STATE|LINERD|TOOLRD|ERROR$|VAL[A-Z])/;
  on('traffic', (t: Traffic) => {
    if (!follow.checked || (!polls.checked && POLL.test(t.cmd))) return;
    log.prepend(h('li', { class: /^qer/i.test(t.reply) ? 'warn' : '' }, `${new Date(t.time).toLocaleTimeString()}  1;${t.slot};${t.cmd.replaceAll('\x0b', ' | ')}  →  ${t.reply.slice(0, 160)}  (${t.ms} ms)`));
    while (log.children.length > 200) log.lastChild!.remove();
  });
  on('state', state); on('me', state); on('lobby', state); state();
  const el = h('div', { class: 'screen grid' },
    card('Controller', text, h('div', { class: 'row' }, connect, off), known, info),
    needsTurn(card('Limits', h('label', { class: 'field' }, 'Lowest tool height while jogging (mm above the robot base)', minZ), h('label', { class: 'field' }, 'Speed limit (%)', cap), h('p', { class: 'small' }, 'Every operator starts with 10 % and at least 40 mm.'))),
    address,
    h('section', { class: 'card wide' }, h('h2', null, 'Unlocked functions of this robot'), h('p', { class: 'small' }, 'Reading and STOP are always possible. Everything else opens one stage at a time, after the tests at this station. Each robot has its own stages.'), stages),
    h('section', { class: 'card wide' }, h('div', { class: 'head' }, h('h2', null, 'Command log'), h('span', { class: 'grow' }), h('label', { class: 'check' }, polls, 'Show status requests'), h('label', { class: 'check' }, follow, 'Record'), button('Clear', () => log.replaceChildren())), log));
  return { el, show: () => { call('trace', { on: true }).catch(() => {}); } };
}

import type { JogMode } from '../../../packages/link/limits.ts';
import { call, now, on } from './api.ts';
import { bit } from './io.ts';
import { SITE, WORDS } from './place.ts';
import { operateCard } from './operate.ts';
import { act, ask, button, card, choice, h, needsTurn, problem, put, toast } from './ui.ts';
import { view3d } from './view3d.ts';

const TOOL_NAMES = ['0 Flange', '1 Center', '2 Outer', '3 Spring/Piston', '4 Rear'];
const REPEAT = 60;

/** Sends "still held" messages until the button is released in any way. */
let release: (() => void) | null = null;
export const stopJog = (): void => release?.();
addEventListener('blur', stopJog);
addEventListener('pagehide', stopJog);
document.addEventListener('visibilitychange', () => { if (document.hidden) stopJog(); });

export function jogScreen(): { el: HTMLElement; show: () => void } {
  const slot = h('div', { class: 'viewslot' });
  type Step = 'hold' | 'high' | 'low';
  let mode = 'joint' as JogMode, step = 'hold' as Step;
  const why = h('p', { class: 'hint' }, 'Hold a button to move. The arm stops when you let go.');

  const hold = (dir: number[], b: HTMLElement): void => {
    if (release) return;
    if (step !== 'hold') { act('step', { mode, dir, size: step }); return; }
    const m = mode;
    let failed = false;
    const send = (): void => { call('jog', { mode: m, dir }).catch((e: Error) => { if (!failed) { failed = true; problem(e); release?.(); } }); };
    b.classList.add('down');
    const t = setInterval(send, REPEAT);
    release = () => { clearInterval(t); release = null; b.classList.remove('down'); call('jogEnd').catch(() => {}); };
    send();
  };
  const cells = Array.from({ length: 6 }, (_, i) => {
    const name = h('th', { scope: 'row' }), value = h('td', { class: 'num' });
    const btn = (s: 1 | -1): HTMLButtonElement => {
      const b = h('button', { type: 'button', class: 'jog' }, s > 0 ? '+' : '−');
      const dir = Array.from({ length: 6 }, (_x, k) => (k === i ? s : 0));
      b.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; b.setPointerCapture(e.pointerId); hold(dir, b); });
      for (const ev of ['lostpointercapture', 'pointercancel', 'contextmenu', 'blur']) b.addEventListener(ev, (e) => { if (ev === 'contextmenu') e.preventDefault(); stopJog(); });
      b.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); hold(dir, b); } else if (e.key === 'Escape') stopJog(); });
      b.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); stopJog(); } });
      return b;
    };
    const minus = btn(-1), plus = btn(1);
    return { name, value, minus, plus, row: h('tr', null, name, h('td', null, minus), value, h('td', null, plus)) };
  });
  const modes = choice<JogMode>('Jog mode', [['joint', 'Joint'], ['xyz', 'XYZ'], ['tool', 'Tool']], (m) => { stopJog(); mode = m; modes.set(m); update(); });
  const steps = choice<Step>('Movement', [['hold', 'While held'], ['high', 'Large step'], ['low', 'Small step']], (s) => { stopJog(); step = s; steps.set(s); });
  modes.set(mode); steps.set(step);

  const tool = h('select', { 'aria-label': 'Tool', onchange: () => act('tool', { n: Number(tool.value) }) }, ...TOOL_NAMES.map((t, i) => h('option', { value: i }, t)));
  const hand = h('span', { class: 'small' });
  const minZ = h('output');

  // Teaching
  const prog = h('select', { 'aria-label': 'Program', onchange: () => void positions() }), pos = h('select', { 'aria-label': 'Position' }), taught = h('p', { class: 'mono small' });
  let fresh: string[] = [];
  const positions = async (): Promise<void> => {
    try {
      const v = pos.value, r = await call<{ saved: string[]; untaught: string[] }>('positions', { program: prog.value });
      fresh = r.untaught;
      pos.replaceChildren(...r.untaught.map((n) => h('option', { value: n }, `${n} (not taught)`)), ...r.saved.map((n) => h('option', { value: n }, n)));
      if ([...r.saved, ...r.untaught].includes(v)) pos.value = v;
    } catch (e) { problem(e); }
  };
  const programs = async (): Promise<void> => {
    const l = await call<{ name: string }[]>('pcList').catch(() => []), v = prog.value || 'UBP';
    prog.replaceChildren(...l.map((x) => h('option', null, x.name)));
    prog.value = l.some((x) => x.name === v) ? v : l[0]?.name ?? '';
    if (prog.value) await positions();
  };
  const teach = button('Save current position', async () => {
    if (!pos.value || !(await ask('Teach position', `${fresh.includes(pos.value) ? `Save the current position as ${pos.value}` : `Replace ${pos.value} with the current position`} in the ${WORDS.copy} of ${prog.value} (tool ${now.status?.tool ?? '?'})?`, 'Save'))) return;
    try { const r = await call<string>('teach', { program: prog.value, position: pos.value }); put(taught, `${pos.value}=${r}`); toast(`${pos.value} ${WORDS.saved}. Send ${prog.value} to the controller to use it.`); await positions(); } catch (e) { problem(e); }
  });

  const update = (): void => {
    const s = now.status, joint = mode === 'joint';
    cells.forEach((c, i) => {
      put(c.name, joint ? `J${i + 1}` : 'XYZABC'[i]!);
      const v = joint ? s?.joints[i] : s?.pose[i];
      put(c.value, v === undefined ? '–' : `${v.toFixed(2)} ${joint || i > 2 ? '°' : 'mm'}`);
      c.minus.setAttribute('aria-label', `${c.name.textContent} minus`); c.plus.setAttribute('aria-label', `${c.name.textContent} plus`);
      const off = !s?.servo || s.slots.some((x) => x.running) || !!s.alarm;
      c.minus.disabled = c.plus.disabled = off;
    });
    if (s && document.activeElement !== tool) tool.value = String(s.tool);
    if (s) put(hand, bit(s.outputs, 901) ? 'Closed' : bit(s.outputs, 900) ? 'Open' : 'Unknown');
    if (!release) {
      if (!s) put(why, 'Not connected.'); else if (s.alarm) put(why, 'Reset the alarm first.'); else if (s.slots.some((x) => x.running)) put(why, 'A program is running. Stop it before you jog.');
      else if (s.slots.some((x) => x.paused)) put(why, 'A program is stopped halfway. Reset the program before you jog.'); else if (!s.servo) put(why, 'Switch the servo on first.');
      else if (!why.dataset.keep) put(why, step === 'hold' ? 'Hold a button to move. The arm stops when you let go.' : 'Each click moves one step.');
    }
  };
  on('status', update); on('state', () => put(minZ, `${now.state?.limits.minZ ?? '–'} mm`)); on('online', (o) => { if (!o) stopJog(); update(); });
  on('jog', ({ reason }) => {
    release?.();
    if (reason === 'Released' || reason === 'Stop') return;
    put(why, `Stopped: ${reason}`); why.dataset.keep = '1'; setTimeout(() => { delete why.dataset.keep; }, 4000);
  });
  put(minZ, `${now.state?.limits.minZ ?? '–'} mm`);
  update();
  const el = h('div', { class: 'screen split' }, slot, h('div', { class: 'side' },
    needsTurn(card('Jog', h('div', { class: 'row' }, modes.el, steps.el), why, h('table', { class: 'jogtable' }, h('tbody', null, cells.map((c) => c.row))), h('p', { class: 'small' }, 'Lowest tool height: ', minZ, SITE ? '.' : '. Change it under Connection.'))),
    operateCard(false),
    needsTurn(card('Tool and gripper', h('div', { class: 'row' }, tool), h('div', { class: 'row' }, button('Open hand', () => act('hand', { open: true }, 'Open the hand? A held part will fall.')), button('Close hand', () => act('hand', { open: false }, 'Close the hand?')), hand))),
    needsTurn(card('Teach position', h('div', { class: 'row' }, prog, pos), h('div', { class: 'row' }, teach), taught))));
  return { el, show: () => { slot.append(view3d().el); void programs(); } };
}

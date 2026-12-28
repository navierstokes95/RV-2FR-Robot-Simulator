import { ROBOT, call, mayOperate, now, on, robotName, type LobbyRobot } from './api.ts';
import { stopJog } from './jog.ts';
import { act, ask, button, flag, h, put, toast } from './ui.ts';

export const thisRobot = (): LobbyRobot | undefined => now.lobby?.robots.find((r) => r.id === ROBOT);
/** Minutes until a time on the gateway's clock. */
export const minutesTo = (t: number): number => Math.max(0, Math.ceil((t - now.serverTime()) / 60_000));

export const timeLeft = (t: number): string => { const m = minutesTo(t); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };

/** Says who operates this robot, and lets a person ask for it or give it back. */
export function turnBar(): HTMLElement {
  const text = h('span', { role: 'status' });
  const askBtn = button('Ask to operate', () => act('ask'), 'primary'), cancel = button('Stop waiting', () => act('finish'));
  const finish = button('Finish', async () => {
    if (now.status?.slots.some((s) => s.running) && !(await ask(`Finish with ${robotName()}?`, 'The running program is stopped.', 'Finish', true))) return;
    stopJog(); await act('finish');
  }, 'primary');
  const el = h('div', { class: 'turnbar' }, text, h('span', { class: 'grow' }), askBtn, cancel, finish);
  const draw = (): void => {
    const r = thisRobot(), me = now.me;
    if (!r || !me) return;
    const mine = mayOperate(), place = r.waiting.findIndex((p) => p.id === me.window), left = r.operator ? timeLeft(r.operator.until) : '', soon = !!r.operator && minutesTo(r.operator.until) <= 5;
    askBtn.hidden = !me.real || mine || place >= 0; cancel.hidden = place < 0; finish.hidden = !mine;
    put(askBtn, r.operator || r.waiting.length ? 'Join the waiting list' : 'Ask to operate');
    flag(el, 'mine', mine);
    put(text, mine ? `You operate ${r.name}. ${left} left.${soon ? ' Bring the arm to a safe place, a running program is stopped at the end.' : ''}`
      : place >= 0 ? `You are number ${place + 1} on the waiting list. ${r.operator ? `${r.operator.email} operates ${r.name} now.` : 'The instructor unlocks the robot at the robot PC.'}`
      : `${r.operator ? `${r.operator.email} operates ${r.name} (${left} left).` : `Nobody operates ${r.name}.`} ${me.real ? 'You are watching.' : 'You can watch and press STOP. The administrator decides who may operate.'}`);
    document.title = `${mine ? '● ' : ''}${r.name} - RV-2FR`;
  };
  on('lobby', draw); on('me', draw); setInterval(draw, 5000);
  on('turn', (m) => {
    if (m.on) toast(`${robotName()} is unlocked for you.`); else { stopJog(); toast(`${robotName()} is locked. ${m.reason}.`, m.reason === 'Finished' ? 'info' : 'error'); }
  });
  // Closing the window ends the turn and stops the robot.
  addEventListener('beforeunload', (e) => { if (mayOperate()) e.preventDefault(); });
  return el;
}
/** STOP for every robot. */
export async function stopAll(): Promise<void> {
  stopJog();
  try { const r = await call<{ failed: string[] }>('stopAll'); if (r.failed.length) toast(`${r.failed.join(', ')} did not answer. Use the emergency stop.`, 'error'); else toast('All robots got the stop command.'); } catch (e) { toast(`${(e as Error).message}. Use the emergency stop.`, 'error'); }
}

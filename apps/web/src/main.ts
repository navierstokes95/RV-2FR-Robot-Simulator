import { ROBOT, mayOperate, now, on, reconnect, start, whoAmI } from './api.ts';
import { connectionScreen } from './connection.ts';
import { jogScreen, stopJog } from './jog.ts';
import { monitorScreen } from './monitor.ts';
import { addressScreen, overviewScreen, peopleScreen } from './overview.ts';
import { programsScreen } from './programs.ts';
import { startShell } from './shell.ts';
import { stationScreen } from './station.ts';
import { stopAll, thisRobot, turnBar } from './turn.ts';
import { h, put } from './ui.ts';

const endText = h('span'), again = h('a', { target: '_blank' }, 'Open the website'), ending = h('div', { class: 'lost', role: 'alert', hidden: true }, endText, ' ', again, ' and select Real robots again. This page stays as it is.');
/** Warns one hour before the 12 hours are over. */
function checkEnd(): void {
  const left = (now.me?.expires ?? Infinity) - now.serverTime(), over = left <= 0;
  ending.hidden = left > 3600_000 || !now.online; again.href = now.me?.site ?? '';
  put(endText, over ? 'Your sign-in has ended. Only STOP still works.' : `Your sign-in ends in ${Math.ceil(left / 60_000)} min.`);
  if (over && now.online) { stopJog(); void whoAmI().then((w) => { if (w === 'in') reconnect(); }); }
}
const standIn = h('div', { class: 'standin', role: 'status', hidden: true }, 'TRYOUT with stand-in controllers. No real robot is connected.');
on('me', (m) => { standIn.hidden = !m.standIn; });

const common = {
  lost: 'No connection to the robot PC. The robots stop by themselves when their operator is lost. This page reconnects by itself.',
  runningNote: 'The running program is stopped.',
  signOut: async () => { if (!(await fetch('/auth/logout', { method: 'POST' })).ok) throw new Error('Signing out failed. Try again.'); location.href = '/auth/'; },
};
if (ROBOT === null) startShell({
  ...common, title: 'RV-2FR robots',
  screens: { robots: { title: 'Robots', make: overviewScreen }, addresses: { title: 'Addresses', admin: true, make: addressScreen }, users: { title: 'Users', admin: true, make: peopleScreen } },
  banners: [standIn, ending], stop: { text: 'STOP ALL', run: stopAll },
});
else {
  // Another robot opens in another tab while this one is operated, so that the turn goes on.
  const back = h('a', { class: 'btn', href: '/' }, 'All robots');
  on('lobby', () => {
    back.target = mayOperate() ? '_blank' : '';
    const r = thisRobot();
    if (r) document.documentElement.style.setProperty('--robot', r.colour);
  });
  startShell({
    ...common, title: 'RV-2FR robots',
    screens: {
      station: { title: 'Station', make: stationScreen }, jog: { title: 'Jog', make: jogScreen }, programs: { title: 'Programs', make: programsScreen }, monitor: { title: 'Monitor', make: monitorScreen },
      connection: { title: 'Connection', make: connectionScreen },
    },
    tools: [back], banners: [standIn, turnBar(), ending],
  });
}
setInterval(checkEnd, 3000);
on('me', checkEnd); on('online', checkEnd);
start();

import { call, now, on, reconnect, start, whoAmI } from './api.ts';
import { connectionScreen } from './connection.ts';
import { jogScreen, stopJog } from './jog.ts';
import { monitorScreen } from './monitor.ts';
import { programsScreen } from './programs.ts';
import { startShell } from './shell.ts';
import { stationScreen } from './station.ts';
import { h, put } from './ui.ts';
import { usersScreen, type UserList } from './users.ts';

const endText = h('span'), ending = h('div', { class: 'lost', role: 'alert', hidden: true }, endText, ' ', h('a', { href: '/auth/login', target: '_blank' }, 'Sign in again'), ' (opens a new tab, this page stays as it is).');
/** Warns one hour before the 12 hours are over. */
function checkEnd(): void {
  const left = (now.me?.expires ?? Infinity) - Date.now(), over = left <= 0;
  ending.hidden = left > 3600_000 || !now.online;
  put(endText, over ? 'Your sign-in has ended. Only STOP still works.' : `Your sign-in ends in ${Math.ceil(left / 60_000)} min. Signing in needs an internet connection.`);
  if (over && now.online) { stopJog(); void whoAmI().then((w) => { if (w === 'in') reconnect(); }); }
}

startShell({
  screens: {
    station: { title: 'Station', make: stationScreen }, jog: { title: 'Jog', make: jogScreen }, programs: { title: 'Programs', make: programsScreen }, monitor: { title: 'Monitor', make: monitorScreen },
    connection: { title: 'Connection', make: connectionScreen },
    users: { title: 'Users', admin: true, make: () => usersScreen({
      list: () => call<UserList>('users'), add: (email) => call('userAdd', { email }), remove: (email) => call('userRemove', { email }), setReal: (email, v) => call('userReal', { email, on: v }),
      adminNote: 'Always approved. To change it, edit data/auth.json and restart the app.',
    }) },
  },
  banners: [ending],
  lost: 'No connection to the simulator program. Start it again with "npm start". This page reconnects by itself.',
  runningNote: 'A program is running. It continues after you sign out.',
  signOut: async () => { if (!(await fetch('/auth/logout', { method: 'POST' })).ok) throw new Error('Signing out failed. Try again.'); location.href = '/auth/'; },
});
setInterval(checkEnd, 3000);
on('me', checkEnd); on('online', checkEnd);
start();

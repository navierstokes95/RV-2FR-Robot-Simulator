import { attach, detach, now, on, receive, type Me } from '../../web/src/api.ts';
import { download } from '../../web/src/files.ts';
import { jogScreen } from '../../web/src/jog.ts';
import { monitorScreen } from '../../web/src/monitor.ts';
import { programsScreen } from '../../web/src/programs.ts';
import { startShell } from '../../web/src/shell.ts';
import { stationScreen } from '../../web/src/station.ts';
import { ask, button, h, toast } from '../../web/src/ui.ts';
import { usersScreen } from '../../web/src/users.ts';
import { addUser, leave, listUsers, loadPrograms, removeUser, saveProgram, setReal } from './cloud.ts';
import { studentsScreen } from './students.ts';
import type { FromWorker, ToWorker } from './worker.ts';
import SimWorker from './worker.ts?worker';

const LOCAL_APP = 'http://localhost:4380/';

/** Starts the simulator for an approved person. Returns a function that reports changed permissions. */
export async function startApp(first: Me): Promise<(m: Me) => void> {
  const email = first.email, saved = await loadPrograms(email), w = new SimWorker();
  const tell = (m: ToWorker): void => w.postMessage(m);

  const realBtn = button('Real robot', async () => {
    const text = h('div', null,
      h('p', null, 'The real robot is used through the local app. It works only on the PC at the robot:'),
      h('ul', null, h('li', null, 'The local app is running on this PC (npm start).'), h('li', null, "This PC is on the robot's network.")),
      h('p', null, 'You sign in there again. To use a program from here, select Download .prg first and upload it there.'),
      h('p', null, 'If the new tab says that it cannot connect, the local app is not running on this PC.'));
    if (await ask('Open the real robot?', text, 'Open local app')) window.open(LOCAL_APP, '_blank', 'noopener');
  });
  const showReal = (): void => { realBtn.hidden = !now.me?.real; };

  startShell({
    screens: {
      station: { title: 'Station', make: stationScreen }, jog: { title: 'Jog', make: jogScreen }, programs: { title: 'Programs', make: programsScreen }, monitor: { title: 'Monitor', make: monitorScreen },
      users: { title: 'Users', admin: true, make: () => usersScreen({ list: () => listUsers(email), add: addUser, remove: removeUser, setReal, adminNote: 'Always approved. Administrators are set in the Firebase console.' }) },
      students: { title: 'Student programs', admin: true, make: () => studentsScreen(email) },
    },
    tools: [realBtn],
    lost: 'The simulator has stopped. Reload the page to start it again. Saved programs are safe.',
    runningNote: 'The virtual robot stops when you sign out. Programs that are not saved are lost.',
    signOut: async () => { await leave(); location.reload(); },
  });
  on('me', showReal);

  w.onmessage = (e: MessageEvent) => {
    const m = e.data as FromWorker | { t: 'ready' };
    if (m.t === 'ready') attach((x) => tell({ t: 'call', ...(x as { id: number; op: string; a: object }) }));
    else if (m.t === 'persist') saveProgram(email, m.name, m.text).then(() => tell({ t: 'stored', id: m.id, error: null }), (err: Error & { code?: string }) => tell({ t: 'stored', id: m.id, error: err.code === 'permission-denied' ? 'Not saved: you are no longer approved.' : `Not saved: ${err.message}` }));
    else if (m.t === 'file') { download(m.name, m.text, 'text/csv'); toast(`${m.name} downloaded.`); } else receive(m);
  };
  w.onerror = (e) => { console.error(e.message); w.terminate(); detach(); };
  receive({ t: 'me', ...first });
  tell({ t: 'init', saved });
  return (m) => receive({ t: 'me', ...m });
}

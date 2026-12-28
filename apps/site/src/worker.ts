/// <reference lib="webworker" />
import { Commands } from '../../../packages/controller/commands.ts';
import { VirtualController } from '../../../packages/controller/controller.ts';
import { parseProgram, serializeProgram, validName, type ProgramFile } from '../../../packages/core/program.ts';
import { Host, type Args, type ProgramStore, type Screen } from '../../../packages/host/host.ts';
import { RClient } from '../../../packages/link/client.ts';
import { memory } from '../../../packages/link/memory.ts';
import { MAX_PROGRAM } from '../../web/src/files.ts';

// The virtual robot of one student. It runs in a worker, so that it goes on while the tab is in the background.
export type ToWorker = { t: 'init'; saved: Record<string, string> } | { t: 'stored'; id: number; error: string | null } | { t: 'call'; id: number; op: string; a: Args };
/** `text: null` deletes the saved version. */
export type FromWorker = { t: 'persist'; id: number; name: string; text: string | null } | { t: 'file'; name: string; text: string };

const files = import.meta.glob<string>('../../../programs/backup/*.prg', { query: '?raw', import: 'default', eager: true });
const originals = new Map(Object.entries(files).map(([p, text]) => [/(\w+)\.prg$/i.exec(p)![1]!.toUpperCase(), text]));
const tell = (m: object): void => self.postMessage(m);

/** Saves through the page, which has the connection to the database. */
const waiting = new Map<number, (error: string | null) => void>();
let next = 1;
const persist = (name: string, text: string | null): Promise<void> => new Promise((ok, fail) => {
  const id = next++;
  waiting.set(id, (e) => (e === null ? ok() : fail(new Error(e))));
  tell({ t: 'persist', id, name, text } satisfies FromWorker);
});

function start(saved: Record<string, string>): (m: { id: number; op: string; a: Args }) => void {
  const texts = new Map([...originals, ...Object.entries(saved)]);
  const text = (name: string): string => {
    if (!validName(name)) throw new Error('Program names have 1 to 12 letters, digits or _');
    const t = texts.get(name.toUpperCase());
    if (t === undefined) throw new Error(`${name} does not exist`);
    return t;
  };
  const pc: ProgramStore = {
    names: () => [...texts.keys()].sort(),
    has: (n) => { if (!validName(n)) throw new Error('Program names have 1 to 12 letters, digits or _'); return texts.has(n.toUpperCase()); },
    text, read: (n) => parseProgram(n, text(n)),
    store: async (f) => {
      const t = serializeProgram(f);
      if (!validName(f.name)) throw new Error('Program names have 1 to 12 letters, digits or _');
      if (t.length > MAX_PROGRAM) throw new Error('The program is too long to save');
      await persist(f.name, t);
      texts.set(f.name, t);
    },
    backup: () => null,
  };

  // The controller starts with the saved programs. Without a usable UBP it could not start, so then the original is used.
  const base = (): ProgramFile => parseProgram('UBP', originals.get('UBP')!), programs: ProgramFile[] = [];
  for (const n of pc.names()) try { programs.push(pc.read(n)); } catch { /* stays in the account, can be corrected there */ }
  const ubp = programs.findIndex((f) => f.name === 'UBP');
  if (ubp < 0) programs.push(base()); else if (programs[ubp]!.positions.find((p) => p.name === 'j_Home')?.value.t !== 'J') programs[ubp] = base();
  const vc = new VirtualController(programs, undefined, base()), commands = new Commands(vc);

  const host = new Host({
    vc, pc, known: [], stages: { A: false, B: false, C: false },
    virtual: { client: () => new RClient(memory(commands)), host: '', port: 0 },
    backup: () => '',
    openLog: () => {
      const lines: string[] = [], name = `robot-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.csv`;
      return { path: name, write: (l) => { lines.push(l); }, close: () => tell({ t: 'file', name, text: lines.join('') } satisfies FromWorker) };
    },
    extra: () => ({ address: { host: '', port: 0 }, stageLog: { A: null, B: null, C: null } }),
  });
  host.ops.restore = async (a) => {
    const n = String(a.name).toUpperCase(), t = originals.get(n);
    if (t === undefined) throw new Error(`${n} is your own program. It has no original.`);
    await persist(n, null);
    texts.set(n, t);
  };
  // The real robot cannot be reached from here, so there is nothing to unlock.
  const screen: Screen = { send: tell };
  host.start(); host.join(screen);
  void host.connectVirtual();
  return (m) => void host.handle(screen, m);
}

let handle: ReturnType<typeof start> | null = null;
self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if (m.t === 'init') { handle = start(m.saved); tell({ t: 'ready' }); }
  else if (m.t === 'stored') { waiting.get(m.id)?.(m.error); waiting.delete(m.id); }
  else handle?.(m);
};

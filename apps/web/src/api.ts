import type { Stages, Status, Target } from '../../../packages/link/link.ts';
import type { StationSnapshot } from '../../../packages/station/station.ts';

export interface AppState {
  target: Target | null; connected: boolean; connecting: boolean; message: string; info: Record<string, string>; address: { host: string; port: number }; virtualPort: number;
  stages: Stages; stageLog: Record<'A' | 'B' | 'C', { passed: boolean; date: string; note: string } | null>; speedCap: number; limits: { minZ: number }; watch: { name: string; cls: string }[]; simSpeed: number; logging: { path: string; rows: number } | null;
}
export type StationMsg = StationSnapshot & { joints: number[]; estop: boolean; key: 'AUTO' | 'MANUAL'; forced: [number, 0 | 1][] };
export interface Traffic { cmd: string; slot: number; reply: string; ms: number; time: number }
export interface Me { email: string; admin: boolean; expires: number }
interface Events { me: Me; state: AppState; status: Status; station: StationMsg; jog: { reason: string }; progress: { text: string; done: number; all: number }; traffic: Traffic; problem: { text: string }; online: boolean }

const listeners = new Map<string, Set<(v: never) => void>>();
export function on<K extends keyof Events>(k: K, fn: (v: Events[K]) => void): void { if (!listeners.has(k)) listeners.set(k, new Set()); listeners.get(k)!.add(fn as never); }
const emit = <K extends keyof Events>(k: K, v: Events[K]): void => listeners.get(k)?.forEach((f) => (f as (x: Events[K]) => void)(v));

/** Latest values, for screens that open later. */
export const now: { me: Me | null; state: AppState | null; status: Status | null; station: StationMsg | null; online: boolean } = { me: null, state: null, status: null, station: null, online: false };
export const isReal = (): boolean => now.state?.target === 'real';

let ws: WebSocket | null = null, next = 1, leaving = false;
const waiting = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>();

/** Asks the server who is signed in. 'unknown' when it does not answer. */
export const whoAmI = (): Promise<'in' | 'out' | 'unknown'> => fetch('/auth/me').then((r) => (r.ok ? 'in' : r.status === 401 ? 'out' : 'unknown'), () => 'unknown');
/** Connects again, for example after a new sign-in in another window. */
export const reconnect = (): void => ws?.close();
/** Connects again, or opens the sign-in page if the sign-in is no longer valid. */
async function retry(): Promise<void> {
  if ((await whoAmI()) !== 'out') { start(); return; }
  // Unsaved text can keep the person on this page, so ask only once.
  if (!leaving) { leaving = true; location.href = '/auth/'; }
  setTimeout(retry, 3000);
}
export function start(): void {
  ws = new WebSocket(`ws://${location.host}/ws`);
  ws.onopen = () => { leaving = false; now.online = true; emit('online', true); };
  ws.onclose = () => {
    now.online = false; now.status = null;
    for (const w of waiting.values()) w.fail(new Error('No connection to the simulator program'));
    waiting.clear();
    emit('online', false);
    setTimeout(retry, 1000);
  };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data as string);
    if (m.t === 'reply') { const w = waiting.get(m.id); waiting.delete(m.id); if (m.ok) w?.ok(m.r); else w?.fail(new Error(m.e)); return; }
    if (m.t === 'me') now.me = m; else if (m.t === 'state') { if (!m.connected) now.status = null; now.state = m; } else if (m.t === 'status') now.status = m; else if (m.t === 'station') now.station = m;
    emit(m.t, m);
  };
}
export function call<T = unknown>(op: string, a: object = {}): Promise<T> {
  return new Promise((ok, fail) => {
    if (ws?.readyState !== 1) { fail(new Error('No connection to the simulator program')); return; }
    const id = next++;
    waiting.set(id, { ok: ok as (v: unknown) => void, fail });
    ws.send(JSON.stringify({ id, op, a }));
  });
}

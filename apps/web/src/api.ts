import { SITE } from './place.ts';
import type { Stages, Status, Target } from '../../../packages/link/link.ts';
import type { StationSnapshot } from '../../../packages/station/station.ts';

export interface AppState {
  target: Target | null; connected: boolean; connecting: boolean; message: string; info: Record<string, string>; address: { host: string; port: number }; virtualPort: number;
  stages: Stages; stageLog: Record<'A' | 'B' | 'C', { passed: boolean; date: string; note: string } | null>; speedCap: number; limits: { minZ: number }; watch: { name: string; cls: string }[]; simSpeed: number; logging: { path: string; rows: number } | null;
  /** False when it is not certain which robot answers. */
  known?: boolean;
}
export type StationMsg = StationSnapshot & { joints: number[]; estop: boolean; key: 'AUTO' | 'MANUAL'; forced: [number, 0 | 1][] };
export interface Traffic { cmd: string; slot: number; reply: string; ms: number; time: number }
export interface Me { email: string; admin: boolean; /** May use the real robot. */ real: boolean; /** Not on the website, where a sign-in has no fixed end. */ expires?: number;
  // Only from the gateway: number of this window, whether it is open on the robot PC, address of the website, its clock.
  window?: number; station?: boolean; site?: string; standIn?: boolean; time?: number }
export interface LobbyRobot {
  id: number; name: string; colour: string; connected: boolean; message: string; known: boolean; servo: boolean; program: string | null; jogging: boolean; estop: boolean; alarm: string | null;
  operator: { id: number; email: string; until: number } | null; waiting: { id: number; email: string }[];
}
interface Events { me: Me; lobby: { robots: LobbyRobot[] }; turn: { robot: number; on: boolean; reason: string }; state: AppState; status: Status; station: StationMsg; jog: { reason: string }; progress: { text: string; done: number; all: number }; traffic: Traffic; problem: { text: string }; online: boolean }

const listeners = new Map<string, Set<(v: never) => void>>();
export function on<K extends keyof Events>(k: K, fn: (v: Events[K]) => void): void { if (!listeners.has(k)) listeners.set(k, new Set()); listeners.get(k)!.add(fn as never); }
const emit = <K extends keyof Events>(k: K, v: Events[K]): void => listeners.get(k)?.forEach((f) => (f as (x: Events[K]) => void)(v));

/** How far the gateway's clock is ahead of this PC's. */
let ahead = 0;
/** The robot of this window. It never changes, so that nothing can get mixed up. Null: all robots, or the website. */
export const ROBOT: number | null = SITE ? null : Number(new URLSearchParams(location.search).get('robot')) || null;
/** Latest values, for screens that open later. */
export const now: { me: Me | null; state: AppState | null; status: Status | null; station: StationMsg | null; online: boolean; lobby: { robots: LobbyRobot[] } | null; serverTime: () => number } = { me: null, state: null, status: null, station: null, online: false, lobby: null, serverTime: () => Date.now() + ahead };
export const isReal = (): boolean => now.state?.target === 'real' || (!SITE && ROBOT !== null);
export const robotName = (): string => now.lobby?.robots.find((r) => r.id === ROBOT)?.name ?? `Robot ${ROBOT ?? ''}`;
/** On the website everybody has their own robot. At the gateway one window operates a robot after the instructor unlocked it. */
export const mayOperate = (): boolean => SITE || now.lobby?.robots.find((r) => r.id === ROBOT)?.operator?.id === (now.me?.window ?? -1);

let post: ((m: object) => void) | null = null, next = 1;
const waiting = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>();

// --- Connection to whatever runs the simulator ---
export function attach(send: (m: object) => void): void { post = send; now.online = true; emit('online', true); }
export function detach(): void {
  post = null; now.online = false; now.status = null;
  for (const w of waiting.values()) w.fail(new Error('No connection to the simulator program'));
  waiting.clear();
  emit('online', false);
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function receive(m: any): void {
  if (m.t === 'reply') { const w = waiting.get(m.id); waiting.delete(m.id); if (m.ok) w?.ok(m.r); else w?.fail(new Error(m.e)); return; }
  if (m.t === 'ping') { post?.({ t: 'pong' }); return; } // tells the gateway that somebody is still here
  if (m.t === 'me') { now.me = m; ahead = m.time ? m.time - Date.now() : 0; } else if (m.t === 'lobby') now.lobby = m; else if (m.t === 'state') { if (!m.connected) now.status = null; now.state = m; } else if (m.t === 'status') now.status = m; else if (m.t === 'station') now.station = m;
  emit(m.t, m as never);
}

// --- WebSocket to the gateway ---
let ws: WebSocket | null = null, leaving = false;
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
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws${ROBOT ? `?robot=${ROBOT}` : ''}`);
  ws.onopen = () => { leaving = false; const s = ws!; attach((m) => s.send(JSON.stringify(m))); };
  ws.onclose = () => { detach(); setTimeout(retry, 1000); };
  ws.onmessage = (e) => receive(JSON.parse(e.data as string));
}
export function call<T = unknown>(op: string, a: object = {}): Promise<T> {
  return new Promise((ok, fail) => {
    if (!post) { fail(new Error('No connection to the simulator program')); return; }
    const id = next++;
    waiting.set(id, { ok: ok as (v: unknown) => void, fail });
    post({ id, op, a, ...(ROBOT ? { robot: ROBOT } : {}) });
  });
}

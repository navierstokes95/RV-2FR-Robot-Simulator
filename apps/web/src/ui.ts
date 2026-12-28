import { ROBOT, call, isReal, mayOperate, on, robotName } from './api.ts';
import { SITE } from './place.ts';

type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;
/** Creates an element. `on...` props are listeners, other props are attributes. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props | null = null, ...kids: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener); else if (k === 'value') (e as HTMLInputElement).value = String(v); else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}
/** Sets text only when it changed. */
export const put = (e: Element, t: string): void => { if (e.textContent !== t) e.textContent = t; };
export const flag = (e: Element, cls: string, v: boolean): void => { e.classList.toggle(cls, v); };

const toasts = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
export function toast(text: string, kind: 'info' | 'error' = 'info'): void {
  if (!toasts.isConnected) document.body.append(toasts);
  if ([...toasts.children].some((t) => t.textContent === text)) return;
  const t = h('div', { class: `toast ${kind}` }, text);
  toasts.append(t);
  setTimeout(() => t.remove(), kind === 'error' ? 7000 : 3500);
}
export const problem = (e: unknown): void => toast((e as Error).message, 'error');

export function ask(title: string, text: string | Node, yes: string, danger = false): Promise<boolean> {
  return new Promise((done) => {
    const no = h('button', { type: 'submit', value: 'no', autofocus: true, formNoValidate: true }, 'Cancel');
    const d = h('dialog', { onclose: () => { done(d.returnValue === 'yes'); d.remove(); } },
      h('form', { method: 'dialog' }, h('h2', null, title), typeof text === 'string' ? h('p', null, text) : text, h('div', { class: 'row end' }, no, h('button', { type: 'submit', value: 'yes', class: danger ? 'danger' : 'primary' }, yes))));
    document.body.append(d);
    d.showModal();
  });
}
/** Sends a request that needs a confirmation on the real robot. */
export async function act(op: string, a: object = {}, confirmText?: string): Promise<boolean> {
  try {
    if (confirmText && isReal()) {
      if (!(await ask(ROBOT ? robotName() : 'Real robot', confirmText, 'Yes, do it', true))) return false;
      a = { ...a, confirm: true };
    }
    await call(op, a);
    return true;
  } catch (e) { problem(e); return false; }
}
/** Switches off the controls in `el` while this window does not operate the robot. The gateway checks it again. */
export function needsTurn<T extends HTMLElement>(el: T): T {
  if (SITE) return el;
  const f = (): void => { const no = !mayOperate(); if (el.inert !== no) el.inert = no; flag(el, 'locked', no); };
  on('lobby', f); on('me', f); f();
  return el;
}
export const button = (text: string, fn: () => unknown, cls = ''): HTMLButtonElement => h('button', { type: 'button', class: cls, onclick: fn }, text);
/** Buttons of which one is chosen. */
export function choice<T extends string>(label: string, items: [T, string][], pick: (v: T) => void): { el: HTMLElement; set: (v: T) => void } {
  const bs = items.map(([v, t]) => h('button', { type: 'button', 'aria-pressed': 'false', 'data-v': v, onclick: () => pick(v) }, t));
  return { el: h('div', { class: 'choice', role: 'group', 'aria-label': label }, bs), set: (v) => bs.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === v))) };
}
export const card = (title: string, ...kids: (Child | Child[])[]): HTMLElement => h('section', { class: 'card' }, h('h2', null, title), ...kids);

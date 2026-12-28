import { SITE } from './place.ts';
import type { ScreenEl } from './shell.ts';
import { ask, button, h, problem, put, toast } from './ui.ts';

export interface UserList { admin: string; users: { email: string; added: string; real?: boolean }[] }
export interface UserSource {
  list: () => Promise<UserList>;
  add: (email: string) => Promise<unknown>; remove: (email: string) => Promise<unknown>; setReal: (email: string, on: boolean) => Promise<unknown>;
  adminNote: string;
}

/** The administrator's list of approved emails. The server or the database checks every change again. */
export function usersScreen(src: UserSource): ScreenEl {
  const emails = h('textarea', { rows: 3, autocomplete: 'off', spellcheck: 'false', placeholder: 'name@gmail.com', 'aria-label': 'Email addresses to approve' });
  const rows = h('tbody'), none = h('p', { class: 'hint', hidden: true }, 'No other emails are approved yet. Only the administrator can get in.'), adminText = h('p', { class: 'small' }), count = h('h2', null, 'Approved emails');
  const addBtn = h('button', { type: 'submit', class: 'primary' }, 'Approve');

  const load = async (): Promise<void> => {
    try {
      const l = await src.list();
      put(adminText, `Administrator: ${l.admin}. ${src.adminNote}`);
      put(count, l.users.length ? `Approved emails (${l.users.length})` : 'Approved emails');
      none.hidden = l.users.length > 0;
      rows.replaceChildren(...l.users.map((u) => {
        const real = h('input', { type: 'checkbox', checked: !!u.real, 'aria-label': `Real robot: ${u.email}`, onchange: async () => {
          const v = real.checked;
          try {
            if (v && !(await (SITE ? ask('Show the Real robot button?', `${u.email} then sees the Real robot button here. To allow the real robot itself, also set the tick in the local app on the robot PC.`, 'Show') : ask('Allow the real robot?', `${u.email} can then connect to the real robot and move the arm.`, 'Allow', true)))) { real.checked = false; return; }
            await src.setReal(u.email, v); toast(SITE ? `${u.email} ${v ? 'now sees' : 'no longer sees'} the Real robot button.` : `${u.email} ${v ? 'can now' : 'can no longer'} use the real robot.`);
          } catch (e) { real.checked = !v; problem(e); }
        } });
        return h('tr', null, h('td', { class: 'address' }, u.email), h('td', null, new Date(u.added).toLocaleDateString()), h('td', null, h('label', { class: 'check' }, real, 'Real robot')), h('td', { class: 'acts' }, button('Remove', async () => {
          if (!(await ask(`Remove ${u.email}?`, SITE ? 'Open windows of this person are signed out. Their saved programs are kept.' : 'Open windows of this person are signed out. A running program continues.', 'Remove', true))) return;
          try { await src.remove(u.email); toast(`${u.email} is removed.`); } catch (e) { problem(e); }
          await load();
        })));
      }));
    } catch (e) { problem(e); }
  };
  const add = async (e: Event): Promise<void> => {
    e.preventDefault();
    const all = [...new Set(emails.value.toLowerCase().split(/[\s,;]+/).filter(Boolean))], failed: string[] = [];
    if (!all.length) { toast('Enter an email address.', 'error'); return; }
    let done = 0, why = '';
    addBtn.disabled = true;
    for (const x of all) try { await src.add(x); done++; } catch (err) { failed.push(x); why = (err as Error).message; }
    addBtn.disabled = false;
    emails.value = failed.join('\n'); // what is left to correct
    if (done) toast(`${done} approved.`);
    if (failed.length) toast(failed.length === 1 ? `${failed[0]}: ${why}` : `${failed.length} were not added. Last reason: ${why}`, 'error');
    await load();
    emails.focus();
  };
  const el = h('div', { class: 'screen grid' }, h('section', { class: 'card' }, count,
    h('p', null, SITE ? 'These people can sign in to this website. The Real robot tick only shows them the button. The local app on the robot PC has its own list and decides who can use the robot.' : 'These people can sign in with Google. Only people with the Real robot tick can connect to the real robot.'),
    h('form', { onsubmit: add }, h('label', { class: 'field' }, 'Emails, one per line or separated by commas', emails), h('div', { class: 'row' }, addBtn)),
    none, h('table', { class: 'users' }, h('thead', null, h('tr', null, h('th', null, 'Email'), h('th', null, 'Approved on'), h('th'), h('th'))), rows), adminText));
  return { el, show: () => void load() };
}

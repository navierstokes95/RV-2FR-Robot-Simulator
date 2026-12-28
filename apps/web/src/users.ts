import { call } from './api.ts';
import { act, ask, button, card, h, problem, put, toast } from './ui.ts';

/** The administrator's list of approved emails. The server checks every request again. */
export function usersScreen(): { el: HTMLElement; show: () => void } {
  const email = h('input', { type: 'text', inputmode: 'email', autocomplete: 'off', spellcheck: 'false', placeholder: 'name@gmail.com', 'aria-label': 'Email address to approve' });
  const rows = h('tbody'), none = h('p', { class: 'hint', hidden: true }, 'No other emails are approved yet. Only the administrator can get in.'), adminText = h('p', { class: 'small' });

  const load = async (): Promise<void> => {
    try {
      const l = await call<{ admin: string; users: { email: string; added: string }[] }>('users');
      put(adminText, `Administrator: ${l.admin}. Always approved. To change it, edit data/auth.json and restart the app.`);
      none.hidden = l.users.length > 0;
      rows.replaceChildren(...l.users.map((u) => h('tr', null, h('td', { class: 'address' }, u.email), h('td', null, new Date(u.added).toLocaleDateString()), h('td', { class: 'acts' }, button('Remove', async () => {
        if (!(await ask(`Remove ${u.email}?`, 'Open windows of this person are signed out at once. A running program continues.', 'Remove', true))) return;
        if (await act('userRemove', { email: u.email })) toast(`${u.email} is removed.`);
        await load();
      })))));
    } catch (e) { problem(e); }
  };
  const add = async (e: Event): Promise<void> => {
    e.preventDefault();
    const v = email.value.trim();
    if (await act('userAdd', { email: v })) { email.value = ''; toast(`${v} is approved.`); await load(); }
    email.focus();
  };
  const el = h('div', { class: 'screen grid' }, card('Approved emails',
    h('p', null, 'These people can sign in with Google. They can use everything in the app except this screen.'),
    h('form', { class: 'row', onsubmit: add }, email, h('button', { type: 'submit', class: 'primary' }, 'Approve')),
    none, h('table', { class: 'users' }, h('thead', null, h('tr', null, h('th', null, 'Email'), h('th', null, 'Approved on'), h('th'))), rows), adminText));
  return { el, show: () => void load() };
}

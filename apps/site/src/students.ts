import { download, toBytes } from '../../web/src/files.ts';
import type { ScreenEl } from '../../web/src/shell.ts';
import { button, card, h, problem, put } from '../../web/src/ui.ts';
import { listPrograms, listUsers } from './cloud.ts';

/** Lets the administrator read what students saved. Nothing can be changed here. */
export function studentsScreen(admin: string): ScreenEl {
  const who = h('select', { 'aria-label': 'Student', onchange: () => void open() }), rows = h('tbody'), note = h('p', { class: 'hint' });
  const title = h('h2', null, 'No program open'), source = h('pre', { class: 'source mono', hidden: true });

  const open = async (): Promise<void> => {
    const email = who.value;
    rows.replaceChildren(); source.hidden = true; put(title, 'No program open');
    if (!email) { put(note, 'No students are approved yet.'); return; }
    put(note, 'Loading…');
    try {
      const l = await listPrograms(email);
      if (who.value !== email) return; // another student was chosen meanwhile
      put(note, l.length ? 'Only new and changed programs are listed.' : 'This student has not saved any changes yet.');
      rows.replaceChildren(...l.map((p) => h('tr', null, h('td', null, h('button', { type: 'button', class: 'link', onclick: () => { put(title, `${p.name} of ${email}`); put(source, p.text); source.hidden = false; } }, p.name)), h('td', null, p.saved?.toLocaleString() ?? ''),
        h('td', { class: 'acts' }, button('Download .prg', () => download(`${p.name}.prg`, toBytes(p.text)))))));
    } catch (e) { put(note, 'The programs could not be loaded.'); problem(e); }
  };
  const load = async (): Promise<void> => {
    try {
      const v = who.value, l = (await listUsers(admin)).users;
      who.replaceChildren(...l.map((u) => h('option', null, u.email)));
      if (l.some((u) => u.email === v)) who.value = v;
      await open();
    } catch (e) { problem(e); }
  };
  const el = h('div', { class: 'screen grid' },
    card('Student programs', h('div', { class: 'row' }, who, button('Refresh', load)), note, h('table', { class: 'users' }, h('thead', null, h('tr', null, h('th', null, 'Program'), h('th', null, 'Saved'), h('th'))), rows)),
    h('section', { class: 'card' }, title, source));
  return { el, show: () => void load() };
}

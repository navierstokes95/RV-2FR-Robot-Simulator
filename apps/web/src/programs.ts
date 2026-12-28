import * as monaco from 'monaco-editor/editor/editor.api.js';
import 'monaco-editor/editor/contrib/find/browser/findController.js';
import 'monaco-editor/editor/contrib/comment/browser/comment.js';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import { numberLines } from '../../../packages/core/program.ts';
import { call, isReal, now, on } from './api.ts';
import { MAX_PROGRAM, download, fromBytes, nameOf, toBytes } from './files.ts';
import { SITE, WORDS } from './place.ts';
import { ask, button, choice, flag, h, problem, put, toast } from './ui.ts';

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
const KEYWORDS = 'Def Const Inte Long Float Double Pos Jnt Char Act Plt Io Bit Byte Word If Then Else ElseIf EndIf While WEnd For To Step Next GoTo GoSub Return CallP FPrm XRun XStp XRst Wait Dly Cnt Spd Ovrd JOvrd Servo On Off Mov Mvs HOpen HClose Hlt End And Or Not Xor Mod'.split(' ');
monaco.languages.register({ id: 'melfa' });
monaco.languages.setLanguageConfiguration('melfa', { comments: { lineComment: "'" }, brackets: [['(', ')']] });
monaco.languages.setMonarchTokensProvider('melfa', {
  ignoreCase: true, keywords: KEYWORDS.map((k) => k.toLowerCase()),
  tokenizer: { root: [[/^\s*\d+/, 'number.line'], [/'.*$/, 'comment'], [/"[^"]*"/, 'string'], [/\*[a-z_]\w*/, 'type'], [/[mpjc]_\w+[%!#$]?/, 'variable.predefined'], [/[a-z_]\w*[%!#$]?/, { cases: { '@keywords': 'keyword', '@default': 'identifier' } }], [/\d+(\.\d+)?/, 'number']] },
});

export function programsScreen(): { el: HTMLElement; show: () => void } {
  let open: string | null = null, saved = '', ctl: string[] | null = null, pcNames: { name: string; lines: number }[] = [], busy = false;
  const marks = new Map<string, string>();
  const rows = h('tbody'), note = h('p', { class: 'small' }), bar = h('progress', { max: 100, hidden: true });
  const title = h('h2', null, 'No program open'), box = h('div', { class: 'editor' }), diffBox = h('div', { class: 'editor', hidden: true }), posBox = h('div', { class: 'positions', hidden: true });
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  const opts = { theme: dark ? 'vs-dark' : 'vs', automaticLayout: true, minimap: { enabled: false }, fontSize: 13, scrollBeyondLastLine: false, lineNumbers: 'off' as const, folding: false, glyphMargin: false };
  const ed = monaco.editor.create(box, { ...opts, language: 'melfa', value: '', readOnly: true });
  let diff: monaco.editor.IStandaloneDiffEditor | null = null;
  const dirty = (): boolean => open !== null && ed.getValue() !== saved;

  const work = async (fn: () => Promise<void>): Promise<void> => {
    if (busy) return;
    busy = true; draw();
    try { await fn(); } catch (e) { problem(e); } finally { busy = false; bar.hidden = true; put(note, ''); draw(); }
  };
  const loseChanges = async (): Promise<boolean> => !dirty() || ask('Unsaved changes', `${open} has changes that are not saved.`, 'Discard changes', true);
  const load = async (name: string): Promise<void> => { saved = (await call<string>('pcRead', { name })).replace(/\r\n/g, '\n'); open = name; ed.setValue(saved); ed.updateOptions({ readOnly: false }); show('code'); marker(null); draw(); };
  const openPc = async (name: string): Promise<void> => { try { if (await loseChanges()) await load(name); } catch (e) { problem(e); } };
  const marker = (m: { line: number; text: string } | null): void => {
    const model = ed.getModel()!;
    let at = 1;
    if (m) for (let i = 1; i <= model.getLineCount(); i++) if (Number.parseInt(model.getLineContent(i)) === m.line) at = i;
    monaco.editor.setModelMarkers(model, 'basic', m ? [{ severity: monaco.MarkerSeverity.Error, message: m.text, startLineNumber: at, endLineNumber: at, startColumn: 1, endColumn: 200 }] : []);
    if (m) ed.revealLineInCenter(at);
  };
  /** Adds missing line numbers in the editor. Ctrl+Z takes them out again. */
  const number = (): void => {
    const t = ed.getValue(), n = numberLines(t);
    if (n === t) return;
    ed.pushUndoStop(); ed.executeEdits('number', [{ range: ed.getModel()!.getFullModelRange(), text: n }]); ed.pushUndoStop();
  };
  const check = async (quiet = false): Promise<void> => {
    if (!open) return;
    number();
    const m = await call<{ line: number; text: string } | null>('check', { name: open, text: ed.getValue() });
    marker(m);
    if (m) toast(`${m.line ? `Line ${m.line}: ` : ''}${m.text}`, 'error'); else if (!quiet) toast('No errors found by the simulator.');
  };
  const save = async (): Promise<void> => {
    if (!open) return;
    try { number(); const t = ed.getValue(); await call('pcSave', { name: open, text: t.replace(/\r?\n/g, '\r\n') }); saved = t; marks.delete(open); toast(`${open} ${WORDS.saved}.`); await check(true); await listPc(); } catch (e) { problem(e); }
  };
  ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void save());
  ed.onDidChangeModelContent(() => draw());

  const listPc = async (): Promise<void> => { pcNames = await call('pcList'); draw(); };
  const listCtl = (): Promise<void> => work(async () => { ctl = await call<string[]>('ctlList', { extra: extra.value.split(/[\s,]+/).filter(Boolean) }); });
  const compareOne = async (n: string): Promise<{ line: string; controller: string }[]> => { const d = await call<{ line: string; controller: string }[]>('compare', { name: n }); marks.set(n, d.length ? `${d.length} different` : 'Same'); return d; };
  const compareAll = (): Promise<void> => work(async () => { for (const p of pcNames) if (ctl?.includes(p.name)) { put(note, `Comparing ${p.name}`); await compareOne(p.name); draw(); } });
  const compareOpen = (n: string): Promise<void> => work(async () => {
    const d = await compareOne(n), a = await call<string>('ctlRead', { name: n }), b = await call<string>('pcRead', { name: n });
    if (!d.length) { toast(`${n} is the same in ${WORDS.where} and the controller.`); return; }
    put(title, `${n}: controller (left) and ${WORDS.copy} (right)`);
    diffBox.hidden = false; box.hidden = posBox.hidden = true; tabs.set('' as 'code');
    diff ??= monaco.editor.createDiffEditor(diffBox, { ...opts, readOnly: true, originalEditable: false, useInlineViewWhenSpaceIsLimited: false });
    const once = diff.onDidUpdateDiff(() => { once.dispose(); diff!.revealFirstDiff(); });
    const old = diff.getModel();
    diff.setModel({ original: monaco.editor.createModel(a, 'melfa'), modified: monaco.editor.createModel(b, 'melfa') });
    old?.original.dispose(); old?.modified.dispose();
  });
  const toPc = async (n: string): Promise<void> => {
    if (pcNames.some((p) => p.name === n) && !(await ask(`Copy to ${WORDS.where}`, `Replace the ${WORDS.copy} of ${n} with the controller's version?${SITE ? '' : ' The PC copy is saved in data/backups first.'}`, 'Replace'))) return;
    await work(async () => { const r = await call<{ lines: number; positions: number }>('upload', { name: n }); marks.set(n, 'Same'); toast(`${n} copied to the PC: ${r.lines} lines, ${r.positions} positions.`); await listPc(); if (open === n) await load(n); });
  };
  const toCtl = async (n: string): Promise<void> => {
    if (open === n && dirty()) { toast(`Save ${n} first.`, 'error'); return; }
    if (!(await ask(isReal() ? 'Send to the real robot' : 'Send to controller', `Replace ${n} in the controller with the ${WORDS.copy}?${SITE ? '' : " The controller's version is saved in data/backups first."}`, 'Send', isReal()))) return;
    await work(async () => {
      const r = await call<{ ok: boolean; backup: string | null; differences: unknown[] }>('download', { name: n });
      marks.set(n, r.ok ? 'Same' : `${r.differences.length} different`);
      if (ctl && !ctl.includes(n)) ctl = [...ctl, n];
      if (r.ok) toast(`${n} sent and checked.${r.backup ? ` Old version: ${r.backup}` : ''}`); else toast(`${n} was sent, but ${r.differences.length} lines differ from the ${WORDS.copy}. Do not run it.${r.backup ? ` Old version: ${r.backup}` : ''}`, 'error');
    });
  };
  const draw = (): void => {
    const names = [...new Set([...pcNames.map((p) => p.name), ...(ctl ?? [])])].sort(), no = busy || !now.status, locked = isReal() && !now.state?.stages.A;
    rows.replaceChildren(...names.map((n) => {
      const pc = pcNames.find((p) => p.name === n), c = ctl?.includes(n);
      const b = (t: string, l: string, fn: () => unknown, off: boolean): HTMLButtonElement => { const x = button(t, fn); x.disabled = off; x.title = l; x.setAttribute('aria-label', `${l}: ${n}`); return x; };
      return h('tr', { class: n === open ? 'current' : '' }, h('td', null, pc ? h('button', { type: 'button', class: 'link', onclick: () => void openPc(n) }, n) : n), h('td', null, pc ? String(pc.lines) : '–'), h('td', null, ctl ? (c ? 'Yes' : 'No') : '?'), h('td', { class: marks.get(n)?.includes('different') ? 'warntext' : '' }, marks.get(n) ?? ''),
        h('td', { class: 'acts' }, b(WORDS.toCopy, `Copy from controller to ${WORDS.where}`, () => toPc(n), no || !c), b('To controller', `Send from ${WORDS.where} to controller`, () => toCtl(n), no || !pc || locked), b('Compare', `Compare ${WORDS.where} and controller`, () => compareOpen(n), no || !c || !pc)));
    }));
    if (open && diffBox.hidden) put(title, dirty() ? `${open} (not saved)` : open);
    flag(el, 'busy', busy);
    for (const x of [saveBtn, checkBtn, fileBtn, originalBtn]) x.disabled = !open;
    readBtn.disabled = allBtn.disabled = no; if (!ctl) allBtn.disabled = true;
  };

  const show = (v: 'code' | 'pos'): void => { tabs.set(v); box.hidden = v !== 'code'; posBox.hidden = v !== 'pos'; diffBox.hidden = true; if (v === 'pos') positions(); draw(); };
  const tabs = choice<'code' | 'pos'>('View', [['code', 'Program text'], ['pos', 'Positions']], (v) => { if (open) show(v); });
  const positions = (): void => {
    const lines = ed.getValue().split('\n');
    const body = lines.flatMap((l, k) => {
      const m = /^([A-Za-z]\w*)=\(([^)]*)\)(\(([^)]*)\))?\s*$/.exec(l);
      if (!m) return [];
      const v = m[2]!.split(',');
      return [h('tr', null, h('th', { scope: 'row', class: 'mono' }, m[1]!), h('td', null, m[3] ? 'XYZ' : 'Joint'), ...v.slice(0, 6).map((x, i) => {
        const f = h('input', { type: 'text', inputmode: 'decimal', value: Number(x).toFixed(2), 'aria-label': `${m[1]} ${m[3] ? 'XYZABC'[i] : `J${i + 1}`}`, onchange: () => {
          const n = Number(f.value);
          if (!f.value.trim() || !Number.isFinite(n)) { toast('Enter a number.', 'error'); f.value = Number(v[i]).toFixed(2); return; }
          v[i] = (n < 0 ? '' : '+') + n.toFixed(2);
          const all = ed.getValue().split('\n'); all[k] = `${m[1]}=(${v.join(',')})${m[3] ?? ''}`; ed.setValue(all.join('\n'));
        } });
        return h('td', null, f);
      }), h('td', { class: 'mono' }, m[4] ?? ''))];
    });
    posBox.replaceChildren(body.length ? h('table', null, h('thead', null, h('tr', null, ...['Name', 'Type', 'X / J1', 'Y / J2', 'Z / J3', 'A / J4', 'B / J5', 'C / J6', 'Flags'].map((t) => h('th', null, t)))), h('tbody', null, body)) : h('p', null, 'This program has no positions.'));
  };
  const newName = h('input', { type: 'text', placeholder: 'Name', 'aria-label': 'Name of the new program', maxlength: 12, size: 10 });
  const create = async (e: Event): Promise<void> => {
    e.preventDefault();
    const n = newName.value.trim().toUpperCase();
    try { if (pcNames.some((p) => p.name === n)) throw new Error(`${n} already exists`); if (!(await loseChanges())) return; await call('pcSave', { name: n, text: "1 'New program\r\n2 End\r\n" }); newName.value = ''; await listPc(); await load(n); } catch (x) { problem(x); }
  };
  const extra = h('input', { type: 'text', placeholder: 'Other names', 'aria-label': 'Other program names to look for in the controller', size: 12 });
  const readBtn = button('Read controller', () => listCtl()), allBtn = button('Compare all', () => compareAll()), saveBtn = button(WORDS.save, () => save(), 'primary'), checkBtn = button('Check', () => check().catch(problem));
  const fileBtn = button('Download .prg', async () => {
    if (!open) return;
    if (dirty()) { toast(`Save ${open} first.`, 'error'); return; }
    try { download(`${open}.prg`, toBytes(await call<string>('pcRead', { name: open }))); } catch (e) { problem(e); }
  });
  const take = async (f: File): Promise<void> => {
    try {
      const n = nameOf(f.name);
      if (f.size > MAX_PROGRAM) throw new Error('This file is too large for a program');
      const text = fromBytes(new Uint8Array(await f.arrayBuffer())), old = pcNames.some((p) => p.name === n);
      if (old && !(await ask(`Replace ${n}?`, `${n} is already in ${WORDS.where}. Replace it with the file?${SITE ? '' : ' The old version is saved in data/backups first.'}`, 'Replace'))) return;
      if (open !== n && !(await loseChanges())) return;
      await call('pcSave', { name: n, text });
      marks.delete(n); toast(`${n} ${WORDS.saved}.`); await listPc(); await load(n); await check(true);
    } catch (e) { problem(e); }
  };
  const picker = h('input', { type: 'file', accept: '.prg', hidden: true, onchange: () => { const f = picker.files?.[0]; picker.value = ''; if (f) void take(f); } });
  const originalBtn = button('Restore original', async () => {
    const n = open;
    if (!n || !(await ask(`Restore ${n}?`, `Your version of ${n} is deleted and the original program comes back.`, 'Restore', true))) return;
    try { await call('restore', { name: n }); marks.delete(n); toast(`The original ${n} is back.`); await listPc(); await load(n); } catch (e) { problem(e); }
  });
  originalBtn.hidden = !SITE;
  on('progress', (p) => { put(note, p.text); bar.hidden = false; bar.value = p.all ? (100 * p.done) / p.all : 0; });
  let was = '', tried = false;
  on('state', (s) => { const k = `${s.target}${s.connected}`; if (k !== was) { was = k; ctl = null; tried = false; marks.clear(); draw(); } });
  on('status', () => { if (busy || !el.isConnected) return; if (!ctl && !tried) { tried = true; void listCtl(); } else if (readBtn.disabled) draw(); });
  addEventListener('beforeunload', (e) => { if (dirty()) e.preventDefault(); });
  const el = h('div', { class: 'screen programs' },
    h('section', { class: 'card' }, h('div', { class: 'head' }, h('h2', null, 'Programs'), h('span', { class: 'grow' }), extra, readBtn, allBtn), h('div', { class: 'row' }, bar, note),
      h('table', { class: 'proglist' }, h('thead', null, h('tr', null, ...['Program', WORDS.lines, 'In controller', 'Compared', ''].map((t) => h('th', null, t)))), rows), h('form', { class: 'row', onsubmit: create }, newName, h('button', { type: 'submit' }, 'New program'), h('span', { class: 'grow' }), picker, button('Upload .prg', () => picker.click())),
      SITE && h('p', { class: 'small' }, 'Programs are saved to your account. The administrator can read them but not change them.')),
    h('section', { class: 'card edit' }, h('div', { class: 'head' }, title, h('span', { class: 'grow' }), tabs.el, originalBtn, fileBtn, checkBtn, saveBtn), box, diffBox, posBox));
  tabs.set('code');
  return { el, show: () => { listPc().catch(problem); if (!open) void openPc('MAIN'); draw(); } };
}

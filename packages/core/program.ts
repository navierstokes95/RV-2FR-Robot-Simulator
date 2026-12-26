import { D2R, R2D } from './kinematics.ts';

/** MELFA-BASIC position value. Angles in rad. */
export interface PosValue { t: 'P'; v: number[]; fl1: number; fl2: number }
/** MELFA-BASIC joint value in rad. */
export interface JntValue { t: 'J'; v: number[] }

export interface ProgramFile {
  name: string;
  /** Numbered program lines, without line ends. */
  lines: string[];
  /** Position data stored after the program lines. */
  positions: { name: string; raw: string; value: PosValue | JntValue }[];
}

const POSITION = /^\s*([A-Za-z]\w*)\s*=\s*(\(.*)$/;

export function parseValue(text: string): PosValue | JntValue | null {
  const m = /^\s*\(([^()]*)\)\s*(?:\(([^()]*)\))?\s*$/.exec(text);
  if (!m) return null;
  const n = m[1]!.split(',').map((s) => Number(s.trim()));
  if (n.length < 6 || n.some((x) => !Number.isFinite(x))) return null;
  if (m[2] === undefined) return { t: 'J', v: n.slice(0, 6).map((x) => x * D2R) };
  const f = m[2].split(',').map((s) => Number(s.trim() || 0));
  return { t: 'P', v: n.slice(0, 6).map((x, i) => (i > 2 ? x * D2R : x)), fl1: f[0] || 0, fl2: f[1] || 0 };
}

const num = (x: number): string => {
  const s = Math.abs(x).toFixed(2);
  return (x < 0 && Number(s) !== 0 ? '-' : '+') + s;
};
export function formatValue(p: PosValue | JntValue): string {
  if (p.t === 'J') return `(${p.v.map((x) => num(x * R2D)).join(',')})`;
  return `(${p.v.map((x, i) => num(i > 2 ? x * R2D : x)).join(',')})(${p.fl1},${p.fl2})`;
}

export function parseProgram(name: string, text: string): ProgramFile {
  const f: ProgramFile = { name: name.toUpperCase(), lines: [], positions: [] };
  for (const line of text.split(/\r\n|\n|\r/)) {
    if (!line.trim()) continue;
    if (/^\s*\d+(\s|$)/.test(line)) { f.lines.push(line); continue; }
    const m = POSITION.exec(line), value = m && parseValue(m[2]!);
    if (!value) throw new Error(`${name}: the line "${line.trim().slice(0, 60)}" has no line number. Program lines start with a number, for example: 2 ${line.trim().slice(0, 40)}`);
    f.positions.push({ name: m![1]!, raw: m![2]!.trim(), value });
  }
  return f;
}
/**
 * Numbers the program lines 1, 2, 3 ... in the order shown, when a number is missing, repeated or out of order.
 * Safe because MELFA-BASIC jumps go to labels, not to line numbers. Position data stays as it is.
 */
export function numberLines(text: string): string {
  const all = text.split(/\r\n|\n|\r/), NUM = /^\s*(\d+)(?:\s|$)/;
  const isCode = (l: string): boolean => { const m = POSITION.exec(l); return !!l.trim() && !(m && parseValue(m[2]!)); };
  let last = 0;
  if (all.filter(isCode).every((l) => { const n = Number(NUM.exec(l)?.[1] ?? 0), ok = n > last; last = n; return ok; })) return text;
  let n = 0;
  return all.map((l) => (isCode(l) ? `${++n} ${l.replace(/^\s*\d+(?:\s|$)/, '')}`.trimEnd() : l)).join('\n');
}
export const serializeProgram = (f: ProgramFile, eol = '\r\n'): string =>
  [...f.lines, ...f.positions.map((p) => `${p.name}=${p.raw}`)].map((l) => l + eol).join('');

/** Text used to compare a PC program with the controller's copy: ignores line ends and trailing spaces. */
export function canonical(f: ProgramFile): string {
  return [
    ...f.lines.map((l) => { const m = /^\s*(\d+)\s?(.*?)\s*$/.exec(l)!; return `${m[1]} ${m[2]}`.trimEnd(); }),
    ...f.positions.map((p) => `${p.name.toUpperCase()}=${formatValue(p.value)}`).sort(),
  ].join('\n');
}
const NOT_NAMES = new Set(['POS', 'PLT', 'PRIORITY', 'PREC', 'JNT', 'JOVRD']);
/**
 * Position variables (P... and J...) that the program uses but has no saved value for.
 * Shared names such as p_Belt are left out, except in UBP, where they live. So are arrays.
 */
export function untaught(f: ProgramFile): string[] {
  const have = new Set(f.positions.map((p) => p.name.toUpperCase())), found = new Map<string, string>();
  for (const l of f.lines) {
    const code = l.replace(/"[^"]*"/g, ' ').replace(/'.*$/, '');
    for (const m of code.matchAll(/(?<![\w.*])([pj]\w*)(?![\w%!#$])(?!\s*\()/gi)) {
      const n = m[1]!, k = n.toUpperCase();
      if (NOT_NAMES.has(k) || have.has(k) || /^P_(CURR|FBC|ZERO|TOOL|BASE|NTOOL|NBASE|SAFE)$|^J_(CURR|FBC|ZERO|ECURR|SAFE)$/.test(k)) continue;
      if (k[1] === '_' && f.name !== 'UBP') continue;
      if (!found.has(k)) found.set(k, n);
    }
  }
  return [...found.values()];
}
/** Program names the controller and this app accept. */
export const validName = (n: string): boolean => /^[A-Za-z0-9_]{1,12}$/.test(n);

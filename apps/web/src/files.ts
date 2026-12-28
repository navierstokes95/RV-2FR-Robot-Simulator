import { validName } from '../../../packages/core/program.ts';

export const MAX_PROGRAM = 200_000;
/** Program files hold one byte per character (latin1), as RT ToolBox writes them. */
export const toBytes = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(text, (c) => (c.charCodeAt(0) > 255 ? 63 : c.charCodeAt(0)));
export function fromBytes(b: Uint8Array): string { let s = ''; for (const x of b) s += String.fromCharCode(x); return s; }

/** Program name for a file. Browsers add " (1)" when a file is downloaded twice. */
export function nameOf(file: string): string {
  const n = file.replace(/\.prg$/i, '').replace(/\s*\(\d+\)$/, '').toUpperCase();
  if (!/\.prg$/i.test(file)) throw new Error('Choose a .prg file');
  if (!validName(n)) throw new Error(`"${n}" is not a program name. Names have 1 to 12 letters, digits or _. Rename the file first.`);
  return n;
}
export function download(name: string, data: Uint8Array<ArrayBuffer> | string, type = 'application/octet-stream'): void {
  const url = URL.createObjectURL(new Blob([data], { type })), a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

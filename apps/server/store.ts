import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseProgram, serializeProgram, validName, type ProgramFile } from '../../packages/core/program.ts';

const stamp = (): string => { const d = new Date(), p = (n: number, w = 2): string => String(n).padStart(w, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`; };
/** Writes to a new file first, so a crash cannot leave half a file. */
export function writeSafe(path: string, text: string, encoding: 'latin1' | 'utf8' = 'latin1'): void { writeFileSync(path + '.tmp', text, encoding); renameSync(path + '.tmp', path); }

/** A folder of .prg files. */
export class Folder {
  readonly dir: string;
  constructor(dir: string, seed?: string) {
    this.dir = dir;
    if (existsSync(dir)) return;
    mkdirSync(dir, { recursive: true });
    if (seed) for (const f of readdirSync(seed)) if (/\.prg$/i.test(f)) copyFileSync(join(seed, f), join(dir, f.toUpperCase().replace(/\.PRG$/, '.prg')));
  }
  private path(name: string): string { if (!validName(name)) throw new Error('Program names have 1 to 12 letters, digits or _'); return join(this.dir, `${name.toUpperCase()}.prg`); }
  names(): string[] { return readdirSync(this.dir).filter((f) => /^\w{1,12}\.prg$/i.test(f)).map((f) => f.slice(0, -4).toUpperCase()).sort(); }
  has(name: string): boolean { return existsSync(this.path(name)); }
  text(name: string): string { return readFileSync(this.path(name), 'latin1'); }
  read(name: string): ProgramFile { return parseProgram(name, this.text(name)); }
  write(name: string, text: string): void { writeSafe(this.path(name), text); }
  store(f: ProgramFile): void { this.write(f.name, serializeProgram(f)); }
  /** Keeps a dated copy and returns its path. */
  backup(f: ProgramFile): string { const p = join(this.dir, `${f.name}_${stamp()}.prg`); writeFileSync(p, serializeProgram(f), 'latin1'); return p; }
}
export { stamp };

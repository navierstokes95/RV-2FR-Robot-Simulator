/** Parser for the part of MELFA-BASIC V/VI that the station programs use. */

export type Expr =
  | { k: 'num'; v: number }
  | { k: 'str'; v: string }
  | { k: 'pos'; items: Expr[]; flags: [number, number] }
  | { k: 'plt'; n: Expr; i: Expr }
  | { k: 'name'; name: string; args: Expr[] | null; member: string | null }
  | { k: 'un'; op: string; a: Expr }
  | { k: 'bin'; op: string; a: Expr; b: Expr };

export type VarType = 'num' | 'str' | 'pos' | 'jnt';
export type Target = Extract<Expr, { k: 'name' }>;

export type Stmt =
  | { s: 'nop' }
  | { s: 'def'; type: VarType; names: { name: string; init: Expr | null }[]; constant: boolean }
  | { s: 'defact'; n: number; cond: Expr; how: 'gosub' | 'goto'; label: string }
  | { s: 'defplt'; n: number; pts: (Expr | null)[]; na: Expr; nb: Expr; dir: Expr }
  | { s: 'defio'; name: string; width: string; signal: Expr }
  | { s: 'act'; n: number; v: Expr }
  | { s: 'let'; to: Target; v: Expr }
  | { s: 'if'; cond: Expr; then: Stmt[] | null; else: Stmt[] | null }
  | { s: 'elseif'; cond: Expr }
  | { s: 'else' } | { s: 'endif' }
  | { s: 'while'; cond: Expr } | { s: 'wend' }
  | { s: 'for'; to: Target; from: Expr; until: Expr; step: Expr | null } | { s: 'next' }
  | { s: 'goto'; label: string } | { s: 'gosub'; label: string }
  | { s: 'return'; v: Expr | null }
  | { s: 'callp'; prog: Expr; args: Expr[] }
  | { s: 'fprm'; names: string[] }
  | { s: 'xrun'; slot: Expr; prog: Expr | null; mode: Expr | null }
  | { s: 'xstp' | 'xrst'; slot: Expr }
  | { s: 'wait'; cond: Expr } | { s: 'dly'; v: Expr }
  | { s: 'cnt' | 'spd' | 'ovrd' | 'jovrd'; v: Expr }
  | { s: 'servo'; on: boolean }
  | { s: 'mov' | 'mvs'; to: Expr; offset: Expr | null }
  | { s: 'hopen' | 'hclose'; hand: Expr }
  | { s: 'hlt' } | { s: 'end' };

export class BasicError extends Error {
  line: number;
  program: string;
  constructor(msg: string, program = '', line = 0) { super(msg); this.program = program; this.line = line; }
}

type Tok = { t: 'num'; v: number } | { t: 'str'; v: string } | { t: 'id'; v: string } | { t: 'op'; v: string };

/** Removes a trailing comment, leaving quotes alone. */
export function stripComment(s: string): string {
  let q = false;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '"') q = !q;
    else if (s[i] === "'" && !q) return s.slice(0, i);
  }
  return s;
}

function lex(s: string): Tok[] {
  const out: Tok[] = [];
  const re = /\s*(?:(\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+|&[Hh][0-9A-Fa-f]+|&[Bb][01]+)|"([^"]*)"|([A-Za-z_]\w*)[%!#$&]?|(<>|><|<=|>=|=<|=>|<<|>>|[-+*/\\^=<>(),.:]))/y;
  let i = 0;
  while (i < s.length) {
    if (!s.slice(i).trim()) break;
    re.lastIndex = i;
    const m = re.exec(s);
    if (!m) throw new BasicError(`Unexpected character "${s.slice(i).trim()[0]}"`);
    i = re.lastIndex;
    if (m[1] !== undefined) {
      const h = /^&[Hh](.*)/.exec(m[1]), b = /^&[Bb](.*)/.exec(m[1]);
      out.push({ t: 'num', v: h ? parseInt(h[1]!, 16) : b ? parseInt(b[1]!, 2) : Number(m[1]) });
    } else if (m[2] !== undefined) out.push({ t: 'str', v: m[2] });
    else if (m[3] !== undefined) out.push({ t: 'id', v: m[3] });
    else out.push({ t: 'op', v: m[4]! });
  }
  return out;
}

const TYPES: Record<string, VarType> = { inte: 'num', long: 'num', float: 'num', double: 'num', pos: 'pos', jnt: 'jnt', char: 'str', str: 'str' };
const PREC: string[][] = [['or', 'xor'], ['and'], ['=', '<>', '><', '<', '>', '<=', '>=', '=<', '=>'], ['<<', '>>'], ['+', '-'], ['mod', '\\'], ['*', '/'], ['^']];

class Parser {
  private i = 0;
  private toks: Tok[];
  constructor(toks: Tok[]) { this.toks = toks; }

  get done(): boolean { return this.i >= this.toks.length; }
  isOp(v: string, at = 0): boolean { const t = this.toks[this.i + at]; return t?.t === 'op' && t.v === v; }
  isKw(v: string, at = 0): boolean { const t = this.toks[this.i + at]; return t?.t === 'id' && t.v.toLowerCase() === v; }
  op(v: string): boolean { if (this.isOp(v)) { this.i++; return true; } return false; }
  kw(v: string): boolean { if (this.isKw(v)) { this.i++; return true; } return false; }
  needOp(v: string): void { if (!this.op(v)) throw new BasicError(`"${v}" expected`); }
  needKw(v: string): void { if (!this.kw(v)) throw new BasicError(`"${v}" expected`); }
  ident(): string {
    const t = this.toks[this.i++];
    if (t?.t !== 'id') throw new BasicError('Name expected');
    return t.v;
  }
  int(): number {
    const t = this.toks[this.i++];
    if (t?.t !== 'num') throw new BasicError('Number expected');
    return t.v;
  }
  label(): string { this.needOp('*'); return this.ident().toLowerCase(); }

  expr(level = 0): Expr {
    if (level === 2 && this.kw('not')) return { k: 'un', op: 'not', a: this.expr(2) };
    if (level === PREC.length) return this.unary();
    let a = this.expr(level + 1);
    for (;;) {
      const t = this.toks[this.i];
      const v = t && (t.t === 'op' || t.t === 'id') ? t.v.toLowerCase() : '';
      if (!v || !PREC[level]!.includes(v)) return a;
      this.i++;
      a = { k: 'bin', op: v, a, b: this.expr(level + 1) };
    }
  }
  private unary(): Expr {
    if (this.op('-')) return { k: 'un', op: '-', a: this.unary() };
    if (this.op('+')) return this.unary();
    const t = this.toks[this.i];
    if (!t) throw new BasicError('Expression expected');
    if (t.t === 'num') { this.i++; return { k: 'num', v: t.v }; }
    if (t.t === 'str') { this.i++; return { k: 'str', v: t.v }; }
    if (t.t === 'op') { this.needOp('('); return this.paren(); }
    if (t.v.toLowerCase() === 'plt') return this.plt();
    this.i++;
    const args = this.op('(') ? this.list(')') : null;
    const member = this.op('.') ? this.ident().toLowerCase() : null;
    return { k: 'name', name: t.v.toLowerCase(), args, member };
  }
  private plt(): Expr {
    this.needKw('plt');
    const n = this.expr();
    this.needOp(',');
    return { k: 'plt', n, i: this.expr() };
  }
  private paren(): Expr {
    if (this.isKw('plt')) { const p = this.plt(); this.needOp(')'); return p; }
    const items = this.list(')');
    if (items.length === 1) return items[0]!;
    if (items.length < 6) throw new BasicError('A position needs at least 6 values');
    const flags: [number, number] = [7, 0];
    if (this.op('(')) {
      flags[0] = this.isOp(',') ? 0 : this.int();
      this.needOp(',');
      flags[1] = this.isOp(')') ? 0 : this.int();
      this.needOp(')');
    }
    return { k: 'pos', items, flags };
  }
  private list(end: string): Expr[] {
    const a: Expr[] = [];
    if (this.op(end)) return a;
    do a.push(this.expr()); while (this.op(','));
    this.needOp(end);
    return a;
  }

  private def(constant: boolean): Stmt {
    if (this.kw('act')) {
      const n = this.int();
      this.needOp(',');
      const cond = this.expr();
      const how = this.kw('gosub') ? 'gosub' : (this.needKw('goto'), 'goto');
      const label = this.label();
      if (this.op(',')) throw new BasicError('Def Act stop types (S, L) are not supported by the simulator');
      return { s: 'defact', n, cond, how: how as 'gosub' | 'goto', label };
    }
    if (this.kw('plt')) {
      const n = this.int();
      const pts: (Expr | null)[] = [];
      for (let k = 0; k < 4; k++) { this.needOp(','); pts.push(this.isOp(',') ? null : this.expr()); }
      this.needOp(','); const na = this.expr();
      this.needOp(','); const nb = this.expr();
      this.needOp(','); const dir = this.expr();
      return { s: 'defplt', n, pts, na, nb, dir };
    }
    if (this.kw('io')) {
      const name = this.ident().toLowerCase();
      this.needOp('=');
      const width = this.ident().toLowerCase();
      if (!['bit', 'byte', 'word'].includes(width)) throw new BasicError(`Def Io type "${width}" is not supported`);
      this.needOp(',');
      return { s: 'defio', name, width, signal: this.expr() };
    }
    const type = TYPES[this.ident().toLowerCase()];
    if (!type) throw new BasicError('Unknown type in Def');
    const names: { name: string; init: Expr | null }[] = [];
    do names.push({ name: this.ident().toLowerCase(), init: this.op('=') ? this.expr() : null }); while (this.op(','));
    return { s: 'def', type, names, constant };
  }

  private branch(): Stmt[] {
    const list = [this.isOp('*') ? ({ s: 'goto', label: this.label() } as Stmt) : this.stmt()];
    while (this.op(':')) list.push(this.stmt());
    return list;
  }

  stmt(): Stmt {
    if (this.done) return { s: 'nop' };
    const save = this.i, word = this.ident(), w = word.toLowerCase();
    if (this.isOp('=') || (this.isOp('.') && w !== 'end') || this.isOp('(')) {
      this.i = save;
      const to = this.unary();
      if (to.k === 'name' && this.op('=')) return { s: 'let', to, v: this.expr() };
      this.i = save + 1;
    }
    switch (w) {
      case 'def': return this.def(false);
      case 'const': this.needKw('def'); return this.def(true);
      case 'act': { const n = this.int(); this.needOp('='); return { s: 'act', n, v: this.expr() }; }
      case 'if': {
        const cond = this.expr();
        this.needKw('then');
        if (this.done) return { s: 'if', cond, then: null, else: null };
        const then = this.branch();
        return { s: 'if', cond, then, else: this.kw('else') ? this.branch() : [] };
      }
      case 'elseif': { const cond = this.expr(); this.needKw('then'); return { s: 'elseif', cond }; }
      case 'else': return { s: 'else' };
      case 'endif': return { s: 'endif' };
      case 'while': return { s: 'while', cond: this.expr() };
      case 'wend': return { s: 'wend' };
      case 'for': {
        const to = this.unary();
        if (to.k !== 'name') throw new BasicError('Loop variable expected');
        this.needOp('=');
        const from = this.expr();
        this.needKw('to');
        const until = this.expr();
        return { s: 'for', to, from, until, step: this.kw('step') ? this.expr() : null };
      }
      case 'next': if (!this.done) this.ident(); return { s: 'next' };
      case 'goto': return { s: 'goto', label: this.label() };
      case 'gosub': return { s: 'gosub', label: this.label() };
      case 'return': return { s: 'return', v: this.done ? null : this.expr() };
      case 'callp': {
        const prog = this.expr(), args: Expr[] = [];
        while (this.op(',')) args.push(this.expr());
        return { s: 'callp', prog, args };
      }
      case 'fprm': {
        const names: string[] = [];
        do names.push(this.ident().toLowerCase()); while (this.op(','));
        return { s: 'fprm', names };
      }
      case 'xrun': {
        const slot = this.expr();
        const prog = this.op(',') ? this.expr() : null;
        return { s: 'xrun', slot, prog, mode: this.op(',') ? this.expr() : null };
      }
      case 'xstp': case 'xrst': return { s: w, slot: this.expr() };
      case 'wait': return { s: 'wait', cond: this.expr() };
      case 'dly': return { s: 'dly', v: this.expr() };
      case 'cnt': case 'spd': case 'ovrd': case 'jovrd': {
        const v = this.expr();
        while (this.op(',')) this.expr();
        return { s: w, v };
      }
      case 'servo': { const on = this.kw('on'); if (!on) this.needKw('off'); return { s: 'servo', on }; }
      case 'mov': case 'mvs': {
        const to = this.expr();
        const offset = this.op(',') ? this.expr() : null;
        if (!this.done && !this.isKw('else') && !this.isOp(':')) throw new BasicError(`"${word}" options (Type, Wth, WthIf) are not supported by the simulator`);
        return { s: w, to, offset };
      }
      case 'hopen': case 'hclose': return { s: w, hand: this.expr() };
      case 'hlt': return { s: 'hlt' };
      case 'end': return { s: 'end' };
      default: throw new BasicError(`Command "${word}" is not supported by the simulator`);
    }
  }
}

export interface Line { no: number; stmts: Stmt[]; text: string }
export interface Compiled { name: string; lines: Line[]; labels: Map<string, number>; jump: Map<number, number[]> }

/** Compiles numbered lines. Errors name the program and line number. */
export function compile(name: string, source: string[]): Compiled {
  const c: Compiled = { name, lines: [], labels: new Map(), jump: new Map() };
  for (const raw of source) {
    const m = /^\s*(\d+)\s?(.*)$/.exec(raw);
    if (!m) throw new BasicError('Line number expected', name);
    const no = Number(m[1]);
    try {
      let code = stripComment(m[2]!).trim();
      if (/^rem\b/i.test(code)) code = '';
      const lab = /^\*\s*(\w+)\s*:?/.exec(code);
      if (lab) {
        const key = lab[1]!.toLowerCase();
        if (c.labels.has(key)) throw new BasicError(`Label *${lab[1]} is defined twice`);
        c.labels.set(key, c.lines.length);
        code = code.slice(lab[0].length);
      }
      const p = new Parser(lex(code)), stmts = [p.stmt()];
      while (p.op(':')) stmts.push(p.stmt());
      if (!p.done) throw new BasicError('Extra text at the end of the line');
      c.lines.push({ no, stmts, text: m[2]!.trim() });
    } catch (e) {
      throw new BasicError((e as Error).message, name, no);
    }
  }
  linkBlocks(c);
  return c;
}

/** Records, for every block statement, the lines it can jump to. */
function linkBlocks(c: Compiled): void {
  const stack: { s: string; at: number[] }[] = [];
  const fail = (i: number, msg: string): never => { throw new BasicError(msg, c.name, c.lines[i]!.no); };
  c.lines.forEach((l, i) => {
    for (const st of l.stmts) {
      const top = stack[stack.length - 1];
      if (st.s === 'if' && st.then === null) stack.push({ s: 'if', at: [i] });
      else if (st.s === 'while' || st.s === 'for') stack.push({ s: st.s, at: [i] });
      else if (st.s === 'else' || st.s === 'elseif') { if (top?.s !== 'if') fail(i, 'Else without If'); top!.at.push(i); }
      else if (st.s === 'endif') {
        if (top?.s !== 'if') fail(i, 'EndIf without If');
        const at = [...stack.pop()!.at, i];
        // Each branch start knows the next branch and the end of the block.
        at.forEach((a, n) => c.jump.set(a, [at[n + 1] ?? i, i]));
      } else if (st.s === 'wend' || st.s === 'next') {
        const want = st.s === 'wend' ? 'while' : 'for';
        if (top?.s !== want) fail(i, `${st.s === 'wend' ? 'WEnd' : 'Next'} without ${want}`);
        const a = stack.pop()!.at[0]!;
        c.jump.set(a, [i]);
        c.jump.set(i, [a]);
      }
    }
  });
  if (stack.length) fail(stack[0]!.at[0]!, `Block "${stack[0]!.s}" is not closed`);
  const check = (st: Stmt, no: number): void => {
    if ((st.s === 'goto' || st.s === 'gosub' || st.s === 'defact') && !c.labels.has(st.label)) throw new BasicError(`Label *${st.label} does not exist`, c.name, no);
    if (st.s === 'if') [...(st.then ?? []), ...(st.else ?? [])].forEach((x) => check(x, no));
  };
  c.lines.forEach((l) => l.stmts.forEach((s) => check(s, l.no)));
}

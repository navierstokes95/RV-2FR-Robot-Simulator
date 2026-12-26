import { h, put } from './ui.ts';

interface Row { t: number; v: number[] }
const NS = 'http://www.w3.org/2000/svg';
const svg = (tag: string, a: Record<string, string | number>): SVGElement => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(a)) e.setAttribute(k, String(v)); return e; };

/** Live line chart of the last minute, one axis, with a crosshair that lists every line. */
export class Trend {
  readonly el: HTMLElement;
  private rows: Row[] = [];
  private names: string[] = [];
  private unit = '';
  private plot = svg('svg', { role: 'img', 'aria-label': 'Trend of the last 60 seconds' }) as SVGSVGElement;
  private legend = h('div', { class: 'legend' });
  private tip = h('div', { class: 'tip', hidden: true });
  private mouse: number | null = null;
  private off = new Set<number>();
  private waiting = false;
  constructor() {
    this.el = h('div', { class: 'trend' }, this.legend, h('div', { class: 'plot' }, this.plot, this.tip));
    this.plot.addEventListener('pointermove', (e) => { this.mouse = e.offsetX; this.draw(); });
    this.plot.addEventListener('pointerleave', () => { this.mouse = null; this.tip.hidden = true; this.draw(); });
    new ResizeObserver(() => this.draw()).observe(this.plot);
  }
  series(names: string[], unit: string): void {
    this.names = names; this.unit = unit; this.rows = []; this.off.clear();
    this.legend.replaceChildren(...names.map((n, i) => h('button', { type: 'button', 'aria-pressed': 'true', onclick: (e: Event) => { if (this.off.has(i)) this.off.delete(i); else this.off.add(i); (e.currentTarget as Element).setAttribute('aria-pressed', String(!this.off.has(i))); this.draw(); } }, h('i', { style: `background:var(--series-${i + 1})` }), n)));
  }
  add(t: number, v: number[]): void {
    this.rows.push({ t, v });
    while (this.rows.length && this.rows[0]!.t < t - 60000) this.rows.shift();
    if (!this.waiting && this.el.isConnected) { this.waiting = true; requestAnimationFrame(() => { this.waiting = false; this.draw(); }); }
  }
  private draw(): void {
    const w = this.plot.clientWidth, H = this.plot.clientHeight;
    if (!w || !this.rows.length) return;
    const L = 52, R = 10, Tp = 8, B = 22, end = this.rows.at(-1)!.t, shown = this.names.map((_, i) => i).filter((i) => !this.off.has(i));
    let lo = Infinity, hi = -Infinity;
    for (const r of this.rows) for (const i of shown) { lo = Math.min(lo, r.v[i]!); hi = Math.max(hi, r.v[i]!); }
    if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
    const span = Math.max(hi - lo, 2), raw = span / 4, p = 10 ** Math.floor(Math.log10(raw)), st = [1, 2, 5, 10].map((k) => k * p).find((s) => s >= raw)!;
    lo = Math.floor(lo / st) * st; hi = Math.max(Math.ceil(hi / st) * st, lo + st);
    const x = (t: number): number => L + ((t - end + 60000) / 60000) * (w - L - R), y = (v: number): number => Tp + ((hi - v) / (hi - lo)) * (H - Tp - B);
    const out: SVGElement[] = [];
    const text = (s: string, X: number, Y: number, anchor: string): void => { const t = svg('text', { x: X, y: Y, 'text-anchor': anchor, class: 'tick' }); t.textContent = s; out.push(t); };
    for (let v = lo; v <= hi + st / 2; v += st) { out.push(svg('line', { x1: L, x2: w - R, y1: y(v), y2: y(v), class: 'grid' })); text(String(Math.round(v * 100) / 100), L - 6, y(v) + 4, 'end'); }
    for (const s of [60, 45, 30, 15, 0]) text(s ? `−${s} s` : 'now', Math.min(x(end - s * 1000), w - R), H - 5, s ? 'middle' : 'end');
    for (const i of shown) out.push(svg('path', { d: this.rows.map((r, k) => `${k ? 'L' : 'M'}${x(r.t).toFixed(1)} ${y(r.v[i]!).toFixed(1)}`).join(''), class: 'line', style: `stroke:var(--series-${i + 1})` }));
    if (this.mouse !== null) {
      const at = end - 60000 + ((this.mouse - L) / (w - L - R)) * 60000, r = this.rows.reduce((a, b) => (Math.abs(b.t - at) < Math.abs(a.t - at) ? b : a)), X = x(r.t);
      out.push(svg('line', { x1: X, x2: X, y1: Tp, y2: H - B, class: 'cross' }));
      for (const i of shown) out.push(svg('circle', { cx: X, cy: y(r.v[i]!), r: 4, class: 'mark', style: `fill:var(--series-${i + 1})` }));
      this.tip.replaceChildren(h('div', { class: 'small' }, `${((r.t - end) / 1000).toFixed(1)} s`), ...shown.map((i) => h('div', null, h('i', { style: `background:var(--series-${i + 1})` }), h('b', null, `${r.v[i]!.toFixed(2)} ${this.unit}`), ` ${this.names[i]}`)));
      this.tip.hidden = false;
      this.tip.style.left = `${X > w / 2 ? X - this.tip.offsetWidth - 12 : X + 12}px`;
    }
    this.plot.replaceChildren(...out);
  }
}
void put;

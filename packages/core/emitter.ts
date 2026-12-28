// Listeners know what they get, so the value has no fixed type here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Listener = (v: any) => void;

/** A small event emitter that also works in the browser. */
export class Emitter {
  private readonly listeners = new Map<string, Listener[]>();
  on(event: string, fn: Listener): this { this.listeners.set(event, [...(this.listeners.get(event) ?? []), fn]); return this; }
  once(event: string, fn: Listener): this {
    const f: Listener = (v) => { this.listeners.set(event, this.listeners.get(event)!.filter((x) => x !== f)); fn(v); };
    return this.on(event, f);
  }
  emit(event: string, v?: unknown): void { for (const f of this.listeners.get(event) ?? []) f(v); }
}

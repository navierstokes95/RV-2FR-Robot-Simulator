import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { VirtualController } from '../../packages/controller/controller.ts';
import { ControllerServer } from '../../packages/controller/server.ts';
import { parseProgram } from '../../packages/core/program.ts';
import { Folder } from './store.ts';

/** A simulated controller with its own programs that answers on this PC only. For trying out the gateway without robots. */
export class StandIn {
  readonly vc: VirtualController;
  readonly server: ControllerServer;
  port = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(dir: string, originals: string, serial: string) {
    const f = new Folder(dir, originals);
    this.vc = new VirtualController(f.names().map((n) => f.read(n)), undefined, parseProgram('UBP', readFileSync(join(originals, 'UBP.prg'), 'latin1')));
    this.vc.onStore = (_n, p) => { if (p) f.store(p); };
    this.server = new ControllerServer(this.vc, serial);
  }
  async start(): Promise<number> {
    let last = performance.now(), carry = 0;
    this.timer = setInterval(() => {
      const now = performance.now();
      carry += Math.min(now - last, 100); last = now;
      for (; carry >= 5; carry -= 5) this.vc.tick(0.005);
    }, 5);
    return this.port = await this.server.listen(0);
  }
  async close(): Promise<void> { if (this.timer) clearInterval(this.timer); await this.server.close(); }
}

import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { Commands } from './commands.ts';
import type { VirtualController } from './controller.ts';

/** Makes the virtual controller reachable over Ethernet, like the real one. */
export class ControllerServer {
  readonly commands: Commands;
  private readonly server: Server;
  private readonly sockets = new Set<Socket>();

  constructor(c: VirtualController, serial?: string) {
    this.commands = new Commands(c, serial);
    this.server = createServer((s) => this.accept(s));
  }
  listen(port: number, host = '127.0.0.1'): Promise<number> {
    return new Promise((ok, fail) => {
      this.server.once('error', fail);
      this.server.listen(port, host, () => ok((this.server.address() as AddressInfo).port));
    });
  }
  close(): Promise<void> { for (const s of this.sockets) s.destroy(); return new Promise((ok) => this.server.close(() => ok())); }
  /** Cuts all connections, as an unplugged cable would. */
  dropAll(): void { for (const s of this.sockets) s.destroy(); }

  private accept(sock: Socket): void {
    const session = this.commands.open();
    this.sockets.add(sock);
    sock.setNoDelay(true);
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString('latin1');
      for (let i = buf.indexOf('\r'); i >= 0; i = buf.indexOf('\r')) {
        const line = buf.slice(0, i).replace(/^\n/, '');
        buf = buf.slice(i + 1);
        sock.write(this.commands.answer(session, line) + '\r', 'latin1');
      }
      if (buf.length > 1024) sock.destroy();
    });
    const end = (): void => { this.sockets.delete(sock); this.commands.end(session); };
    sock.on('close', end);
    sock.on('error', () => sock.destroy());
  }
}

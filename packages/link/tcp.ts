import { connect } from 'node:net';
import { LinkError, type Dial } from './client.ts';

/** Connects over Ethernet. Only the local app uses this; the website does not contain it. */
export const tcp: Dial = (host, port, timeout) => new Promise((ok, fail) => {
  const s = connect({ host, port });
  const t = setTimeout(() => s.destroy(new LinkError(`No answer from ${host}:${port}`)), timeout);
  const early = (e: Error): void => { clearTimeout(t); s.destroy(); fail(e instanceof LinkError ? e : new LinkError(`Cannot connect to ${host}:${port} (${(e as NodeJS.ErrnoException).code ?? e.message})`)); };
  s.once('error', early);
  s.once('connect', () => {
    clearTimeout(t);
    s.off('error', early);
    s.setNoDelay(true); s.setKeepAlive(true, 1000);
    ok((data, lost) => {
      s.on('data', (d) => data(d.toString('latin1')));
      s.on('error', (e) => lost(new LinkError(`Connection lost (${(e as NodeJS.ErrnoException).code ?? e.message})`)));
      s.on('close', () => lost(new LinkError('Connection lost')));
      return { write: (x) => { s.write(x, 'latin1'); }, close: () => { s.removeAllListeners(); s.on('error', () => {}); s.destroy(); } };
    });
  });
});

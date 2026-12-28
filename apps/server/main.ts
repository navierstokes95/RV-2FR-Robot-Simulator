import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Auth } from './auth.ts';
import { firebase } from './cloud.ts';
import { Gateway, paths } from './gateway.ts';
import { DEFAULTS, Robots, laterAddresses } from './robots.ts';
import { readSettings } from './settings.ts';
import { StandIn } from './standin.ts';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
/** `--stand-in`: four simulated controllers instead of the robots, with their own data. */
const STAND_IN = process.argv.includes('--stand-in');
const DATA = resolve(process.env.RV2FR_DATA ?? join(ROOT, 'data')), dir = STAND_IN ? join(DATA, 'stand-in') : DATA;
const quit = (text: string): never => { console.error(text); process.exit(1); };

const settings = readSettings(ROOT);
if (typeof settings === 'string') quit(`${settings}\nSee .env.example and README.md.`);
else {
  const { address, site } = settings, { dist, models, originals } = paths(ROOT, process.env.RV2FR_DIST);
  const file = (n: string): string => join(DATA, 'certificate', n);
  let tls: { key: string; cert: string } | undefined;
  if (address.protocol === 'https:') {
    if (!existsSync(file('gateway.key')) || !existsSync(file('gateway.crt'))) quit('There is no certificate yet. Run "npm run certificate" once.');
    tls = { key: readFileSync(file('gateway.key'), 'utf8'), cert: readFileSync(file('gateway.crt'), 'utf8') };
  }
  const standIns = STAND_IN ? DEFAULTS.map((r) => new StandIn(join(dir, 'controllers', String(r.id)), originals, `STAND-IN-${r.id}`)) : [];
  const ports = await Promise.all(standIns.map((s) => s.start()));
  const robots = new Robots(dir, { root: ROOT, originals, first: STAND_IN ? null : DATA, thisPc: STAND_IN, extra: { standIn: STAND_IN }, ...(STAND_IN ? { settings: DEFAULTS.map((r, i) => ({ ...r, host: '127.0.0.1', port: ports[i]! })) } : {}) });
  const gateway = new Gateway({ auth: new Auth(firebase(settings), settings.projectId), robots, address, site, dist, models, standIn: STAND_IN, ...(STAND_IN ? { addresses: laterAddresses(join(DATA, 'robots.json')) } : {}), ...(tls ? { tls } : {}) });

  // An unexpected error must not leave an arm moving without anybody who can stop it.
  const trouble = (e: unknown): void => { console.error(e); void gateway.stopEverything('An error in the gateway program'); };
  process.on('uncaughtException', trouble); process.on('unhandledRejection', trouble);
  let closing = false;
  const bye = (): void => { if (closing) process.exit(1); closing = true; setTimeout(() => process.exit(0), 2000); void gateway.stopEverything('The gateway program was closed').finally(() => process.exit(0)); };
  process.on('SIGINT', bye); process.on('SIGTERM', bye); process.on('SIGHUP', bye); // Ctrl+C, or the window was closed

  const explain = (e: NodeJS.ErrnoException): string => (e.code === 'EADDRINUSE' ? `Port ${address.port} is in use. Is the program already running?` : e.code === 'EACCES' ? `Windows does not allow port ${address.port}.` : e.message);
  await gateway.start().catch((e: Error) => quit(explain(e)));
  console.log(`RV-2FR gateway${STAND_IN ? ' with four STAND-IN controllers (no real robot)' : ''}`);
  console.log(`On this PC: ${address.protocol}//localhost:${address.port}`);
  const local = /^(localhost|127\.0\.0\.1)$/.test(address.hostname);
  /** The lab address exists only while the network cable is connected. */
  const lab = async (first: boolean): Promise<void> => {
    try { await gateway.listen(address.hostname); console.log(`In the lab: ${address.origin}`); } catch (e) {
      const x = e as NodeJS.ErrnoException;
      if (x.code !== 'EADDRNOTAVAIL') quit(explain(x));
      if (first) console.error(`This PC does not have the address ${address.hostname} now. Until it does, only this PC can open the page.`);
      setTimeout(() => void lab(false), 10_000);
    }
  };
  if (local) console.log('Other PCs cannot reach it, because the address in .env is this PC.'); else await lab(true);
  for (const r of robots.all) console.log(`${r.set.name}: ${r.set.host}:${r.set.port}`);
}

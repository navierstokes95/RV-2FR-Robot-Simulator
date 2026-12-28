import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** Settings of the gateway. The website's build reads the same .env file. */
export interface Settings { projectId: string; apiKey: string; /** Address of the website, such as https://mps-simulator.web.app */ site: string; /** Address that people open for the real robots. */ address: URL; emulator: boolean }

const THIS_PC = /^(localhost|127\.0\.0\.1)$/;
const origin = (s: string | undefined): URL | null => { try { const u = new URL(s ?? ''); return u.origin === s?.replace(/\/$/, '') && /^https?:$/.test(u.protocol) ? u : null; } catch { return null; } };

/** Reads the settings, or says what is missing. Values that are already set in the environment win over the file. */
export function readSettings(root: string, env: NodeJS.ProcessEnv = process.env): Settings | string {
  const file = join(root, '.env');
  if (env === process.env && existsSync(file)) process.loadEnvFile(file);
  const projectId = env.VITE_FIREBASE_PROJECT_ID ?? '', apiKey = env.VITE_FIREBASE_API_KEY ?? '', site = origin(env.VITE_SITE), address = origin(env.VITE_ROBOT_ADDRESS);
  if (!/^[a-z0-9-]+$/.test(projectId) || !apiKey) return 'In .env, VITE_FIREBASE_PROJECT_ID or VITE_FIREBASE_API_KEY is missing.';
  if (!site) return 'In .env, VITE_SITE must be the address of the website, for example https://mps-simulator.web.app';
  if (!address) return 'In .env, VITE_ROBOT_ADDRESS must be the address of this PC in the lab, for example https://10.0.0.5:4380';
  if (address.protocol === 'http:' && !THIS_PC.test(address.hostname)) return 'In .env, VITE_ROBOT_ADDRESS must start with https://. Without it, others in the lab network could read a sign-in.';
  if (site.protocol === 'http:' && !THIS_PC.test(site.hostname)) return 'In .env, VITE_SITE must start with https://.';
  return { projectId, apiKey, site: site.origin, address, emulator: env.VITE_EMULATOR === '1' };
}

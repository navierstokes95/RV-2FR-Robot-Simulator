import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { defineConfig, loadEnv, type Plugin } from 'vite';

const models = new URL('../../assets/rv2fr/', import.meta.url);
/** Adds the robot models, compressed, with their licence. */
const robot: Plugin = {
  name: 'robot-models',
  generateBundle() {
    for (const f of readdirSync(models)) {
      const data = readFileSync(new URL(f, models));
      if (/\.stl$/i.test(f)) this.emitFile({ type: 'asset', fileName: `robot/${f.replace(/\.stl$/i, '.stlz')}`, source: gzipSync(data, { level: 9 }) });
      else this.emitFile({ type: 'asset', fileName: `robot/${f}`, source: data });
    }
  },
};
/** Stops the build if anything that can reach the real robot gets into the website. */
const noRobotAccess: Plugin = {
  name: 'no-robot-access',
  generateBundle(_o, bundle) {
    for (const x of Object.values(bundle)) {
      if (x.type !== 'chunk') continue;
      const bad = [...Object.keys(x.modules).filter((m) => /link\/tcp\.ts|src\/(connection|turn|overview)\.ts|apps\/server\//.test(m.replaceAll('\\', '/'))), ...x.imports.filter((i) => i.startsWith('node:')), ...(x.code.includes('Connect to real robot') ? ['real-robot form'] : [])];
      if (bad.length) this.error(`The website must not contain: ${bad.join(', ')}`);
    }
  },
};

const settings = loadEnv('production', fileURLToPath(new URL('../..', import.meta.url)));
const missing = [...['API_KEY', 'AUTH_DOMAIN', 'PROJECT_ID', 'APP_ID'].map((k) => `VITE_FIREBASE_${k}`), 'VITE_ROBOT_ADDRESS'].filter((k) => !settings[k]);
if (missing.length) throw new Error(`Copy .env.example to .env and fill in: ${missing.join(', ')}`);

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  envDir: fileURLToPath(new URL('../..', import.meta.url)),
  define: { __SITE__: 'true' },
  plugins: [robot, noRobotAccess],
  worker: { format: 'es', plugins: () => [noRobotAccess] },
  build: { chunkSizeWarningLimit: 5000, target: 'es2022' },
});

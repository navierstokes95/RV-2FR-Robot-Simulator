import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSettings } from '../apps/server/settings.ts';

const DAYS = 730;
/** Git for Windows brings openssl along. */
export const openssl = (): string | null => ['C:/Program Files/Git/mingw64/bin/openssl.exe', 'C:/Program Files/Git/usr/bin/openssl.exe', '/usr/bin/openssl'].find((p) => existsSync(p)) ?? null;

/** Makes a key and a certificate for this one address. The certificate cannot sign others, so installing it trusts nothing else. */
export function makeCertificate(dir: string, host: string): { key: string; cert: string } {
  const tool = openssl(), key = join(dir, 'gateway.key'), cert = join(dir, 'gateway.crt'), conf = join(dir, 'openssl.tmp');
  if (!tool) throw new Error('openssl was not found. Install Git for Windows.');
  if (existsSync(key) || existsSync(cert)) throw new Error(`There is already a certificate in ${dir}. If you replace it, every lab PC needs the new one. To do that, move both files away first.`);
  const names = [...new Set([`${isIP(host) ? 'IP' : 'DNS'}:${host}`, 'IP:127.0.0.1', 'DNS:localhost'])].join(',');
  mkdirSync(dir, { recursive: true });
  writeFileSync(conf, `[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=RV-2FR gateway ${host}\n[ext]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,serverAuth\nsubjectKeyIdentifier=hash\nsubjectAltName=critical,${names}\n`);
  try {
    execFileSync(tool, ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-sha256', '-days', String(DAYS), '-config', conf, '-keyout', key, '-out', cert], { stdio: 'pipe' });
  } finally { rmSync(conf, { force: true }); }
  return { key, cert };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(fileURLToPath(new URL('..', import.meta.url))), s = readSettings(root);
  try {
    if (typeof s === 'string') throw new Error(s);
    const f = makeCertificate(join(resolve(process.env.RV2FR_DATA ?? join(root, 'data')), 'certificate'), s.address.hostname);
    console.log(`Certificate for ${s.address.origin}, valid for ${DAYS} days.\n\nInstall this file on every lab PC, see README.md:\n  ${f.cert}\n\nNever copy this file anywhere:\n  ${f.key}`);
  } catch (e) { console.error((e as Error).message); process.exitCode = 1; }
}

// Where is the OAuth gate published? Order:
//   1. the publicHostname option (env GDM_HOSTNAME)
//   2. the hostname saved by `gemini-dc-mcp setup <hostname>` (state.json "hostname")
//   3. the Cloudflare dashboard route to localhost:<authPort>, read from the
//      config cloudflared logs ("Updated to new configuration ...")
//   4. the last hostname found that way (state.json "detectedHostname")
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, renameSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const TAIL_BYTES = 4 * 1024 * 1024;

function readTail(p) {
  const fd = openSync(p, 'r');
  try {
    const size = fstatSync(fd).size;
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

// undefined: no config in the log yet; '': the latest config has no route to us
export function hostFromTunnelLog(dataDir, authPort) {
  const p = join(dataDir, 'logs', 'tunnel.log');
  if (!existsSync(p)) return undefined;
  const lines = readTail(p).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(/Updated to new configuration config="((?:[^"\\]|\\.)*)"/);
    if (!m) continue;
    let cfg;
    try { cfg = JSON.parse(JSON.parse(`"${m[1]}"`)); } catch { continue; }
    for (const rule of cfg.ingress || []) {
      if (!rule.hostname || rule.hostname.includes('*')) continue;
      let u;
      try { u = new URL(rule.service); } catch { continue; }
      if (!['http:', 'https:'].includes(u.protocol) || !LOOPBACK.has(u.hostname)) continue;
      const port = u.port || (u.protocol === 'https:' ? '443' : '80');
      if (port === String(authPort)) return rule.hostname.toLowerCase();
    }
    return '';
  }
  return undefined;
}

const readJson = (p) => {
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
};

// -> { hostname, source: 'option' | 'setup' | 'tunnel' | '' }
// Remembers a newly detected hostname in state.json (when `persist`).
export function resolveHostname(dataDir, authPort, { envHostname = process.env.GDM_HOSTNAME, persist = true } = {}) {
  if (envHostname) return { hostname: envHostname.toLowerCase(), source: 'option' };
  const statePath = join(dataDir, 'state.json');
  const state = readJson(statePath) || {};
  if (state.hostname) return { hostname: state.hostname, source: 'setup' };
  const fromLog = hostFromTunnelLog(dataDir, authPort);
  if (fromLog === '') return { hostname: '', source: '' };
  const hostname = fromLog || state.detectedHostname || '';
  if (persist && fromLog && fromLog !== state.detectedHostname && existsSync(dataDir)) {
    try {
      const tmp = `${statePath}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ ...state, detectedHostname: fromLog }, null, 2) + '\n', { mode: 0o600 });
      renameSync(tmp, statePath);
      chmodSync(statePath, 0o600);
    } catch { /* best effort */ }
  }
  return { hostname, source: hostname ? 'tunnel' : '' };
}

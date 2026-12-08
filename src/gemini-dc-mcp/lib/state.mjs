// Manage <project>/.gemini-dc-mcp/: .gitignore, credentials.json (OAuth client,
// password, Cloudflare Tunnel token), state.json (public hostname, see public-url.mjs).
//
// usage:
//   node state.mjs init <dataDir>          create missing files, settle the hostname
//   node state.mjs get <dataDir> <key>     print one value (hostname, publicUrl,
//                                          clientId, clientSecret, password, tunnelToken)
//   node state.mjs set-tunnel <dataDir> [hostname]   token on stdin; no hostname:
//                                          detect it from the Cloudflare route
//   node state.mjs reset-credentials <dataDir>
//
// env: GDM_HOSTNAME (the publicHostname option), GDM_AUTH_PORT
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { resolveHostname } from './public-url.mjs';

const [cmd, dataDir, key] = process.argv.slice(2);
if (!cmd || !dataDir) {
  console.error('usage: state.mjs <init|get|set-tunnel|reset-credentials> <dataDir> [key]');
  process.exit(2);
}

const paths = {
  gitignore: join(dataDir, '.gitignore'),
  credentials: join(dataDir, 'credentials.json'),
  state: join(dataDir, 'state.json'),
  tokens: join(dataDir, 'tokens.json'),
};

const readJson = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null);

function writeJson(p, data) {
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, p);
  chmodSync(p, 0o600);
}

const rand = (bytes) => randomBytes(bytes).toString('base64url');

function newCredentials() {
  return {
    clientId: `gdc-${randomBytes(8).toString('hex')}`,
    clientSecret: rand(32),
    password: rand(18),
    createdAt: new Date().toISOString(),
  };
}

function init() {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  for (const sub of ['logs', 'run']) mkdirSync(join(dataDir, sub), { recursive: true, mode: 0o700 });
  chmodSync(dataDir, 0o700);

  // Self-exclude: the directory never reaches git, whatever the project's .gitignore says.
  if (!existsSync(paths.gitignore) || readFileSync(paths.gitignore, 'utf8').trim() !== '*') {
    writeFileSync(paths.gitignore, '*\n');
  }

  let creds = readJson(paths.credentials);
  if (!creds?.clientId || !creds?.clientSecret || !creds?.password) {
    creds = { ...newCredentials(), ...(creds || {}) };
    for (const k of ['clientId', 'clientSecret', 'password']) creds[k] ||= newCredentials()[k];
    writeJson(paths.credentials, creds);
  } else {
    chmodSync(paths.credentials, 0o600);
  }

  const state = readJson(paths.state) || {};
  if (!state.createdAt) writeJson(paths.state, { ...state, createdAt: new Date().toISOString() });
}

const AUTH_PORT = Number(process.env.GDM_AUTH_PORT || 8790);

function setTunnel() {
  init();
  const hostname = (key || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase();
  if (hostname && !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(hostname)) {
    console.error(`invalid hostname: ${key}`);
    process.exit(1);
  }
  const token = readFileSync(0, 'utf8').trim();
  if (!token) {
    console.error('empty tunnel token');
    process.exit(1);
  }
  const creds = readJson(paths.credentials) || {};
  writeJson(paths.credentials, { ...creds, tunnelToken: token });
  const { publicUrl, ...state } = readJson(paths.state) || {};
  if (hostname) state.hostname = hostname; else delete state.hostname;
  writeJson(paths.state, state);
}

function get() {
  const creds = readJson(paths.credentials) || {};
  const state = readJson(paths.state) || {};
  const { hostname, source } = resolveHostname(dataDir, AUTH_PORT);
  const all = { ...state, ...creds, hostname, hostnameSource: source, publicUrl: hostname ? `https://${hostname}` : '' };
  if (!(key in all)) {
    console.error(`unknown or unset key: ${key}`);
    process.exit(1);
  }
  process.stdout.write(String(all[key]));
}

function resetCredentials() {
  init();
  // keep the tunnel token: only the OAuth client and password are rotated
  const { tunnelToken } = readJson(paths.credentials) || {};
  writeJson(paths.credentials, { ...newCredentials(), ...(tunnelToken ? { tunnelToken } : {}) });
  rmSync(paths.tokens, { force: true });
}

switch (cmd) {
  case 'init': init(); break;
  case 'get': get(); break;
  case 'set-tunnel': setTunnel(); break;
  case 'reset-credentials': resetCredentials(); break;
  default:
    console.error(`unknown command: ${cmd}`);
    process.exit(2);
}

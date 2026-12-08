// Manage <project>/.gemini-dc-mcp/: .gitignore, credentials.json, state.json.
//
// usage:
//   node state.mjs init <dataDir>          create missing files, settle the subdomain
//   node state.mjs get <dataDir> <key>     print one value (subdomain, publicUrl,
//                                          clientId, clientSecret, password)
//   node state.mjs reset-credentials <dataDir>
//
// env: GDM_SUBDOMAIN, GDM_TUNNEL_HOST
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';

const [cmd, dataDir, key] = process.argv.slice(2);
if (!cmd || !dataDir) {
  console.error('usage: state.mjs <init|get|reset-credentials> <dataDir> [key]');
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
  for (const sub of ['logs', 'run', 'ssh']) mkdirSync(join(dataDir, sub), { recursive: true, mode: 0o700 });
  chmodSync(dataDir, 0o700);
  chmodSync(join(dataDir, 'ssh'), 0o700);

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

  // Subdomain: option > remembered > generated. Whatever wins is remembered.
  const state = readJson(paths.state) || {};
  const subdomain = process.env.GDM_SUBDOMAIN || state.subdomain || `gdc-${randomBytes(6).toString('hex')}`;
  const tunnelHost = process.env.GDM_TUNNEL_HOST || state.tunnelHost || 'serveo.net';
  const next = {
    ...state,
    subdomain,
    tunnelHost,
    publicUrl: `https://${subdomain}.${tunnelHost}`,
    createdAt: state.createdAt || new Date().toISOString(),
  };
  if (JSON.stringify(next) !== JSON.stringify(state)) {
    if (state.subdomain && state.subdomain !== subdomain) next.previousSubdomain = state.subdomain;
    writeJson(paths.state, next);
  }
}

function get() {
  const creds = readJson(paths.credentials) || {};
  const state = readJson(paths.state) || {};
  const all = { ...state, ...creds };
  if (!(key in all)) {
    console.error(`unknown or unset key: ${key}`);
    process.exit(1);
  }
  process.stdout.write(String(all[key]));
}

function resetCredentials() {
  init();
  writeJson(paths.credentials, newCredentials());
  rmSync(paths.tokens, { force: true });
}

switch (cmd) {
  case 'init': init(); break;
  case 'get': get(); break;
  case 'reset-credentials': resetCredentials(); break;
  default:
    console.error(`unknown command: ${cmd}`);
    process.exit(2);
}

// OAuth 2.1 gate in front of SuperGateway, for Gemini Custom MCP.
//
// - Authorization server: authorization code + PKCE (S256), refresh tokens with
//   rotation, confidential client (client_secret_basic / client_secret_post).
// - The user approves on a password page; credentials live in credentials.json.
// - Protected resource: /mcp is proxied to SuperGateway only with a valid bearer token.
// - Tokens are stored hashed in tokens.json so a restart does not log Gemini out.
// - A token is renewed while its session is in use, so the MCP session (owned by
//   SuperGateway, idle timeout --sessionTimeout) and the token clock are separate:
//   a conversation never dies because an access token ran out mid-flight.
// - SSE streams are kept alive with comment lines, so Cloudflare (100s idle) and
//   the client see traffic while a tool runs.
//
// Zero dependencies. env:
//   GDM_DATA_DIR, GDM_AUTH_PORT, GDM_GATEWAY_PORT, GDM_HOSTNAME,
//   GDM_ACCESS_TOKEN_TTL, GDM_REFRESH_TOKEN_TTL, GDM_ALLOWED_REDIRECT_URIS,
//   GDM_SSE_KEEPALIVE_MS
import http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync, watch } from 'node:fs';
import { join } from 'node:path';
import { resolveHostname } from './public-url.mjs';

const positive = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const DATA_DIR = process.env.GDM_DATA_DIR;
const AUTH_PORT = Number(process.env.GDM_AUTH_PORT || 8790);
const GATEWAY_PORT = Number(process.env.GDM_GATEWAY_PORT || 8791);
const ACCESS_TTL = Math.round(positive(process.env.GDM_ACCESS_TOKEN_TTL, 3600));
const REFRESH_TTL = Math.round(positive(process.env.GDM_REFRESH_TOKEN_TTL, 2592000));
const ALLOWED_REDIRECTS = (process.env.GDM_ALLOWED_REDIRECT_URIS || '')
  .split(',').map((s) => s.trim()).filter(Boolean);
// A token that is used past half its life is extended again, and one that ran
// out less than ACCESS_GRACE seconds ago is still taken (a request in flight may
// land late). Both keep a live session from being logged out by the clock.
const ACCESS_GRACE = Math.min(300, ACCESS_TTL);
// Cloudflare drops a stream that stays silent for 100s; a client may give up
// sooner. One comment line per interval, only while the stream is idle.
const SSE_KEEPALIVE_MS = Math.min(60_000, Math.max(1_000,
  Math.round(positive(process.env.GDM_SSE_KEEPALIVE_MS, 10_000))));
const CODE_TTL = 300;
const MCP_PATH = '/mcp';
// What Gemini shows for this connector: the RFC 9728 resource_name and the title
// of the approval page. The launcher passes the project directory name in;
// `Desktop Commander` is only the fallback when the gate runs on its own.
const DISPLAY_NAME = String(process.env.GDM_DISPLAY_NAME || '')
  .replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80) || 'Desktop Commander';

if (!DATA_DIR) {
  console.error('GDM_DATA_DIR is required');
  process.exit(2);
}

const CREDENTIALS_FILE = join(DATA_DIR, 'credentials.json');
const TOKENS_FILE = join(DATA_DIR, 'tokens.json');

const log = (...a) => console.log(new Date().toISOString(), ...a);

// ---- credentials (re-read when the file changes) ---------------------------
let creds;
function loadCredentials() {
  const c = JSON.parse(readFileSync(CREDENTIALS_FILE, 'utf8'));
  if (!c.clientId || !c.clientSecret || !c.password) throw new Error('credentials.json is incomplete');
  creds = c;
}
loadCredentials();
try {
  watch(CREDENTIALS_FILE, () => {
    try { loadCredentials(); log('credentials reloaded'); } catch (e) { log('credentials reload failed:', e.message); }
  });
} catch { /* watch is best effort */ }

// ---- public URL ---------------------------------------------------------------
// The option / `setup` hostname, else the Cloudflare route (re-checked every few
// seconds, so a route added in the dashboard is picked up without a restart),
// else the Host header of the request itself.
let hostCache = { at: 0, hostname: '' };
function configuredHostname() {
  if (Date.now() - hostCache.at > 3000) {
    let hostname = '';
    try { ({ hostname } = resolveHostname(DATA_DIR, AUTH_PORT)); } catch { /* keep empty */ }
    if (hostname !== hostCache.hostname) log(`public URL: ${hostname ? `https://${hostname}` : '(from the Host header)'}`);
    hostCache = { at: Date.now(), hostname };
  }
  return hostCache.hostname;
}

function publicUrlFor(req) {
  const configured = configuredHostname();
  if (configured) return `https://${configured}`;
  const host = String(req.headers.host || `127.0.0.1:${AUTH_PORT}`);
  const https = req.headers['x-forwarded-proto'] === 'https' || String(req.headers['cf-visitor'] || '').includes('https');
  return `${https ? 'https' : 'http'}://${host}`;
}

// ---- token store ------------------------------------------------------------
const sha256 = (s) => createHash('sha256').update(s).digest();
const hashHex = (s) => sha256(s).toString('hex');
const safeEqual = (a, b) => timingSafeEqual(sha256(String(a)), sha256(String(b)));
const now = () => Math.floor(Date.now() / 1000);
const newToken = () => randomBytes(32).toString('base64url');

let store = { access: {}, refresh: {} };
if (existsSync(TOKENS_FILE)) {
  try { store = { access: {}, refresh: {}, ...JSON.parse(readFileSync(TOKENS_FILE, 'utf8')) }; }
  catch (e) { log('tokens.json unreadable, starting empty:', e.message); }
}

function saveStore() {
  const t = now();
  // Keep a token that is inside its grace window: it is still accepted.
  for (const kind of ['access', 'refresh']) {
    for (const [k, v] of Object.entries(store[kind])) if (v.exp <= t - ACCESS_GRACE) delete store[kind][k];
  }
  try {
    const tmp = `${TOKENS_FILE}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(store) + '\n', { mode: 0o600 });
    renameSync(tmp, TOKENS_FILE);
  } catch (e) {
    log('tokens.json write failed (issued tokens stay valid until a restart):', e.message);
  }
}

let saveTimer = null;
// A renewal happens on the request path, so write it out a few seconds later, once.
function saveStoreSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; saveStore(); }, 5000);
  saveTimer.unref();
}

const codes = new Map(); // code -> { clientId, redirectUri, challenge, method, scope, exp }

function issueTokens(clientId, scope) {
  const access = newToken();
  const refresh = newToken();
  const t = now();
  store.access[hashHex(access)] = { clientId, scope, exp: t + ACCESS_TTL };
  store.refresh[hashHex(refresh)] = { clientId, scope, exp: t + REFRESH_TTL };
  saveStore();
  return {
    access_token: access,
    token_type: 'Bearer',
    expires_in: ACCESS_TTL,
    refresh_token: refresh,
    scope,
  };
}

function tokenEntry(token) {
  return store.access[hashHex(String(token || ''))] || null;
}

// null when the entry may be used, else the reason. Only for the log: never a
// token value, never a hash of one.
function tokenProblem(entry) {
  const t = now();
  if (!entry) return 'unknown token';
  if (entry.clientId !== creds.clientId) return 'token for another client';
  if (entry.exp <= t - ACCESS_GRACE) return `expired ${t - entry.exp}s ago`;
  return null;
}

// Sliding renewal: a token nobody uses expires after ACCESS_TTL, one that is in
// use never does. This is what keeps a long conversation on one session.
function renewAccess(entry) {
  const t = now();
  if (entry.exp - t > ACCESS_TTL / 2) return;
  entry.exp = t + ACCESS_TTL;
  saveStoreSoon();
}

// ---- brute-force guard for the password page --------------------------------
const FAIL_WINDOW = 15 * 60 * 1000;
const fails = new Map(); // key -> [timestamps]
function tooManyFailures(ip) {
  const t = Date.now();
  const recent = (k) => (fails.get(k) || []).filter((x) => t - x < FAIL_WINDOW);
  return recent(ip).length >= 5 || recent('*').length >= 20;
}
function recordFailure(ip) {
  const t = Date.now();
  for (const k of [ip, '*']) {
    fails.set(k, [...(fails.get(k) || []).filter((x) => t - x < FAIL_WINDOW), t]);
  }
}

// ---- helpers ----------------------------------------------------------------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function clientIp(req) {
  return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
}

function send(res, status, body, headers = {}) {
  const isJson = typeof body === 'object';
  res.writeHead(status, {
    'Content-Type': isJson ? 'application/json' : 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(isJson ? JSON.stringify(body) : body);
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readParams(req) {
  const raw = await readBody(req);
  const type = String(req.headers['content-type'] || '');
  if (type.includes('application/json')) {
    try { return new URLSearchParams(Object.entries(JSON.parse(raw || '{}')).map(([k, v]) => [k, String(v)])); }
    catch { return new URLSearchParams(); }
  }
  return new URLSearchParams(raw);
}

function redirectUriProblem(uri) {
  let u;
  try { u = new URL(uri); } catch { return 'redirect_uri is not a valid URL'; }
  if (u.hash) return 'redirect_uri must not contain a fragment';
  if (ALLOWED_REDIRECTS.length) {
    return ALLOWED_REDIRECTS.includes(uri) ? null : 'redirect_uri is not in allowedRedirectUris';
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) return 'redirect_uri must use https';
  return null;
}

function redirectWith(res, redirectUri, params) {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') u.searchParams.set(k, v);
  res.writeHead(302, { Location: u.toString(), 'Cache-Control': 'no-store' });
  res.end();
}

// ---- metadata ---------------------------------------------------------------
const authServerMetadata = (PUBLIC_URL) => ({
  issuer: PUBLIC_URL,
  authorization_endpoint: `${PUBLIC_URL}/authorize`,
  token_endpoint: `${PUBLIC_URL}/token`,
  response_types_supported: ['code'],
  response_modes_supported: ['query'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
  scopes_supported: ['mcp'],
  authorization_response_iss_parameter_supported: true,
});

const protectedResourceMetadata = (PUBLIC_URL) => ({
  resource: `${PUBLIC_URL}${MCP_PATH}`,
  authorization_servers: [PUBLIC_URL],
  bearer_methods_supported: ['header'],
  scopes_supported: ['mcp'],
  resource_name: DISPLAY_NAME,
});

// ---- /authorize -------------------------------------------------------------
function authorizeRequestProblem(p) {
  if (p.get('response_type') !== 'code') return { error: 'unsupported_response_type', redirect: true };
  if (!p.get('client_id') || !safeEqual(p.get('client_id'), creds.clientId)) return { error: 'invalid_client', fatal: 'Unknown client_id.' };
  const ru = p.get('redirect_uri');
  if (!ru) return { error: 'invalid_request', fatal: 'redirect_uri is required.' };
  const ruProblem = redirectUriProblem(ru);
  if (ruProblem) return { error: 'invalid_request', fatal: ruProblem };
  const method = p.get('code_challenge_method') || (p.get('code_challenge') ? 'plain' : '');
  if (p.get('code_challenge') && method !== 'S256') return { error: 'invalid_request', redirect: true, description: 'only S256 is supported' };
  return null;
}

const AUTH_FIELDS = ['response_type', 'client_id', 'redirect_uri', 'state', 'scope', 'code_challenge', 'code_challenge_method', 'resource'];

function renderAuthorizePage(res, p, message = '', status = 200) {
  const hidden = AUTH_FIELDS.map((k) => (p.get(k) != null ? `<input type="hidden" name="${k}" value="${esc(p.get(k))}">` : '')).join('');
  const redirectHost = (() => { try { return new URL(p.get('redirect_uri')).host; } catch { return '?'; } })();
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    'Referrer-Policy': 'no-referrer',
  });
  res.end(`<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(DISPLAY_NAME)} へのアクセス許可</title>
<style>
body{font-family:system-ui,sans-serif;background:#f6f5f2;color:#222;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}
form{background:#fff;border:1px solid #ddd;padding:28px;width:min(360px,90vw)}
h1{font-size:18px;margin:0 0 12px}p{font-size:14px;line-height:1.6;margin:0 0 12px}
code{background:#f0efe9;padding:1px 4px}
input[type=password]{width:100%;box-sizing:border-box;padding:10px;font-size:15px;border:1px solid #bbb;margin:4px 0 14px}
button{width:100%;padding:10px;font-size:15px;background:#222;color:#fff;border:0;cursor:pointer}
.err{color:#b00020}
</style></head><body>
<form method="post" action="/authorize">
<h1>${esc(DISPLAY_NAME)} へのアクセス許可</h1>
<p><code>${esc(redirectHost)}</code> がこのコンテナのファイルとコマンドを操作できるようになります。</p>
${message ? `<p class="err">${esc(message)}</p>` : ''}
<label for="pw">パスワード（<code>.gemini-dc-mcp/credentials.json</code> の <code>password</code>）</label>
<input id="pw" type="password" name="password" autocomplete="current-password" autofocus required>
${hidden}
<button type="submit">許可する</button>
</form></body></html>`);
}

async function handleAuthorize(req, res, url) {
  const PUBLIC_URL = url.origin;
  const p = req.method === 'POST' ? await readParams(req) : url.searchParams;
  const problem = authorizeRequestProblem(p);
  if (problem?.fatal) return send(res, 400, `Authorization request rejected: ${problem.fatal}`);
  if (problem?.redirect) {
    return redirectWith(res, p.get('redirect_uri'), {
      error: problem.error, error_description: problem.description, state: p.get('state'), iss: PUBLIC_URL,
    });
  }

  if (req.method !== 'POST') return renderAuthorizePage(res, p);

  const ip = clientIp(req);
  if (tooManyFailures(ip)) return renderAuthorizePage(res, p, '試行回数が多すぎます。しばらく待ってから再試行してください。', 429);
  if (!safeEqual(p.get('password') || '', creds.password)) {
    recordFailure(ip);
    log(`authorize: wrong password from ${ip}`);
    return renderAuthorizePage(res, p, 'パスワードが違います。', 401);
  }

  const code = newToken();
  codes.set(code, {
    clientId: creds.clientId,
    redirectUri: p.get('redirect_uri'),
    challenge: p.get('code_challenge') || null,
    scope: p.get('scope') || 'mcp',
    exp: now() + CODE_TTL,
  });
  log(`authorize: approved for ${new URL(p.get('redirect_uri')).host} from ${ip}`);
  return redirectWith(res, p.get('redirect_uri'), { code, state: p.get('state'), iss: PUBLIC_URL });
}

// ---- /token -----------------------------------------------------------------
function clientFromRequest(req, p) {
  const auth = String(req.headers.authorization || '');
  if (auth.toLowerCase().startsWith('basic ')) {
    const decoded = Buffer.from(auth.slice(6).trim(), 'base64').toString('utf8');
    const i = decoded.indexOf(':');
    if (i < 0) return null;
    return {
      id: decodeURIComponent(decoded.slice(0, i).replace(/\+/g, ' ')),
      secret: decodeURIComponent(decoded.slice(i + 1).replace(/\+/g, ' ')),
    };
  }
  if (p.get('client_id')) return { id: p.get('client_id'), secret: p.get('client_secret') || '' };
  return null;
}

async function handleToken(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'invalid_request' }, { Allow: 'POST' });
  const p = await readParams(req);
  const client = clientFromRequest(req, p);
  if (!client || !safeEqual(client.id, creds.clientId) || !safeEqual(client.secret, creds.clientSecret)) {
    log('token: invalid client credentials');
    return send(res, 401, { error: 'invalid_client' }, { 'WWW-Authenticate': 'Basic realm="token"' });
  }

  const grant = p.get('grant_type');
  if (grant === 'authorization_code') {
    const code = p.get('code') || '';
    const entry = codes.get(code);
    codes.delete(code); // single use, even on failure
    if (!entry || entry.exp <= now()) return send(res, 400, { error: 'invalid_grant', error_description: 'code expired or unknown' });
    if (p.get('redirect_uri') && p.get('redirect_uri') !== entry.redirectUri) {
      return send(res, 400, { error: 'invalid_grant', error_description: 'redirect_uri mismatch' });
    }
    if (entry.challenge) {
      const verifier = p.get('code_verifier') || '';
      const computed = createHash('sha256').update(verifier).digest('base64url');
      if (!verifier || !safeEqual(computed, entry.challenge)) {
        return send(res, 400, { error: 'invalid_grant', error_description: 'PKCE verification failed' });
      }
    }
    log('token: issued (authorization_code)');
    return send(res, 200, issueTokens(entry.clientId, entry.scope));
  }

  if (grant === 'refresh_token') {
    const key = hashHex(p.get('refresh_token') || '');
    const entry = store.refresh[key];
    if (!entry || entry.exp <= now() || entry.clientId !== creds.clientId) {
      log('token: refresh_token rejected (unknown, expired or another client)');
      return send(res, 400, { error: 'invalid_grant', error_description: 'refresh token expired or unknown' });
    }
    delete store.refresh[key]; // rotation
    log('token: issued (refresh_token)');
    return send(res, 200, issueTokens(entry.clientId, entry.scope));
  }

  return send(res, 400, { error: 'unsupported_grant_type' });
}

// ---- /mcp proxy ------------------------------------------------------------
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'authorization']);

// Cloudflare cuts a response that stays silent for 100s, and a client may give
// up sooner (long tool calls are the ones that stream nothing). An SSE comment
// line is ignored by every parser, so it costs a few bytes and keeps the
// connection alive. Only written when the stream has been idle for half the
// interval, so a chatty stream never carries one.
function keepAlive(res) {
  let lastWrite = Date.now();
  const tick = Math.max(500, Math.floor(SSE_KEEPALIVE_MS / 2));
  const timer = setInterval(() => {
    if (res.writableEnded || res.destroyed || Date.now() - lastWrite < tick) return;
    try { res.write(': keepalive\n\n'); } catch { return; } // the client is gone
    lastWrite = Date.now();
  }, tick);
  timer.unref();
  return { timer, sawData: () => { lastWrite = Date.now(); } };
}

function proxyResponse(up, res, req) {
  const headers = {};
  for (const [k, v] of Object.entries(up.headers)) if (!HOP_BY_HOP.has(k)) headers[k] = v;
  const status = up.statusCode || 502;
  const type = String(headers['content-type'] || '');
  const sse = type.toLowerCase().startsWith('text/event-stream');
  const encoded = !!headers['content-encoding'] && headers['content-encoding'] !== 'identity';

  // no-transform: no proxy may recompress or otherwise rewrite a stream.
  headers['cache-control'] = sse ? 'no-cache, no-transform' : 'no-store, no-transform';
  if (sse) headers['x-accel-buffering'] = 'no';

  // A body written into by us cannot carry the upstream length or encoding.
  let ka = null;
  if (sse && !encoded) {
    delete headers['content-length'];
    ka = keepAlive(res);
  }
  const stop = () => { if (ka) clearInterval(ka.timer); };
  up.on('end', stop);
  res.on('close', stop);

  res.writeHead(status, headers);
  res.flushHeaders();
  if (ka) up.on('data', ka.sawData);   // after pipe: flow must not start early
  up.pipe(res);
  up.on('error', (e) => {
    stop();
    log('mcp: SuperGateway stream failed:', e.message);
    res.destroy();
  });

  if (status === 404) log(`mcp: ${req.method} 404 from SuperGateway: the MCP session is gone (client must initialize again)`);
  if (status === 401 || status === 403) log(`mcp: ${req.method} ${status} from SuperGateway: is an inbound auth option set?`);
}

function handleMcp(req, res, url) {
  const PUBLIC_URL = url.origin;
  const started = Date.now();
  const session = req.headers['mcp-session-id'] ? 'session' : 'no session';
  const auth = String(req.headers.authorization || '');
  const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  const entry = tokenEntry(token);
  const problem = tokenProblem(entry);
  if (problem) {
    log(`mcp: 401 ${req.method} ${url.pathname} (${problem}, ${session})`);
    const params = [
      `realm="mcp"`,
      `resource_metadata="${PUBLIC_URL}/.well-known/oauth-protected-resource${MCP_PATH}"`,
      `scope="mcp"`,
    ];
    if (token) params.unshift('error="invalid_token"');
    return send(res, 401, { error: token ? 'invalid_token' : 'unauthorized' }, {
      'WWW-Authenticate': `Bearer ${params.join(', ')}`,
      'Cache-Control': 'no-store, no-transform',
    });
  }
  renewAccess(entry);
  res.on('close', () => log(`mcp: ${req.method} ${res.statusCode} ${Date.now() - started}ms (${session})`));

  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if (!HOP_BY_HOP.has(k)) headers[k] = v;
  headers.host = `127.0.0.1:${GATEWAY_PORT}`;
  // An SSE body has to reach the client as it is written: no compression.
  headers['accept-encoding'] = 'identity';

  const upstream = http.request({
    host: '127.0.0.1',
    port: GATEWAY_PORT,
    method: req.method,
    path: url.pathname + url.search,
    headers,
  }, (up) => proxyResponse(up, res, req));
  upstream.setTimeout(0);
  upstream.on('error', (e) => {
    log('proxy error:', e.message);
    if (!res.headersSent) send(res, 502, { error: 'bad_gateway', error_description: 'SuperGateway is not reachable' });
    else res.destroy();
  });
  res.on('close', () => { if (!upstream.destroyed) upstream.destroy(); });
  req.pipe(upstream);
}

// ---- router -------------------------------------------------------------
async function handleRequest(req, res) {
  res.setTimeout(0);
  let url;
  try { url = new URL(req.url, publicUrlFor(req)); } catch { return send(res, 400, 'bad request'); }
  const path = url.pathname;
  try {
    if (path === MCP_PATH || path.startsWith(`${MCP_PATH}/`)) return handleMcp(req, res, url);
    if (path === '/.well-known/oauth-protected-resource' || path === `/.well-known/oauth-protected-resource${MCP_PATH}`) {
      return send(res, 200, protectedResourceMetadata(url.origin), { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=300, no-transform' });
    }
    if (path === '/.well-known/oauth-authorization-server' || path === `/.well-known/oauth-authorization-server${MCP_PATH}`
        || path === '/.well-known/openid-configuration') {
      return send(res, 200, authServerMetadata(url.origin), { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=300, no-transform' });
    }
    if (path === '/authorize' && (req.method === 'GET' || req.method === 'POST')) return await handleAuthorize(req, res, url);
    if (path === '/token') return await handleToken(req, res);
    if (path === '/healthz') return send(res, 200, 'ok');
    if (path === '/') return send(res, 200, `${DISPLAY_NAME}: MCP endpoint is ${MCP_PATH}`);
    return send(res, 404, { error: 'not_found' });
  } catch (e) {
    log('error:', e.stack || e.message);
    if (!res.headersSent) send(res, 500, { error: 'server_error' });
    else res.destroy();
  }
}

const servers = [];
// 127.0.0.1 is the address the Cloudflare route should name. ::1 is answered too
// because cloudflared resolves `localhost` to ::1 first on some systems: an IPv6
// that does not answer costs a failed connect before the IPv4 one is tried.
function listenOn(host, announce) {
  const srv = http.createServer(handleRequest);
  srv.requestTimeout = 0;       // a tool call may stream for minutes
  srv.keepAliveTimeout = 65_000;
  srv.headersTimeout = 66_000;
  srv.on('error', (e) => {
    if (!announce) return;      // the IPv6 loopback is optional
    log(`cannot listen on ${host}:${AUTH_PORT}: ${e.message}`);
    process.exit(1);
  });
  if (announce) {
    srv.listen(AUTH_PORT, host, () => {
      log(`auth gate listening on ${host}:${AUTH_PORT} -> SuperGateway 127.0.0.1:${GATEWAY_PORT}`);
      log(`tokens: access ${ACCESS_TTL}s (renewed while used, ${ACCESS_GRACE}s grace), refresh ${REFRESH_TTL}s; SSE keepalive ${SSE_KEEPALIVE_MS}ms`);
      const h = configuredHostname();
      log(h ? `issuer https://${h}, MCP endpoint https://${h}${MCP_PATH}` : 'public URL not known yet: waiting for a Cloudflare route to this port');
    });
  } else {
    srv.listen(AUTH_PORT, host);
  }
  servers.push(srv);
}

listenOn('127.0.0.1', true);
listenOn('::1', false);

setInterval(() => {
  const t = now();
  for (const [k, v] of codes) if (v.exp <= t) codes.delete(k);
}, 60_000).unref();

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    saveStore();  // a renewal from the last seconds survives the restart
    for (const s of servers) s.close();
    setTimeout(() => process.exit(0), 2000).unref(); // open SSE streams would block close()
  });
}

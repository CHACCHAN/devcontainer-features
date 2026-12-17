// End-to-end test of the OAuth gate, against a stub SuperGateway.
//
//   node --test src/gemini-dc-mcp/tests/auth-server.test.mjs
//
// A short access token lifetime (2s) is used on purpose: it makes the sliding
// renewal and the grace window observable in a few seconds instead of an hour.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'auth-server.mjs');
const ACCESS_TTL = 2;      // seconds
const KEEPALIVE_MS = 1000; // the gate injects at half of it (500ms)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = http.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

const CREDS = { clientId: 'gdc-test-client', clientSecret: 'test-secret', password: 'test-password' };
let dataDir, authPort, gatewayPort, gate, stub;
let logs = '';
const sseStreams = new Set();

function echo(response, body) {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }));
  return body;
}

// Stands in for SuperGateway: JSON for a call, an open SSE stream for a stream.
function startStub() {
  stub = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.method === 'GET' || body.includes('stream-me')) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        res.flushHeaders();
        sseStreams.add(res);
        res.on('close', () => sseStreams.delete(res));
        if (body.includes('slow')) setTimeout(() => res.write('data: {"late":true}\n\n'), 1500);
        return;
      }
      if (req.url.startsWith('/mcp') && req.headers['mcp-session-id'] === 'gone') {
        res.writeHead(404, { 'content-type': 'application/json' });
        return res.end('{"error":{"code":-32001,"message":"Session not found"}}');
      }
      echo(res, body);
    });
  });
  return new Promise((resolve) => stub.listen(gatewayPort, '127.0.0.1', resolve));
}

function startGate() {
  return new Promise((resolve, reject) => {
    gate = spawn(process.execPath, [SERVER], {
      env: {
        ...process.env,
        GDM_DATA_DIR: dataDir,
        GDM_AUTH_PORT: String(authPort),
        GDM_GATEWAY_PORT: String(gatewayPort),
        GDM_ACCESS_TOKEN_TTL: String(ACCESS_TTL),
        GDM_REFRESH_TOKEN_TTL: '600',
        GDM_SSE_KEEPALIVE_MS: String(KEEPALIVE_MS),
        GDM_DISPLAY_NAME: 'my project <x>',
        GDM_ALLOWED_REDIRECT_URIS: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    gate.stdout.on('data', (d) => { logs += d; });
    gate.stderr.on('data', (d) => { logs += d; });
    gate.on('error', reject);
    const deadline = Date.now() + 15_000;
    (async () => {
      while (Date.now() < deadline) {
        try {
          const r = await fetch(`http://127.0.0.1:${authPort}/healthz`);
          if (r.ok) return resolve();
        } catch { /* not listening yet */ }
        await sleep(100);
      }
      reject(new Error(`auth gate did not start:\n${logs}`));
    })();
  });
}

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'gdm-test-'));
  writeFileSync(join(dataDir, 'credentials.json'), JSON.stringify(CREDS), { mode: 0o600 });
  authPort = await freePort();
  gatewayPort = await freePort();
  await startStub();
  await startGate();
});

after(async () => {
  for (const s of sseStreams) s.destroy();
  stub?.close();
  gate?.kill('SIGTERM');
  await sleep(100);
  try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* best effort */ }
});

const gateUrl = (p) => `http://127.0.0.1:${authPort}${p}`;
const redirectUri = 'http://127.0.0.1:9/callback';

async function authorize(pkce) {
  const form = new URLSearchParams({
    response_type: 'code',
    client_id: CREDS.clientId,
    redirect_uri: redirectUri,
    state: 'st',
    scope: 'mcp',
    password: CREDS.password,
    ...(pkce ? { code_challenge: pkce.challenge, code_challenge_method: 'S256' } : {}),
  });
  const res = await fetch(gateUrl('/authorize'), {
    method: 'POST',
    body: form,
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  assert.equal(res.status, 302);
  return new URL(res.headers.get('location')).searchParams.get('code');
}

function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

async function token(body) {
  const basic = Buffer.from(`${CREDS.clientId}:${CREDS.clientSecret}`).toString('base64');
  const res = await fetch(gateUrl('/token'), {
    method: 'POST',
    body: new URLSearchParams(body),
    headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
  });
  return { status: res.status, body: await res.json() };
}

async function codeToken() {
  const p = pkce();
  const code = await authorize(p);
  const r = await token({
    grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: p.verifier,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}

const mcp = (access, { method = 'POST', body = '{"jsonrpc":"2.0","id":1,"method":"tools/call"}', session = 'live' } = {}) =>
  fetch(gateUrl('/mcp'), {
    method,
    body: method === 'GET' || method === 'DELETE' ? undefined : body,
    headers: {
      authorization: `Bearer ${access}`,
      'content-type': 'application/json',
      'mcp-session-id': session,
    },
  });

test('metadata advertises the refresh grant', async () => {
  const md = await (await fetch(gateUrl('/.well-known/oauth-authorization-server'))).json();
  assert.deepEqual(md.grant_types_supported, ['authorization_code', 'refresh_token']);
  assert.equal(md.token_endpoint, gateUrl('/token'));
});

test('the connector name is the displayName, escaped on the approval page', async () => {
  const meta = await (await fetch(gateUrl('/.well-known/oauth-protected-resource'))).json();
  assert.equal(meta.resource_name, 'my project <x>');
  assert.equal(meta.resource, gateUrl('/mcp'));

  const q = new URLSearchParams({
    response_type: 'code', client_id: CREDS.clientId, redirect_uri: redirectUri, state: 'st', scope: 'mcp',
  });
  const page = await (await fetch(`${gateUrl('/authorize')}?${q}`)).text();
  assert.match(page, /<title>my project &lt;x&gt; へのアクセス許可<\/title>/);
  assert.match(page, /<h1>my project &lt;x&gt; へのアクセス許可<\/h1>/);
  assert.ok(!page.includes('<x>'), 'the name must not reach the page as HTML');

  assert.match(await (await fetch(gateUrl('/'))).text(), /^my project <x>: MCP endpoint is \/mcp$/);
});

test('authorization_code keeps expires_in at accessTokenTtl', async () => {
  const t = await codeToken();
  assert.equal(t.expires_in, ACCESS_TTL);
  assert.equal(t.token_type, 'Bearer');
  assert.ok(t.refresh_token, 'a refresh token is issued');
});

test('refresh_token rotates both tokens', async () => {
  const first = await codeToken();
  const r = await token({ grant_type: 'refresh_token', refresh_token: first.refresh_token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.notEqual(r.body.access_token, first.access_token);
  assert.notEqual(r.body.refresh_token, first.refresh_token);
  assert.equal(r.body.expires_in, ACCESS_TTL);

  const reused = await token({ grant_type: 'refresh_token', refresh_token: first.refresh_token });
  assert.equal(reused.status, 400);
  assert.equal(reused.body.error, 'invalid_grant');
});

test('401 carries WWW-Authenticate with resource_metadata', async () => {
  const res = await mcp('not-a-token');
  assert.equal(res.status, 401);
  const header = res.headers.get('www-authenticate');
  assert.match(header, /^Bearer /);
  assert.match(header, /error="invalid_token"/);
  assert.match(header, /resource_metadata="[^"]*\/\.well-known\/oauth-protected-resource\/mcp"/);
  assert.match(header, /scope="mcp"/);
  assert.match(res.headers.get('cache-control'), /no-transform/);

  const anonymous = await fetch(gateUrl('/mcp'), { method: 'POST', body: '{}' });
  assert.equal(anonymous.status, 401);
  assert.doesNotMatch(anonymous.headers.get('www-authenticate'), /error=/);
});

test('an authenticated call is proxied with no-transform and no-store', async () => {
  const t = await codeToken();
  const res = await mcp(t.access_token);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('cache-control'), /no-store/);
  assert.match(res.headers.get('cache-control'), /no-transform/);
  assert.equal((await res.json()).result.ok, true);
});

test('SSE headers forbid caching and the idle stream gets keepalive comments', async () => {
  const t = await codeToken();
  const res = await mcp(t.access_token, { method: 'GET' });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  assert.equal(res.headers.get('cache-control'), 'no-cache, no-transform');
  assert.equal(res.headers.get('x-accel-buffering'), 'no');

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let seen = '';
  let keepalives = 0;
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline && keepalives < 2) {
    const { value, done } = await reader.read();
    if (done) break;
    seen += decoder.decode(value, { stream: true });
    keepalives = (seen.match(/: keepalive\n\n/g) || []).length;
  }
  await reader.cancel();
  assert.match(seen, /^: keepalive\n\n$/m, `no keepalive in ${JSON.stringify(seen)}`);
  assert.ok(keepalives >= 2, `keepalive must repeat on an idle stream, got ${keepalives}`);
});

test('a session used for longer than the token lifetime keeps working', async () => {
  const t = await codeToken();
  // Used token: each call within the last half-life renews it, so it outlives
  // ACCESS_TTL (+ grace) as long as the session stays active.
  for (const wait of [1000, 1000, 1000, 1000]) {
    await sleep(wait);
    const res = await mcp(t.access_token);
    assert.equal(res.status, 200, `the session was cut after ${ACCESS_TTL}s`);
  }
  // Untouched token: gone once ACCESS_TTL + grace have passed.
  const other = await codeToken();
  await sleep((ACCESS_TTL + ACCESS_TTL + 1) * 1000);
  const dead = await mcp(other.access_token);
  assert.equal(dead.status, 401);
  assert.equal((await dead.json()).error, 'invalid_token');
});

test('a slow tool call streams keepalives and still delivers its result', async () => {
  const t = await codeToken();
  // The stub answers this POST as SSE and writes the result 1.5s later: long
  // enough for the gate to have sent a keepalive comment in between.
  const res = await mcp(t.access_token, {
    body: '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"stream-me-slow"}}',
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  assert.equal(res.headers.get('cache-control'), 'no-cache, no-transform');

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let seen = '';
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && !seen.includes('"late"')) {
    const { value, done } = await reader.read();
    if (done) break;
    seen += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  assert.match(seen, /: keepalive/, 'no keepalive before the result');
  const data = seen.split('\n').find((l) => l.startsWith('data: '));
  assert.ok(data, `no data event in ${JSON.stringify(seen)}`);
  assert.equal(JSON.parse(data.slice(6)).late, true, 'the stream was not corrupted');
});

test('the gate logs why a call was refused, never the token', async () => {
  const t = await codeToken();
  await mcp(t.access_token);
  await mcp('never-issued');
  await sleep(100);
  assert.match(logs, /mcp: 401 POST \/mcp \(unknown token/);
  assert.match(logs, /SSE keepalive 1000ms/);
  assert.ok(!logs.includes(t.access_token), 'the access token must not be logged');
  assert.ok(!logs.includes(CREDS.clientSecret), 'the client secret must not be logged');
  assert.ok(!logs.includes(CREDS.password), 'the password must not be logged');
});

test('an upstream 404 is passed on and explained in the log', async () => {
  const t = await codeToken();
  const res = await mcp(t.access_token, { session: 'gone' });
  assert.equal(res.status, 404);
  await sleep(100);
  assert.match(logs, /404 from SuperGateway: the MCP session is gone/);
});

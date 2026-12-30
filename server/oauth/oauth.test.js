import { once } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { auth, discoverOAuthMetadata } from '@modelcontextprotocol/sdk/client/auth.js';
import { createProvider } from './provider.js';
import { createApp } from '../app.js';
import { config } from '../config.js';
import { configureDatabase, closeDatabase, getDatabase } from '../db/database.js';
import { runMigrations } from '../db/migrate.js';

const issuer = 'https://fm.example';
const callback = 'https://chat.example/callback';
const password = 'temporary-test-password';
let server, local, client, location, tokens, info, verifier;
const fetchFn = (url, options) => {
  const target = new URL(url, issuer);
  expect(target.origin).toBe(issuer);
  return fetch(local + target.pathname + target.search, { redirect: 'manual', ...options });
};
const post = (url, data, headers = {}) => fetchFn(url, {
  method: 'POST', body: new URLSearchParams(data), headers: { Origin: issuer, ...headers },
});
const api = (path, token) => fetchFn(path, { headers: { Authorization: 'Bearer ' + token } });
const connect = authorizationCode => auth(client, { serverUrl: issuer + '/mcp', fetchFn, authorizationCode });
const original = { ...config };

beforeEach(async () => {
  vi.stubEnv('SESSION_SECRET', 'a'.repeat(40));
  vi.stubEnv('OAUTH_ALLOW_CHATGPT_DYNAMIC_REDIRECTS', 'false');
  vi.stubEnv('OAUTH_ISSUER', issuer);
  vi.stubEnv('OAUTH_REDIRECT_URIS', callback);
  Object.assign(config, { adminPassword: password, sessionSecret: 'a'.repeat(40), auditReadToken: 'legacy' });
  configureDatabase(':memory:');
  runMigrations();
  server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  local = 'http://127.0.0.1:' + server.address().port;
  tokens = info = undefined;
  client = {
    redirectUrl: callback, state: () => 'test-state',
    clientMetadata: { redirect_uris: [callback], token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] },
    clientInformation: () => info, saveClientInformation: v => { info = v; },
    tokens: () => tokens, saveTokens: v => { tokens = v; },
    codeVerifier: () => verifier, saveCodeVerifier: v => { verifier = v; },
    redirectToAuthorization: v => { location = v; },
  };
});
afterEach(() => {
  server.close();
  closeDatabase();
  Object.assign(config, original);
  vi.unstubAllEnvs();
});

async function prompt() {
  expect(await connect()).toBe('REDIRECT');
  const res = await fetchFn(location);
  expect(res.status).toBe(200);
  expect(res.headers.get('referrer-policy')).toBe('same-origin');
  const nonce = (await res.text()).match(/name="nonce" value="([^"]+)"/)[1];
  return { nonce, decision: 'allow', password };
}
async function authorize() {
  const res = await post('/oauth/authorize', await prompt());
  expect(res.status).toBe(303);
  const target = new URL(res.headers.get('location'));
  expect(target.searchParams.get('state')).toBe('test-state');
  return target.searchParams.get('code');
}

it('supports MCP SDK discovery, registration, PKCE, tools and refresh replay revocation', async () => {
  const challenge = await fetchFn('/mcp');
  expect(challenge.headers.get('www-authenticate')).toContain(issuer + '/.well-known/oauth-protected-resource/mcp');
  expect(await connect(await authorize())).toBe('AUTHORIZED');
  const old = tokens;
  const result = await fetchFn('/mcp', { method: 'POST', headers: {
    Authorization: 'Bearer ' + tokens.access_token, Accept: 'application/json, text/event-stream',
    'Content-Type': 'application/json',
  }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  const tools = await result.text();
  expect(tools).toContain('get_latest_financial_health');
  expect(tools).not.toContain('record_forecast_validation');
  expect((await api('/mcp/write', tokens.access_token)).status).toBeOneOf([401, 503]);
  expect((await api('/mcp', 'legacy')).status).toBe(405);
  expect(await connect()).toBe('AUTHORIZED');
  expect(tokens.refresh_token).not.toBe(old.refresh_token);
  expect((await api('/mcp', old.access_token)).status).toBe(401);
  expect((await api('/mcp', tokens.access_token)).status).toBe(405);
  const replay = await post('/oauth/token', { grant_type: 'refresh_token', client_id: info.client_id,
    refresh_token: old.refresh_token });
  expect(replay.status).toBe(400);
  expect((await api('/mcp', tokens.access_token)).status).toBe(401);
});

it('requires allowed redirects, S256, read scope, resource, origin and admin approval', async () => {
  const data = await prompt();
  for (const [key, value] of Object.entries({ redirect_uri: callback + '/evil', code_challenge_method: 'plain',
    scope: 'forecast:write', resource: issuer + '/mcp/write' })) {
    const url = new URL(location);
    url.searchParams.set(key, value);
    expect((await fetchFn(url)).status).toBe(400);
  }
  expect((await post('/oauth/authorize', data, { Origin: 'https://other.example' })).status).toBe(403);
  expect((await post('/oauth/authorize', { ...data, password: 'wrong' })).status).toBe(403);
  expect((await post('/oauth/authorize', data)).status).toBe(400);
  const denied = await post('/oauth/authorize', { ...await prompt(), decision: 'deny' });
  expect(denied.headers.get('location')).toContain('error=access_denied');
});

it('rejects incorrect proof, redirect, resource and replayed codes', async () => {
  const code = await authorize();
  const request = { code, grant_type: 'authorization_code', client_id: info.client_id,
    code_verifier: verifier, redirect_uri: callback };
  for (const change of [{ code_verifier: 'x'.repeat(43) }, { redirect_uri: callback + 'x' },
    { resource: issuer + '/mcp/write' }]) {
    expect((await post('/oauth/token', { ...request, ...change })).status).toBe(400);
  }
  await connect(code);
  expect((await post('/oauth/token', request)).status).toBe(400);
  expect((await api('/mcp', tokens.access_token)).status).toBe(401);
});

it('restricts connection history and supports admin revocation', async () => {
  await connect(await authorize());
  const path = '/oauth/connections';
  expect((await fetchFn(path)).status).toBe(401);
  const login = await fetchFn('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }) });
  const Cookie = login.headers.get('set-cookie').split(';')[0];
  expect(await (await fetchFn(path, { headers: { Cookie } })).text()).toContain(callback);
  expect((await post(path, { id: 'all' }, { Cookie, Origin: 'https://other.example' })).status).toBe(403);
  expect((await post(path, { id: 'all' }, { Cookie })).status).toBe(303);
  expect((await api('/mcp', tokens.access_token)).status).toBe(401);
});

it('expires access and honors client revocation', async () => {
  await connect(await authorize());
  getDatabase().exec('UPDATE oauth_grants SET access_until=0');
  expect((await api('/mcp', tokens.access_token)).status).toBe(401);
  await connect();
  expect((await post('/oauth/revoke', { client_id: info.client_id, token: tokens.refresh_token })).status).toBe(200);
  expect((await api('/mcp', tokens.access_token)).status).toBe(401);
});

it('rejects untrusted registrations and insecure configuration', async () => {
  const res = await fetchFn('/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...client.clientMetadata, redirect_uris: [callback + '/other'] }) });
  expect(res.status).toBe(400);
  vi.stubEnv('SESSION_SECRET', '');
  expect(() => createApp()).toThrow('OAuth requires');
  vi.stubEnv('SESSION_SECRET', config.sessionSecret);
  config.adminPassword = '';
  expect(() => createApp()).toThrow('OAuth requires');
});

it('keeps grants independent and enforces code, idle and absolute lifetimes', () => {
  let time = Date.now();
  const day = 86400000;
  const provider = createProvider(issuer, uri => uri === callback, () => time);
  const client = provider.clientsStore.registerClient({ client_id: 'one', redirect_uris: [callback],
    token_endpoint_auth_method: 'none' });
  const issue = () => provider.approve({ client_id: 'one', redirect_uri: callback, code_challenge: 'proof' });
  const exchange = code => provider.exchangeAuthorizationCode(client, code, undefined, callback);
  const refresh = pair => provider.exchangeRefreshToken(client, pair.refresh_token);
  const expired = issue();
  time += 60000;
  expect(() => exchange(expired)).toThrow();
  const first = exchange(issue());
  const second = exchange(issue());
  const idle = exchange(issue());
  provider.revokeToken(client, { token: first.access_token });
  expect(provider.accept(first.access_token)).toBe(false);
  expect(provider.accept(second.access_token)).toBeTruthy();
  let live = second;
  for (let i = 0; i < 4; i++) {
    time += 20 * day;
    live = refresh(live);
  }
  expect(() => refresh(idle)).toThrow();
  time += 10 * day;
  expect(() => refresh(live)).toThrow();
});

it('binds code and refresh exchanges to one public client and forbids scope escalation', async () => {
  const code = await authorize();
  const other = await (await fetchFn('/oauth/register', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(client.clientMetadata) })).json();
  const exchange = { grant_type: 'authorization_code', code, redirect_uri: callback, code_verifier: verifier };
  expect((await post('/oauth/token', { ...exchange, client_id: other.client_id })).status).toBe(400);
  expect((await post('/oauth/token', { ...exchange, client_id: info.client_id, client_secret: 'unused' })).status).toBe(400);
  await connect(code);
  const refresh = { grant_type: 'refresh_token', client_id: info.client_id, refresh_token: tokens.refresh_token };
  for (const change of [{ client_id: other.client_id }, { scope: 'forecast:write' }, { scope: 'forecast:read forecast:write' }, { resource: issuer + '/mcp/write' }]) {
    expect((await post('/oauth/token', { ...refresh, ...change })).status).toBe(400);
  }
  expect((await api('/mcp', tokens.access_token)).status).toBe(405);
});

it('rejects absent Origin and keeps the management form usable with same-origin browser posts', async () => {
  const data = await prompt();
  const missing = await fetchFn('/oauth/authorize', { method: 'POST', body: new URLSearchParams(data) });
  expect(missing.status).toBe(403);
  expect((await post('/oauth/authorize', data, { Origin: 'null' })).status).toBe(403);
  expect((await post('/oauth/authorize', data)).status).toBe(303);
  expect((await fetchFn('/oauth/connections')).headers.get('referrer-policy')).toBe('same-origin');
});

it('discovers authorization metadata directly from the MCP URL without parsing the dashboard', async () => {
  const result = await discoverOAuthMetadata(issuer + '/mcp', {}, fetchFn);
  expect(result.issuer).toBe(issuer);
  expect(result.registration_endpoint).toBe(issuer + '/oauth/register');
  for (const path of ['/.well-known/openid-configuration', '/mcp/.well-known/openid-configuration',
    '/.well-known/oauth-authorization-server/unknown']) {
    expect((await fetchFn(path)).status).toBe(404);
  }
});

it('supports discovery preflights and exposes only the public challenge on MCP', async () => {
  for (const path of ['/mcp', '/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-authorization-server']) {
    const res = await fetchFn(path, { method: 'OPTIONS', headers: { Origin: 'https://chat.example',
      'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'mcp-protocol-version' } });
    expect(res.headers.get('access-control-allow-headers')).toMatch(/mcp-protocol-version/i);
  }
  const challenge = await fetchFn('/mcp');
  expect(challenge.headers.get('access-control-expose-headers')).toMatch(/www-authenticate/i);
  expect((await api('/mcp', 'legacy')).headers.has('access-control-allow-origin')).toBe(false);
  expect((await fetchFn('/mcp/write')).headers.has('access-control-allow-origin')).toBe(false);
});

it('shows only safe discovery details to authenticated admins', async () => {
  await fetchFn('/.well-known/oauth-authorization-server/mcp?state=private-value');
  const login = await fetchFn('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }) });
  const Cookie = login.headers.get('set-cookie').split(';')[0];
  for (const body of [
    { redirect_uris: [callback + '?private-value'], token_endpoint_auth_method: 'client_secret_post',
      scope: 'private-value', grant_types: ['private-value'], response_types: ['private-value'] },
    { redirect_uris: [callback] },
    { redirect_uris: 'private-value' },
    { token_endpoint_auth_method: 'none', redirect_uris: [
      'https://chatgpt.com/example/callback', 'https://platform.openai.com/test?private-value',
      'https://chatgpt.com.evil.example/private-value', 'https://private-value@chatgpt.com/test',
      'https://chatgpt.com/test#private-value',
    ] },
  ]) {
    const response = await fetchFn('/oauth/register', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    expect(response.status).toBe(400);
  }
  const history = await (await fetchFn('/oauth/connections', { headers: { Cookie } })).text();
  expect(history).toContain('200 GET /.well-known/oauth-authorization-server/mcp');
  for (const label of ['client_secret_post', 'redirect URI outside OAUTH_REDIRECT_URIS',
    'unsupported scope', 'unsupported grant_types', 'unsupported response_types',
    'token_endpoint_auth_method omitted', 'invalid JSON or client metadata format']) {
    expect(history).toContain(label);
  }
  expect(history).toContain('Unverified callback(s) — https://chatgpt.com/example/callback');
  expect(history).toContain('https://platform.openai.com/test [suffix hidden]');
  expect(history).not.toContain('evil.example');
  expect(history).not.toContain('private-value');
});

it('opts into rotating ChatGPT callbacks and binds each registration to its own URL', async () => {
  const first = 'https://chatgpt.com/connector/oauth/abcdef-gh_12';
  const second = 'https://chatgpt.com/connector/oauth/ABCDEF123456';
  const register = uri => fetchFn('/oauth/register', { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...client.clientMetadata, redirect_uris: [uri] }) });
  expect((await register(first)).status).toBe(400);
  server.close();
  vi.stubEnv('OAUTH_ALLOW_CHATGPT_DYNAMIC_REDIRECTS', 'true');
  server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  local = 'http://127.0.0.1:' + server.address().port;
  for (const uri of [first + '?x', first + '#x', first + '/', first + 'x', first.slice(0, -1),
    first.replace('https:', 'http:'), first.replace('.com', '.com.example'),
    first.replace('abcdef', 'abc%2F'), first.replace('connector', 'other')]) {
    expect((await register(uri)).status).toBe(400);
  }
  expect((await register(callback)).status).toBe(201);
  expect((await register(second)).status).toBe(201);
  client.redirectUrl = first;
  client.clientMetadata.redirect_uris = [first];
  await prompt();
  const swapped = new URL(location);
  swapped.searchParams.set('redirect_uri', second);
  expect((await fetchFn(swapped)).status).toBe(400);
  expect(await connect(await authorize())).toBe('AUTHORIZED');
});

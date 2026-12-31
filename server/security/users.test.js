import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { TOTP } from 'otpauth';
import { config } from '../config.js';
import { configureDatabase, closeDatabase, getDatabase } from '../db/database.js';
import { runMigrations } from '../db/migrate.js';
import { createApp } from '../app.js';
import { invite, session } from './accounts.js';
import { LunchMoneyService } from '../services/lunchMoneyService.js';
import { OperationalFundService } from '../services/operationalFundService.js';

const origin = 'https://finance.example';
const callback = 'https://client.example/return';
const password = 'test-only long unique passphrase';
let server, base;
const get = (path, Cookie = '') => fetch(base + path, { headers: { Cookie }, redirect: 'manual' });
const post = (path, data, Cookie = '', Origin = origin) => fetch(base + path, {
  method: 'POST', body: new URLSearchParams(data), headers: { Cookie, Origin }, redirect: 'manual',
});
const original = { ...config };
beforeEach(async () => {
  configureDatabase(':memory:');
  runMigrations();
  vi.stubEnv('FM_PUBLIC_ORIGIN', origin);
  vi.stubEnv('OAUTH_ISSUER', origin);
  vi.stubEnv('OAUTH_REDIRECT_URIS', callback);
  vi.stubEnv('SESSION_SECRET', 's'.repeat(40));
  Object.assign(config, { sessionSecret: process.env.SESSION_SECRET, adminPassword: '' });
  server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port;
});
afterEach(() => {
  server.close();
  closeDatabase();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  Object.assign(config, original);
});

async function activate(name, invitation) {
  const html = await (await post('/enroll', { invitation })).text();
  const secret = html.match(/<code>([^<]+)</)[1];
  const factor = html.match(/name="factor" value="([^"]+)"/)[1];
  const totp = new TOTP({ secret });
  const code = totp.generate();
  const result = await post('/activate', { invitation, password, factor, code });
  const codes = (await result.text()).match(/[a-f0-9]{24}/g);
  expect(codes).toHaveLength(8);
  const signIn = await post('/signin', { name, password, code: codes[0] });
  expect(signIn.status).toBe(303);
  expect(signIn.headers.get('set-cookie')).toContain('Secure');
  return { cookie: signIn.headers.get('set-cookie').split(';')[0], codes, code, totp };
}

it('requires enrollment, rejects legacy login and protects household data and reports', async () => {
  expect((await get('/')).headers.get('location')).toBe('/signin');
  expect((await get('/api/health')).status).toBe(200);
  expect((await get('/.well-known/oauth-authorization-server')).status).toBe(200);
  for (const path of ['/api/settings','/api/reporting/daily-highlight.pdf?view=household','/api/lunch-money/manual-accounts']) {
    expect((await get(path)).status).toBe(401);
  }
  expect((await post('/api/auth/login', { password })).status).toBe(401);
  const invitation = invite('owner', 'admin');
  const { cookie, codes, code } = await activate('owner', invitation);
  expect((await post('/enroll', { invitation })).status).toBe(403);
  for (const token of [code, codes[0]]) expect((await post('/signin', { name: 'owner', password, code: token })).status).toBe(401);
  expect((await get('/api/auth/status', cookie)).status).toBe(200);
  expect((await post('/security/invite', { name: 'alice' }, cookie, 'https://evil.example')).status).toBe(403);
  expect((await post('/signout', { all: 'yes' }, cookie)).status).toBe(303);
  expect((await get('/api/settings', cookie)).status).toBe(401);
  vi.stubEnv('FM_PUBLIC_ORIGIN', '');
  expect(() => createApp()).toThrow('Enrolled accounts');
});

it('uses all reserves for the model while sharing only available amounts and visible funds', async () => {
  const owner = await activate('owner', invite('owner', 'admin'));
  const response = await post('/security/invite', { name: 'alice', role: 'admin' }, owner.cookie);
  const invitation = (await response.text()).match(/<code>([^<]+)</)[1];
  const { cookie } = await activate('alice', invitation);
  expect(session(cookie.split('=')[1]).role).toBe('household');
  const manual = { key: 'manual:1', name: 'Cash', balance: 1000 };
  const plaid = { key: 'plaid:2', name: 'Checking', balance: 1000 };
  const lm = LunchMoneyService.prototype;
  vi.spyOn(lm, 'getManualAccounts').mockResolvedValue([manual]);
  vi.spyOn(lm, 'getPlaidAccounts').mockResolvedValue([plaid]);
  vi.spyOn(lm, 'getForecastLedger').mockImplementation(async (key, start, end, date) => ({
    account: key === manual.key ? manual : plaid, transactions: [], validation: { note: 'PRIVATE' }, date,
  }));
  vi.spyOn(lm, 'getRecurringData').mockResolvedValue({ events: [] });
  const funds = vi.spyOn(OperationalFundService.prototype, 'getProjection').mockImplementation(async (key, date) => ({
    currentFunds: [
      { name: 'Fuel', householdVisible: true, remainingCents: 5000, transactions: [{ description: 'PRIVATE' }] },
      { name: 'PRIVATE savings', householdVisible: false, remainingCents: 7000 },
      { name: 'PRIVATE reserve', householdVisible: true, fundType: 'reserved', remainingCents: 13000 },
    ], days: [{ date, totalReservedCents: 25000, funds: [], boundaryAnnotations: [] }],
  }));
  for (const key of [manual.key, plaid.key]) {
    const html = await (await get('/household?account=' + key, cookie)).text();
    for (const label of ['Cash', 'Checking', 'Fuel', '$750.00', '$50.00']) expect(html).toContain(label);
    expect(html).not.toMatch(/PRIVATE|\$250\.00|\$130\.00/);
    expect(funds).toHaveBeenLastCalledWith(key, expect.any(String), expect.any(String), { persist: false });
  }
  for (const path of ['/api/funds/projection?view=admin','/api/funds','/api/lunch-money/forecast-ledger',
    '/api/reporting/daily-highlight.pdf?view=household','/api/analytics/overview','/api/settings']) {
    expect((await get(path, cookie)).status).toBe(403);
  }
  for (const path of ['/api/funds', '/api/funds/1/archive', '/security/invite']) {
    expect((await post(path, {}, cookie)).status).toBe(403);
  }
  expect((await get('/oauth/connections', cookie)).status).toBe(401);
  await post('/security/member', { name: 'alice', action: 'disable' }, owner.cookie);
  expect((await get('/household', cookie)).headers.get('location')).toBe('/signin');
});

it('requires fresh owner MFA for OAuth even when a member presents valid credentials', async () => {
  const owner = await activate('owner', invite('owner', 'admin'));
  const member = await activate('alice', invite('alice', 'household'));
  const client = await (await fetch(base + '/oauth/register', { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ redirect_uris: [callback], token_endpoint_auth_method: 'none' }) })).json();
  const query = new URLSearchParams({ client_id: client.client_id, redirect_uri: callback,
    response_type: 'code', code_challenge_method: 'S256', code_challenge: 'a'.repeat(43), resource: origin + '/mcp' });
  const approve = async (name, code) => {
    const html = await (await get('/oauth/authorize?' + query)).text();
    const nonce = html.match(/name="nonce" value="([^"]+)"/)[1];
    return post('/oauth/authorize', { name, password, code, nonce, decision: 'allow' });
  };
  expect((await approve('alice', member.codes[1])).status).toBe(403);
  expect((await approve('owner', '')).status).toBe(403);
  expect((await approve('owner', owner.codes[1])).status).toBe(303);
  getDatabase().exec('UPDATE fm_sessions SET seen=0');
  expect((await get('/security', owner.cookie)).status).toBe(303);
});

it('requires a scoped grant and a separate owner confirmation for each MCP checkpoint', async () => {
  const owner = await activate('owner', invite('owner', 'admin'));
  const member = await activate('member', invite('member', 'household'));
  const scope = 'forecast:read forecast:write';
  const client = await (await fetch(base + '/oauth/register', { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope, redirect_uris: [callback], token_endpoint_auth_method: 'none' }) })).json();
  const verifier = 'a'.repeat(48);
  const query = new URLSearchParams({ client_id: client.client_id, scope, redirect_uri: callback,
    response_type: 'code', code_challenge_method: 'S256', resource: origin + '/mcp',
    code_challenge: createHash('sha256').update(verifier).digest('base64url') });
  const html = await (await get('/oauth/authorize?' + query)).text();
  expect(html).toContain('checkpoint requests');
  const nonce = html.match(/name="nonce" value="([^"]+)"/)[1];
  const approved = await post('/oauth/authorize', { name: 'owner', password, code: owner.codes[1], nonce, decision: 'allow' });
  const code = new URL(approved.headers.get('location')).searchParams.get('code');
  const initial = await (await post('/oauth/token', { client_id: client.client_id, grant_type: 'authorization_code',
    code, code_verifier: verifier, redirect_uri: callback })).json();
  expect(initial.scope).toBe(scope);
  const token = await (await post('/oauth/token', { client_id: client.client_id,
    grant_type: 'refresh_token', refresh_token: initial.refresh_token })).json();
  expect(token.scope).toBe(scope);
  const rpc = async (method, params) => {
    const response = await fetch(base + '/mcp', { method: 'POST', headers: {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      Authorization: 'Bearer ' + token.access_token },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    return JSON.parse((await response.text()).match(/data: (.*)/)[1]).result;
  };
  const tools = (await rpc('tools/list')).tools.map(t => t.name);
  expect(tools).toContain('record_forecast_validation');
  expect(tools).not.toContain('record_verified_clearance');
  const accountKey = 'plaid:1';
  const startDate = '2025-03-01';
  const verifiedFuture = [{ id: '8', date: '2025-03-03', cents: 525, alreadyIncluded: true,
    bankStatus: 'pending', evidence: '<script>Bank fixture</script>' }];
  const propose = async () => {
    const result = await rpc('tools/call', { name: 'record_forecast_validation', arguments: {
      accountKey, startDate, verifiedAt: '2025-03-02T12:00:00Z', workingBalanceCents: 12345,
      included: [{ id: '7', cents: -100 }], verifiedFuture, confirmedReconciled: true, reason: '<script>untrusted</script>' } });
    expect(result.structuredContent.result.saved).toBe(false);
    return new URL(result.structuredContent.result.reviewUrl).pathname;
  };
  const path = await propose();
  const save = { decision: 'save' };
  expect((await post(path, save)).status).toBe(401);
  expect((await post(path, save, member.cookie)).status).toBe(403);
  expect((await post(path, save, owner.cookie, 'https://other.example')).status).toBe(403);
  const review = await (await get(path, owner.cookie)).text();
  expect(review).toContain('123.45');
  expect(review).toContain('net 5.25');
  expect(review).toContain('LM #8');
  expect(review).toContain('&lt;script&gt;Bank fixture&lt;/script&gt;');
  expect(review).toContain('&lt;script&gt;');
  const db = getDatabase();
  const history = () => db.prepare('SELECT approved_by,oauth_grant_id FROM forecast_validations').all();
  expect(history()).toHaveLength(0);
  const lm = vi.spyOn(LunchMoneyService.prototype, 'getTransactions').mockResolvedValue([]);
  expect((await post(await propose(), save, owner.cookie)).status).toBe(409);
  expect(history()).toHaveLength(0);
  lm.mockResolvedValue([{ accountKey, date: startDate, transactionId: 7, amount: -1 },
    { accountKey, date: '2025-03-03', transactionId: 8, amount: 5.25 }]);
  expect((await post(path, save, owner.cookie)).status).toBe(200);
  expect((await post(path, save, owner.cookie)).status).toBe(410);
  const readback = await rpc('tools/call', { name: 'get_forecast_validation', arguments: { accountKey } });
  expect(readback.structuredContent.result).toMatchObject({
    workingBalanceCents: 12345, verifiedAt: '2025-03-02T12:00:00Z', baselineDay: '2025-03-02', verifiedFuture, verifiedFutureNetCents: 525,
    savedAt: expect.any(String), reason: '<script>untrusted</script>',
  });
  expect(history()).toEqual([{ approved_by: 'owner', oauth_grant_id: expect.any(String) }]);
  expect(await (await get('/security', owner.cookie)).text()).toContain('Approved OAuth checkpoint');
  const cancelled = await propose();
  expect((await post(cancelled, { decision: 'cancel' }, owner.cookie)).status).toBe(200);
  expect((await post(cancelled, save, owner.cookie)).status).toBe(410);
  const last = await propose();
  await post('/oauth/connections', { id: 'all' }, owner.cookie);
  expect((await post(last, save, owner.cookie)).status).toBe(410);
});

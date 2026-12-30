import { installCheckpoints } from './checkpoints.js';
import { authenticate } from '../security/accounts.js';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { clientRegistrationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/register.js';
import { tokenHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/token.js';
import { revocationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/revoke.js';
import { requireAdmin, tokensMatch } from '../auth.js';
import { config } from '../config.js';
import { OAuthClientMetadataSchema } from '@modelcontextprotocol/sdk/shared/auth.js';
import { createProvider, random, registrationIssues, scope, wantsWrite, writeScope } from './provider.js';
import { connections, consent } from './pages.js';

// Public registration is untrusted. Display only simple paths on known origins.
function registrationReason(client, allowed) {
  const issues = registrationIssues(client, allowed);
  const callbacks = client.redirect_uris;
  if (callbacks.length <= 10) {
    const rejected = callbacks.filter(uri => !allowed(uri)).map(uri => {
      const match = uri.length <= 512 && uri.match(
        /^https:\/\/(?:chatgpt\.com|(?:chat|platform|auth|admin)\.openai\.com)\/[a-zA-Z0-9_./-]{0,180}(?=[?#]|$)/
      );
      if (!match || new URL(match[0]).href !== match[0]) return '[hidden]';
      return match[0] + (uri === match[0] ? '' : ' [suffix hidden]');
    });
    if (rejected.length) issues.push('Unverified callback(s) — ' + [...new Set(rejected)].join(', '));
  }
  return issues.join(', ') || 'registration request rejected';
}

export function installOAuth(app, multiUser = false) {
  const issuer = process.env.OAUTH_ISSUER;
  if (!issuer) return;
  const dynamic = process.env.OAUTH_ALLOW_CHATGPT_DYNAMIC_REDIRECTS === 'true';
  const list = process.env.OAUTH_REDIRECT_URIS || '';
  const redirects = list ? list.split(',').map(s => s.trim()) : [];
  const allowed = uri => redirects.includes(uri) ||
    (dynamic && typeof uri === 'string' && /^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]{12}$/.test(uri));
  if ((!multiUser && (!config.adminPassword.trim() || config.adminPassword === 'change-this-password')) ||
      !process.env.SESSION_SECRET || config.sessionSecret.trim().length < 32 || config.sessionSecret === 'replace-with-a-long-random-value' ||
      new URL(issuer).origin !== issuer || !issuer.startsWith('https://') ||
      (!dynamic && !redirects.length) || redirects.some(uri => !uri.startsWith('https://') || new URL(uri).username ||
        new URL(uri).password || new URL(uri).href !== uri || /[?#]/.test(uri))) {
    throw new Error('OAuth requires admin credentials, HTTPS origin and exact HTTPS callback URLs');
  }

  const provider = createProvider(issuer, allowed);
  const supported = multiUser ? [scope, writeScope] : [scope];
  const resource = issuer + '/mcp';
  const metadata = issuer + '/.well-known/oauth-protected-resource/mcp';
  const grants = ['authorization_code', 'refresh_token'];
  const resources = ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource'];
  const servers = ['/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/mcp'];
  const probes = ['/mcp', ...resources, ...servers, '/.well-known/openid-configuration',
    '/.well-known/openid-configuration/mcp', '/mcp/.well-known/openid-configuration',
    '/oauth/register', '/oauth/authorize', '/oauth/token'];
  // Bounded, process-local diagnostics. Never retain bodies or raw error messages.
  const activity = [];
  app.all(probes, (req, res, next) => {
    const path = probes.find(item => item === req.path.toLowerCase().replace(/\/$/, ''));
    const method = req.method;
    if (path && ['OPTIONS', 'HEAD', 'GET', 'POST'].includes(method)) {
      res.once('finish', () => {
        if (path === '/mcp' && method !== 'OPTIONS' && res.statusCode !== 401) return;
        let reason;
        if (path === '/oauth/register' && method === 'POST' && res.statusCode === 400) {
          const parsed = OAuthClientMetadataSchema.safeParse(req.body);
          reason = parsed.success
            ? registrationReason(parsed.data, allowed)
            : 'invalid JSON or client metadata format';
        }
        activity.unshift({ time: Date.now(), method, path, status: res.statusCode, reason });
        activity.length = Math.min(activity.length, 20);
      });
    }
    next();
  });

  app.options(['/mcp', ...resources, ...servers], (req, res) => res.set({
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': req.path.startsWith('/mcp') ? 'GET, HEAD, POST, OPTIONS' : 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Accept, Content-Type, MCP-Protocol-Version',
  }).sendStatus(204));

  app.get(resources, (req, res) => res.set('Access-Control-Allow-Origin', '*').json({
      resource, authorization_servers: [issuer], scopes_supported: supported, bearer_methods_supported: ['header'],
    }));
  app.get(servers, (req, res) =>
    res.set('Access-Control-Allow-Origin', '*').json({
      issuer, authorization_endpoint: issuer + '/oauth/authorize', token_endpoint: issuer + '/oauth/token',
      registration_endpoint: issuer + '/oauth/register', revocation_endpoint: issuer + '/oauth/revoke',
      token_endpoint_auth_methods_supported: ['none'], revocation_endpoint_auth_methods_supported: ['none'],
      scopes_supported: supported, response_types_supported: ['code'], grant_types_supported: grants,
      code_challenge_methods_supported: ['S256'],
    }));

  // Unknown discovery paths must never fall through to the SPA's HTTP 200 HTML.
  app.all(/^\/(?:mcp\/)?\.well-known\/(?:oauth-|openid-configuration)/i, (req, res) =>
    res.set('Access-Control-Allow-Origin', '*').status(404).json({ error: 'Metadata unavailable' }));

  app.use('/oauth', (req, res, next) => {
    // no-referrer makes Chromium send Origin: null on same-site form submissions.
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'" });
    next();
  });
  app.use('/oauth/register', clientRegistrationHandler({ clientsStore: provider.clientsStore }));
  const form = express.urlencoded({ extended: false, limit: '8kb' });
  const endpoint = (req, res, next) => {
    if (req.method === 'POST' && (req.headers.authorization !== undefined || req.body?.client_secret !== undefined ||
        !req.is('application/x-www-form-urlencoded') || !req.body ||
        (req.body.resource !== undefined && req.body.resource !== resource) ||
        (req.body.grant_type === 'authorization_code' && !/^[\w.~_-]{43,128}$/.test(req.body.code_verifier)))) {
      return res.status(400).json({ error: 'invalid_request' });
    }
    next();
  };
  app.use('/oauth/token', form, endpoint, tokenHandler({ provider }));
  app.use('/oauth/revoke', form, endpoint, revocationHandler({ provider }));

  // Single-instance deployment. Pending consent disappears on restart or after five minutes.
  const pending = new Map();
  const limit = max => rateLimit({ windowMs: 60000, limit: max });
  app.use('/api/auth/login', limit(10));
  app.get('/oauth/authorize', limit(30), (req, res) => {
    const q = req.query;
    if (q.request !== undefined || q.request_uri !== undefined || q.response_mode && q.response_mode !== 'query' ||
        Object.values(q).some(v => typeof v !== 'string') ||
        !provider.clientsStore.getClient(q.client_id || '')?.redirect_uris.includes(q.redirect_uri) ||
        q.response_type !== 'code' || q.code_challenge_method !== 'S256' ||
        !/^[\w-]{43}$/.test(q.code_challenge) || q.resource !== resource ||
        (q.scope !== undefined && q.scope !== scope && !(multiUser && wantsWrite(q.scope)))) {
      return res.status(400).json({ error: 'invalid_request' });
    }
    for (const [key, value] of pending) if (value.until <= Date.now()) pending.delete(key);
    if (pending.size >= 500) return res.sendStatus(429);
    const nonce = random();
    pending.set(nonce, { q, until: Date.now() + 300000 });
    res.send(consent(q.redirect_uri, nonce, multiUser, wantsWrite(q.scope)));
  });
  const sameOrigin = (req, res, next) => req.get('Origin') === issuer ? next() : res.sendStatus(403);
  app.post('/oauth/authorize', limit(10), sameOrigin, form, async (req, res) => {
    const { nonce, decision, password } = req.body || {};
    const item = pending.get(nonce);
    pending.delete(nonce);
    if (!item || item.until <= Date.now()) return res.sendStatus(400);
    const { q } = item;
    const target = new URL(q.redirect_uri);
    if (q.state !== undefined) target.searchParams.set('state', q.state);
    if (decision === 'deny') target.searchParams.set('error', 'access_denied');
    else {
      const approved = decision === 'allow' && (multiUser ? await authenticate(req.body, true) :
        typeof password === 'string' && tokensMatch(password, config.adminPassword));
      if (!approved) {
        return res.status(403).send('Approval failed. Restart the connection to try again.');
      }
      target.searchParams.set('code', provider.approve(q, wantsWrite(q.scope) ? approved : null));
    }
    res.redirect(303, target.href);
  });

  const propose = multiUser && installCheckpoints(app, issuer, sameOrigin, form);
  app.get('/oauth/connections', requireAdmin, (req, res) => res.send(connections(provider.history(), activity.filter(event => Date.now() - event.time < 600000))));
  app.post('/oauth/connections', requireAdmin, sameOrigin, form, (req, res) => {
    if (typeof req.body?.id !== 'string') return res.sendStatus(400);
    provider.revoke(req.body.id, 'Admin revoked');
    res.redirect(303, '/oauth/connections');
  });

  return (req, res, next) => {
    const token = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '')?.[1];
    if (token && config.auditReadToken && tokensMatch(token, config.auditReadToken)) return next();
    const grant = token && provider.accept(token);
    if (grant) {
      if (propose && grant.checkpoint_admin) req.proposeCheckpoint = input => propose(grant, input);
      return next();
    }
    res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'WWW-Authenticate',
      'Cache-Control': 'no-store' });
    res.set('WWW-Authenticate', `Bearer resource_metadata="${metadata}", scope="${scope}"`);
    return res.status(401).json({ error: 'Read authorization required' });
  };
}

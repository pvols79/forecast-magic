import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { Secret } from 'otpauth';
import { config } from '../config.js';
import { getDatabase, withTransaction } from '../db/database.js';
import { page, escape } from '../oauth/pages.js';
import { authenticate, digest, enroll, invite, lookup, seal, session, startSession, username, event } from './accounts.js';
import { household } from './household.js';

const cookie = '__Host-fm_session';
const options = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' };
const form = express.urlencoded({ extended: false, limit: '4kb' });
const codeInput = '<label>Authenticator or recovery code<input name="code" autocomplete="one-time-code" required></label>';
const login = () => page('Sign in', `<form method="post" action="/signin">
  <label>Username<input autocomplete="username" name="name" required></label>
  <label>Password<input type="password" name="password" autocomplete="current-password" required></label>
  ${codeInput}<button class="primary">Sign in</button></form><p><a href="/enroll">Activate your account</a></p>`);
const invitationForm = () => page('Activate your account', `<form method="post" action="/enroll">
  <label>Private invitation code<input name="invitation" autocomplete="off" required></label>
  <button class="primary">Continue</button></form>`);

function securityPage(user) {
  const db = getDatabase();
  const roster = user.role === 'admin' ? `
    <h2>Household users</h2><p>Members can choose any account and see available amounts and shared funds.</p>
    <form action="/security/invite" method="post">
    <label>Username<input name="name" pattern="[a-z0-9][a-z0-9_\\-]{1,31}" required></label>
    <button>Invite household member</button></form>
    ${db.prepare("SELECT name,disabled,deadline FROM fm_users WHERE role='household'").all().map(row =>
    `<article>${escape(row.name)} · ${row.disabled ? 'Disabled' : row.deadline ? 'Invitation pending' : 'Active'}
      <form action="/security/member" method="post"><input type="hidden" name="name" value="${escape(row.name)}">
      ${row.disabled ? '' : '<button name="action" value="disable">Disable</button>'}
      <button name="action" value="reset">Reset and reissue invitation</button></form></article>`).join('')}` : '';
  const sessions = db.prepare('SELECT started, seen FROM fm_sessions WHERE name=? AND started>? AND seen>?')
    .all(user.name, Date.now() - 43200000, Date.now() - 1800000);
  const events = db.prepare('SELECT * FROM fm_events WHERE name=? ORDER BY rowid DESC LIMIT 12').all(user.name);
  return page('Account security', `<a href="/">Dashboard</a> · ${escape(user.name)} · ${user.role}
    <h2>Active sessions</h2>
    ${sessions.map(s => `<p>Last used ${new Date(s.seen).toUTCString()}</p>`).join('')}
    <form action="/signout" method="post"><button>Sign out</button>
    <button name="all" value="yes">Sign out everywhere</button></form>${roster}
    <h2>Recent activity</h2>${events.map(e => `<p>${escape(e.event)} · ${new Date(e.created).toUTCString()}</p>`).join('')}`);
}

function issue(res, name, reset) {
  if (!username(name)) return res.status(400).send('Use 2–32 lowercase letters, digits, hyphens or underscores.');
  const row = getDatabase().prepare('SELECT role FROM fm_users WHERE name=?').get(name);
  if (reset ? row?.role !== 'household' : row) return res.sendStatus(409);
  const token = invite(name, 'household', reset);
  return res.send(page('Invitation for ' + escape(name), `<p>Share this single-use code privately.
    It expires in 30 minutes. The recipient enters it at <a href="/enroll">/enroll</a>.</p>
    <code>${token}</code><p><a href="/security">Back to account security</a></p>`));
}

export function installSecurity(app) {
  const origin = process.env.FM_PUBLIC_ORIGIN;
  const db = getDatabase();
  if (!origin) {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='fm_users'").get() &&
        db.prepare('SELECT 1 FROM fm_users LIMIT 1').get()) throw new Error('Enrolled accounts require FM_PUBLIC_ORIGIN');
    return false;
  }
  if (!origin.startsWith('https://') || new URL(origin).origin !== origin ||
      (process.env.OAUTH_ISSUER && process.env.OAUTH_ISSUER !== origin) ||
      !process.env.SESSION_SECRET || config.sessionSecret.trim().length < 32 ||
      config.sessionSecret === 'replace-with-a-long-random-value') throw new Error('Check FM_PUBLIC_ORIGIN and SESSION_SECRET');
  const sameOrigin = (req, res, next) => req.get('Origin') === origin ? next() : res.sendStatus(403);
  const throttle = rateLimit({ windowMs: 60000, limit: 10 });
  app.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin', 'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; script-src 'self'" });
    const value = req.headers.cookie?.split(/;\s*/).find(c => c.startsWith(cookie + '='))?.slice(cookie.length + 1);
    req.user = session(value);
    req.sessionDigest = value && digest(value);
    req.isAdmin = req.user?.role === 'admin';
    next();
  });
  app.get('/signin', (req, res) => res.send(login()));
  app.post('/signin', sameOrigin, throttle, form, async (req, res) => {
    const name = await authenticate(req.body || {});
    if (!name) return res.status(401).send(page('Sign-in failed', '<p>Check your credentials and use a fresh code.</p><a href="/signin">Try again</a>'));
    res.cookie(cookie, startSession(name), { ...options, maxAge: 43200000 });
    res.redirect(303, '/');
  });
  app.get('/enroll', (req, res) => res.send(invitationForm()));
  app.post('/enroll', sameOrigin, throttle, form, (req, res) => {
    const invitation = req.body?.invitation;
    const user = lookup(invitation);
    if (!user) return res.sendStatus(403);
    const seed = new Secret({ size: 20 }).base32;
    res.send(page('Set up ' + escape(user.name), `<p>Add this setup key to your authenticator as a time-based code (SHA1, 6 digits, 30 seconds).</p>
      <code>${seed}</code><form method="post" action="/activate">
      <input type="hidden" name="invitation" value="${escape(invitation)}">
      <input type="hidden" name="factor" value="${seal(invitation, seed)}">
      <label>New password (16 or more characters)<input type="password" name="password" autocomplete="new-password" minlength="16" maxlength="256" required></label>
      ${codeInput}<button class="primary">Activate account</button></form>`));
  });
  app.post('/activate', sameOrigin, throttle, form, async (req, res) => {
    const codes = await enroll(req.body || {});
    if (!codes) return res.status(400).send(page('Activation failed', '<a href="/enroll">Start over with your invitation</a>'));
    res.send(page('Save your recovery codes', `<p>Each code replaces one authenticator code. Store these offline.</p>
      <code>${codes.join('<br>')}</code><p>Wait for a fresh authenticator code, then <a href="/signin">sign in</a>.</p>`));
  });

  // Machine routes have independent bearer guards. Only the JSON report accepts a reporting key.
  app.use((req, res, next) => {
    const path = req.path.toLowerCase().replace(/\/$/, '');
    if (/^\/(?:\.well-known\/|mcp(?:\/|$)|oauth\/)/.test(path) || path === '/api/health') return next();
    if (req.headers.authorization && (path.startsWith('/api/financial-audit/') ||
        path === '/api/duplicate-review/preflight' || path === '/api/reporting/daily-highlight')) {
      req.machine = true;
      req.isAdmin = false;
      return next();
    }
    if (!req.user) return path.startsWith('/api/') ? res.sendStatus(401) : res.redirect(303, '/signin');
    if (!['GET', 'HEAD'].includes(req.method)) return sameOrigin(req, res, next);
    next();
  });
  app.get('/security', (req, res) => res.send(securityPage(req.user)));
  app.post('/signout', form, (req, res) => {
    const db = getDatabase();
    if (req.body?.all === 'yes') db.prepare('DELETE FROM fm_sessions WHERE name=?').run(req.user.name);
    else db.prepare('DELETE FROM fm_sessions WHERE digest=?').run(req.sessionDigest);
    res.clearCookie(cookie, options).redirect(303, '/signin');
  });
  app.get('/household', rateLimit({ windowMs: 60000, limit: 30 }), async (req, res) => {
    try { await household(req, res); }
    catch { res.status(503).send(page('Forecast unavailable', '<a href="/security">Account security</a>')); }
  });
  app.get('/', (req, res, next) => req.isAdmin ? next() : res.redirect('/household'));
  app.post('/security/invite', form, (req, res) => req.isAdmin ? issue(res, req.body?.name, false) : res.sendStatus(403));
  app.post('/security/member', form, (req, res) => {
    if (!req.isAdmin) return res.sendStatus(403);
    const { name, action } = req.body || {};
    if (action === 'reset') return issue(res, name, true);
    if (!username(name) || action !== 'disable') return res.sendStatus(400);
    withTransaction(db => {
      const changed = db.prepare("UPDATE fm_users SET disabled=1, invitation=NULL WHERE name=? AND role='household'").run(name);
      if (changed.changes) {
        db.prepare('DELETE FROM fm_sessions WHERE name=?').run(name);
        event(name, 'Disabled');
      }
    });
    res.redirect(303, '/security');
  });
  app.post('/api/auth/login', (req, res) => res.sendStatus(403));
  app.delete('/api/auth/logout', (req, res) => {
    if (req.sessionDigest) db.prepare('DELETE FROM fm_sessions WHERE digest=?').run(req.sessionDigest);
    res.clearCookie(cookie, options).sendStatus(204);
  });
  app.use('/api', (req, res, next) => {
    if (req.isAdmin || req.path.toLowerCase().replace(/\/$/, '') === '/health') return next();
    if (req.machine) return next();
    res.sendStatus(403);
  });
  return true;
}

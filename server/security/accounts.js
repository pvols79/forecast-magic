import crypto from 'node:crypto';
import { hash, verify, Algorithm } from '@node-rs/argon2';
import { TOTP, Secret } from 'otpauth';
import { config } from '../config.js';
import { getDatabase, withTransaction } from '../db/database.js';

export const digest = text => crypto.createHash('sha256').update(text).digest('hex');
const random = () => crypto.randomBytes(32).toString('base64url');
export const username = name => typeof name === 'string' && /^[a-z0-9][a-z0-9_-]{1,31}$/.test(name);
const key = () => crypto.createHmac('sha256', config.sessionSecret).update('fm-totp-v1').digest();

export function seal(name, seed) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(name));
  const body = Buffer.concat([cipher.update(seed), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

function unseal(name, factor) {
  const data = Buffer.from(factor, 'base64url');
  const cipher = crypto.createDecipheriv('aes-256-gcm', key(), data.subarray(0, 12));
  cipher.setAAD(Buffer.from(name));
  cipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString();
}

export function event(name, message) {
  const db = getDatabase();
  db.prepare('INSERT INTO fm_events VALUES (?,?,?)').run(name, message, Date.now());
  db.exec('DELETE FROM fm_events WHERE rowid <= (SELECT max(rowid)-500 FROM fm_events)');
}

export function invite(name, role, reset = false) {
  if (!username(name)) throw new Error('Use 2–32 lowercase letters, digits, hyphens or underscores. Start with a letter or digit.');
  const token = random();
  withTransaction(db => {
    const current = db.prepare('SELECT role FROM fm_users WHERE name=?').get(name);
    if (current && (!reset || current.role !== role)) throw new Error('Account already exists');
    if (current) {
      db.prepare('DELETE FROM fm_users WHERE name=?').run(name);
      if (role === 'admin') db.prepare("UPDATE oauth_grants SET revoked=?,reason='Owner reset' WHERE revoked IS NULL").run(Date.now());
    }
    db.prepare('INSERT INTO fm_users(name,role,invitation,deadline) VALUES(?,?,?,?)')
      .run(name, role, digest(token), Date.now() + 1800000);
    event(name, current ? 'Enrollment reset' : 'Invited');
  });
  return token;
}

export function lookup(token) {
  if (typeof token !== 'string') return;
  return getDatabase().prepare('SELECT name,role FROM fm_users WHERE invitation=? AND deadline>? AND disabled=0')
    .get(digest(token), Date.now());
}

function step(seed, token) {
  if (typeof token !== 'string' || !/^\d{6}$/.test(token)) return -1;
  const timestamp = Date.now();
  const delta = new TOTP({ secret: Secret.fromBase32(seed) }).validate({ token, timestamp, window: 1 });
  return delta === null ? -1 : Math.floor(timestamp / 30000) + delta;
}

export async function enroll({ invitation, factor, password, code }) {
  const user = lookup(invitation);
  if (!user || typeof password !== 'string' || password.length < 16 || password.length > 256) return;
  let counter;
  try { counter = step(unseal(invitation, factor), code); } catch { return; }
  if (counter < 0) return;
  const passwordHash = await hash(password, { algorithm: Algorithm.Argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
  const codes = Array.from({ length: 8 }, () => crypto.randomBytes(12).toString('hex'));
  return withTransaction(db => {
    if (!lookup(invitation)) return;
    db.prepare(`UPDATE fm_users SET password_hash=?,factor=?,last_step=?,invitation=NULL,deadline=NULL WHERE name=?`)
      .run(passwordHash, seal(user.name, unseal(invitation, factor)), counter, user.name);
    for (const value of codes) db.prepare('INSERT INTO fm_recovery VALUES (?,?)').run(digest(value), user.name);
    event(user.name, 'Enrollment complete');
    return codes;
  });
}

export async function authenticate({ name, password, code }, adminOnly = false) {
  if (!username(name) || typeof password !== 'string' || password.length > 256 || typeof code !== 'string') return;
  const user = getDatabase().prepare('SELECT * FROM fm_users WHERE name=? AND disabled=0').get(name);
  if (!user?.password_hash || !await verify(user.password_hash, password)) {
    if (user) event(name, 'Authentication failed');
    return;
  }
  return withTransaction(db => {
    const current = db.prepare('SELECT * FROM fm_users WHERE name=? AND disabled=0').get(name);
    if (current?.password_hash !== user.password_hash || (adminOnly && user.role !== 'admin')) return;
    const counter = step(unseal(name, user.factor), code);
    if (counter > current.last_step) db.prepare('UPDATE fm_users SET last_step=? WHERE name=?').run(counter, name);
    else if (!db.prepare('DELETE FROM fm_recovery WHERE name=? AND digest=?').run(name, digest(code)).changes) {
      event(name, 'Authentication failed');
      return;
    }
    event(name, adminOnly ? 'OAuth approved' : 'Signed in');
    return name;
  });
}

export function startSession(name) {
  const token = random();
  const now = Date.now();
  const db = getDatabase();
  db.prepare('DELETE FROM fm_sessions WHERE started<=? OR seen<=?').run(now - 43200000, now - 1800000);
  db.prepare('INSERT INTO fm_sessions VALUES (?,?,?,?)').run(digest(token), name, now, now);
  return token;
}

export function session(token) {
  if (!token) return;
  const now = Date.now();
  return getDatabase().prepare(`UPDATE fm_sessions SET seen=? WHERE digest=? AND started>? AND seen>?
    AND name IN (SELECT name FROM fm_users WHERE disabled=0)
    RETURNING name, (SELECT role FROM fm_users WHERE name=fm_sessions.name) AS role`)
    .get(now, digest(token), now - 43200000, now - 1800000);
}

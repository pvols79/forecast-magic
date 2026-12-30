import { createHash, randomBytes } from 'node:crypto';
import { InvalidGrantError, InvalidClientMetadataError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { getDatabase, withTransaction } from '../db/database.js';

export const scope = 'forecast:read';
export const writeScope = 'forecast:write';
export const both = scope + ' ' + writeScope;
export const wantsWrite = value => value === both || value === writeScope + ' ' + scope;
export const random = () => randomBytes(32).toString('base64url');
const hash = value => createHash('sha256').update(value).digest('hex');
const day = 86400000;
const invalid = () => { throw new InvalidGrantError('Invalid or expired grant'); };

// Only fixed labels may reach the admin activity feed.
export function registrationIssues(client, allowed) {
  const issues = [];
  const method = client.token_endpoint_auth_method;
  if (method !== 'none') {
    const label = ['client_secret_basic', 'client_secret_post'].includes(method)
      ? method : method === undefined ? 'omitted' : 'unsupported';
    issues.push('token_endpoint_auth_method ' + label + ' (requires none)');
  }
  const redirects = client.redirect_uris;
  if (!redirects.length || redirects.length > 10) issues.push('invalid redirect count');
  else if (redirects.some(uri => !allowed(uri))) {
    issues.push('redirect URI outside OAUTH_REDIRECT_URIS');
  }
  if (client.scope && client.scope !== scope && !wantsWrite(client.scope)) issues.push('unsupported scope');
  if (client.grant_types?.some(g => !['authorization_code', 'refresh_token'].includes(g))) issues.push('unsupported grant_types');
  if (client.response_types?.some(t => t !== 'code')) issues.push('unsupported response_types');
  return issues;
}

export function createProvider(issuer, validRedirect, now = Date.now) {
  const db = getDatabase();
  const resource = issuer + '/mcp';
  const clientsStore = {
    registerClient(client) {
      const redirects = client.redirect_uris;
      if (registrationIssues(client, validRedirect).length) {
        throw new InvalidClientMetadataError('Use a permitted redirect, public client and read scope');
      }
      withTransaction(() => {
        db.prepare('DELETE FROM oauth_grants WHERE created < ?').run(now() - 180 * day);
        db.prepare('DELETE FROM oauth_clients WHERE created < ? AND id NOT IN (SELECT client FROM oauth_grants)')
          .run(now() - 90 * day);
        db.prepare('INSERT INTO oauth_clients VALUES (?, ?, ?, ?)')
          .run(client.client_id, issuer, JSON.stringify(redirects), now());
      });
      return client;
    },
    getClient(id) {
      const row = db.prepare('SELECT * FROM oauth_clients WHERE id=? AND issuer=?').get(id, issuer);
      if (!row) return;
      return { client_id: id, redirect_uris: JSON.parse(row.redirects).filter(validRedirect) };
    },
  };

  function approve({ client_id, redirect_uri, code_challenge }, admin = null) {
    const code = random();
    db.prepare(`INSERT INTO oauth_grants (id, client, redirect, challenge, code_hash, created, checkpoint_admin)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(random(), client_id, redirect_uri, code_challenge, hash(code), now(), admin);
    return code;
  }

  function revoke(id, reason) {
    db.prepare('UPDATE oauth_grants SET revoked=?, reason=? WHERE revoked IS NULL AND (id=? OR ?=\'all\')')
      .run(now(), reason, id, id);
  }

  function rotate(grant) {
    const access = random();
    const refresh = random();
    const end = grant.created + 90 * day;
    const issued = now();
    const accessUntil = Math.min(issued + 1800000, end);
    db.prepare(`UPDATE oauth_grants SET access_hash=?, access_until=?, refresh_hash=?, refresh_until=?
      WHERE id=?`).run(hash(access), accessUntil, hash(refresh), Math.min(now() + 30 * day, end), grant.id);
    return { token_type: 'Bearer', scope: grant.checkpoint_admin ? both : scope, access_token: access, refresh_token: refresh,
      expires_in: Math.floor((accessUntil - issued) / 1000) };
  }

  function codeGrant(client, code) {
    const row = db.prepare('SELECT * FROM oauth_grants WHERE code_hash=? AND client=?')
      .get(hash(code), client.client_id);
    if (!row || row.revoked !== null || !validRedirect(row.redirect) || row.created + 60000 <= now()) invalid();
    return row;
  }

  return {
    clientsStore, approve, revoke,
    challengeForAuthorizationCode(client, code) {
      return codeGrant(client, code).challenge;
    },
    exchangeAuthorizationCode(client, code, verifier, redirect, audience) {
      // The SDK checks S256 before this call. Re-read under lock to prevent concurrent exchanges.
      const result = withTransaction(() => {
        const grant = codeGrant(client, code);
        if (redirect !== grant.redirect || (audience && audience.href !== resource)) invalid();
        if (grant.access_hash) return revoke(grant.id, 'Code reused');
        return rotate(grant);
      });
      return result || invalid();
    },
    exchangeRefreshToken(client, token, scopes, audience) {
      if (audience && audience.href !== resource) invalid();
      const digest = hash(token);
      const result = withTransaction(() => {
        const used = db.prepare(`SELECT id FROM oauth_used_refresh JOIN oauth_grants ON grant_id=id
          WHERE digest=? AND client=?`).get(digest, client.client_id);
        // Commit replay revocation before returning invalid_grant.
        if (used) return revoke(used.id, 'Refresh token reused');
        const grant = db.prepare('SELECT * FROM oauth_grants WHERE refresh_hash=? AND client=?')
          .get(digest, client.client_id);
        if (!grant || grant.revoked !== null || grant.refresh_until <= now() || !validRedirect(grant.redirect)) invalid();
        if (scopes && (grant.checkpoint_admin ? !wantsWrite(scopes.join(' ')) : scopes.join(' ') !== scope)) invalid();
        db.prepare('INSERT INTO oauth_used_refresh VALUES (?, ?)').run(digest, grant.id);
        return rotate(grant);
      });
      return result || invalid();
    },
    revokeToken(client, { token }) {
      const digest = hash(token);
      const grant = db.prepare('SELECT id FROM oauth_grants WHERE client=? AND (access_hash=? OR refresh_hash=?)')
        .get(client.client_id, digest, digest);
      if (grant) revoke(grant.id, 'Client revoked');
    },
    accept(token) {
      return withTransaction(() => {
        const grant = db.prepare(`SELECT g.id, checkpoint_admin, redirect FROM oauth_grants g JOIN oauth_clients c ON g.client=c.id
          WHERE access_hash=? AND access_until>? AND revoked IS NULL AND issuer=?`).get(hash(token), now(), issuer);
        if (!grant || !validRedirect(grant.redirect)) return false;
        db.prepare('UPDATE oauth_grants SET last_used=? WHERE id=?').run(now(), grant.id);
        return grant;
      });
    },
    history() {
      return db.prepare(`SELECT id, checkpoint_admin, redirect, created, last_used, revoked, reason,
        COALESCE(refresh_until, created+60000) AS expires FROM oauth_grants ORDER BY created DESC`).all();
    },
  };
}

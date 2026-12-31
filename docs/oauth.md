# Native OAuth for Forecast Magic


For an internet-facing dashboard, first enable [multi-user access](public-access.md). In that mode OAuth approval requires the owner username, password and a fresh second factor. The legacy ADMIN_PASSWORD is ignored.
OAuth lets an app read financial data after the administrator approves a connection.
Each approval creates an independent grant. The default scope, `forecast:read`, covers
the read tools on /mcp, including transaction detail and historical audit reads. Review the
tool list before enabling it. OAuth gives no access to REST, browser administration
or `/mcp/write`. Static keys remain valid and have a separate lifecycle.

## Reconcile through one ChatGPT connection

1. Back up SQLite and deploy migration 020. Existing grants remain read-only.
   With named accounts and MFA enabled, refresh OAuth discovery on the same
   `/mcp` connection. Select both `forecast:read` and `forecast:write` as default
   scopes and reconnect. Confirm the consent page mentions checkpoint requests.
   Refresh the tool list. Token refresh alone cannot upgrade an old grant.
2. After reconciling bank evidence, request `record_forecast_validation`.
   Include the account key, evidence start date, verification timestamp with zone,
   working balance in cents before reservations, reason, confirmedReconciled=true
   and all through-day transaction objects with string id and signed integer cents.
   Review [verified future transactions and resolutions](reconciliation_workflow.md) separately.
   Anyone sharing the grant can propose a checkpoint, including Hal.
3. Open the returned link in a browser signed in as the approving administrator.
   Review account, amount, dates, evidence note and transaction list. Cancel to
   test without writing. GET never saves. Only same-origin confirmation can save.
   Single-use links expire after ten minutes, restart, or grant revocation.
   One instance holds up to 50 pending requests. Reconcile again after a mismatch.
4. Confirming checks live transaction identities and amounts, then records the
   local forecast baseline, administrator and grant ID atomically. The owner
   remains responsible for verifying the bank balance. Check Recent activity and
   read back `get_forecast_validation`. Lunch Money and clearances stay unchanged.
   To disable, revoke the grant and reconnect with read access alone.

## Enable on a staging deployment first

1. Back up the SQLite volume with the application stopped or use a consistent
   SQLite backup. Migrations 018–020 apply on startup even with OAuth off.
2. In legacy mode set a unique strong `ADMIN_PASSWORD`. In both modes use a persistent, randomly generated
   `SESSION_SECRET` of at least 32 characters. Rotate any previously exposed read
   key and update existing clients. Keep all secrets out of version control.
3. Obtain the exact redirect URI from the client configuration or current provider
   documentation. Only trust callbacks controlled by the intended client. Configure
   the public HTTPS origin without a trailing slash and a comma-separated allowlist.
   Replace both example domains below.

   ```dotenv
   OAUTH_ISSUER=https://forecast.example.com
   OAUTH_REDIRECT_URIS=https://client.example.com/oauth/callback
   ```

   Use canonical HTTPS URLs without wildcards, query strings, fragments or userinfo.
   Unknown callbacks are rejected before redirect. Never approve a URL just because
   it appeared in a registration request. For ChatGPT DCR, see the opt-in below.
   You can omit the static list when using only dynamic ChatGPT callbacks.
4. Use one application instance behind one trusted TLS proxy, as in the Nginx
   example. Preserve Host, Origin, Authorization, forwarded protocol and the real
   client IP. Restrict direct access to the application port. Forward
   `/.well-known/`, `/oauth/` and `/mcp` unchanged. Disable caching and avoid logging
   query strings, bodies, authorization headers, cookies and redirect locations.
   The application trusts one proxy hop for rate limiting. Add edge limits for
   internet-facing deployments.
5. Rebuild with `docker compose up -d --build forecast-magic`. Check startup logs.
   Invalid OAuth settings can prevent startup. Empty issuer disables the feature.

## Connect and verify

- Check `curl -i https://forecast.example.com/mcp` without credentials. Expect 401
  with a Bearer resource_metadata URL. Fetch that URL and
  `/.well-known/oauth-authorization-server`. Confirm the public origin and read scope.
- Add the public URL ending in `/mcp` in an OAuth-capable client. It must support
  public dynamic registration with token endpoint authentication method `none`,
  authorization code with S256 PKCE, and send the exact MCP resource on authorization.
  Omitting scopes defaults to read access. A supplied token request
  resource must match. Confidential clients, client metadata documents, loopback
  redirects and additional scopes are outside this release.
- Verify the callback on the consent page. Cancel once and confirm access is denied.
  Reconnect and enter the Forecast Magic admin password **only on your own origin**.
  Approval always requires the password, even with a dashboard session.
- List tools and run a read check against test data. Verify refresh after 30 minutes.
  Test ChatGPT, Hal and Codex separately with other integrations disabled. Record
  actual tool calls. The automated SDK test does not establish product support.
- In the admin dashboard open **Connected Applications** or visit
  `/oauth/connections` after signing in. Check the destination, grant ID prefix,
  approval time, last use and expiry. Revoke one grant, verify access fails and
  check an independent connection still works. Revoke all before ending the trial.
  Verify the existing static read and write clients independently.

## Protocol and operations

The installed Model Context Protocol SDK handles registration, token requests,
S256 verification and client revocation. Forecast Magic handles consent, grant
storage and resource authorization. Public client names are unverified, so the UI
identifies apps by their allowlisted callback. No third-party identity provider is required.

| Route | Function |
| --- | --- |
| GET /.well-known/oauth-protected-resource/mcp | Protected resource metadata, also available at the root discovery path |
| GET /.well-known/oauth-authorization-server | Issuer and endpoints |
| POST /oauth/register | Dynamic public client registration |
| GET and POST /oauth/authorize | Consent and password verification |
| POST /oauth/token | Exchange a code or rotate refresh credentials |
| POST /oauth/revoke | Revoke the grant using a current access or refresh token |
| GET and POST /oauth/connections | Admin history and revocation |

Pending connection approvals expire after five minutes or restart. Codes expire in 60 seconds.
SQLite stores only hashes of codes and bearer credentials. Refresh invalidates the
previous access token immediately. Serialize refresh requests. Reusing a spent
refresh token revokes that grant, as does replaying a redeemed code with valid
proof during its lifetime. Access lasts up to 30 minutes, refresh up to 30 days
idle, and grants up to 90 days from approval. History records approvals, last MCP
access and revocation reasons. Registration prunes grants older than 180 days and
unused client records older than 90 days. Rate limits and pending approvals are
in memory. Protect database backups as sensitive data.

## Rollback

Revoke all OAuth connections first, clear `OAUTH_ISSUER` and recreate the service.
Static authentication remains available. Disabling OAuth, changing the admin
password or removing a callback does not delete grants. Restoring an older backup
can restore previously revoked grants. Keep public access blocked until grants
have been revoked after such a restore. Retain migration 018 for future upgrades.

## Verification and reference material

Run `npm test -- server/oauth` for the isolated SDK client and SQLite tests.
Review against the [MCP authorization specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization),
[OpenAI Apps SDK authentication guide](https://developers.openai.com/apps-sdk/build/auth/),
[RFC 9700](https://www.rfc-editor.org/rfc/rfc9700) and
[RFC 9728](https://www.rfc-editor.org/rfc/rfc9728) when qualifying a live client.

## ChatGPT staging checklist

Treat the client callback and Forecast Magic resource as separate URLs. The resource
is the issuer plus `/mcp`. The callback is hosted by the client. Check the current
[OpenAI authentication guide](https://developers.openai.com/apps-sdk/build/auth/)
and the client setup screen before setting the allowlist.

For ChatGPT Dynamic Client Registration, set
`OAUTH_ALLOW_CHATGPT_DYNAMIC_REDIRECTS=true` in the service environment and
recreate the container. This defaults to false and supplements any exact static
callbacks. It trusts HTTPS paths on `chatgpt.com/connector/oauth/` with exactly
12 ASCII letters, digits, underscores or hyphens, based on the observed callback.
New setup attempts may use new IDs. No wildcard or per-attempt edit is needed.
Registration does not establish client identity. Approve only requests you
initiated. Authorization and code exchange still require the registered callback.
Turning this off blocks grants relying on dynamic callbacks after restart unless
also explicitly allowed. Revoke unwanted grants before changing the setting.

On an isolated staging server with synthetic data, check the following in order.

1. Confirm the trusted callback independently. Select exact callbacks or the ChatGPT rule above.
   Never automatically trust a URL submitted to public registration.
2. Check that the client discovers the issuer and posts to `/oauth/register`.
   Expect HTTP 201 for a public client with `token_endpoint_auth_method=none`.
   A 400 here warrants checking the callback list, requested scope, grant types
   and authentication method. A client requiring a secret needs a different flow.
3. Expect GET `/oauth/authorize` to return 200. Check the resource, S256 challenge,
   response type and scope if it returns 400. The consent POST must send the
   exact issuer as Origin and return 303. A proxy overriding Referrer-Policy
   with no-referrer can cause browsers to send a null Origin and trigger 403.
   Keep the Origin check enabled.
4. Expect POST `/oauth/token` to return 200, then verify a real tools/list call.
   Inspect method, path and status only. Never capture the raw requests in logs.

The local SDK and Chromium smoke tests cover the server side. Live ChatGPT read access was reported working. Checkpoint requests still need live verification.

## Troubleshoot automatic discovery

Enter the server URL ending in `/mcp` and select OAuth. Leave discovery automatic.
Sign in as admin and visit `/oauth/connections`. Retry discovery once and refresh
**Recent OAuth requests**. This shows the latest 20 matching events from the last
ten minutes for all clients, including unauthenticated probes. Only time, method,
a fixed path, response status and registration failure diagnostics are retained in memory. Restarting clears the list.

- A 401 on /mcp is the expected initial challenge. Metadata GETs should return 200.
  OPTIONS requests may precede them and return 204. Clients may cache or skip steps.
- Direct SDK lookup at /.well-known/oauth-authorization-server/mcp returns the
  same metadata as the root issuer. Unsupported OpenID discovery paths return 404
  so clients can continue fallback instead of parsing the dashboard as JSON.
- A POST to /oauth/register means a client reached registration. A 400 shows which
  checks failed. Compare callback mismatches with the client's documented redirect
  before changing the allowlist. For ChatGPT and selected OpenAI hosts, admins can see
  simple rejected callback paths. Other origins, credentials, query strings and
  fragments are hidden. Any caller can submit a path. Verify it independently.
  Never allow a truncated value or add wildcards.
- If no new entries appear, load /.well-known/oauth-protected-resource/mcp in
  your browser and refresh the admin page as a control. A new entry confirms the
  dashboard can see that request. No entries from a retry can indicate client caching,
  a different discovery path or an upstream issue. Do not relax callback validation.

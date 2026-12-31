# Public dashboard and household users

Keep DNS private until you verify access from an unauthenticated browser.
A deployment with an empty `FM_PUBLIC_ORIGIN` and no enrolled users still has
the original anonymous household view. OAuth alone does not protect it.

## Who sees what

One owner administers one shared Lunch Money connection. Each household member
has their own username, password, authenticator and recovery codes.

| Capability | Admin | Household |
| --- | --- | --- |
| Select any available manual or Plaid account | Yes | Yes |
| View daily available-to-spend forecasts for 1–36 months | Yes | Yes |
| View explicitly shared operating and sinking fund names and remaining amounts | Yes | Yes |
| Inspect private funds, reserved funds, ledger balances or transaction details | Yes | No |
| Edit any fund or change settings | Yes | No |
| Download detailed reports, invite members or grant OAuth access | Yes | No |

Household forecasts use the full ledger, recurring activity, adjustments and
all fund reserves. The server calculates the same available balance as the
dashboard. Only dates and available amounts appear in the chart and daily list.
Fund summaries use individual balances so a private child never increases the
displayed parent amount. Reserved-type funds remain private even if their
visibility flag is on. Mark any other sensitive funds and subfunds private.
The household page does not save fund checkpoints or allocations. The existing
forecast engine may update its ledger and recurring-event caches.

Someone who knows an account's real balance can estimate the difference from
available spending. Daily changes can also suggest upcoming activity. The view
hides details, but cannot prevent inference from the forecast itself. Only invite
people who may see all account names and available amounts.

## Upgrade while still private

1. Back up the persistent database and environment files. Keep a copy of the running
   image. Use a single trusted HTTPS proxy and restrict direct access to the
   application port. Forward the original Origin and Host and overwrite forwarded
   IP and protocol headers at the trusted edge. Enforce HTTPS and disable proxy
   caching. Keep passwords, request bodies, cookies and query strings out of logs.
2. Set `FM_PUBLIC_ORIGIN=https://forecast.quillofphil.com` in the **container
   environment** (replace the hostname as appropriate). Use the same exact origin
   as OAUTH_ISSUER if configured. No trailing slash. Use a persistent random
   SESSION_SECRET of at least 32 characters, backed up separately. A fresh value
   can be generated with `openssl rand -hex 32` before enrollment. Changing this
   secret invalidates authenticator encryption and requires new enrollment.
   The legacy ADMIN_PASSWORD no longer signs anyone in.
3. If a parent Compose project uses env_file, put the new setting there. If it
   lists environment keys explicitly, add FM_PUBLIC_ORIGIN to the service and
   supply its value via the parent project. Explicit entries override env_file.
   Build first, then recreate only Forecast Magic from the Compose directory.

   ```sh
   docker compose build forecast-magic &&
   docker compose up -d --no-deps forecast-magic
   docker compose exec forecast-magic printenv FM_PUBLIC_ORIGIN
   docker compose exec forecast-magic node server/security/invite.js phil
   ```

4. Check the printed origin. On that HTTPS site visit `/enroll` and enter the
   private code within 30 minutes. Never send it in a URL or screenshot. Add the
   displayed setup key to an authenticator as a time-based key (SHA1, 6 digits,
   30 seconds). Set a unique password of at least 16 characters, confirm with
   the current code and store the eight one-time recovery codes offline. Wait
   for a new code before signing in. Keep server and device clocks synchronized.
5. Open **Security** and invite a household user. Share only the invitation code
   privately. They complete the same process on their own device. Resetting a
   member immediately ends their sessions, clears their credentials and issues
   a new invitation. Disabling blocks both sign-in and any pending activation.
6. Test in a separate private window. Verify that / redirects to /signin and
   /api/settings returns 401. Sign in as a member and verify the account choices,
   available amounts, shared funds and a 403 at /api/funds. Use Household in the
   owner dashboard for a preview. Return via Dashboard. Check admin sign-in and
   your existing automations before changing DNS.
7. Rotate exposed bearer keys, including any shown in screenshots. Revoke old
   OAuth grants before publishing. These independent credentials remain valid
   across upgrades. Browser MFA does not protect a leaked bearer key. Keep
   /mcp/write and legacy clearance mutations restricted at the proxy to trusted integration
   networks whenever possible. Apply edge throttling and review public access rules.

## Recovery and operations

Passwords use Argon2id. TOTP keys are encrypted using a key derived from
SESSION_SECRET. Session tokens, invitation codes and recovery codes are hashed.
Sessions expire after 30 minutes idle or 12 hours total. Security shows recent
activity and allows signing out everywhere. Browser sign-out does not revoke
OAuth grants. OAuth consent requires fresh admin MFA even in an active session.

For a lost password, lost authenticator or expired first invitation, run the
following from a trusted server console, replacing phil with the existing username.
This immediately resets that user's credentials and sessions. An owner reset also
revokes all OAuth grants. Complete enrollment again.

```sh
docker compose exec forecast-magic node server/security/invite.js phil --reset
```

Migration 019 adds account, session, event and recovery tables. Once an account
exists, removing FM_PUBLIC_ORIGIN prevents startup instead of reopening the
legacy interface. Before rolling back to older code, block external access at
the proxy first. Older builds do not enforce household logins.

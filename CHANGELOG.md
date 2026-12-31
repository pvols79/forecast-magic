# Changelog

## Unreleased

### Native MCP OAuth and public access (PR #1)

- Connect ChatGPT to `/mcp` with [OAuth discovery](docs/oauth.md), dynamic registration, PKCE, rotating refresh tokens and admin revocation.
- Enable named accounts and MFA with `FM_PUBLIC_ORIGIN`. Household users can select accounts and view daily available amounts and shared funds. Private reserves affect the forecast without exposing the underlying ledger or fund details.
- Reauthorize with both `forecast:read` and `forecast:write` and refresh tools to request a balance checkpoint. Existing read grants remain read-only. An owner must confirm each proposed change in FM. Lunch Money stays unchanged.
- Updated runtime and development dependencies and removed an unused browser polyfill plugin.

### Breaking changes and upgrade

1. Stop automation calling `POST /api/financial-audit/runs`, the n8n and Capital One evidence upload and preview routes, or MCP `audit_run`. Reconcile bank files in chat using live LM reads. Historical reports remain available but may be stale. The personal reconciliation skill is distributed separately.
2. Back up SQLite and the persistent `SESSION_SECRET` separately. Startup applies migrations 018–020 for grants, users and checkpoint attribution. Preserve the existing data volume. Enrolled users need no new invitations.
3. Follow [public access setup](docs/public-access.md) before exposing the service. Both Compose templates now forward security and OAuth settings. Keep the origin and session secret stable. Static tokens beginning with `replace-with-` are disabled. Rotate exposed credentials.
4. Verify anonymous denial, household privacy, OAuth refresh and revocation. Cancel a checkpoint proposal before testing a real reconciled balance. Verify the result using `get_forecast_validation`.

Restrict public access before rollback. Older versions may allow anonymous access. Revoke grants before reverting. Restoring a matching database backup can revive credentials and lose subsequent changes.

### Forecast calculations

- Treat only explicitly pending or pending-tagged placeholders on Plaid accounts as opening adjustments.
- Avoid reapplying historical API-created transactions already represented by the synced account balance.
- Preserve unresolved manual/imported duplicates in the projection so data issues remain visible for review.

## 0.1.1 - Docker Runtime Fix

- Included the shared projection modules required by the reporting service in the production container image.

## 0.1.0 - Initial Forecast Magic Preview

- Migrated the Lunch Money integration from API v1 to API v2.
- Added normalized account and cash-flow event boundaries.
- Included actual, pending, future-dated, recurring, and missed recurring activity.
- Added Fund Allocations with Operating, Reserved, and Sinking types.
- Added Household and Admin presentations backed by persistent SQLite configuration.
- Added reusable financial analytics and a token-protected Daily Highlight API.
- Added standalone and shared-NGINX Docker deployment packages.
- Rebranded the independent application as Forecast Magic.

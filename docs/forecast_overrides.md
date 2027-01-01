# Forecast tools and recurring overrides

## Try a single occurrence

On the admin dashboard select the account, then **Recurring**. Move between months with the arrows or return to Today. Select a blue date or expected amount on an upcoming, unmatched occurrence. Enter a positive amount in the direction shown, a new date, both, or select Skip. Leave an unchanged field blank. Preview shows cumulative changes to the projected cash balance relative to the current plan. Save affects only that occurrence. A moved expense can free up cash temporarily even when the final difference is zero.

Editable original dates and destinations cover today through the next 366 days. The main chart still respects its selected horizon. Original account, recurring ID and original date identify the occurrence. On refresh the engine expands the schedule query to cover both dates and checks linked activity. This can add a Lunch Money transaction read when exceptions exist. A linked payment takes precedence. Unlinked transactions remain independent. Review matching in Lunch Money if a payment is missing its recurring link.

- **Overrides only** filters the month to edited occurrences. Filters use the effective date. An overdue unpaid expectation stays in the opening projection under existing overdue rules. A skip contributes nothing.
- **Needs Review** suspends an unsafe edit. Check the underlying definition before resetting or creating another exception. A date-only edit takes the live amount. A changed amount can invalidate an explicit amount replacement.
- A linked payment shows its date, amount and LM ID where available. **Restore** restores the current Lunch Money expectation. **History** includes earlier versions and reasons. A live forecast refresh records status transitions. Read-only previews and MCP forecast reads never publish a change.
- Monthly totals use the effective schedule month even when a linked payment posts on another day. Filters leave totals unchanged. Actual includes pending activity. Remaining includes future linked amounts and unpaid expectations. Skipped items contribute zero. Projected net combines actual and remaining recurring activity only.
- Use get_recurring_month or GET /api/v2/recurring/month with accountKey and an optional YYYY-MM month. The default follows the configured timezone. All money is in cents. Expense totals are positive magnitudes. Linked means LM reports a match but its posting status is unavailable. Scheduled indicates a future linked transaction.

Migration 025 adds an append-only SQLite version table. No Lunch Money mutation, allocation or bank entry is created by an override. The existing verified working balance remains independent. Back up SQLite before upgrading. An older build ignores exceptions, so compare balances after a rollback and preserve the database.

## MCP and HTTP validation

Both Compose files expose the following optional variables in the existing .env file. Restart with the existing Compose project after changing them.

    FM_MCP_FORECAST_READ=true
    FM_MCP_OVERRIDE_WRITE=false

The first flag adds forecast, inventory, scenario and override review tools to the existing authenticated /mcp endpoint. Enabling it grants existing authorized read clients access to full fund settings including private notes and exclusions. FM_MCP_ACCOUNTS optionally restricts these new tools to a comma-separated list such as plaid:1,manual:2. Empty permits all accounts. This filter does not change older audit tools. Refresh connector discovery after deployment.

The second flag exposes create_override, update_override and reset_override on /mcp/write to holders of the existing separate ingest credential. These operations save directly. Leave it off for dashboard-only edits. Never share the write credential with the read connector. Neither switch replaces existing OAuth or approval behavior.

Use the admin session at GET /api/v2/contracts for the current HTTP methods, paths, write classification and JSON input schemas generated from the MCP definitions. Use query strings for GET and JSON for POST/PUT. Amounts are signed integer cents. Validation errors require corrected inputs. On a stale revision, refresh and review again.

1. Use list_forecast_accounts then get_forecast. It calculates six months from the installation's local day before slicing. Review the sync time, opening source and warnings. An account without a verified baseline uses the synced balance and applicable adjustments.
2. Reuse runId on list_forecast_events, explain_forecast, find_cash_flow_shortfalls, get_fund_reservations, get_fund_projection and list_forecast_assumptions. Runs and inventory cursors expire in five minutes or on eviction or restart. Refresh after an account, day, credential, override or configuration change. Risk uses closing balances. Null recovery means no recovery inside the query window.
3. Use list_funds with detail=full and follow nextCursor until null. get_fund_configuration works for parents and children even when Lunch Money is offline. In projections, sum parent totals once. For individual fund effects select scope=own. Inactive state is unavailable, distinct from a zero balance.
4. Use run_forecast_scenario with the pinned runId. Supported changes are cash (date and amountCents), move (event id and date), resize (event id and amountCents), skip (event id) and allocation (fundId, from, through and amountCents). Use future dates in the horizon. A cash scenario is unrestricted. No database updates occur. Compare the base and trial troughs and ending difference.
5. Use list_overrides for current overrides, review flags and eligible occurrences. Each eligible occurrence includes the payee, recurring description and optional Lunch Money note. Use the ID for selection even when labels match. Pass originalCents as expectedCents on preview_override and the requested create or update. get_override_history returns prior revisions. Reset requires accountKey, id and revision.

## Cutover status

This is the additive first release. Existing dashboard and report adapters still use the same ledger and fund engines. Tool permissions here use the current installation credentials. The full 20-tool migration still needs dedicated grants, published daily history and variance, immutable configuration history, shared proposal review, and retirement of legacy endpoints after consumer migration. Interactive runs cannot establish historical predictions.

Reconciliation stays in ChatGPT with the personal skill. Keep MCP focused on forecast data, including override details and history. Preserve the data access and owner-approved checkpoint flow used in chat while retiring the old server audit workflow after checking dependencies. The separate legacy write connector still allows direct saves.

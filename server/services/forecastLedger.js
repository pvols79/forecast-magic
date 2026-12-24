import { getDatabase, withTransaction } from '../db/database.js';
import { observeLedger } from '../domain/forecastSnapshot.js';
import { getDateInTimezone } from '../domain/periods.js';

export function forecastStart(accountKey, start) {
  const snapshot = getDatabase().prepare('SELECT state FROM forecast_snapshots WHERE account_key=?').get(accountKey);
  return snapshot ? JSON.parse(snapshot.state).rows.reduce((date, row) =>
    row.tracked && !row.absorbed && row.date < date ? row.date : date, start) : start;
}

export function forecastLedger(account, transactions, anchor, timezone, observedAt, start) {
  const current = anchor === getDateInTimezone(new Date(), timezone || 'UTC');
  if (!current || !account.key.startsWith('plaid:')) return { transactions, account };
  return withTransaction(db => {
    const snapshot = db.prepare('SELECT * FROM forecast_snapshots WHERE account_key=?').get(account.key);
    const previous = snapshot && JSON.parse(snapshot.state);
    const { events, state } = observeLedger(account, transactions, anchor, previous, start);
    const older = snapshot && (snapshot.observed_at > observedAt ||
      Date.parse(previous.updated) > Date.parse(account.lastUpdated));
    if (!older) db.prepare('INSERT OR REPLACE INTO forecast_snapshots(account_key,observed_at,state) VALUES(?,?,?)')
      .run(account.key, observedAt, JSON.stringify(state));
    const review = db.prepare(`SELECT r.completed_at AS completedAt, r.revision != s.revision AS stale,
      json_extract(r.result_json,'$.reconciliation') AS verdict FROM reconciliation_workflow_runs r
      JOIN reconciliation_sessions s ON s.id=r.session_id WHERE s.account_key=? ORDER BY r.id DESC LIMIT 1`).get(account.key);
    return { account, transactions: events, balanceUncertain: Boolean(older || state.uncertain), gapCents: state.gapCents, review };
  });
}

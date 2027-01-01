import { rollForward } from '../domain/forecastBaseline.js';
import { getForecastValidation, loadBaseline } from './forecastValidationService.js';
import { getDatabase, withTransaction } from '../db/database.js';
import { observeLedger } from '../domain/forecastSnapshot.js';
import { getDateInTimezone } from '../domain/periods.js';

export function forecastEnd(accountKey, end) {
  return (loadBaseline(accountKey)?.verifiedFuture || []).reduce((last, item) => item.date > last ? item.date : last, end);
}

export function forecastStart(accountKey, start) {
  const base = loadBaseline(accountKey);
  if (base) return base.start < start ? base.start : start;
  const snapshot = getDatabase().prepare('SELECT state FROM forecast_snapshots WHERE account_key=?').get(accountKey);
  return snapshot ? JSON.parse(snapshot.state).rows.reduce((date, row) =>
    row.tracked && !row.absorbed && row.date < date ? row.date : date, start) : start;
}

export function forecastLedger(account, transactions, anchor, timezone, observedAt, start, persist = true) {
  const current = anchor === getDateInTimezone(new Date(), timezone || 'UTC');
  if (!current || !account.key.startsWith('plaid:')) return { transactions, account };
  return withTransaction(db => {
    const base = loadBaseline(account.key);
    if (base && anchor >= base.day) {
      const saved = getForecastValidation(account.key);
      if (start > base.start || observedAt < saved.savedAt) throw Error('A new baseline was saved. Refresh the forecast.');
      const { events, issues, verifiedFuture } = rollForward(base, transactions, anchor);
      const baseline = { day: base.day, verifiedAt: saved.verifiedAt, workingBalanceCents: saved.workingBalanceCents, issues, ...(verifiedFuture.length && { verifiedFuture }) };
      return { account: { ...account, baseline }, transactions: events, validation: baseline, balanceUncertain: issues.length > 0 };
    }
    const snapshot = db.prepare('SELECT * FROM forecast_snapshots WHERE account_key=?').get(account.key);
    const previous = snapshot && JSON.parse(snapshot.state);
    const { events, state } = observeLedger(account, transactions, anchor, previous, start);
    const older = snapshot && (snapshot.observed_at > observedAt ||
      Date.parse(previous.updated) > Date.parse(account.lastUpdated));
    if (persist && !older) db.prepare('INSERT OR REPLACE INTO forecast_snapshots(account_key,observed_at,state) VALUES(?,?,?)')
      .run(account.key, observedAt, JSON.stringify(state));
    const saved = getForecastValidation(account.key);
    const validation = saved && { verifiedAt: saved.verifiedAt, workingBalanceCents: saved.workingBalanceCents };
    return { account, transactions: events, balanceUncertain: Boolean(older || state.uncertain), gapCents: state.gapCents, validation };

  });
}

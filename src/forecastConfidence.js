import { balanceWalkthrough } from './forecastDetail.js';

const hour = 3600000;
const day = 24 * hour;
const money = n => (Math.abs(n) / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
export function assessForecastConfidence({ account, projection, error, now = Date.now(),
  syncHours = 24, reviewDays = 7, toleranceCents = 0 }) {
  const opening = projection?.openingBalance;
  if (error || !opening || !Number.isFinite(opening.syncedAccountBalance) || !Number.isFinite(opening.ledgerBalance)) {
    return { score: null, rating: 'Unavailable', color: 'gray', issues: ['Refresh forecast'] };
  }
  const issues = [];
  const events = projection.eventDecisions || [];
  const base = opening.baseline;
  const { difference } = balanceWalkthrough(opening, events);
  const age = now - Date.parse(base?.verifiedAt);
  const synced = now - Date.parse(account?.lastUpdated);
  const calculated = now - Date.parse(projection.generatedAt);
  const actual = events.filter(e => e.type !== 'recurring-projected' && e.lunchMoneySource !== 'recurring' && e.date <= opening.date);
  const pending = actual.filter(e => !e.auditClearance && (e.lmOutstanding ?? (e.modelTreatment === 'opening' || e.isPending)));
  const stale = pending.filter(e => Date.parse(opening.date) - Date.parse(e.date) > 10 * day);
  const amount = e => Math.round((e.lmAmount ?? e.amount) * 100);
  const imports = actual.filter(e => e.lunchMoneySource === 'plaid' && !e.isPending);
  const duplicates = pending.filter(e => imports.some(i => i !== e && amount(i) === amount(e) &&
    Math.abs(Date.parse(i.date) - Date.parse(e.date)) <= 3 * day));
  const notes = base?.issues || [];
  const overlaps = Math.max(duplicates.length, notes.filter(n => /overlap|ambiguous/i.test(n)).length);
  let score = 100;
  const deduct = (points, label) => { score -= points; issues.push(label); };
  if (!base) deduct(40, 'No reconciled baseline');
  else if (Math.abs(difference) > toleranceCents) deduct(40, money(difference) + ' balance difference');
  else if (notes.some(n => !/overlap|ambiguous/i.test(n)) || (projection.balanceUncertain && !notes.length))
    deduct(40, 'Review ledger changes');
  if (!(synced >= 0 && synced <= syncHours * hour))
    deduct(20, synced > 0 ? 'LM balance ' + Math.floor(synced / hour) + 'h old' : 'Unknown sync time');
  else if (!(calculated >= 0 && calculated <= 15 * 60000)) deduct(20, 'Refresh forecast');
  else if (imports.some(i => Date.parse(i.createdAt) > Date.parse(account.lastUpdated))) deduct(20, 'Imports newer than balance');
  if (overlaps) deduct(15, overlaps + ' possible duplicate' + (overlaps === 1 ? '' : 's'));
  if (stale.length) deduct(10, stale.length + ' stale placeholder' + (stale.length === 1 ? '' : 's'));
  if (!(age >= 0 && age <= reviewDays * day)) {
    score -= 10;
    if (base) issues.push('Reconciliation overdue');
  }
  if (projection.fundsComplete !== true) deduct(5, 'Incomplete fund data');
  const reliable = score >= 90 && !issues.length;
  const rating = reliable ? 'Reliable' : score >= 70 ? 'Review' : 'Low confidence';
  return { score, rating, difference, color: reliable ? 'green' : score >= 70 ? 'yellow' : 'red',
    issues, summary: 'Balanced · Reconciled ' + (age < day ? 'today' : Math.floor(age / day) + 'd ago') };
}

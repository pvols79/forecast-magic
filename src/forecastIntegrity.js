import { addDays } from '../server/domain/periods.js';

const cents = amount => Number.isFinite(amount) ? Math.round(amount * 100) : NaN;

// Admin-only. Household responses intentionally omit private funds.
export function checkForecast(projection, end) {
  const { openingBalance: opening, dailyBalances, eventDecisions } = projection;
  const activity = new Map();
  let cash = opening.baseline?.workingBalanceCents ?? cents(opening.syncedAccountBalance);
  for (const event of eventDecisions) {
    if (event.modelTreatment === 'opening') cash += cents(event.amount);
    if (event.modelTreatment === 'projected') {
      activity.set(event.date, (activity.get(event.date) ?? 0) + cents(event.amount));
    }
  }
  let date = opening.date;
  const fail = (issue, expected, actual) => ({ date, issue,
    difference: Number.isSafeInteger(actual - expected) ? actual - expected : null });
  const ids = new Set(projection.operationalFunds.map(fund => fund.id));
  for (const day of dailyBalances) {
    if (date !== day.date) return fail('Missing or out-of-order day');
    cash += activity.get(date) ?? 0;
    if (!Number.isSafeInteger(cash) || cash !== cents(day.ledgerBalance))
      return fail('Cash and transaction activity disagree', cash, cents(day.ledgerBalance));
    const remaining = new Set(ids);
    let held = 0;
    for (const fund of day.operationalFunds) {
      if (!remaining.delete(fund.id) || !Number.isSafeInteger(fund.projectedReserveCents) || fund.projectedReserveCents < 0)
        return fail('Invalid or duplicate fund hold');
      // Parents already include their children. Future operating commitments
      // can legitimately exceed the balance visible in the fund register.
      held += fund.projectedReserveCents;
    }
    if (remaining.size) return fail('Missing fund hold');
    if (date === opening.date && held !== cents(projection.currentReservedOperationalFunds))
      return fail('Opening fund total differs', held, cents(projection.currentReservedOperationalFunds));
    if (held !== cents(day.reservedOperationalFunds))
      return fail('Fund holds and reserved total disagree', held, cents(day.reservedOperationalFunds));
    if (cash - held !== cents(day.availableBalance))
      return fail('Available to Spend differs', cash - held, cents(day.availableBalance));
    date = addDays(date, 1);
  }
  if (date !== addDays(end, 1)) return fail('Incomplete date range');
  if (!projection.fundsComplete) return { issue: 'Incomplete fund data' };
  return { days: dailyBalances.length, end };
}

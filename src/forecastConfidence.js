const cents = amount => Math.round(Number(amount || 0) * 100);
export const assessForecastConfidence = ({ account, projection, error, now = Date.now(), previous }) => {
  const issues = [];
  const add = (code, title, events = [], detail = '') => issues.push({ code, title, detail, events: events.map(event => ({ id: event.transactionId || event.recurringId || event.id, date: event.date, description: event.description, amount: Number(event.amount) })), amountCents: events.reduce((sum, event) => sum + cents(event.amount), 0) });
  const balanceAt = Date.parse(account?.lastUpdated);
  const calculatedAt = Date.parse(projection?.generatedAt);
  if (error || !projection?.openingBalance || account?.balance == null || !Number.isFinite(Number(account.balance))) {
    return { score: null, status: 'Cannot assess', color: 'gray', issues: [{ code: 'unavailable', title: 'A required data request failed or the forecast is unavailable.', detail: error || '', events: [] }], balanceAt: account?.lastUpdated, calculatedAt: projection?.generatedAt };
  }
  if (!Number.isFinite(balanceAt)) add('unknown-balance-time', 'Lunch Money did not supply a usable balance-update time.');
  else if (now - balanceAt > 24 * 3600000) add('stale-balance', 'The synced balance is more than 24 hours old.');
  if (!Number.isFinite(calculatedAt) || now - calculatedAt > 15 * 60000) add('stale-calculation', 'This calculation is over 15 minutes old or its age is unknown.', [], 'Refresh the forecast to retrieve current inputs.');
  const events = projection.eventDecisions || [];
  const today = projection.openingBalance.date;
  const imports = events.filter(event => event.lunchMoneySource === 'plaid' && event.modelTreatment === 'included-in-bank' && event.date <= today);
  if (Number.isFinite(balanceAt)) {
    const newer = imports.filter(event => Date.parse(event.createdAt) > balanceAt || event.date > new Date(balanceAt).toISOString().slice(0, 10));
    if (newer.length) add('newer-imports', 'Imported activity may be newer than the balance snapshot.', newer, 'These records are assumed included in the balance. Import times and posting dates are timing clues, not proof that the bank balance excludes them.');
  }
  const opening = events.filter(event => event.modelTreatment === 'opening');
  const missing = opening.filter(event => event.type === 'recurring-projected');
  if (missing.length) add('missing-recurring', 'Unmatched recurring estimates affect the opening balance.', missing, 'Confirm whether these obligations remain outstanding; a missing LM match alone does not establish bank settlement.');
  const pending = opening.filter(event => event.type !== 'recurring-projected');
  const old = pending.filter(event => Date.parse(today) - Date.parse(event.date) >= 7 * 86400000);
  if (old.length) add('old-pending', 'Some opening placeholders are at least seven days old.', old, 'Age alone does not prove a duplicate or settlement.');
  const possibleDuplicates = pending.filter(event => imports.some(row => cents(row.amount) === cents(event.amount) && String(row.description).toLowerCase() === String(event.description).toLowerCase() && Math.abs(Date.parse(row.date) - Date.parse(event.date)) <= 5 * 86400000));
  if (possibleDuplicates.length) add('possible-duplicates', 'Placeholder and imported records may overlap.', possibleDuplicates, 'Same merchant and amount within five days is a review clue, not a confirmed duplicate.');
  const changed = events.filter(event => event.clearanceNeedsReview);
  if (changed.length) add('clearance-changed', 'Previously verified transactions changed and need review.', changed);
  const income = events.filter(event => event.modelTreatment === 'projected' && event.amount >= 500 && event.date > today);
  if (income.length) add('income-assumptions', 'The projection depends on future income of $500 or more.', income, 'Scheduled income is an assumption. Verify its amount and timing before relying on the forecast floor.');
  if (previous && previous.accountKey === account.key && Math.abs(cents(account.balance) - previous.balanceCents) >= 100000) add('balance-change', 'The synced balance moved by at least $1,000 since the previous calculation in this tab.', [], `Previous balance: ${(previous.balanceCents / 100).toFixed(2)}; current: ${Number(account.balance).toFixed(2)}. A change is not itself an error.`);
  if (projection.balanceUncertain) add('balance-gap', 'Balance changes and imported activity differ.' + (projection.gapCents ? ' Unexplained movement $' + (projection.gapCents / 100).toFixed(2) : ''), pending,
    'Outstanding amounts remain in the calculation. The exact difference attributable to any one transaction is unknown.');
  const inferred = events.filter(event => event.balanceInference === 'observed-balance-change');
  if (inferred.length) add('inferred', 'Balance inclusion was inferred from earlier account activity.', inferred,
    'These amounts are counted in the synced balance. This is an estimate from observed movements or a replaced import.');
  const funds = projection.operationalFunds || [];
  if (funds.length && projection.dailyBalances?.some(day => !day.operationalFunds?.length ||
    !Number.isFinite(day.reservedOperationalFunds) || day.reservedOperationalFunds < 0)) {
    add('funds', 'Some dates have incomplete fund reservations.');
  }
  const review = projection.review;
  const recent = review && !review.stale && review.verdict === 'reconciled' &&
    now - Date.parse(review.completedAt) <= 7 * 86400000;
  if (review && !recent) add('review', 'The last saved reconciliation is older than a week, changed, or has unresolved findings.');
  const has = code => issues.some(issue => issue.code === code);
  // Informational observations (large deposits, age of placeholders and account
  // movement) have zero weight. Scores describe checks, not probabilities.
  const points = {
    Sync: has('balance-gap') || has('stale-balance') ? 0 :
      has('unknown-balance-time') || has('newer-imports') ? 10 :
        has('stale-calculation') || has('inferred') ? 20 : 30,
    Transactions: has('possible-duplicates') ? 5 : 25,
    Recurring: has('missing-recurring') ? 5 : 20,
    Funds: has('funds') ? 0 : 15,
    Reconciliation: recent ? 10 : 0,
  };
  const score = Math.min(has('funds') ? 49 : 100, Object.values(points).reduce((a,b) => a+b, 0));
  const rating = score >= 95 ? 'Excellent' : score >= 85 ? 'Good' : score >= 70 ? 'Review' : score >= 50 ? 'Caution' : 'Low confidence';
  return { score, rating, points, status: score >= 85 ? 'Current' : 'Possibly inaccurate', color: score >= 85 ? 'green' : score >= 70 ? 'yellow' : score >= 50 ? 'orange' : 'red', issues, balanceAt: account.lastUpdated, calculatedAt: projection.generatedAt, pendingCount: pending.length, pendingCents: pending.reduce((sum, row) => sum + cents(row.amount), 0) };
};

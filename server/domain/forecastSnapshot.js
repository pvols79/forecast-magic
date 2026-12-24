import { createHash } from 'node:crypto';

// Keep the latest observation of each account. Reconciliation annotations and
// mutable review status are deliberately absent from the cash calculation.
const cents = n => Math.round(n * 100);
const total = rows => rows.reduce((sum, row) => sum + row.cents, 0);
const merchant = event => event.description
  ? createHash('sha256').update(event.description.trim().toLowerCase()).digest('hex') : null;

function observation(t, today, prior) {
  const id = String(t.transactionId);
  const old = prior.get(id);
  const same = old && old.date === t.date && old.cents === cents(t.amount);
  const future = t.date > today;
  const imported = t.lunchMoneySource === 'plaid' && !t.isPending;
  const matched = t.tagNames?.some(tag => tag.toLowerCase() === 'matched_import');
  // A scheduled manual entry must not disappear at midnight.
  const outstanding = !imported && (t.balanceTreatment === 'unreflected' ||
    (same && old.scheduled && !matched));
  const tracked = Boolean(!future && outstanding && t.lunchMoneySource !== 'recurring');
  return { id, date: t.date, cents: cents(t.amount), merchant: merchant(t), imported, future, tracked,
    scheduled: Boolean(future || (same && old.scheduled && outstanding)),
    awaitingBalance: Boolean(same && imported && old.awaitingBalance),
    absorbed: Boolean(same && tracked && old.absorbed) };
}

export function observeLedger(account, transactions, today, previous, start = '') {
  const balance = cents(account.balance);
  const prior = new Map((previous?.rows || []).map(row => [row.id, row]));
  const rows = transactions.filter(t => t.accountKey === account.key && t.transactionId != null)
    .map(t => observation(t, today, prior));
  const current = new Set(rows.map(row => row.id));
  const additions = rows.filter(row => row.imported && !row.future && (!prior.get(row.id)?.imported || prior.get(row.id).future));
  const removed = [...prior.values()].filter(row => row.date >= start && row.imported && !row.future && !current.has(row.id));
  const movement = previous ? balance - previous.balance : 0;
  const residual = movement - total(additions);
  let uncertain = previous?.uncertain || false;
  let gapCents = previous?.gapCents ?? null;

  // Both representatives were present before cleanup. Only transfer inclusion
  // for a unique, unchanged payment identity and unchanged bank balance.
  // A previously observed pending ID can become an import before the balance
  // feed moves. Keep its impact until the corresponding balance update.
  if (!movement && !removed.length && additions.length === 1) {
    const [incoming] = additions;
    const known = [...prior.values()].filter(row => (row.id === incoming.id ||
      (!current.has(row.id) && row.merchant && row.merchant === incoming.merchant &&
        Math.abs(Date.parse(row.date) - Date.parse(incoming.date)) <= 5 * 86400000)) &&
      (row.tracked || row.future) && !row.absorbed && row.cents === incoming.cents);
    if (known.length === 1) incoming.awaitingBalance = true;
  }
  for (const row of rows) {
    if (row.awaitingBalance) row.tracked = true;
  }
  const candidates = rows.filter(row => row.tracked && !row.absorbed);
  if (!movement && !additions.length && removed.length === 1) {
    const [gone] = removed;
    const matches = candidates.filter(row => row.merchant && row.merchant === gone.merchant &&
      row.cents === gone.cents && row.date === gone.date &&
      prior.get(row.id)?.tracked && prior.get(row.id).cents === row.cents &&
      prior.get(row.id).date === row.date && prior.get(row.id).merchant === row.merchant);
    if (matches.length === 1 && !rows.some(row => row.imported && row.date === gone.date &&
        row.cents === gone.cents && row.merchant === gone.merchant)) {
      matches[0].absorbed = true;
    }
  }
  if (previous && (movement || additions.length || removed.length)) {
    uncertain = Boolean(removed.length || residual);
    gapCents = uncertain && residual ? residual : null;
    // Never pick a subset based on its sum. Equal sums can describe different
    // payments. Recognize only a complete previously observed same-sign group.
    if (!removed.length && movement && residual && candidates.length && total(candidates) === residual &&
        candidates.every(row => {
          const before = prior.get(row.id);
          return before && (before.tracked || before.future) && before.cents === row.cents &&
            before.date === row.date && Math.sign(row.cents) === Math.sign(residual);
        }) && Date.parse(account.lastUpdated) > Date.parse(previous.updated)) {
      for (const row of candidates) {
        row.absorbed = true;
        row.awaitingBalance = false;
      }
      uncertain = false;
      gapCents = null;
    }
  }
  const tracked = new Map(rows.filter(row => row.tracked).map(row => [row.id, row]));
  const events = transactions.map(t => {
    const row = t.accountKey === account.key && tracked.get(String(t.transactionId));
    return row ? { ...t, balanceTreatment: row.absorbed ? 'included' : 'unreflected',
      balanceInference: row.absorbed ? 'observed-balance-change' : 'outstanding' } : t;
  });
  return { events, state: { balance, updated: account.lastUpdated, rows, uncertain, gapCents, today } };
}

export const identity = t => ({
  id: String(t.transactionId), date: t.date, cents: Math.round(t.amount * 100),
  merchant: String(t.description || '').toLowerCase().replace(/^venmo\s*[-:]\s*/, '').replace(/[^a-z0-9]/g, ''),
  recurringId: t.recurringId, bankId: t.bankId, pendingId: t.pendingId, source: t.lunchMoneySource, pending: Boolean(t.lmIsPending ?? t.isPending),
});

const placeholder = r => ['api', 'manual'].includes(r.source) || r.pending;
const near = (a,b) => Math.abs(Date.parse(a.date) - Date.parse(b.date)) <= 5 * 86400000;

// Rebuild from the immutable baseline on every read. Never add the LM balance
// change to the transactions that caused it.
export function rollForward(base, transactions, today) {
  const old = new Map(base.rows.map(r => [r.id, r]));
  const current = transactions.filter(t => t.date >= base.start && t.date <= today).map(identity);
  const live = new Map(current.map(r => [r.id, r]));
  const issues = [];
  const adjustments = new Map();
  const imports = current.filter(r => !old.has(r.id) && r.source === 'plaid' && !r.pending);
  const candidates = [...base.rows.filter(placeholder), ...current.filter(r => !old.has(r.id) && placeholder(r))];
  const consumed = new Set();
  const replacements = new Map();
  const linked = (a,b) => a.bankId && b.pendingId === a.bankId;
  const matches = (a,b) => linked(a,b) || (!b.pendingId && a.merchant && a.merchant === b.merchant && a.cents === b.cents && near(a,b));
  for (const r of current) {
    const before = old.get(r.id);
    if (before) {
      if (before.cents !== r.cents) {
        adjustments.set(r.id, r.cents - before.cents);
        replacements.set(r.id, before);
      }
      continue;
    }
    adjustments.set(r.id, r.cents);
  }
  for (const r of imports) {
    const possible = candidates.filter(p => matches(p,r));
    if (possible.length === 1 && imports.filter(i => matches(possible[0],i)).length === 1) {
      const p = possible[0];
      if (live.has(p.id)) {
        issues.push('Possible overlap between LM #' + p.id + ' and #' + r.id);
        // Keep the imported amount for new spending. A baseline payment
        // already contributes its full amount to the starting balance.
        adjustments.delete(p.id);
        if (!old.has(p.id)) continue;
      }
      consumed.add(p.id);
      replacements.set(r.id, p);
      const delta = r.cents - p.cents;
      if (delta) adjustments.set(r.id, delta);
      else adjustments.delete(r.id);
    } else if (possible.length) issues.push('Ambiguous replacement for LM #' + r.id);
  }
  for (const r of current) {
    if (adjustments.has(r.id) && !old.has(r.id) && r.date < base.day) {
      issues.push('Late historical activity on LM #' + r.id);
    }
  }
  for (const r of base.rows) {
    if (!live.has(r.id) && !consumed.has(r.id)) issues.push('Missing baseline record LM #' + r.id);
  }
  const events = transactions.map(t => {
    if (t.date > today) return t;
    const prior = replacements.get(String(t.transactionId));
    t = { ...t, lmAmount: t.amount, lmOutstanding: t.date >= base.start && t.balanceTreatment === 'unreflected',
      ...(prior && { priorId: prior.id, priorCents: prior.cents,
        recurringId: t.recurringId ?? (!live.has(prior.id) ? prior.recurringId : undefined) }) };
    const delta = adjustments.get(String(t.transactionId));
    return delta == null ? { ...t, type: 'actual', balanceTreatment: 'included', balanceInference: 'baseline' }
      : { ...t, amount: delta / 100, balanceTreatment: 'unreflected', balanceInference: 'since-baseline' };
  });
  return { events, issues };
}

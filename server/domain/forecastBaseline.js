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
  const earlyBankIds = new Set(base.rows.filter(r => r.early && r.bankId).map(r => r.bankId));
  const tracked = t => old.get(String(t.transactionId))?.early ||
    (t.lunchMoneySource === 'plaid' && !t.isPending && earlyBankIds.has(t.pendingId));
  const current = transactions.filter(t => tracked(t) || (t.date >= base.start && t.date <= today)).map(identity);
  const live = new Map(current.map(r => [r.id, r]));
  const issues = [];
  const adjustments = new Map();
  const imports = current.filter(r => !old.has(r.id) && r.source === 'plaid' && !r.pending);
  const candidates = [
    ...base.rows.filter(r => r.early === 'pending' || placeholder(r)),
    ...current.filter(r => !old.has(r.id) && placeholder(r)),
  ];
  const consumed = new Set();
  const replacements = new Map();
  const linked = (a,b) => a.bankId && b.pendingId === a.bankId;
  const matches = (a,b) => linked(a,b) || (!b.pendingId && a.merchant && a.merchant === b.merchant &&
    a.cents === b.cents && near(a,b) && (!a.early || !imports.some(i => linked(a,i))));
  const settled = new Map();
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
    if (!possible.length && candidates.some(p => p.early && !live.has(p.id) && p.merchant &&
        p.merchant === r.merchant && near(p, r) && Math.sign(p.cents) === Math.sign(r.cents))) {
      issues.push('Ambiguous amount change on LM #' + r.id + '. Verify replacement or separate purchase.');
    }
    if (possible.length === 1 && imports.filter(i => matches(possible[0],i)).length === 1) {
      const p = possible[0];
      // A separate purchase can have the same merchant, date and amount.
      // While both IDs exist, require a bank link before collapsing early activity.
      if (p.early && live.has(p.id) && !linked(p, r)) {
        issues.push('Possible overlap between LM #' + p.id + ' and #' + r.id);
        continue;
      }
      if (p.early) settled.set(p.id, r);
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
    if (t.date > today && !old.get(String(t.transactionId))?.early && !replacements.has(String(t.transactionId))) return t;
    const prior = replacements.get(String(t.transactionId));
    const original = old.get(String(t.transactionId));
    const early = original?.early ? original : prior?.early ? prior : null;
    const superseded = early && settled.has(String(t.transactionId));
    const occurrence = original?.recurringDate ? original : prior;
    if (occurrence?.recurringDate) {
      t = { ...t, recurringDate: occurrence.recurringDate, recurringId: t.recurringId ?? occurrence.recurringId };
    }
    if (early) {
      // Retain the assigned LM occurrence even when a replacement posts earlier.
      const cleared = !t.isPending && t.balanceTreatment === 'included' &&
        (early.outstanding || early.pending || early.source !== t.lunchMoneySource);
      const pending = early.early === 'pending' && !superseded && !t.auditClearance && !cleared && !settled.has(early.id);
      t = { ...t, verifiedEarly: true, verifiedId: early.id, lmDate: t.date,
        recurringDate: early.recurringDate ?? early.date, recurringId: superseded ? null : early.recurringId ?? t.recurringId,
        balanceTreatment: pending ? 'unreflected' : 'included' };
    }
    t = { ...t, lmAmount: t.amount, lmOutstanding: (Boolean(early) || t.date >= base.start) && t.balanceTreatment === 'unreflected',
      ...(prior && { priorId: prior.id, priorCents: prior.cents,
        recurringId: t.recurringId ?? (!live.has(prior.id) ? prior.recurringId : undefined) }) };
    const delta = adjustments.get(String(t.transactionId));
    return delta == null ? { ...t, type: 'actual', balanceTreatment: 'included', balanceInference: 'baseline' }
      : { ...t, amount: delta / 100, balanceTreatment: 'unreflected', balanceInference: 'since-baseline' };
  });
  const verifiedFuture = base.rows.filter(row => row.early).map(row => {
    const replacement = settled.get(row.id);
    const id = replacement?.id ?? row.id;
    const event = events.find(t => String(t.transactionId) === id);
    return { id: row.id, date: row.date, cents: row.cents, description: row.description,
      recurringId: row.recurringId, replacementId: replacement?.id,
      changeCents: adjustments.get(id) ?? 0, bankStatus: row.early,
      status: !event ? 'Missing · review required' : replacement ? 'Replaced' :
        event.lmOutstanding ? 'Outstanding' : 'Posted or cleared' };
  });
  return { events, issues, verifiedFuture };
}

// Only attach reconciled amounts when the register and current projection agree.
export function registerView(register, state, { scope, childFilter, query, kind }) {
  const key = row => JSON.stringify([String(row.fundId ?? state?.id), String(row.transactionId),
    row.date, row.type, row.amount, Boolean(row.excluded)]);
  const activity = new Map((state?.transactions || []).map(row => [key(row), row]));
  const needle = query.trim().toLowerCase();
  return register.filter(row => {
    if (childFilter && String(row.fundId) !== childFilter) return false;
    if (scope === 'period' && state?.periodStart && row.date < state.periodStart) return false;
    if (needle && ![row.description, row.date, row.subFundName, row.transactionId].some(field =>
      String(field ?? '').toLowerCase().includes(needle))) return false;
    const bank = ['actual', 'pending'].includes(row.type);
    switch (kind) {
      case 'excluded': return row.excluded || row.removed;
      case 'funding': return !bank;
      case 'spending': return bank && row.amount < 0;
      case 'inflows': return bank && row.amount > 0;
      case 'pending': return row.type === 'pending';
      default: return true;
    }
  }).map(row => ({ ...row, impact: row.excluded ? undefined : activity.get(key(row)) }));
}

// Only supply candidates from the same account and LM recurring item.
// Prefer exact dates, then closest days. Never consume one payment twice.
export function matchOccurrences(expected, payments) {
  const matches = new Map();
  const used = new Set();
  const pairs = [];
  for (const occurrence of expected) {
    for (const payment of payments) {
      const distance = Math.abs(Date.parse(occurrence.date) - Date.parse(payment.recurringDate ?? payment.date));
      if (distance <= 3 * 86400000) pairs.push({ occurrence, payment, distance });
    }
  }
  for (const { occurrence, payment } of pairs.sort((a, b) => a.distance - b.distance)) {
    const key = payment.transactionId == null ? payment : String(payment.transactionId);
    if (matches.has(occurrence) || used.has(key)) continue;
    matches.set(occurrence, payment);
    used.add(key);
  }
  return matches;
}

export function satisfiedProjections(events) {
  const groups = new Map();
  for (const event of events) {
    if (event.recurringId == null) continue;
    const key = String(event.recurringId);
    if (!groups.has(key)) groups.set(key, { expected: [], payments: [] });
    groups.get(key)[event.type === 'recurring-projected' ? 'expected' : 'payments'].push(event);
  }
  const satisfied = new Set();
  for (const { expected, payments } of groups.values()) {
    const used = new Set(expected.flatMap(e => e.foundTransactionIds || []).map(String));
    const matches = matchOccurrences(expected, payments.filter(p => !used.has(String(p.transactionId))));
    for (const event of matches.keys()) satisfied.add(event);
  }
  return satisfied;
}

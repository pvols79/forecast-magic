const cents = amount => Math.round(amount * 100);

const isCommitment = event => event.type === 'recurring-projected' && !event.is_subtotal;

export const getEventStatus = event => {
  if (event.type === 'allocation') return { label: 'Allocation', scheme: 'blue' };
  if (event.type === 'recurring-projected') return { label: 'Recurring', scheme: event.amount < 0 ? 'red' : 'green' };
  return null;
};

export const selectUpcomingEvents = (events = [], historicalMissedEvents = [], anchorDate, days = []) => {
  const cards = historicalMissedEvents.filter(isCommitment).map(event => ({
    ...event, is_historical_missed: true,
    balance: days[0]?.availableBalance, balanceLabel: 'Available today',
  }));
  const dates = new Map(days.map((day, index) => [day.date, index]));
  const activity = new Map();
  for (const event of events) {
    if (event.date <= anchorDate || event.is_subtotal) continue;
    if (!activity.has(event.date)) activity.set(event.date, []);
    activity.get(event.date).push(event);
  }
  // Period boundaries precede ledger activity. Keep cards out of the ledger
  // and preserve transaction order within each day.
  for (const day of days) {
    if (day.date > anchorDate && day.operationalFundAnnotations?.length && !activity.has(day.date)) {
      activity.set(day.date, []);
    }
  }
  for (const [date, transactions] of activity) {
    const index = dates.get(date);
    const day = days[index];
    const previous = days[index - 1];
    if (!previous) {
      cards.push(...transactions.filter(isCommitment));
      continue;
    }
    let available = cents(previous.availableBalance);
    for (const row of day.operationalFundAnnotations || []) {
      const delta = row.reservedDeltaCents ?? row.allocationCents;
      if (!(delta > 0)) continue;
      available -= delta;
      const child = row.sourceFundName && row.sourceFundId !== row.fundId;
      cards.push({
        date, type: 'allocation', id: row.sourceFundId ?? row.fundId,
        description: child ? `${row.name} / ${row.sourceFundName}` : row.name,
        amount: -delta / 100, balance: available / 100,
      });
    }
    // Fund coverage and adjustments are daily aggregates. Avoid assigning
    // them to an arbitrary transaction when the individual split is unknown.
    const dailyOnly = available !== cents(previous.ledgerBalance) - cents(day.reservedOperationalFunds)
      || day.operationalFundDrawdowns?.length > 0;
    for (const event of transactions) {
      available += cents(event.amount);
      // Ordinary ledger activity affects later balances without creating cards.
      if (!isCommitment(event)) continue;
      cards.push(dailyOnly
        ? { ...event, balance: day.availableBalance, balanceLabel: 'End of day' }
        : { ...event, balance: available / 100 });
    }
  }
  return cards.sort((a, b) => a.date.localeCompare(b.date));
};

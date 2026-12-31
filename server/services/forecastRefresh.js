// This loader lives for one HTTP request. The ledger and fund services declare
// their own windows before the read starts, then receive only their own slice.
export function refreshReader(lm, key, anchor, timings) {
  let first, last, pending, started = false;
  return async (start, end, date) => {
    if (date !== anchor || started) throw Error('Unexpected transaction request in forecast refresh.');
    if (!first || start < first) first = start;
    if (!last || end > last) last = end;
    pending ??= Promise.resolve().then(async () => {
      started = true;
      const before = performance.now();
      const rows = await lm.getTransactions(first, last, anchor);
      timings.transactions = performance.now() - before;
      return rows.filter(row => row.accountKey === key);
    });
    return (await pending).filter(row => row.date >= start && row.date <= end);
  };
}

export async function refreshForecast(lm, funds, key, start, end, anchor) {
  const before = performance.now();
  const timings = {};
  const read = refreshReader(lm, key, anchor, timings);
  const [ledger, projection] = await Promise.all([
    lm.getForecastLedger(key, start, end, anchor, read),
    funds.getProjection(key, anchor, end, { read, metrics: timings }),
  ]);
  timings.total = performance.now() - before;
  return { ledger, projection, timings };
}

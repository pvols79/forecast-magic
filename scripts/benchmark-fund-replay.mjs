// Synthetic CPU benchmark only. Excludes network, SQLite and rendering.
import { projectOperationalFunds } from '../server/domain/operationalFunds.js';
import { addDays } from '../server/domain/periods.js';

const anchorDate = '2026-12-31';
const accountKey = 'plaid:1';
for (const weeks of [17, 52, 156]) {
  const start = addDays(anchorDate, -weeks * 7);
  const funds = Array.from({ length: 20 }, (_, id) => ({
    id, accountKey, active: true, createdOn: start, periodType: 'weekly', weeklyStartDay: 4,
    allocationMode: 'scheduled', fundType: 'operating', rolloverMode: 'full', allocationCents: 20000,
    categoryIds: [id], excludedTransactionIds: [],
    recordedAllocationHistory: Array.from({ length: weeks + 1 }, (_, i) =>
      ({ periodStart: addDays(start, i * 7), allocationCents: 20000 })),
  }));
  const transactions = Array.from({ length: weeks * 42 }, (_, i) => ({
    transactionId: i, accountKey, date: addDays(start, Math.floor(i / 6)),
    categoryId: i % 20, amount: -20, type: 'actual',
  }));
  const options = { accountKey, anchorDate, endDate: addDays(anchorDate, 182), funds, transactions,
    checkpoints: new Map(funds.map(f => [f.id, { periodStart: start, carryInCents: 0, allocationCents: 20000 }])),
    replayCache: new Map() };
  const times = [];
  for (let i = 0; i < 4; i++) {
    const t = performance.now();
    projectOperationalFunds(options);
    times.push(Math.round(performance.now() - t));
  }
  console.log({ weeks, transactions: transactions.length, coldMs: times[0], warmMedianMs: times.slice(1).sort((a,b) => a-b)[1] });
}

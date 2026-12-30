import { projectOperationalFunds } from '../server/domain/operationalFunds';
import { projectCashFlow } from './projection';
import { applyOperationalFunds } from './availableToSpend';
import { describe, expect, it } from 'vitest';
import { getEventStatus, selectUpcomingEvents } from './upcomingEvents';

describe('selectUpcomingEvents', () => {
  it('combines unresolved historical misses with future projection events', () => {
    const events = [
      { id: 'posted', date: '2026-08-18', description: 'Paid bill', amount: -50, type: 'actual' },
      { id: 'today', date: '2026-08-19', description: 'Today activity', amount: -25, type: 'pending' },
      { id: 'future', date: '2026-08-20', description: 'Future bill', amount: -100, type: 'recurring-projected' },
      { id: 'subtotal', date: '2026-08-31', description: 'Monthly subtotal', amount: -100, is_subtotal: true },
    ];
    const historicalMissedEvents = [
      { id: 'missed', date: '2026-08-17', description: 'Missed bill', amount: -75, type: 'recurring-projected', balance: 2000 },
    ];

    expect(selectUpcomingEvents(events, historicalMissedEvents, '2026-08-19')).toEqual([
      expect.objectContaining({ id: 'missed', is_historical_missed: true, balance: undefined }),
      expect.objectContaining({ id: 'future' }),
    ]);
  });
});

it('shows only unsatisfied bills due today and keeps future allocations out of the ledger', () => {
  const date = '2026-12-28', endDate = '2026-12-29', accountKey = 'plaid:1';
  const bill = { accountKey, date, type: 'recurring-projected', recurringId: 1, amount: -50 };
  const ledger = projectCashFlow([{ key: accountKey, balance: 1000 }], [
    bill, { ...bill, recurringId: 2 }, { ...bill, recurringId: 2, type: 'actual', transactionId: 3 },
    { ...bill, date: endDate, recurringId: 4, amount: 200, description: 'Z' },
    { ...bill, date: endDate, recurringId: 5, amount: -10, description: 'A' },
  ], accountKey, 1, { anchorDate: date, endDate });
  const projection = applyOperationalFunds(ledger, { days: [
    { date, totalReservedCents: 10000 },
    { date: endDate, totalReservedCents: 12500, boundaryAnnotations: [
      { name: 'Pets', fundId: 1, sourceFundName: 'Chester', sourceFundId: 2, allocationCents: 2500, carryInCents: 10000 },
      { name: 'Paused', allocationCents: 0 },
    ] },
  ] });
  const cards = selectUpcomingEvents(ledger.keyEvents, ledger.historicalMissedEvents, date, projection.dailyBalances);
  expect(cards.map(e => e.balance)).toEqual([850, 825, 1025, 1015]);
  expect(cards[1]).toMatchObject({ description: 'Pets / Chester', amount: -25 });
  expect(cards.map(e => getEventStatus(e).scheme)).toEqual(['red', 'blue', 'green', 'red']);
  expect(cards.at(-1).balance).toBe(projection.dailyBalances.at(-1).availableBalance);
  expect(ledger.keyEvents.some(e => e.type === 'allocation')).toBe(false);
});

it.each([[-100, 300, 565], [-500, 0, 465]])(
  'keeps a %i grocery purchase off the carousel while consuming its reservation',
  (amount, remaining, available) => {
    const anchorDate = '2026-12-28', endDate = '2026-12-29', accountKey = 'plaid:1';
    const fund = { id: 1, accountKey, name: 'Groceries', active: true, categoryIds: [10],
      excludedTransactionIds: [], periodType: 'all-time', fundType: 'reserved',
      allocationMode: 'manual', allocationCents: 40000, createdOn: anchorDate };
    const transactions = [
      { accountKey, date: endDate, transactionId: 1, categoryId: 10, type: 'future', amount },
      { accountKey, date: endDate, type: 'recurring-projected', description: 'Water', amount: -35 },
    ];
    const ledger = projectCashFlow([{ key: accountKey, balance: 1000 }], transactions, accountKey, 1, { anchorDate, endDate });
    const funds = projectOperationalFunds({ funds: [fund], transactions, accountKey, anchorDate, endDate });
    const { dailyBalances } = applyOperationalFunds(ledger, funds);
    expect(dailyBalances[1]).toMatchObject({ ledgerBalance: 965 + amount,
      reservedOperationalFunds: remaining, availableBalance: available });
    const cards = selectUpcomingEvents(ledger.keyEvents, [], anchorDate, dailyBalances);
    expect(cards).toEqual([expect.objectContaining({ description: 'Water', balance: available })]);
  }
);

it('counts ordinary activity before a commitment without displaying it', () => {
  const date = '2026-12-29';
  const events = ['actual', 'pending', 'future', 'local', 'recurring-projected'].map(type => ({ date, type, amount: -10 }));
  const days = [{ date: '2026-12-28', availableBalance: 100, ledgerBalance: 100 },
    { date, availableBalance: 50, reservedOperationalFunds: 0 }];
  expect(selectUpcomingEvents(events, [], days[0].date, days)).toEqual([{ ...events[4], balance: 50 }]);
  expect(selectUpcomingEvents(events.slice(0, 4), [], days[0].date)).toEqual([]);
});

it('returns cap excess to available cash without adding a ledger deposit', () => {
  const anchorDate = '2026-08-16', endDate = '2026-08-31', accountKey = 'plaid:1';
  const fund = { id: 1, accountKey, name: 'Dining Out', active: true, categoryIds: [10],
    periodType: 'weekly', weeklyStartDay: 1, fundType: 'operating', allocationMode: 'scheduled',
    allocationCents: 20000, rolloverMode: 'capped', rolloverCapCents: 20000,
    createdOn: anchorDate, allocationEndDate: '2026-08-24' };
  const ledger = projectCashFlow([{ key: accountKey, balance: 1000 }], [], accountKey, 1, { anchorDate, endDate });
  const funds = projectOperationalFunds({ funds: [fund], transactions: [], accountKey, anchorDate, endDate });
  const { dailyBalances } = applyOperationalFunds(ledger, funds);
  expect(dailyBalances.at(-1)).toMatchObject({ ledgerBalance: 1000, availableBalance: 800 });
  const cards = selectUpcomingEvents([], [], anchorDate, dailyBalances);
  expect(cards.map(row => [row.date, row.amount, row.balance])).toEqual([
    ['2026-08-17', -200, 600], ['2026-08-31', 200, 800],
  ]);
});

import { describe, expect, it } from 'vitest';
import { OperationalFundService } from './operationalFundService';

describe('account-wide allocation history', () => {
  it('includes disabled/archived and removed sub-fund allocations, excludes opening balances and future projections', () => {
    const funds = [
      { id: 1, name: 'Birthdays', fundType: 'sinking', createdOn: '2026-07-18' },
      { id: 2, parentId: 1, name: 'Jacob', fundType: 'sinking', createdOn: '2026-07-18', active: false },
      { id: 3, name: 'Archived', fundType: 'operating', archivedAt: 'timestamp', archivedOn: '2026-11-01' },
    ];
    const repository = { listByAccount: () => funds, getAllocationHistory: id => ({
      1: [
        { periodStart: '2026-11-23', periodEnd: '2026-11-29', allocationCents: 0 },
        { periodStart: '2026-11-16', periodEnd: '2026-11-22', allocationCents: 0, removedAt: 'timestamp' },
        { periodStart: '2026-07-18', periodEnd: '2026-08-17', allocationCents: 25000 },
        { periodStart: '2026-11-18', periodEnd: '2026-12-17', allocationCents: 25000 },
        { periodStart: '2026-12-18', periodEnd: '2027-01-17', allocationCents: 25000 },
      ],
      2: [{ periodStart: '2026-10-18', periodEnd: '2026-11-17', allocationCents: 10000, removedAt: 'timestamp' }],
      3: [{ periodStart: '2026-10-25', allocationCents: 10000 }, { periodStart: '2026-11-25', allocationCents: 10000 }],
    })[id] };
    const rows = new OperationalFundService(repository, {}).getAllocationHistory('plaid:1', '2026-11-25');
    expect(rows.map(row => row.date)).toEqual(['2026-11-18', '2026-10-25', '2026-10-18']);
    expect(rows[1].archived).toBe(true);
    expect(rows[2]).toMatchObject({ parentName: 'Birthdays', fundName: 'Jacob', removed: true, amount: 100 });
  });
});

it.each([
  ['full', 30000],
  ['capped', 27500],
  ['none', 20000],
])('replays register corrections through two completed weeks with %s rollover', async (rolloverMode, expected) => {
  const accountKey = 'plaid:1';
  const fund = { id: 1, name: 'Dining Out', accountKey, active: true, createdOn: '2026-08-03',
    fundType: 'operating', allocationMode: 'scheduled', allocationCents: 20000, categoryIds: [10],
    excludedTransactionIds: [], periodType: 'weekly', weeklyStartDay: 1, rolloverMode, rolloverCapCents: 7500 };
  const history = ['17', '10', '03'].map(day => ({
    periodStart: '2026-08-' + day, allocationCents: 20000, carryInCents: 0,
  }));
  const rows = [
    { date: '2026-08-04', amount: -150 },
    { date: '2026-08-05', amount: -50 },
    { date: '2026-08-11', amount: -150 },
  ].map((row, id) => ({ ...row, accountKey, transactionId: id + 1, categoryId: 10, type: 'actual' }));
  const repository = { listByAccount: () => [fund], getAllocationHistory: () => history,
    getCurrentState: () => ({ ...history[0], carryInCents: rolloverMode === 'none' ? 0 : 5000 }),
    saveAllocationHistory() {}, saveCurrentState() {} };
  const service = new OperationalFundService(repository, {
    getTransactions: async start => rows.filter(row => row.date >= start),
  });
  const project = () => service.getProjection(accountKey, '2026-08-18', '2026-08-24');
  fund.excludedTransactionIds = ['2'];
  const corrected = await project();
  expect(corrected.currentReservedCents).toBe(expected);
  expect(corrected.days.at(-1).totalReservedCents).toBe(expected + 20000);
  fund.excludedTransactionIds = [];
  rows[1].categoryId = 11;
  expect((await project()).currentReservedCents).toBe(expected);
  rows[1].categoryId = 10;
  expect((await project()).currentReservedCents).toBe(rolloverMode === 'none' ? 20000 : 25000);
});

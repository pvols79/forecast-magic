import { describe, expect, it } from 'vitest';
import { projectOperationalFunds } from '../server/domain/operationalFunds';
import { applyOperationalFunds } from './availableToSpend';

const ledger = balance => ({
  dailyBalances: [{ date: '2026-08-13', balance }],
  keyEvents: [],
  negativeBalanceAlerts: [],
  historicalMissedEvents: [],
  openingBalance: {
    date: '2026-08-13',
    syncedAccountBalance: balance,
    adjustmentEvents: [],
    adjustmentTotal: 0,
    ledgerBalance: balance,
    anchorDateEvents: [],
    anchorDateEventTotal: 0,
    projectedLedgerBalance: balance,
  },
});

const funds = (reservedCents, currentFunds = []) => ({
  currentReservedCents: reservedCents,
  currentFunds,
  days: [{ date: '2026-08-13', totalReservedCents: reservedCents, funds: currentFunds, boundaryAnnotations: [] }],
});

describe('available-to-spend projection', () => {
  it('subtracts an all-time reservation from the ledger', () => {
    const result = applyOperationalFunds(ledger(5000), funds(100000));
    expect(result.dailyBalances[0].availableBalance).toBe(4000);
    expect(result.openingBalance).toMatchObject({
      syncedAccountBalance: 5000,
      reservedOperationalFunds: 1000,
      availableToSpend: 4000,
    });
  });

  it('does not reduce available-to-spend twice while reserved spending is covered', () => {
    const before = applyOperationalFunds(ledger(5000), funds(15000));
    const afterFiftyDollarPurchase = applyOperationalFunds(ledger(4950), funds(10000));
    expect(before.dailyBalances[0].availableBalance).toBe(4850);
    expect(afterFiftyDollarPurchase.dailyBalances[0].availableBalance).toBe(4850);
  });

  it('reduces available-to-spend after spending exceeds the Fund', () => {
    const afterOneHundredEightyDollarsSpending = applyOperationalFunds(ledger(4820), funds(0));
    expect(afterOneHundredEightyDollarsSpending.dailyBalances[0].availableBalance).toBe(4820);
  });

  it('keeps an excluded Fund transaction in the ledger calculation', () => {
    const before = applyOperationalFunds(ledger(5000), funds(15000));
    const afterExcludedPurchase = applyOperationalFunds(ledger(4950), funds(15000));

    expect(before.dailyBalances[0].availableBalance).toBe(4850);
    expect(afterExcludedPurchase.dailyBalances[0].availableBalance).toBe(4800);
  });

  it('passes Operational Fund state separately from Key Events', () => {
    const currentFunds = [{ id: 1, name: 'Fuel', remainingCents: 2500, householdVisible: true }];
    const result = applyOperationalFunds(ledger(5000), funds(2500, currentFunds));
    expect(result.operationalFunds).toEqual(currentFunds);
    expect(result.keyEvents).toEqual([]);
  });

  it('passes the complete Phase II reservation and drawdown scenario', () => {
    const baseFund = {
      accountKey: 'plaid:1',
      periodType: 'weekly',
      weeklyStartDay: 1,
      anchorMonth: null,
      anchorDay: null,
      rolloverMode: 'none',
      rolloverCapCents: null,
      targetCents: null,
      householdVisible: true,
      active: true,
      createdOn: '2026-08-10',
      excludedTransactionIds: [],
    };
    const operationalFunds = [
      { ...baseFund, id: 1, name: 'Weekly Fuel', allocationCents: 15000, categoryIds: [10] },
      { ...baseFund, id: 2, name: 'Weekly Dining', allocationCents: 10000, categoryIds: [11] },
      { ...baseFund, id: 3, name: 'Emergency', allocationCents: 100000, periodType: 'all-time', categoryIds: [] },
    ];
    const fuelPurchase = amount => ({
      transactionId: `fuel-${amount}`,
      accountKey: 'plaid:1',
      categoryId: 10,
      date: '2026-08-12',
      description: 'Fuel purchase',
      amount,
      type: 'actual',
    });
    const reserveProjection = transactions => projectOperationalFunds({
      funds: operationalFunds,
      transactions,
      anchorDate: '2026-08-13',
      endDate: '2026-08-13',
    });

    const before = applyOperationalFunds(ledger(5000), reserveProjection([]));
    const coveredPurchase = applyOperationalFunds(ledger(4950), reserveProjection([fuelPurchase(-50)]));
    const beyondZero = applyOperationalFunds(ledger(4820), reserveProjection([fuelPurchase(-180)]));

    expect(before.currentReservedOperationalFunds).toBe(1250);
    expect(before.dailyBalances[0].availableBalance).toBe(3750);
    expect(coveredPurchase.currentReservedOperationalFunds).toBe(1200);
    expect(coveredPurchase.dailyBalances[0].availableBalance).toBe(3750);
    expect(beyondZero.currentReservedOperationalFunds).toBe(1100);
    expect(beyondZero.dailyBalances[0].availableBalance).toBe(3720);
  });
});

it.each([
  ['none', null, 0, 400],
  ['capped', 7500, 7500, 325],
  ['full', null, 10000, 300],
])('reserves only the new hold and %s carry after a completed week', (rolloverMode, rolloverCapCents, carry, available) => {
  const anchorDate = '2026-08-17';
  const accountKey = 'plaid:1';
  const fund = { id: 1, accountKey, name: 'Groceries', active: true, categoryIds: [10], excludedTransactionIds: [],
    periodType: 'weekly', weeklyStartDay: 1, fundType: 'operating', allocationMode: 'scheduled',
    allocationCents: 60000, rolloverMode, rolloverCapCents, createdOn: '2026-08-10' };
  const checkpoints = new Map([[1, { periodStart: '2026-08-10', periodEnd: '2026-08-16',
    allocationCents: 60000, carryInCents: 0 }]]);
  const transactions = [{ accountKey, transactionId: 1, date: '2026-08-16', type: 'actual', categoryId: 10, amount: -500 }];
  const projection = projectOperationalFunds({ funds: [fund], accountKey, transactions, checkpoints, anchorDate, endDate: anchorDate });
  expect(projection.currentReservedCents).toBe(60000 + carry);
  const result = applyOperationalFunds({ dailyBalances: [{ date: anchorDate, balance: 1000 }], keyEvents: [] }, projection);
  expect(result.dailyBalances[0]).toMatchObject({ ledgerBalance: 1000, availableBalance: available });
});

it.each(['none', 'capped', 'full'])('keeps future weekly holds until spending is known with %s rollover', rolloverMode => {
  const anchorDate = '2026-08-16';
  const accountKey = 'plaid:1';
  const fund = { id: 1, accountKey, name: 'Dining Out', active: true, categoryIds: [10], excludedTransactionIds: [],
    periodType: 'weekly', weeklyStartDay: 1, fundType: 'operating', allocationMode: 'scheduled',
    allocationCents: 20000, rolloverMode, rolloverCapCents: rolloverMode === 'capped' ? 7500 : null,
    createdOn: '2026-08-10' };
  const projection = projectOperationalFunds({ funds: [fund], accountKey, transactions: [], anchorDate, endDate: '2026-08-24' });
  const dailyBalances = projection.days.map(({ date }) => ({ date, balance: 1000 }));
  const result = applyOperationalFunds({ dailyBalances, keyEvents: [] }, projection);
  expect(result.dailyBalances.filter(day => day.date === anchorDate || day.operationalFundAnnotations.length)
    .map(day => day.availableBalance)).toEqual([800, 600, 400]);
});

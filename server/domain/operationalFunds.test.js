import { describe, expect, it } from 'vitest';
import { calculateCurrentFundState, projectOperationalFunds } from './operationalFunds';

const makeFund = overrides => ({
  id: 1,
  accountKey: 'plaid:1',
  name: 'Weekly Fuel',
  fundType: 'operating',
  allocationMode: 'scheduled',
  allocationCents: 15000,
  initialBalanceCents: 0,
  periodType: 'weekly',
  weeklyStartDay: 1,
  anchorMonth: null,
  anchorDay: null,
  rolloverMode: 'none',
  rolloverCapCents: null,
  targetCents: null,
  householdVisible: true,
  active: true,
  createdAt: '2026-08-10T12:00:00.000Z',
  categoryIds: [10],
  excludedTransactionIds: [],
  ...overrides,
});

const transaction = overrides => ({
  transactionId: 1,
  accountKey: 'plaid:1',
  categoryId: 10,
  date: '2026-08-12',
  description: 'Fuel purchase',
  amount: -50,
  type: 'actual',
  ...overrides,
});

const project = (funds, transactions = [], checkpoints = new Map(), endDate = '2026-08-31') =>
  projectOperationalFunds({ funds, transactions, checkpoints, anchorDate: '2026-08-13', endDate });

describe('Operational Fund engine', () => {
  it('shows Wedding charges and refunds and restores the original reservation', () => {
    const fund = makeFund({ fundType: 'reserved', allocationMode: 'manual', periodType: 'all-time', allocationCents: 130000 });
    const transactions = [
      transaction({ transactionId: 1, date: '2026-08-11', amount: -482.90 }),
      transaction({ transactionId: 2, date: '2026-08-11', amount: -389.32 }),
      transaction({ transactionId: 3, amount: 482.90 }),
      transaction({ transactionId: 4, amount: 389.32 }),
      transaction({ transactionId: 5, amount: 100, categoryId: 99 }),
      transaction({ transactionId: 6, amount: 100, accountKey: 'plaid:2' }),
    ];
    const state = calculateCurrentFundState(fund, null, transactions, '2026-08-13');
    expect(state.remainingCents).toBe(130000);
    expect(state.periodTransactions).toHaveLength(4);
    expect(state.periodTransactions.slice(2).map(t => t.restoredCents)).toEqual([48290, 38932]);
    const excluded = calculateCurrentFundState({ ...fund, excludedTransactionIds: ['3', '4'] }, null, transactions, '2026-08-13');
    expect(excluded.remainingCents).toBe(42778);
    expect(excluded.periodTransactions.slice(2).every(t => t.excluded && t.restoredCents === 0)).toBe(true);
  });

  it('offsets overspending before a refund restores spendable Fund reserves', () => {
    const state = calculateCurrentFundState(makeFund({ allocationCents: 5000 }), null, [
      transaction({ transactionId: 1, amount: -80 }),
      transaction({ transactionId: 2, amount: 20 }),
      transaction({ transactionId: 3, amount: 60 }),
    ], '2026-08-13');
    expect(state.remainingCents).toBe(5000);
    expect(state.periodTransactions.map(t => t.remainingAfterCents)).toEqual([0, 0, 5000]);
    expect(state.periodTransactions.map(t => t.restoredCents)).toEqual([0, 0, 5000]);
  });

  it('restores a future refund on its date without changing net available cash for covered spending', () => {
    const result = project([makeFund({ allocationCents: 5000 })], [
      transaction({ transactionId: 1, date: '2026-08-14', amount: -80, type: 'future' }),
      transaction({ transactionId: 2, date: '2026-08-15', amount: 80, type: 'future' }),
    ], new Map(), '2026-08-16');
    expect(result.days.map(d => d.totalReservedCents)).toEqual([5000, 0, 5000, 5000]);
    expect(result.days[2].transactionDrawdowns[0]).toMatchObject({ refundCents: 8000, restoredCents: 5000 });
  });

  it('reserves basic periodic and all-time Funds', () => {
    const result = project([
      makeFund({ id: 1 }),
      makeFund({ id: 2, name: 'Emergency', allocationCents: 100000, periodType: 'all-time', categoryIds: [] }),
    ]);
    expect(result.currentReservedCents).toBe(115000);
  });

  it('draws one Fund down from multiple mapped categories only', () => {
    const fund = makeFund({ categoryIds: [10, 11] });
    const state = calculateCurrentFundState(fund, null, [
      transaction({ transactionId: 1, categoryId: 10, amount: -40 }),
      transaction({ transactionId: 2, categoryId: 11, amount: -35 }),
      transaction({ transactionId: 3, categoryId: 12, amount: -90 }),
    ], '2026-08-13');
    expect(state.remainingCents).toBe(7500);
  });

  it('keeps all qualifying transactions visible after the Fund reaches zero', () => {
    const state = calculateCurrentFundState(makeFund({ allocationCents: 5000 }), null, [
      transaction({ transactionId: 1, amount: -50 }),
      transaction({ transactionId: 2, amount: -30 }),
    ], '2026-08-13');
    expect(state.remainingCents).toBe(0);
    expect(state.periodTransactions).toHaveLength(2);
  });

  it('shows the transaction that exhausts a Fund and later overspending transactions', () => {
    const state = calculateCurrentFundState(makeFund({ allocationCents: 12500 }), null, [
      transaction({ transactionId: 1, date: '2026-08-10', amount: -60 }),
      transaction({ transactionId: 2, date: '2026-08-11', amount: -80 }),
      transaction({ transactionId: 3, date: '2026-08-12', amount: -25 }),
    ], '2026-08-13');

    expect(state.periodTransactions.map(item => ({
      coveredCents: item.coveredCents,
      overBudgetCents: item.overBudgetCents,
      remainingAfterCents: item.remainingAfterCents,
    }))).toEqual([
      { coveredCents: 6000, overBudgetCents: 0, remainingAfterCents: 6500 },
      { coveredCents: 6500, overBudgetCents: 1500, remainingAfterCents: 0 },
      { coveredCents: 0, overBudgetCents: 2500, remainingAfterCents: 0 },
    ]);
  });

  it('excludes a transaction from drawdown without removing it from the live transaction view', () => {
    const state = calculateCurrentFundState(makeFund({ excludedTransactionIds: ['1'] }), null, [transaction({})], '2026-08-13');
    expect(state.remainingCents).toBe(15000);
    expect(state.periodTransactions[0].excluded).toBe(true);
  });

  it('never allows overspending to make the Fund negative or reduce the next allocation', () => {
    const result = project(
      [makeFund({ rolloverMode: 'full' })],
      [transaction({ amount: -200 })],
      new Map(),
      '2026-08-18'
    );
    expect(result.currentFunds[0].remainingCents).toBe(0);
    expect(result.days.find(day => day.date === '2026-08-17').totalReservedCents).toBe(15000);
  });

  it('does not draw down from another account transaction', () => {
    const result = project([makeFund({})], [transaction({ accountKey: 'manual:2', amount: -150 })]);
    expect(result.currentReservedCents).toBe(15000);
  });

  it('does not reserve Funds belonging to another selected account', () => {
    const result = projectOperationalFunds({
      funds: [
        makeFund({ id: 1, accountKey: 'plaid:1' }),
        makeFund({ id: 2, accountKey: 'manual:2', allocationCents: 90000 }),
      ],
      accountKey: 'plaid:1',
      transactions: [],
      anchorDate: '2026-08-13',
      endDate: '2026-08-13',
    });
    expect(result.currentReservedCents).toBe(15000);
    expect(result.currentFunds.map(fund => fund.id)).toEqual([1]);
  });

  it('does not reset an all-time Fund', () => {
    const result = project([makeFund({ periodType: 'all-time', categoryIds: [] })], [], new Map(), '2027-08-13');
    expect(result.days.at(-1).totalReservedCents).toBe(15000);
    expect(result.days.every(day => day.boundaryAnnotations.length === 0)).toBe(true);
  });

  it('applies allocation changes to the current period', () => {
    const changedFund = makeFund({ allocationCents: 20000 });
    const checkpoint = new Map([[1, {
      fundId: 1, periodStart: '2026-08-10', periodEnd: '2026-08-16',
      allocationCents: 15000, carryInCents: 0, remainingCents: 10000,
      calculatedThrough: '2026-08-12',
    }]]);
    const result = project([changedFund], [transaction({ amount: -50 })], checkpoint);
    expect(result.currentReservedCents).toBe(15000);
    expect(result.days.find(day => day.date === '2026-08-17').boundaryAnnotations[0].allocationCents).toBe(20000);
  });

  it.each([
    ['none', null, 0],
    ['full', null, 6000],
    ['capped', 2500, 2500],
  ])('calculates %s rollover and the net future commitment', (mode, cap, expectedCarry) => {
    const result = project([
      makeFund({ rolloverMode: mode, rolloverCapCents: cap }),
    ], [transaction({ amount: -90 })], new Map(), '2026-08-18');
    const annotation = result.days.find(day => day.date === '2026-08-17').boundaryAnnotations[0];
    expect(annotation.previousRemainingCents).toBe(6000);
    expect(annotation.carryInCents).toBe(expectedCarry);
    expect(annotation.reservedDeltaCents).toBe(mode === 'capped' ? 11500 : 15000);
  });

  it('releases only the excess at each capped boundary, including after contributions end', () => {
    const fund = makeFund({ allocationCents: 20000, rolloverMode: 'capped', rolloverCapCents: 20000,
      allocationEndDate: '2026-08-24' });
    const result = project([fund], [transaction({ amount: 75 })], new Map(), '2026-08-31');
    const changes = result.days.flatMap(day => day.boundaryAnnotations);
    expect(changes.map(row => row.releasedCents)).toEqual([7500, 20000, 20000]);
    expect(changes.map(row => row.reservedDeltaCents)).toEqual([12500, 0, -20000]);
    expect(changes.map(row => row.projectedReserveCents)).toEqual([40000, 40000, 20000]);
  });

  it('adds one flat allocation to the projection at every future period boundary without requiring rollover', () => {
    const result = project([makeFund({ rolloverMode: 'none' })], [transaction({ amount: -90 })], new Map(), '2026-08-31');

    expect(result.currentReservedCents).toBe(6000);
    expect(result.days.find(day => day.date === '2026-08-17').totalReservedCents).toBe(21000);
    expect(result.days.find(day => day.date === '2026-08-24').totalReservedCents).toBe(36000);
    expect(result.days.find(day => day.date === '2026-08-31').totalReservedCents).toBe(51000);
    expect(result.days.find(day => day.date === '2026-08-24').funds[0]).toMatchObject({
      remainingCents: 15000,
      projectedReserveCents: 36000,
    });
  });

  it('projects every future Fund period across the selected horizon', () => {
    const result = project([makeFund({})], [], new Map(), '2026-09-01');
    const boundaries = result.days.filter(day => day.boundaryAnnotations.length > 0);
    expect(boundaries.map(day => day.date)).toEqual(['2026-08-17', '2026-08-24', '2026-08-31']);
  });

  it('keeps targets informational only', () => {
    const withoutTarget = project([makeFund({ targetCents: null })]);
    const withTarget = project([makeFund({ targetCents: 100000 })]);
    expect(withTarget.currentReservedCents).toBe(withoutTarget.currentReservedCents);
  });

  it('caps automatic Sinking contributions at the goal and resumes after drawdown', () => {
    const sinking = makeFund({
      fundType: 'sinking',
      allocationMode: 'scheduled',
      allocationCents: 20000,
      initialBalanceCents: 90000,
      targetCents: 100000,
      rolloverMode: 'full',
    });
    const result = project([sinking], [
      transaction({ transactionId: 4, date: '2026-08-18', amount: -300, type: 'future' }),
    ], new Map(), '2026-08-31');

    expect(result.currentReservedCents).toBe(90000);
    expect(result.days.find(day => day.date === '2026-08-17').boundaryAnnotations[0].reservedDeltaCents).toBe(10000);
    expect(result.days.find(day => day.date === '2026-08-24').boundaryAnnotations[0].reservedDeltaCents).toBe(20000);
    expect(result.days.find(day => day.date === '2026-08-31').boundaryAnnotations[0].reservedDeltaCents).toBe(10000);
    expect(result.days.at(-1).funds[0].remainingCents).toBe(100000);
  });

  it('keeps a manual Sinking balance without creating future allocations', () => {
    const sinking = makeFund({
      fundType: 'sinking',
      allocationMode: 'manual',
      allocationCents: 0,
      initialBalanceCents: 75000,
      periodType: 'all-time',
      categoryIds: [],
    });
    const result = project([sinking], [], new Map(), '2027-08-13');
    expect(result.currentReservedCents).toBe(75000);
    expect(result.days.every(day => day.boundaryAnnotations.length === 0)).toBe(true);
  });

  it('draws down a real pending or future-dated transaction on its projected date', () => {
    const result = project([makeFund({})], [
      transaction({ date: '2026-08-14', amount: -50, type: 'pending' }),
    ], new Map(), '2026-08-15');
    expect(result.days.find(day => day.date === '2026-08-13').totalReservedCents).toBe(15000);
    expect(result.days.find(day => day.date === '2026-08-14').totalReservedCents).toBe(10000);
  });

  it('provides drawdown-aware tooltip state and boundary details', () => {
    const result = project([makeFund({ rolloverMode: 'full' })], [transaction({ amount: -125 })], new Map(), '2026-08-18');
    expect(result.days[0].funds[0].remainingCents).toBe(2500);
    expect(result.days.find(day => day.date === '2026-08-17').boundaryAnnotations[0]).toMatchObject({
      allocationCents: 15000,
      carryInCents: 2500,
      resultingRemainingCents: 17500,
      reservedDeltaCents: 15000,
      projectedReserveCents: 17500,
    });
  });
});

describe('fund forecast commitments', () => {
  it('uses prior pending spending and caps drawdown at the remaining reservation', () => {
    const result = project([makeFund({ allocationCents: 40000 })], [transaction({ type: 'pending', amount: -500 })]);
    expect(result.currentReservedCents).toBe(0);
    expect(result.currentFunds[0].transactions[0]).toMatchObject({ coveredCents: 40000, overBudgetCents: 10000 });
  });
  it.each([
    [null, null, 30000], [25000, null, 25000], [null, '2026-08-24', 20000], [15000, '2026-08-24', 15000],
  ])('projects target %s through inclusive end %s', (targetCents, allocationEndDate, expected) => {
    const result = project([makeFund({ fundType: 'sinking', allocationCents: 10000, targetCents, allocationEndDate })]);
    expect(result.days.at(-1).totalReservedCents).toBe(expected);
  });
  it('keeps unspent operating reserves after the final allocation', () => {
    const result = project([makeFund({ rolloverMode: 'full', allocationEndDate: '2026-08-17' })], [transaction({})]);
    expect(result.days.at(-1).totalReservedCents).toBe(25000);
  });
});

it('applies each operating fund’s rollover policy independently on the same date', () => {
  const result = project([
    makeFund({ id: 1, name: 'Groceries', allocationCents: 60000, rolloverMode: 'none' }),
    makeFund({ id: 2, name: 'Auto Fuel', allocationCents: 12500, rolloverMode: 'capped', rolloverCapCents: 7500 }),
    makeFund({ id: 3, name: 'Dining Out', allocationCents: 20000, rolloverMode: 'capped', rolloverCapCents: 10000 }),
    makeFund({ id: 4, name: 'Other', allocationCents: 5000, rolloverMode: 'full' }),
  ], [], new Map(), '2026-08-17');
  const day = result.days.at(-1);
  expect(day.boundaryAnnotations.map(row => [row.name, row.carryInCents, row.releasedCents])).toEqual([
    ['Groceries', 0, 0], ['Auto Fuel', 7500, 5000], ['Dining Out', 10000, 10000], ['Other', 5000, 0],
  ]);
  expect(day.totalReservedCents).toBe(180000);
});

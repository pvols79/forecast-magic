import { expect, it } from 'vitest';
import { spendingHistory, goalPlan } from './planningCalculations';

const fund = { id: 1, active: true, createdOn: '2026-08-04', periodType: 'weekly', weeklyStartDay: 1,
  allocationCents: 10000, monthlyAmounts: { '09': 12000 } };
it('compares full periods including zeros and excludes partial periods, exclusions and siblings', () => {
  const row = { fundId: 1, type: 'actual', amount: -150, date: '2026-08-17' };
  const rows = [row, { ...row, type: 'pending', amount: -5.25 }, { ...row, amount: 10 },
    { ...row, date: '2026-08-05' }, { ...row, date: '2026-09-16' }, { ...row, excluded: true },
    { ...row, fundId: 2 }, { ...row, type: 'allocation' }];
  const periods = spendingHistory(fund, '2026-09-16', rows, 13);
  expect(periods.map(p => p.net)).toEqual([0, 0, 0, 14525, 0]);
  expect(periods.map(p => p.hold)).toEqual([12000, 10000, 10000, 10000, 10000]);
  expect(spendingHistory(fund, '2026-09-16', rows, 4)).toHaveLength(4);
});

const savings = { active: true, allocationMode: 'scheduled', periodType: 'monthly', anchorDay: 31,
  targetCents: 100001, allocationCents: 25000, allocationEndDate: '2028-02-29' };
const state = { remainingCents: 150000, ownRemainingCents: 20000 };
it('counts future eligible dates inclusively and rounds required contributions up', () => {
  expect(goalPlan(savings, state, '2027-12-31')).toEqual({ gap: 80001, slots: 2, required: 40001, shortfall: 30001, reached: null });
  expect(goalPlan({ ...savings, removedAllocationPeriods: ['2028-01-31'] }, state, '2027-12-31').slots).toBe(1);
  expect(goalPlan(savings, state, '2028-02-29')).toMatchObject({ slots: 0, required: null, shortfall: 80001 });
});
it('handles manual funding, funded goals, zero contributions and open dates', () => {
  expect(goalPlan({ ...savings, allocationMode: 'manual' }, state, '2028-01-01')).toEqual({ gap: 80001 });
  expect(goalPlan(savings, { remainingCents: 120000 }, '2028-01-01')).toEqual({ gap: 0 });
  expect(goalPlan({ ...savings, allocationEndDate: null }, state, '2028-01-01').reached).toBe('2028-04-30');
  expect(goalPlan({ ...savings, allocationCents: 0 }, state, '2028-01-01').required).toBe(40001);
});

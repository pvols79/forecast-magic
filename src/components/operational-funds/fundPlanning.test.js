import { addDays } from '../../../server/domain/periods';
import { expect, it } from 'vitest';
import { spendingHistory, goalPlan, draftGoal, fundSeries } from './planningCalculations';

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

it('suggests independent amount and date options without changing the draft', () => {
  const trip = Object.freeze({ ...savings, fundType: 'sinking', anchorDay: 25, targetCents: 1200000,
    allocationCents: 100000, allocationEndDate: '2027-11-01' });
  const check = draft => draftGoal(draft, undefined, undefined, '2026-12-31');
  expect(check(trip)).toMatchObject({ slots: 10, shortfall: 200000, required: 120000, alternative: '2027-12-25' });
  expect(check({ ...trip, allocationEndDate: null })).toBeNull();
  expect(check({ ...trip, targetCents: null })).toBeNull();
  expect(check({ ...trip, allocationEndDate: '2027-01-01' })).toMatchObject({ slots: 0, required: null });
  expect(check({ ...trip, allocationCents: 120000 })).toMatchObject({ reached: '2027-10-25', shortfall: 0 });
  expect(draftGoal({ ...trip, initialBalanceCents: 50000 }, { id: 1, initialBalanceCents: 30000 },
    state, '2026-12-31').shortfall).toBe(160000);
});

it('charts today through day 90 using parent totals or individual balances, never cumulative holds', () => {
  const days = Array.from({ length: 120 }, (_, i) => ({
    date: addDays('2026-12-31', i), operationalFunds: [{ id: 1, remainingCents: 100 + i,
      projectedReserveCents: 9999, children: [{ id: 2, remainingCents: i }] }],
  }));
  expect(fundSeries(days, 1)).toHaveLength(91);
  expect(fundSeries(days, 1).at(-1)).toEqual({ date: '2027-03-31', cents: 190, grouped: true });
  expect(fundSeries(days, 2).at(-1).cents).toBe(90);
  expect(fundSeries(days, 3)).toEqual([]);
  expect(fundSeries(days.slice(0, 90), 1)).toEqual([]);
});

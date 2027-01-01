import { it, expect } from 'vitest';
import { suggestPlan, previewHolds } from './predictivePlanning';

const fund = { fundType: 'operating', predictivePlanning: true, allocationMode: 'scheduled',
  active: true, periodType: 'weekly', weeklyStartDay: 0, allocationCents: 10000 };
const periods = [11000,12000,13000,14000,90000].map((net, i) =>
  ({ start: '2026-08-' + String(2 + 7*i).padStart(2, '0'), hold: 10000, net }));

it('requires explicit operating fund opt-in and sufficient spending evidence', () => {
  for (const change of [{ predictivePlanning: false }, { fundType: 'reserved' }, { fundType: 'sinking' }]) {
    expect(suggestPlan({ ...fund, ...change }, periods, periods)).toBeNull();
  }
  expect(suggestPlan(fund, periods.slice(1), [])).not.toBeNull();
  expect(suggestPlan(fund, periods.slice(2), [])).toBeNull();
  expect(suggestPlan(fund, periods.map(p => ({ ...p, net: 0 })), [])).toBeNull();
});

it('flags unusual periods without dropping the original spending or inferring seasonality from one year', () => {
  const plan = suggestPlan(fund, periods, periods);
  expect(plan).toMatchObject({ base: 12500, unusual: [periods[4]], trimmed: true, status: 'Usually underfunded', seasonal: {} });
  expect(periods[4].net).toBe(90000);
  expect(suggestPlan(fund, periods.map(p => ({ ...p, hold: 20000 })), []).status).toBe('Usually overfunded');
});

it('uses repeated seasonal signals only on request and preserves zero overrides, removals and deadlines', () => {
  const plan = suggestPlan(fund, periods, [{ start: '2025-12-02', net: 20000 }, { start: '2024-12-01', net: 21000 }]);
  const saved = { ...fund, monthlyAmounts: { '11': 0 }, removedAllocationPeriods: ['2026-12-06'], allocationEndDate: '2026-12-13' };
  expect(previewHolds(saved, '2026-11-28', plan, true)).toEqual([
    { date: '2026-11-29', current: 0, proposed: 0, override: true },
    { date: '2026-12-13', current: 10000, proposed: 20500, override: false },
  ]);
  expect(previewHolds(saved, '2026-11-28', plan, false)[1].proposed).toBe(12500);
  expect(saved.allocationCents).toBe(10000);
});

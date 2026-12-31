import { it, expect } from 'vitest';
import { registerView } from './registerView';

const payment = { fundId: 2, transactionId: 7, date: '2026-12-28', description: 'Taco Bell', amount: -39, type: 'actual' };
const state = { id: 1, periodStart: '2026-12-27', transactions: [{ ...payment, coveredCents: 3900, remainingAfterCents: 1200 }] };
const rows = [payment, { ...payment, fundId: 1, excluded: true }, { ...payment, transactionId: 8, amount: 5, type: 'pending' },
  { fundId: 1, type: 'allocation', removed: true, date: '2026-12-20' }];
const view = options => registerView(rows, state, { scope: 'period', query: '', ...options });

it('keeps the source and scope of matching fund activity', () => {
  expect(view({ query: 'TACO', childFilter: '2', kind: 'spending' })[0].impact.remainingAfterCents).toBe(1200);
  expect(view({ kind: 'pending' })).toEqual(view({ kind: 'inflows' }));
  expect(view({ kind: 'excluded' })).toHaveLength(1);
  expect(view({ kind: 'excluded', scope: 'all' })).toHaveLength(2);
  expect(view({ kind: 'funding', scope: 'all', query: '12-20' })).toHaveLength(1);
});

it('never shows another fund’s drawdown or a stale amount', () => {
  const changed = [payment, { ...payment, fundId: 1 }, { ...payment, amount: -40 }, { ...payment, excluded: true }];
  const result = registerView(changed, state, { query: '' });
  expect(result.map(row => row.impact?.coveredCents)).toEqual([3900, undefined, undefined, undefined]);
});

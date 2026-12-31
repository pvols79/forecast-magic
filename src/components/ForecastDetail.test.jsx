import { boundaryLines, dailyMovement } from '../forecastDetail';
import { it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChakraProvider } from '@chakra-ui/react';
import ForecastDetail from './ForecastDetail';
import { projectCashFlow } from '../projection';
import { applyOperationalFunds } from '../availableToSpend';

it('shows cash, the unmatched bill, the combined hold and the spendable result', () => {
  const date = '2026-12-27';
  const account = { key: 'plaid:1', balance: 1000, baseline: { day: date, workingBalanceCents: 100000, issues: [] } };
  const bill = { accountKey: account.key, date, amount: -75, type: 'recurring-projected', description: 'Gas bill' };
  const ledger = projectCashFlow([account], [bill], account.key, 1, { anchorDate: date });
  const funds = [{ id: 1, name: 'Pets', remainingCents: 20000, ownRemainingCents: 5000,
    children: [{ id: 2, parentId: 1, name: 'Chester', remainingCents: 15000 }] }];
  const projection = applyOperationalFunds(ledger, { currentFunds: funds,
    days: ledger.dailyBalances.map(day => ({ date: day.date, funds, totalReservedCents: 20000 })) });
  const html = renderToStaticMarkup(<ChakraProvider><ForecastDetail account={account} projection={projection} /></ChakraProvider>);
  for (const value of ['Matches adjusted Lunch Money balance', 'Gas bill', '$925.00', 'Chester', '$725.00']) expect(html).toContain(value);
  expect(projection.fundsComplete).toBe(true);
  expect(applyOperationalFunds(ledger, { currentFunds: funds }).fundsComplete).toBe(false);
});

it('explains the chart balance across a rollover without charging carry-in again', () => {
  const date = '2026-12-31';
  const endDate = '2027-01-01';
  const account = { key: 'plaid:1', balance: 5000 };
  const bill = { accountKey: account.key, date: endDate, amount: -12.34, type: 'future', description: 'Bill' };
  const ledger = projectCashFlow([account], [bill], account.key, 1, { anchorDate: date, endDate });
  const vacation = { name: 'Vacation', carryInCents: 300000, allocationCents: 50000, resultingRemainingCents: 350000 };
  const projection = applyOperationalFunds(ledger, { days: [
    { date, funds: [], totalReservedCents: 300000 },
    { date: endDate, funds: [], totalReservedCents: 350000, boundaryAnnotations: [vacation] },
  ] });
  expect(dailyMovement(projection.dailyBalances, 1)).toEqual({
    previousAvailable: 200000, activity: -1234, fundImpact: -50000, available: 148766,
  });
  const item = { recurringId: 3496168, description: 'Sarah', amount: -245 };
  projection.recurringOccurrences = [
    { ...item, date: '2026-12-14', status: 'matched', transactionId: 2571084693 },
    { ...item, date: '2026-12-15', status: 'expected' },
  ];
  const html = renderToStaticMarkup(<ChakraProvider><ForecastDetail account={account} projection={projection} /></ChakraProvider>);
  for (const value of ['$3,500.00', '$1,487.66', 'Scheduled date only', 'Linked payment', '2571084693']) expect(html).toContain(value);
});

it('shows planned holds without hypothetical balances and keeps savings openings', () => {
  const date = '2026-12-31';
  const endDate = '2027-01-01';
  const account = { key: 'plaid:1', balance: 5000 };
  const ledger = projectCashFlow([account], [], account.key, 1, { anchorDate: date, endDate });
  const dining = { name: 'Food', fundId: 1, sourceFundId: 2, sourceFundName: 'Dining',
    fundType: 'operating', carryInCents: 434835, allocationCents: 20000, resultingRemainingCents: 454835 };
  const savings = { name: 'Trip', fundType: 'sinking', carryInCents: 30000, allocationCents: 5000 };
  expect(boundaryLines(dining)).toEqual(['Food / Dining · planned hold $200.00']);
  expect(boundaryLines(savings).join(' ')).toContain('$350.00');
  const projection = applyOperationalFunds(ledger, { days: [
    { date, funds: [], totalReservedCents: 30000 },
    { date: endDate, funds: [], totalReservedCents: 55000, boundaryAnnotations: [dining, savings] },
  ] });
  const html = renderToStaticMarkup(<ChakraProvider><ForecastDetail account={account} projection={projection} /></ChakraProvider>);
  for (const value of ['Dining', '-$200.00', 'Depends on spending', '$350.00']) expect(html).toContain(value);
  for (const value of ['$4,348.35', '$4,548.35']) expect(html).not.toContain(value);
});

it('explains early activity and warns about an unlinked manual paycheck without merging it', () => {
  const date = '2025-01-01';
  const endDate = '2025-01-02';
  const account = { key: 'plaid:1', balance: 500, baseline: { day: date, verifiedAt: date + 'T12:00:00Z',
    workingBalanceCents: 48000, issues: [], verifiedFuture: [{ id: '8', date: endDate, cents: -2000,
      description: 'Sample bill', status: 'Replaced', replacementId: '9', bankStatus: 'pending', changeCents: 0 }] } };
  const pay = { accountKey: account.key, date: endDate, transactionId: 12, amount: 200, type: 'future',
    description: 'Sample payroll', lunchMoneySource: 'manual' };
  const ledger = projectCashFlow([account], [pay, { ...pay, transactionId: undefined, amount: 220, type: 'recurring-projected', recurringId: 5 }],
    account.key, 1, { anchorDate: date, endDate });
  const projection = applyOperationalFunds(ledger);
  const html = renderToStaticMarkup(<ChakraProvider><ForecastDetail account={account} projection={projection} /></ChakraProvider>);
  for (const value of ['Future-dated transactions already included', 'Sample bill', 'Replaced · LM #9', 'Both count']) expect(html).toContain(value);
  expect(projection.dailyBalances.at(-1).balance).toBe(900);
});

it('defers large closed tables and reports refresh measurements', () => {
  const date = '2026-12-27';
  const account = { key: 'plaid:1', balance: 1000 };
  const projection = applyOperationalFunds(projectCashFlow([account], [], account.key, 1, { anchorDate: date }),
    { days: [{ date, funds: [], totalReservedCents: 0 }] });
  projection.timings = { model: 12.3 };
  projection.recurringOccurrences = Array.from({ length: 60 }, (_, recurringId) =>
    ({ date, recurringId, description: 'Deferred merchant', amount: -1, status: 'expected' }));
  const html = renderToStaticMarkup(<ChakraProvider><ForecastDetail account={account} projection={projection} /></ChakraProvider>);
  expect(html).toContain('Refresh performance');
  expect(html).toContain('12.3 ms');
  expect(html).not.toContain('Deferred merchant');
});

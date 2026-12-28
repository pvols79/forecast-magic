import { dailyMovement } from '../forecastDetail';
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

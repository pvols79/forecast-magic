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

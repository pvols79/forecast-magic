import { LunchMoneyService } from './lunchMoneyService.js';
import { it, expect, afterEach } from 'vitest';
import { closeDatabase, configureDatabase } from '../db/database.js';
import { runMigrations } from '../db/migrate.js';
import { captureBaseline } from './forecastValidationService.js';
import { forecastLedger, forecastStart } from './forecastLedger.js';
import { projectCashFlow } from '../../src/projection.js';
import { applyOperationalFunds } from '../../src/availableToSpend.js';
import { getDateInTimezone, addDays } from '../domain/periods.js';

afterEach(closeDatabase);
const today = getDateInTimezone(new Date(), 'UTC');
const day = addDays(today,-3);
const key = 'plaid:1';
const payment = (transactionId, amount, date = day, lunchMoneySource = 'api') => ({
  accountKey: key, transactionId, amount, date, lunchMoneySource, type: 'actual',
  description: 'Merchant ' + Math.abs(amount), balanceTreatment: 'unreflected',
});
const rows = [-32.82,-33.42,-225.14,-233.20,-27,-10.73,-40,-1100].map((n,i) => payment(i+1,n));
rows.at(-1).recurringId = 42;
const save = (transactions, date, balance) => captureBaseline({
  accountKey: key, verifiedAt: date + 'T00:00:00Z', startDate: day,
  confirmedReconciled: true, reason: 'Verified bank register', workingBalanceCents: balance,
  included: transactions.map(t => [String(t.transactionId),Math.round(t.amount * 100)]),
}, { settingsRepository: { get: () => 'UTC' }, getTransactions: async () => transactions });
function project(transactions, balance = 22338.83) {
  const ledger = forecastLedger({ key, balance },transactions,today,'UTC',new Date().toISOString(),forecastStart(key,today));
  const recurring = { accountKey: key, date: day, type: 'recurring-projected', recurringId: 42, amount: -1100 };
  return projectCashFlow([ledger.account],[...ledger.transactions,recurring],key,1,{anchorDate:today});
}
it('rolls a three-day-old baseline forward exactly once and resets at the next reconciliation',async () => {
  configureDatabase(':memory:'); runMigrations();
  await save(rows,day,2063652);
  expect(project(rows).openingBalance.ledgerBalance).toBe(20636.52);
  const posted = payment(100,-27,today,'plaid');
  const current = [...rows.filter(t => t.amount !== -27),posted,payment(101,-10,day),payment(102,100,today,'plaid')];
  const result = project(current,21000);
  expect(result.openingBalance.ledgerBalance).toBe(20726.52);
  expect(result.openingBalance.baseline.issues).toEqual([]);
  expect(applyOperationalFunds(result,{days:[{date:today,totalReservedCents:10000}]}).openingBalance.availableToSpend).toBe(20626.52);
  const overlap = project([...rows,posted]).openingBalance;
  expect(overlap.ledgerBalance).toBe(20636.52);
  expect(overlap.baseline.issues.length).toBeGreaterThan(0);
  await save(current,today,2072652);
  expect(project(current).openingBalance.adjustmentTotal).toBe(0);
  expect(project([...current,payment(103,-5,today)]).openingBalance.ledgerBalance).toBe(20721.52);
});

it('keeps overdue and same-day estimates across a baseline, counting a changed payment once',async () => {
  configureDatabase(':memory:'); runMigrations();
  const paid = { ...payment(1,-59), recurringId: 42, lunchMoneySource: 'recurring' };
  await save([paid],day,100000);
  const ledger = forecastLedger({ key, balance: 1000 },[paid],today,'UTC',new Date().toISOString(),day);
  const due = (date,amount,recurringId) => ({ accountKey:key, date, amount, type:'recurring-projected', recurringId });
  const result = projectCashFlow([ledger.account],[...ledger.transactions,
    due(day,-60,42),due(addDays(day,-30),-60,42),due(day,100,43),due(today,-20,44),
    due(addDays(today,1),200,43)],key,1,{anchorDate:today});
  expect(result.openingBalance.ledgerBalance).toBe(1020);
  expect(result.dailyBalances[1].balance).toBe(1220);
});
it('uses only the settlement difference on a linked replacement', async () => {
  configureDatabase(':memory:'); runMigrations();
  const hold = { ...payment(15,-60,day,'plaid'), isPending:true, bankId:'hold' };
  await save([hold],day,100000);
  const settled = { ...payment(16,-65,today,'plaid'), pendingId:'hold' };
  const ledger = forecastLedger({ key, balance:995 },[settled],today,'UTC',new Date().toISOString(),day);
  expect(ledger.transactions[0]).toMatchObject({ amount:-5, priorId:'15', lmAmount:-65 });
});

it('keeps querying an overdue schedule beyond the rolling window until LM resolves it', async () => {
  configureDatabase(':memory:'); runMigrations();
  const service = new LunchMoneyService();
  const starts = [];
  service.get = async (_, params) => {
    starts.push(params.start_date);
    return { recurring: [{ id: 1, amount: 50, plaid_account_id: 1,
      matches: { missing_transaction_dates: starts.length < 3 ? ['2026-01-10'] : [] } }] };
  };
  for (const start of ['2026-01-01','2026-05-01','2026-06-01','2026-07-01']) {
    await service.getRecurringData(start,'2026-12-31',{ forecast:true });
  }
  expect(starts).toEqual(['2026-01-01','2026-01-10','2026-01-10','2026-07-01']);
});

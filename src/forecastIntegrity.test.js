import { expect, it } from 'vitest';
import { projectOperationalFunds } from '../server/domain/operationalFunds';
import { OperationalFundService } from '../server/services/operationalFundService';
import { projectCashFlow } from './projection';
import { applyOperationalFunds } from './availableToSpend';
import { checkForecast } from './forecastIntegrity';
import { assessForecastConfidence } from './forecastConfidence';

const anchorDate = '2026-12-28';
const accountKey = 'plaid:1';
const now = Date.parse(anchorDate + 'T12:00:00Z');
const account = { key: accountKey, balance: 1000, lastUpdated: new Date(now - 60000).toISOString(),
  baseline: { workingBalanceCents: 100000, verifiedAt: new Date(now).toISOString(), issues: [] } };
const fund = { id: 1, accountKey, name: 'Dining', active: true, categoryIds: [10], excludedTransactionIds: ['3'],
  periodType: 'weekly', weeklyStartDay: 1, fundType: 'operating', allocationMode: 'scheduled',
  allocationCents: 20000, rolloverMode: 'full', openingCapCents: 40000, createdOn: anchorDate };
const events = [
  { date: '2026-12-29', amount: -240, transactionId: 1, recurringId: 12 },
  { date: '2026-12-29', amount: -200, type: 'recurring-projected', recurringId: 12 },
  { date: '2026-12-30', amount: 55, transactionId: 2 },
  { date: '2026-12-31', amount: -20, transactionId: 3 },
].map(row => ({ accountKey, categoryId: 10, type: 'future', ...row }));

function model(endDate) {
  const funds = projectOperationalFunds({ anchorDate, endDate, funds: [fund], accountKey, transactions: events });
  const ledger = projectCashFlow([account], events, accountKey, 1, { anchorDate, endDate });
  return { ...applyOperationalFunds(ledger, funds), generatedAt: new Date(now).toISOString() };
}
it('checks three years of holds alongside linked payments, overspending, refunds and exclusions', () => {
  const end = '2029-12-28';
  const result = model(end);
  expect(result.dailyBalances.slice(0, 4).map(d => d.availableBalance)).toEqual([800,760,800,780]);
  expect(result.dailyBalances.at(-1).availableBalance).toBe(780 - 156 * 200);
  expect(result.dailyBalances.at(-1).operationalFunds[0].remainingCents).toBe(40000);
  expect(checkForecast(result, end)).toEqual({ days: 1097, end });
  expect(result.keyEvents.find(e => e.is_subtotal)).toMatchObject({ date: '2026-12-31', description: 'Monthly Subtotal (December 2026)' });
});
it('identifies the first inconsistent day and prevents a reliable rating', () => {
  const end = '2027-01-01';
  const result = model(end);
  const assess = () => assessForecastConfidence({ account, now, projection: { ...result, integrity: checkForecast(result, end) } });
  expect(assess().rating).toBe('Reliable');
  result.dailyBalances[1].availableBalance += 0.01;
  expect(checkForecast(result, end)).toMatchObject({ date: '2026-12-29', difference: 1 });
  expect(assess().rating).toBe('Low confidence');
  result.dailyBalances[1].operationalFunds.pop();
  expect(checkForecast(result, end).issue).toBe('Missing fund hold');
});
it('distinguishes an empty account from a missing fund response', async () => {
  const empty = await new OperationalFundService({ listByAccount: () => [] }, { getTransactions() {} })
    .getProjection(accountKey, anchorDate, anchorDate);
  const ledger = projectCashFlow([account], [], accountKey, 1, { anchorDate, endDate: anchorDate });
  expect(checkForecast(applyOperationalFunds(ledger, empty), anchorDate).days).toBe(1);
  expect(checkForecast(applyOperationalFunds(ledger), anchorDate).issue).toBe('Incomplete fund data');
});

it('replays older corrections through caps and matches a fresh calculation after a settlement', () => {
  const earlier = '2026-12-07';
  const history = [earlier, '2026-12-14', '2026-12-21', anchorDate].map(periodStart =>
    ({ periodStart, allocationCents: 20000, carryInCents: 0 }));
  const options = { anchorDate, endDate: '2027-01-31', accountKey,
    funds: [{ ...fund, createdOn: earlier, recordedAllocationHistory: history }],
    checkpoints: new Map([[1, history[0]]]),
    transactions: history.slice(0, 3).map(({ periodStart }, i) => ({
      accountKey, date: periodStart, transactionId: i + 10, categoryId: 10, type: 'pending', amount: -180,
    })) };
  const replayCache = new Map();
  const refresh = () => projectOperationalFunds({ ...options, replayCache });
  expect(refresh().currentReservedCents).toBe(26000);
  Object.assign(options.transactions[1], { type: 'actual', amount: -230 });
  expect(refresh().currentReservedCents).toBe(22000);
  expect(refresh()).toEqual(projectOperationalFunds(options));
  options.transactions[1].categoryId = 11;
  expect(refresh().currentReservedCents).toBe(40000);
  expect(refresh()).toEqual(projectOperationalFunds(options));
});

import { describe, expect, it } from 'vitest';
import { observeLedger } from './forecastSnapshot.js';
import { projectCashFlow } from '../../src/projection.js';
import { applyOperationalFunds } from '../../src/availableToSpend.js';
import { LunchMoneyService } from '../services/lunchMoneyService.js';

const key = 'plaid:1';
const today = '2026-12-19';
const service = new LunchMoneyService();
const tags = new Map([[1, 'n8n_proc'], [2, 'LM_Manual']]);
const rows = [80.97, 13.99, 14.26, 72.38, 53.09].map((amount, id) =>
  service.normalizeTransaction({ id, plaid_account_id: 1, date: '2026-12-18', amount, source: 'api', tag_ids: [1] }, today, tags));
function run(balance, events, previous, date = today, hour = 12) {
  const account = { key, balance, lastUpdated: date + 'T' + hour + ':00:00Z' };
  const result = observeLedger(account, events, date, previous);
  return { ...result, projection: projectCashFlow([account], result.events, key, 1, { anchorDate: date }) };
}
describe('observed balances', () => {
  it('preserves the five charges over a balance update and repeated refreshes', () => {
    const first = run(16033.46, rows);
    const next = run(15798.77, rows, first.state, today, 13);
    const again = run(15798.77, rows, next.state, today, 14);
    for (const row of [first, next, again]) expect(row.projection.openingBalance.ledgerBalance).toBe(15798.77);
    expect(next.projection.openingBalance.adjustmentEvents).toHaveLength(0);
    expect(run(15798.77, [], next.state).projection.openingBalance.ledgerBalance).toBe(15798.77);
  });
  it('stops deducting a scheduled tagged replacement after verification and resumes on revocation', () => {
    const raw = { id: 42, plaid_account_id: 1, date: today, amount: 40, source: 'api', tag_ids: [1] };
    const entry = { transactionId: '42', accountKey: key, snapshot: { date: today, amountCents: -4000, source: 'api' } };
    const event = (date, clearance) => service.normalizeTransaction(raw, date, tags, [clearance]);
    const yesterday = '2026-12-18';
    const scheduled = run(100, [event(yesterday, entry)], undefined, yesterday);
    expect(scheduled.projection.dailyBalances[1].balance).toBe(60);
    const verified = run(100, [event(today, entry)], scheduled.state);
    expect(verified.projection.openingBalance.ledgerBalance).toBe(100);
    const revoked = run(100, [event(today, { ...entry, revokedAt: today })], verified.state);
    expect(revoked.projection.openingBalance.ledgerBalance).toBe(60);
  });
  it('keeps ordinary annotations from changing the December opening and reserve calculation', () => {
    const other = [100,34.29,88.77,47.11,21.86,246,54.22,117,64.50,23.56,88.73,11.28,32.63,17.55,239.27,60.03]
      .map((amount, i) => service.normalizeTransaction({ id: 10 + i, plaid_account_id: 1, date: today, amount,
        source: i ? 'api' : 'manual', tag_ids: [i ? 1 : 2] }, today, tags));
    for (const auditClearance of [undefined, { reason: 'verified' }]) {
      const { projection } = run(16033.46, [...rows.map(t => ({ ...t, auditClearance })), ...other]);
      const result = applyOperationalFunds(projection, { days: [{ date: today, totalReservedCents: 978511 }] });
      expect(result.openingBalance.adjustmentTotal).toBe(-1481.49);
      expect(result.openingBalance.availableToSpend).toBeCloseTo(4766.86);
    }
  });
  it('keeps an unresolved partial change visible and does not select arbitrary charges', () => {
    const next = run(950, rows, run(1000, rows).state, today, 13);
    expect(next.state.uncertain).toBe(true);
    expect(next.projection.openingBalance.adjustmentEvents).toHaveLength(5);
  });
  it.each([-500, 500])('carries a scheduled manual entry through midnight (%s)', amount => {
    const future = { ...rows[0], date: '2026-12-20', type: 'future', amount, lunchMoneySource: 'manual', balanceTreatment: 'included' };
    const first = run(1000, [future]);
    expect(first.projection.dailyBalances[0].balance).toBe(1000);
    expect(first.projection.dailyBalances[1].balance).toBe(1000 + amount);
    const actual = { ...future, type: 'actual' };
    const due = run(1000, [actual], first.state, future.date);
    expect(due.projection.openingBalance.ledgerBalance).toBe(1000 + amount);
    const posted = run(1000 + amount, [{ ...actual, transactionId: 22, lunchMoneySource: 'plaid' }], due.state, future.date, 13);
    expect(posted.projection.openingBalance.ledgerBalance).toBe(1000 + amount);
  });
});

it('carries inclusion after cleanup retains an observed API replacement and flags uncertainty', () => {
  const api = { ...rows[1], description: 'Merchant' };
  const bank = { ...api, transactionId: 555, balanceTreatment: 'included', lunchMoneySource: 'plaid' };
  const first = run(1000, [api, bank]);
  const next = run(1000, [api], first.state);
  expect(next.projection.openingBalance.ledgerBalance).toBe(1000);
  expect(next.state.uncertain).toBe(true);
  const different = run(1000, [{ ...api, description: 'Other' }], first.state);
  expect(different.projection.openingBalance.ledgerBalance).toBe(986.01);
});

it('does not reapply native pending on the day of an inferred balance update', () => {
  const pending = [{ ...rows[1], type: 'pending', isPending: true, date: today }];
  const state = run(1000, pending).state;
  expect(run(986.01, pending, state, today, 13).projection.dailyBalances[0].balance).toBe(986.01);
});

it('retains the purchase when its import arrives before the balance update', () => {
  const payment = { ...rows[1], description: 'Paramount' };
  const cleared = { ...payment, transactionId: 999, lunchMoneySource: 'plaid', balanceTreatment: 'included' };
  const original = run(1000, [payment]);
  const imported = run(1000, [cleared], original.state);
  const repeated = run(1000, [cleared], imported.state);
  const refreshed = run(986.01, [cleared], repeated.state, today, 14);
  for (const reading of [original, imported, repeated, refreshed]) {
    expect(reading.projection.openingBalance.ledgerBalance).toBe(986.01);
  }
  expect(refreshed.projection.openingBalance.adjustmentEvents).toHaveLength(0);
});

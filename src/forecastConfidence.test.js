import { describe, expect, it } from 'vitest';
import { assessForecastConfidence } from './forecastConfidence';

const now = Date.parse('2026-12-09T17:00:00Z');
const account = { key: 'plaid:1', balance: 20000, lastUpdated: '2026-12-09T16:55:00Z' };
const projection = { generatedAt: '2026-12-09T16:59:00Z', openingBalance: { date: '2026-12-09' }, eventDecisions: [] };
const assess = values => assessForecastConfidence({ now, account, projection, ...values });
describe('forecast confidence', () => {
  it('does not equate no detected problems with verified bank reconciliation', () => expect(assess().status).toBe('Current'));
  it('cannot assess a failed request or missing calculation', () => {
    expect(assess({ error: 'Request failed' }).status).toBe('Cannot assess');
    expect(assess({ projection: null }).status).toBe('Cannot assess');
  });
  it('flags old and unknown balance timestamps even without newer imports', () => {
    expect(assess({ account: { ...account, lastUpdated: '2026-12-08T16:00:00Z' } }).issues[0].code).toBe('stale-balance');
    expect(assess({ account: { ...account, lastUpdated: null } }).issues[0].code).toBe('unknown-balance-time');
  });
  it('detects imports newer than a balance and stops flagging them after balance catches up', () => {
    const event = { transactionId: 2, date: '2026-12-09', lunchMoneySource: 'plaid', modelTreatment: 'included-in-bank', amount: 10000, createdAt: '2026-12-09T16:56:00Z' };
    const next = { ...projection, eventDecisions: [event] };
    expect(assess({ projection: next }).issues[0]).toMatchObject({ code: 'newer-imports', amountCents: 1000000 });
    expect(assess({ projection: next, account: { ...account, lastUpdated: '2026-12-09T16:58:00Z' } }).status).toBe('Current');
  });
  it('keeps ordinary pending separate from potential duplicates and old placeholders', () => {
    const pending = { date: '2026-12-09', modelTreatment: 'opening', description: 'Merchant', amount: -20 };
    expect(assess({ projection: { ...projection, eventDecisions: [pending] } })).toMatchObject({ status: 'Current', pendingCents: -2000 });
    const imported = { ...pending, lunchMoneySource: 'plaid', modelTreatment: 'included-in-bank' };
    expect(assess({ projection: { ...projection, eventDecisions: [pending, imported] } }).issues[0].code).toBe('possible-duplicates');
  });
  it('flags missing recurring, material future income, changed clearances, and stale calculations', () => {
    const events = [{ type: 'recurring-projected', modelTreatment: 'opening', amount: -150 }, { modelTreatment: 'projected', date: '2026-12-10', amount: 3800 }, { clearanceNeedsReview: true }];
    expect(assess({ projection: { ...projection, generatedAt: '2026-12-09T16:00:00Z', eventDecisions: events } }).issues.map(row => row.code)).toEqual(['stale-calculation', 'missing-recurring', 'clearance-changed', 'income-assumptions']);
  });
  it('compares snapshots only for the selected account', () => {
    expect(assess({ previous: { accountKey: 'plaid:2', balanceCents: 1 } }).status).toBe('Current');
    expect(assess({ previous: { accountKey: 'plaid:1', balanceCents: 1000000 } }).issues[0].code).toBe('balance-change');
  });
});

it('scores evidence separately and does not penalize planned income', () => {
  expect(assess().score).toBe(90);
  const verified = { ...projection, review: { completedAt: new Date(now).toISOString(), verdict: 'reconciled' },
    eventDecisions: [{ date: '2026-12-15', amount: 800, modelTreatment: 'projected' }] };
  expect(assess({ projection: verified }).score).toBe(100);
  expect(assess({ projection: { ...verified, balanceUncertain: true, gapCents: -23469 } }).score).toBe(70);
  expect(assess({ projection: { ...verified, operationalFunds: [{}], dailyBalances: [{}] } }).score).toBeLessThan(50);
  expect(assess({ error: 'offline' }).score).toBeNull();
});

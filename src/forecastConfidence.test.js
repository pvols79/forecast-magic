import { it, expect } from 'vitest';
import { assessForecastConfidence } from './forecastConfidence';
import { balanceWalkthrough } from './forecastDetail';

const now = Date.parse('2026-12-27T17:00:00Z');
const at = hours => new Date(now - hours * 3600000).toISOString();
const account = { lastUpdated: at(1) };
const baseline = { verifiedAt: at(48), workingBalanceCents: 2063652, issues: [] };
const actual = [-32.82,-33.42,-225.14,-233.20,-27,-10.73,-40,-1100].map(lmAmount =>
  ({ date: '2026-12-26', lmAmount, lmOutstanding: true }));
const opening = { date: '2026-12-27', syncedAccountBalance: 22338.83, baseline, ledgerBalance: 20636.52 };
const projection = { openingBalance: opening, generatedAt: at(0), eventDecisions: actual, fundsComplete: true };
const assess = (changes = {}, overrides = {}) => assessForecastConfidence({ now, account, projection: { ...projection, ...changes }, ...overrides });
it('compares working cash before recurring bills and income, down to the cent', () => {
  const adjustmentEvents = [{ amount: -100 }, { amount: 250 }, { amount: -10, priorId: '1' },
    { type: 'recurring-projected', amount: -1200 }, { type: 'recurring-projected', amount: 600 }];
  const openingBalance = { ...opening, adjustmentEvents, syncedAccountBalance: 22478.83, ledgerBalance: 20176.52 };
  const walk = balanceWalkthrough(openingBalance, actual);
  expect(walk).toMatchObject({ working: 2077652, adjusted: 2077652, difference: 0 });
  expect(walk.steps.at(-1).running).toBe(2017652);
  expect(assess({ openingBalance })).toMatchObject({ score: 100, rating: 'Reliable' });
  expect(assess({ openingBalance: { ...openingBalance, syncedAccountBalance: 22478.84 } })).toMatchObject({ difference: -1, score: 60 });
});
it('requires real evidence, fresh inputs and complete reservations', () => {
  expect(assess({}, { error: 'offline' }).score).toBeNull();
  expect(assess({ openingBalance: { ...opening, baseline: null } }).score).toBe(50);
  expect(assess({}, { account: { lastUpdated: at(25) } }).score).toBe(80);
  expect(assess({ generatedAt: at(1) }).score).toBe(80);
  expect(assess({ fundsComplete: false })).toMatchObject({ rating: 'Review', score: 95 });
  expect(assess({ openingBalance: { ...opening, baseline: { ...baseline, verifiedAt: at(169) } } })).toMatchObject({ rating: 'Review', score: 90 });
});
it('flags outstanding overlaps and placeholders strictly older than ten days', () => {
  const pending = { ...actual[0], date: '2026-12-17' };
  const imported = { ...pending, lmOutstanding: false, lunchMoneySource: 'plaid', date: '2026-12-19' };
  const score = e => assess({ eventDecisions: [e, imported, ...actual.slice(1)] }).score;
  expect(score(pending)).toBe(85);
  expect(score({ ...pending, date: '2026-12-16' })).toBe(75);
});

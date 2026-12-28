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
  expect(assess({ openingBalance: { ...opening, baseline: null } }).score).toBe(60);
  expect(assess({}, { account: { lastUpdated: at(25) } }).score).toBe(80);
  expect(assess({ generatedAt: at(1) }).score).toBe(80);
  expect(assess({ fundsComplete: false })).toMatchObject({ rating: 'Review', score: 95 });
  expect(assess({ openingBalance: { ...opening, baseline: { ...baseline, verifiedAt: at(169) } } })).toMatchObject({ rating: 'Review', score: 90 });
});
it('flags outstanding overlaps and placeholders strictly older than ten days', () => {
  const pending = { ...actual[0], description: 'Publix', date: '2026-12-17' };
  const imported = { ...pending, lmOutstanding: false, lunchMoneySource: 'plaid', date: '2026-12-19' };
  const score = e => assess({ eventDecisions: [e, imported, ...actual.slice(1)] }).score;
  expect(score(pending)).toBe(85);
  expect(score({ ...pending, date: '2026-12-16' })).toBe(75);
});
it('distinguishes sync skew, changes during loading and persistent newer imports', () => {
  const check = (offset, requestedAt = at(0.01)) => assess({ requestedAt, eventDecisions: [...actual,
    { date: opening.date, lunchMoneySource: 'plaid', amount: -1, createdAt: new Date(now - 3600000 + offset).toISOString() }] });
  expect(check(1698)).toMatchObject({ score: 100, issues: [] });
  expect(check(1698, at(1.01))).toMatchObject({ score: 95, issues: ['LM updated during forecast'] });
  expect(check(60000).score).toBe(100);
  expect(check(60001)).toMatchObject({ score: 80, guidance: expect.stringContaining('Lunch Money') });
});
it('does not flag unrelated or later purchases against an older posted payment', () => {
  const imported = { date: '2026-12-26', description: 'Urban PT', amount: -25, lunchMoneySource: 'plaid' };
  const pending = { date: opening.date, description: 'Urban PT', amount: -25, lmOutstanding: true };
  const check = candidate => assess({ openingBalance: { ...opening, baseline: null }, eventDecisions: [imported, candidate] });
  expect(check(pending).score).toBe(60);
  expect(check({ ...pending, date: imported.date, description: 'Dutch Bros' }).score).toBe(60);
  expect(check({ ...pending, date: imported.date }).score).toBe(45);
});

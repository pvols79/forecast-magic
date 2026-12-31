import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { closeDatabase, configureDatabase } from '../db/database.js';
import { runMigrations } from '../db/migrate.js';
import { captureBaseline, getForecastValidation, loadBaseline } from './forecastValidationService.js';
import { LunchMoneyService } from './lunchMoneyService.js';
import { projectCashFlow } from '../../src/projection.js';
import { balanceWalkthrough } from '../../src/forecastDetail.js';
import { assessForecastConfidence } from '../../src/forecastConfidence.js';

const key = 'plaid:19';
const day = '2024-12-31';
const due = '2025-01-01';
const later = '2025-02-01';
const now = date => date + 'T18:00:00Z';
const row = (id, date, amount, extra = {}) => ({
  accountKey: key, transactionId: id, description: 'Fixture ' + id, date, amount,
  type: date > day ? 'future' : 'actual', lunchMoneySource: 'manual', balanceTreatment: 'unreflected', ...extra,
});
const bill = (date, recurringId = 77, amount = -50) => ({ accountKey: key, date, recurringId, amount, type: 'recurring-projected' });
const past = row(1, day, -20);
const early = row(2, due, -42.99, { recurringId: 77, bankId: 'hold', isPending: true });
const verify = t => ({ id: String(t.transactionId), date: t.date, cents: Math.round(t.amount * 100),
  alreadyIncluded: true, bankStatus: 'pending', evidence: 'Synthetic bank evidence' });
const input = { accountKey: key, startDate: day, verifiedAt: day + 'T16:00:00Z', workingBalanceCents: 93701,
  reason: 'Synthetic reconciliation', confirmedReconciled: true, included: [['1', -2000]], verifiedFuture: [verify(early)] };
const service = new LunchMoneyService();
service.settingsRepository = { get: () => 'UTC' };
let live;
let balance;
let directory;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(now(day)));
  directory = mkdtempSync(join(tmpdir(), 'verified-future-'));
  configureDatabase(join(directory, 'test.db'));
  runMigrations();
  live = [past, early];
  balance = 1000;
  service.getPlaidAccounts = async () => [{ key, balance, lastUpdated: new Date(Date.now() - 60000).toISOString() }];
  service.getTransactions = async (from, end) => live.filter(t => from <= t.date && t.date <= end);
});
afterEach(() => {
  closeDatabase();
  vi.useRealTimers();
  rmSync(directory, { recursive: true, force: true });
});
const save = changes => captureBaseline({ ...input, ...changes }, service);
async function forecast(anchor = day, endDate = later, recurring = []) {
  vi.setSystemTime(new Date(now(anchor)));
  const { account, transactions } = await service.getForecastLedger(key, day, endDate, anchor);
  const projection = projectCashFlow([account], [...transactions, ...recurring], key, 2, { anchorDate: anchor, endDate });
  const walk = balanceWalkthrough(projection.openingBalance, projection.eventDecisions);
  const confidence = assessForecastConfidence({ account, projection: { ...projection, generatedAt: now(anchor), fundsComplete: true } });
  return { ...projection, ...walk, confidence, issues: account.baseline.issues };
}

it('reconciles pending cash exactly, including outside the horizon, across restart, month and year', async () => {
  await save();
  closeDatabase();
  runMigrations();
  expect(getForecastValidation(key)).toMatchObject({ verifiedFuture: input.verifiedFuture, verifiedFutureNetCents: -4299 });
  for (const anchor of [day, due, '2025-01-02']) {
    const result = await forecast(anchor, anchor);
    expect(result).toMatchObject({ adjusted: 93701, working: 93701, difference: 0, confidence: { score: 100 } });
    expect(result.dailyBalances[0].balance).toBe(937.01);
  }
  balance = 999;
  expect((await forecast()).confidence).toMatchObject({ difference: 100, score: 60 });
});

it('leaves a genuine future bill and variable paycheck intact while consuming only linked occurrences', async () => {
  live.push(row(3, '2025-01-09', 1234.56, { recurringId: 88 }), row(4, '2025-01-05', -100));
  await save();
  const result = await forecast(day, later, [bill(due), bill(later), bill('2025-01-09', 88, 999)]);
  expect(result.keyEvents.filter(e => !e.is_subtotal).map(e => e.amount)).toEqual([-100, 1234.56, -50]);
  expect(result.dailyBalances.at(-1).balance).toBe(2021.57);
});

it('keeps unrelated manual entries without recurring IDs independent of scheduled income', async () => {
  live.push(row(4, due, 120));
  await save();
  expect((await forecast(day, due, [bill(due, 88, 120)])).dailyBalances.at(-1).balance).toBe(1177.01);
});

it('handles mixed pending and posted exceptions and signed readback totals', async () => {
  const credit = row(3, later, 20.50);
  const posted = row(4, due, -5);
  live.push(credit, posted);
  const result = await save({ workingBalanceCents: 95751, verifiedFuture: [verify(early), verify(credit), { ...verify(posted), bankStatus: 'posted' }] });
  expect(result.verifiedFutureNetCents).toBe(-2749);
  expect(await forecast()).toMatchObject({ working: 95751, difference: 0 });
  expect((await forecast()).dailyBalances.at(-1).balance).toBe(957.51);
});

it.each([[-42.99, 0], [-45.99, -300], [-40.99, 200]])('applies only the bank-linked settlement delta for %s', async (amount, delta) => {
  await save();
  live = [past, row(9, day, amount, { pendingId: 'hold', lunchMoneySource: 'plaid', balanceTreatment: 'included' })];
  balance += amount;
  const result = await forecast(day, due, [bill(due)]);
  expect(result).toMatchObject({ working: 93701 + delta, difference: 0, issues: [] });
  expect(result.dailyBalances.at(-1).balance).toBe((93701 + delta) / 100);
  expect((await forecast(due, due)).working).toBe(93701 + delta);
});

it('applies a same-ID edit immediately once, then recognizes posting', async () => {
  await save();
  live[1] = { ...early, amount: -45.99 };
  expect(await forecast(day, day)).toMatchObject({ working: 93401, difference: 0 });
  live[1] = { ...live[1], isPending: false, balanceTreatment: 'included', lunchMoneySource: 'plaid' };
  balance = 954.01;
  expect(await forecast(due)).toMatchObject({ working: 93401, difference: 0 });
});

it('requires fresh evidence for a vanished hold and accepts a confirmed reversal once', async () => {
  await save();
  live = [past];
  const missing = await forecast(day, due, [bill(due)]);
  expect(missing.issues.join()).toMatch(/Missing/);
  expect(missing.dailyBalances.at(-1).balance).toBe(937.01);
  const next = { verifiedAt: day + 'T17:00:00Z', verifiedFuture: [], workingBalanceCents: 98000 };
  await expect(save(next)).rejects.toThrow(/resolve/);
  const resolvedFuture = [{ id: '2', outcome: 'reversed', evidence: 'Bank confirmed release' }];
  await save({ ...next, resolvedFuture });
  expect(await forecast()).toMatchObject({ working: 98000, difference: 0 });
  expect((await forecast(due)).working - missing.working).toBe(4299);
});

it('keeps occurrence identity after approved replacement and a subsequent reconciliation', async () => {
  await save();
  live = [past, row(8, day, -45.99, { lunchMoneySource: 'plaid', balanceTreatment: 'included' })];
  balance = 954.01;
  const next = { verifiedAt: day + 'T17:00:00Z', workingBalanceCents: 93401, included: [...input.included, ['8', -4599]],
    verifiedFuture: [], resolvedFuture: [{ id: '2', outcome: 'replaced', replacementId: '8', evidence: 'Bank statement' }] };
  await save(next);
  await save(next);
  expect((await forecast(day, due, [bill(due)])).dailyBalances.at(-1).balance).toBe(934.01);
});

it('flags ambiguous imports, preserving independent payments with identical names and amounts', async () => {
  await save();
  const posted = row(5, day, early.amount, { description: early.description, lunchMoneySource: 'plaid', balanceTreatment: 'included' });
  live.push(posted);
  expect((await forecast()).working).toBe(89402);
  live = [past, posted, { ...posted, transactionId: 6 }];
  expect((await forecast()).issues.join()).toMatch(/Ambiguous/);
});

it('rejects duplicates, conflicting retries, incomplete registers and mismatched evidence', async () => {
  const e = verify(early);
  for (const bad of [{ id: '1' }, { date: day }, { date: later }, { cents: 4299 }, { alreadyIncluded: false }, { evidence: '' }]) {
    await expect(save({ verifiedFuture: [{ ...e, ...bad }] })).rejects.toThrow();
  }
  await expect(save({ verifiedFuture: [e, e] })).rejects.toThrow();
  await expect(save({ included: [] })).rejects.toThrow();
  live[1] = { ...early, accountKey: 'plaid:20' };
  await expect(save()).rejects.toThrow();
  expect(loadBaseline(key)).toBeNull();
  live[1] = early;
  await save();
  await expect(save({ verifiedFuture: [{ ...e, bankStatus: 'posted' }] })).rejects.toThrow(/Conflicting/);
  await expect(save({ verifiedFuture: [], verifiedAt: day + 'T17:00:00Z' })).rejects.toThrow(/Reverify/);
});

it('allows a new through-day register to supersede an early inclusion without another debit', async () => {
  await save();
  await save({ verifiedAt: day + 'T17:00:00Z' });
  vi.setSystemTime(new Date(now(due)));
  await save({ verifiedAt: due + 'T15:00:00Z', verifiedFuture: [], included: [...input.included, ['2', -4299]] });
  expect(await forecast(due, due, [bill(due)])).toMatchObject({ working: 93701, difference: 0 });
});

it('recognizes a unique removed manual placeholder and retains its intended occurrence', async () => {
  live[1] = { ...early, bankId: undefined, isPending: false };
  await save();
  live[1] = row(9, day, -42.99, { description: early.description, lunchMoneySource: 'plaid', balanceTreatment: 'included' });
  balance = 957.01;
  const result = await forecast(day, due, [bill(due)]);
  expect(result).toMatchObject({ working: 93701, difference: 0, issues: [] });
  expect(result.dailyBalances.at(-1).balance).toBe(937.01);
});

it('counts a linked bank replacement once while both IDs are visible', async () => {
  await save();
  live.push(row(9, day, -45.99, { pendingId: 'hold', lunchMoneySource: 'plaid', balanceTreatment: 'included' }));
  balance = 954.01;
  const result = await forecast(day, due, [bill(due)]);
  expect(result).toMatchObject({ working: 93401, difference: 0 });
  expect(result.issues.join()).toMatch(/overlap/);
  expect(result.dailyBalances.at(-1).balance).toBe(934.01);
});

it('continues evaluating pre-extension JSON checkpoints without changing them', async () => {
  await save({ verifiedFuture: [], workingBalanceCents: 98000 });
  const { getDatabase } = await import('../db/database.js');
  const db = getDatabase();
  db.exec("UPDATE forecast_validations SET baseline_json=json_remove(baseline_json,'$.verifiedFuture','$.resolvedFuture')");
  expect((await forecast(day, due)).dailyBalances.at(-1).balance).toBe(937.01);
  expect(loadBaseline(key)).not.toHaveProperty('verifiedFuture');
});

import { afterEach, it, expect, vi } from 'vitest';
import { configureDatabase, getDatabase, closeDatabase } from '../db/database.js';
import { runMigrations } from '../db/migrate.js';
import { checkpointStorage, decodeBaseline } from '../db/checkpointStorage.js';
import { LunchMoneyService } from './lunchMoneyService.js';
import { OperationalFundService } from './operationalFundService.js';
import { OperationalFundRepository } from '../repositories/operationalFundRepository.js';
import { refreshForecast } from './forecastRefresh.js';

afterEach(closeDatabase);

it('shares one read, separates windows and recalculates edited and deleted activity', async () => {
  configureDatabase(':memory:'); runMigrations();
  const accountKey = 'plaid:1';
  const repo = new OperationalFundRepository();
  repo.create({ name: 'Fuel', accountKey, createdOn: '2025-01-06', allocationCents: 20000,
    weeklyStartDay: 1, periodType: 'weekly', rolloverMode: 'full', categoryIds: [10],
    fundType: 'operating', allocationMode: 'scheduled' });
  const lm = new LunchMoneyService({ get: () => 'UTC' });
  lm.getPlaidAccounts = async () => [{ key: accountKey, balance: 1000 }];
  const old = { date: '2025-01-07', amount: -70, accountKey, categoryId: 10, transactionId: 1, type: 'actual' };
  const recent = { ...old, date: '2025-01-17', transactionId: 2 };
  const rows = [old, recent, { ...recent, accountKey: 'plaid:2' }];
  lm.getTransactions = vi.fn(async () => rows);
  const funds = new OperationalFundService(repo, lm);
  await funds.getProjection(accountKey, '2025-01-06', '2025-01-06');
  lm.getTransactions.mockClear();
  const refresh = () => refreshForecast(lm, funds, accountKey, '2025-01-15', '2025-01-27', '2025-01-20');
  const first = await refresh();
  expect(lm.getTransactions).toHaveBeenCalledTimes(1);
  expect(lm.getTransactions).toHaveBeenCalledWith('2025-01-06', '2025-01-27', '2025-01-20');
  expect(first.ledger.transactions).toEqual([recent]);
  expect(first.projection.currentReservedCents).toBe(46000);
  await refresh();
  const changes = () => getDatabase().prepare('SELECT total_changes() AS n').get().n;
  const before = changes();
  expect((await refresh()).timings.reusedPeriods).toBe(2);
  expect(changes()).toBe(before);
  old.amount = -80;
  expect((await refresh()).projection.currentReservedCents).toBe(45000);
  old.categoryId = 42;
  expect((await refresh()).projection.currentReservedCents).toBe(53000);
  rows.splice(1, 1);
  expect((await refresh()).projection.currentReservedCents).toBe(60000);
});

it('only packs inactive old checkpoints and restores the exact original', () => {
  configureDatabase(':memory:'); runMigrations();
  const original = JSON.stringify({ day: '2020-01-01', rows: 'sample'.repeat(300) });
  const db = getDatabase();
  for (const key of ['a','a','b']) db.prepare(`INSERT INTO forecast_validations
    (account_key, verified_at, saved_at, working_balance_cents, evidence_reason, baseline_json)
    VALUES (?, '2020-01-01', '2020-01-01', 0, 'test', ?)`).run(key, original);
  const read = () => db.prepare('SELECT baseline_json FROM forecast_validations ORDER BY id').all().map(row => row.baseline_json);
  expect(checkpointStorage()).toMatchObject({ eligible: 1, changed: 0 });
  expect(checkpointStorage('compress').changed).toBe(1);
  expect(read().slice(1)).toEqual([original, original]);
  expect(decodeBaseline(read()[0])).toEqual(JSON.parse(original));
  expect(checkpointStorage('restore').changed).toBe(1);
  expect(read()[0]).toBe(original);
});

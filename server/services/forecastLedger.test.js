import { afterEach, expect, it, vi } from 'vitest';
import { configureDatabase, closeDatabase, getDatabase } from '../db/database.js';
import { runMigrations } from '../db/migrate.js';
import { LunchMoneyService } from './lunchMoneyService.js';
import { forecastStart } from './forecastLedger.js';

afterEach(() => {
  vi.useRealTimers();
  closeDatabase();
});

it('uses persisted observations only for the current day and selected account', async () => {
  configureDatabase(':memory:');
  runMigrations();
  runMigrations();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-19T20:00:00Z'));
  const key = 'plaid:1';
  const service = new LunchMoneyService({ get: () => 'America/Chicago' });
  const account = { key, balance: 100, lastUpdated: '2026-12-19T18:00:00Z' };
  service.getPlaidAccounts = async () => [account];
  service.getRawTransactions = async () => [
    { id: 1, plaid_account_id: 1, date: '2026-09-03', amount: 15, source: 'api', tag_ids: [1] },
    { id: 2, plaid_account_id: 2, date: '2026-09-03', amount: 15, source: 'api', tag_ids: [1] },
  ];
  service.getTags = async () => [{ id: 1, name: 'n8n_proc' }];
  const load = (anchor = '2026-12-19') => service.getForecastLedger(key, '2026-09-01', '2027-03-19', anchor);
  await load('2026-12-18');
  expect(getDatabase().prepare('SELECT count(*) AS n FROM forecast_snapshots').get().n).toBe(0);
  expect((await load()).transactions).toHaveLength(1);
  expect(forecastStart(key, '2026-10-01')).toBe('2026-09-03');
  expect(forecastStart('plaid:2', '2026-10-01')).toBe('2026-10-01');
  account.balance = 85;
  account.lastUpdated = '2026-12-19T19:00:00Z';
  expect((await load()).transactions[0].balanceTreatment).toBe('included');
  expect((await load()).transactions[0].balanceTreatment).toBe('included');
});

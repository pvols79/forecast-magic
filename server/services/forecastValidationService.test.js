import { afterEach, expect, it } from 'vitest';
import { configureDatabase, closeDatabase } from '../db/database.js';
import { runMigrations } from '../db/migrate.js';
import { recordForecastValidation, getForecastValidation } from './forecastValidationService.js';
import { forecastLedger } from './forecastLedger.js';
import { getDateInTimezone } from '../domain/periods.js';
afterEach(closeDatabase);
it('persists a chat validation while continuing to calculate from live LM balances', () => {
  configureDatabase(':memory:'); runMigrations();
  const now = new Date().toISOString();
  recordForecastValidation({ accountKey: 'plaid:1', verifiedAt: now,
    workingBalanceCents: 2063652, reason: 'Bank evidence and pending commitments reconciled.', confirmedReconciled: true });
  expect(getForecastValidation('plaid:2')).toBeNull();
  const day = getDateInTimezone(new Date(), 'UTC');
  const first = forecastLedger({ key: 'plaid:1', balance: 22338.83, lastUpdated: now }, [], day, 'UTC', now, day);
  expect(first.account.balance).toBe(22338.83);
  expect(first.validation.workingBalanceCents).toBe(2063652);
  const next = forecastLedger({ key: 'plaid:1', balance: 21000, lastUpdated: now }, [], day, 'UTC', now, day);
  expect(next.account.balance).toBe(21000);
});
it('requires explicit confirmation and rejects older checkpoints and invalid cents', () => {
  configureDatabase(':memory:'); runMigrations();
  const input = { accountKey: 'plaid:1', verifiedAt: new Date().toISOString(), workingBalanceCents: 100,
    reason: 'Evidence verified', confirmedReconciled: true };
  expect(() => recordForecastValidation({ ...input, confirmedReconciled: false })).toThrow();
  expect(() => recordForecastValidation({ ...input, workingBalanceCents: 1.2 })).toThrow();
  recordForecastValidation(input);
  expect(() => recordForecastValidation({ ...input, verifiedAt: '2020-01-01T00:00:00Z' })).toThrow('newer');
});

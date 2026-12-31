import { afterEach, expect, it } from 'vitest';
import { configureDatabase, closeDatabase } from '../db/database.js';
import { runMigrations } from '../db/migrate.js';
import { OperationalFundRepository } from './operationalFundRepository.js';

afterEach(closeDatabase);
it('stores predictive planning separately per operating fund and preserves the original amounts', () => {
  configureDatabase(':memory:');
  runMigrations();
  const repo = new OperationalFundRepository();
  const data = { name: 'Fuel', accountKey: 'plaid:1', fundType: 'operating', periodType: 'weekly',
    allocationMode: 'scheduled', allocationCents: 10000, weeklyStartDay: 0, rolloverMode: 'none' };
  const fuel = repo.create(data);
  const other = repo.create({ ...data, name: 'Dining' });
  expect(fuel.predictivePlanning).toBe(false);
  repo.update(fuel.id, { predictivePlanning: true });
  expect(repo.getById(fuel.id)).toMatchObject({ predictivePlanning: true, allocationCents: 10000 });
  expect(repo.getById(other.id).predictivePlanning).toBe(false);
  expect(repo.create({ ...data, fundType: 'reserved', name: 'Savings', allocationMode: 'manual',
    periodType: 'all-time', rolloverMode: 'full', predictivePlanning: true }).predictivePlanning).toBe(false);
  repo.update(fuel.id, { predictivePlanning: false });
  expect(repo.getById(fuel.id).predictivePlanning).toBe(false);
});

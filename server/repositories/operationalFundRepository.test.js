import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, configureDatabase, getDatabase } from '../db/database';
import { runMigrations } from '../db/migrate';
import { OperationalFundRepository } from './operationalFundRepository';
import { OperationalFundService } from '../services/operationalFundService';

let directory;
let databasePath;
let repository;

const fund = overrides => ({
  accountKey: 'plaid:1',
  name: 'Weekly Fuel',
  fundType: 'operating',
  allocationMode: 'scheduled',
  allocationCents: 15000,
  initialBalanceCents: 0,
  periodType: 'weekly',
  weeklyStartDay: 1,
  rolloverMode: 'none',
  householdVisible: true,
  active: true,
  categoryIds: [10],
  ...overrides,
});

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cashflow-funds-'));
  databasePath = path.join(directory, 'app.db');
  configureDatabase(databasePath);
  runMigrations();
  repository = new OperationalFundRepository();
});

afterEach(() => {
  vi.useRealTimers();
  closeDatabase();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe('OperationalFundRepository', () => {
  it('persists tag selection and matching mode without changing existing category-only funds', () => {
    const categoryOnly = repository.create(fund());
    expect(categoryOnly).toMatchObject({ tagIds: [], matchMode: 'any', categoryIds: [10] });
    const tagged = repository.create(fund({ categoryIds: [], tagIds: [501, 501, 502], matchMode: 'all' }));
    expect(repository.getById(tagged.id)).toMatchObject({ tagIds: [501, 502], matchMode: 'all' });
    expect(repository.update(tagged.id, { name: 'Retained tags' }).tagIds).toEqual([501, 502]);
    expect(() => repository.create(fund({ categoryIds: [], tagIds: [501] }))).toThrow(/already assigned/);
    expect(() => repository.update(tagged.id, { tagIds: [-1] })).toThrow(/positive integers/);
    expect(() => repository.update(tagged.id, { matchMode: 'unsupported' })).toThrow(/either or both/);
    repository.archive(tagged.id);
    repository.create(fund({ categoryIds: [], tagIds: [501] }));
    expect(() => repository.restore(tagged.id)).toThrow(/already assigned/);
    expect(repository.getById(tagged.id).archivedAt).toBeTruthy();
  });

  it('counts spending and deposits once when category plus multiple tags match, in both register and projections', async () => {
    const saved = repository.create(fund({ fundType: 'reserved', allocationCents: 10000, createdOn: '2026-08-01', tagIds: [501, 502] }));
    const transaction = (transactionId, date, amount, categoryId = 10, tagIds = [501, 502]) => ({ transactionId, accountKey: 'plaid:1', date, amount, categoryId, tagIds, type: date > '2026-08-13' ? 'future' : 'actual', description: `Activity ${transactionId}` });
    const transactions = [transaction(1, '2026-08-10', -40), transaction(2, '2026-08-11', 25),
      transaction(3, '2026-08-12', 10, 99, [501]), transaction(4, '2026-08-13', 5, 10, []),
      transaction(5, '2026-08-14', -20), transaction(6, '2026-08-15', 30, 99, [502])];
    const service = new OperationalFundService(repository, { getTransactions: async () => transactions });
    const projection = await service.getProjection('plaid:1', '2026-08-13', '2026-08-15');
    expect(projection.days.map(day => day.totalReservedCents)).toEqual([10000, 8000, 11000]);
    expect(projection.currentFunds[0].transactions).toHaveLength(4);
    expect(projection.days[1].transactionDrawdowns).toHaveLength(1);
    expect(projection.days[2].transactionDrawdowns).toHaveLength(1);
    const register = (await service.getRegister(saved.id, '2026-08-13')).filter(row => row.type !== 'opening');
    expect(register.map(row => row.transactionId)).toEqual([4, 3, 2, 1]);
    expect(register.filter(row => row.amount > 0).reduce((sum, row) => sum + row.amount, 0)).toBe(40);
    // Live tagging changes affect the same matching logic in register and balance.
    await repository.update(saved.id, { categoryIds: [], matchMode: 'all' });
    expect((await service.getProjection('plaid:1', '2026-08-13', '2026-08-13')).currentReservedCents).toBe(9500);
  });

  it('uses tags for prior spending and deposits while preserving exclusions and account boundaries', async () => {
    const saved = repository.create(fund({ fundType: 'reserved', allocationCents: 0, createdOn: '2026-08-10', categoryIds: [], tagIds: [501], includePriorSpending: true }));
    const transactions = [
      { transactionId: 1, accountKey: 'plaid:1', tagIds: [501], date: '2026-08-05', amount: 50, type: 'actual' },
      { transactionId: 2, accountKey: 'plaid:1', tagIds: [501], date: '2026-08-06', amount: -20, type: 'actual' },
      { transactionId: 3, accountKey: 'plaid:2', tagIds: [501], date: '2026-08-06', amount: 999, type: 'actual' },
    ];
    const service = new OperationalFundService(repository, { getTransactions: async () => transactions });
    expect((await service.getProjection('plaid:1', '2026-08-13', '2026-08-13')).currentReservedCents).toBe(3000);
    repository.addExclusion(saved.id, 2);
    expect((await service.getProjection('plaid:1', '2026-08-13', '2026-08-13')).currentReservedCents).toBe(5000);
    const register = await service.getRegister(saved.id, '2026-08-13');
    expect(register.find(row => row.transactionId === 2).excluded).toBe(true);
    expect(register.find(row => row.transactionId === 3)).toBeUndefined();
  });

  it('reports cross-fund category/tag overlap instead of drawing down two funds', async () => {
    const categoryFund = repository.create(fund({ name: 'Category fund', fundType: 'reserved', allocationCents: 10000, createdOn: '2026-08-01' }));
    repository.create(fund({ name: 'Tag fund', fundType: 'reserved', categoryIds: [], tagIds: [501], allocationCents: 10000, createdOn: '2026-08-01' }));
    const service = new OperationalFundService(repository, { getTransactions: async () => [{ transactionId: 1, accountKey: 'plaid:1', date: '2026-08-12', amount: -25, categoryId: 10, tagIds: [501], type: 'actual' }] });
    await expect(service.getProjection('plaid:1', '2026-08-13', '2026-08-13')).rejects.toThrow(/matches more than one fund/);
    repository.addExclusion(categoryFund.id, 1);
    expect((await service.getProjection('plaid:1', '2026-08-13', '2026-08-13')).currentReservedCents).toBe(17500);
  });

  it('retains scheduled allocation history across skipped periods, repeated reads and restart only', async () => {
    const scheduled = repository.create(fund({ categoryIds: [] }));
    const sinking = repository.create(fund({
      name: 'Sinking', fundType: 'sinking', initialBalanceCents: 90000,
      allocationCents: 20000, targetCents: 100000, categoryIds: [],
    }));
    const manual = repository.create(fund({
      name: 'Manual', fundType: 'sinking', allocationMode: 'manual', categoryIds: [],
    }));
    const reserved = repository.create(fund({
      name: 'Reserved', fundType: 'reserved', categoryIds: [],
    }));
    const service = new OperationalFundService(repository, { getTransactions: async () => [] });
    await service.getProjection('plaid:1', '2026-08-13', '2026-09-30');
    await service.getProjection('plaid:1', '2026-08-31', '2026-09-30');
    await service.getProjection('plaid:1', '2026-08-31', '2026-09-30');
    expect(repository.getAllocationHistory(scheduled.id).map(period => period.periodStart))
      .toEqual(['2026-08-31', '2026-08-24', '2026-08-17', '2026-08-10']);
    expect(repository.getAllocationHistory(sinking.id).map(period => period.allocationCents))
      .toEqual([0, 0, 10000, 90000]);
    repository.saveAllocationHistory(manual.id, repository.getAllocationHistory(scheduled.id));
    repository.saveAllocationHistory(reserved.id, repository.getAllocationHistory(scheduled.id));
    expect(repository.getAllocationHistory(manual.id)).toEqual([]);
    expect(repository.getAllocationHistory(reserved.id)).toEqual([]);
    closeDatabase();
    configureDatabase(databasePath);
    expect(repository.getAllocationHistory(scheduled.id)).toHaveLength(4);
    repository.delete(scheduled.id);
    expect(repository.getAllocationHistory(scheduled.id)).toEqual([]);
  });

  it('prevents active category overlap within an account and identifies the owning Fund', () => {
    repository.create(fund({ name: 'Fuel' }));
    expect(() => repository.create(fund({ name: 'Car costs' }))).toThrow(/already assigned to Fuel/);
  });

  it('allows the same category on another account and ignores disabled Funds for overlap', () => {
    repository.create(fund({ name: 'Disabled', active: false }));
    expect(repository.create(fund({ name: 'Active' })).name).toBe('Active');
    expect(repository.create(fund({ accountKey: 'manual:2', name: 'Other account' })).accountKey).toBe('manual:2');
  });

  it('persists Funds across database restart', () => {
    repository.create(fund({ name: 'Persistent Fuel' }));
    closeDatabase();
    configureDatabase(databasePath);
    runMigrations();
    repository = new OperationalFundRepository();
    expect(repository.listByAccount('plaid:1')[0].name).toBe('Persistent Fuel');
  });

  it('normalizes legacy all-time Funds as Reserved allocations', () => {
    const created = repository.create(fund({
      fundType: undefined,
      allocationMode: undefined,
      periodType: 'all-time',
      categoryIds: [],
    }));
    expect(created).toMatchObject({
      fundType: 'reserved',
      allocationMode: 'manual',
      periodType: 'all-time',
    });
  });

  it('persists Sinking allocation settings and enforces full rollover', () => {
    const created = repository.create(fund({
      fundType: 'sinking',
      allocationMode: 'scheduled',
      initialBalanceCents: 50000,
      targetCents: 100000,
      periodType: 'monthly',
      anchorDay: 1,
      rolloverMode: 'none',
    }));
    expect(created).toMatchObject({
      fundType: 'sinking',
      allocationMode: 'scheduled',
      initialBalanceCents: 50000,
      targetCents: 100000,
      rolloverMode: 'full',
    });
  });

  it('overwrites one current checkpoint instead of retaining completed-period history', () => {
    const created = repository.create(fund({}));
    repository.saveCurrentState({
      fundId: created.id, periodStart: '2026-08-10', periodEnd: '2026-08-16',
      allocationCents: 15000, carryInCents: 0, remainingCents: 2500,
      calculatedThrough: '2026-08-13',
    });
    repository.saveCurrentState({
      fundId: created.id, periodStart: '2026-08-17', periodEnd: '2026-08-23',
      allocationCents: 15000, carryInCents: 2500, remainingCents: 17500,
      calculatedThrough: '2026-08-17',
    });
    expect(repository.getCurrentState(created.id).periodStart).toBe('2026-08-17');
    expect(getDatabase().prepare('SELECT COUNT(*) AS count FROM operational_fund_current_state').get().count).toBe(1);
  });
});

describe('Fund workspace', () => {
  it('rolls up child balances once and keeps moves as balanced register entries', async () => {
    const parent = repository.create(fund({ name: 'Birthdays', fundType: 'reserved', allocationCents: 25000, categoryIds: [], createdOn: '2026-08-01' }));
    const child = repository.create(fund({ name: 'Alex', parentId: parent.id, fundType: 'sinking', allocationMode: 'manual', initialBalanceCents: 0, categoryIds: [11], createdOn: '2026-08-01', occasionDate: '2026-08-20' }));
    repository.addAdjustment(parent.id, { date: '2026-08-10', amountCents: -10000, note: 'Birthday envelope', transferToId: child.id });
    const service = new OperationalFundService(repository, { getTransactions: async () => [{ transactionId: 1, date: '2026-08-12', accountKey: 'plaid:1', categoryId: 11, amount: -40, type: 'actual', description: 'Gift' }, { transactionId: 2, date: '2026-08-14', accountKey: 'plaid:1', categoryId: 11, amount: -20, type: 'future', description: 'Upcoming gift' }] });
    const projection = await service.getProjection('plaid:1', '2026-08-13', '2026-08-15');
    expect(projection.currentFunds).toHaveLength(1);
    expect(projection.currentReservedCents).toBe(21000);
    expect(projection.currentFunds[0]).toMatchObject({ ownRemainingCents: 15000, remainingCents: 21000 });
    expect(projection.currentFunds[0].children[0].remainingCents).toBe(6000);
    expect(projection.days[2].totalReservedCents).toBe(19000);
    expect(projection.days[1].transactionDrawdowns[0].fundId).toBe(parent.id);
    expect(projection.days[2].funds).toHaveLength(1);
    const rows = await service.getRegister(parent.id, '2026-08-13');
    expect(rows.filter(row => row.type === 'adjustment').reduce((sum, row) => sum + row.amount, 0)).toBe(0);
    expect(rows.find(row => row.transactionId === 1).fundId).toBe(child.id);
    expect(repository.getById(parent.id).allocationCents).toBe(25000);
    expect(() => repository.delete(parent.id)).toThrow(/sub-funds/);
    expect(() => repository.create(fund({ parentId: child.id, categoryIds: [] }))).toThrow(/top-level/);
    expect(() => repository.create(fund({ accountKey: 'plaid:2', parentId: parent.id, categoryIds: [] }))).toThrow(/same account/);
    repository.update(parent.id, { active: false });
    expect((await service.getProjection('plaid:1', '2026-08-13', '2026-08-15')).currentReservedCents).toBe(0);
  });

  it('replays dated adjustments across scheduled periods and survives repeated projections', async () => {
    const saved = repository.create(fund({ fundType: 'sinking', initialBalanceCents: 10000, allocationCents: 1000, createdOn: '2026-08-10', categoryIds: [] }));
    repository.addAdjustment(saved.id, { date: '2026-08-12', amountCents: 2500, note: 'Extra saving' });
    const service = new OperationalFundService(repository, { getTransactions: async () => [] });
    const first = await service.getProjection('plaid:1', '2026-08-25', '2026-08-31');
    const second = await service.getProjection('plaid:1', '2026-08-25', '2026-08-31');
    expect(first.currentReservedCents).toBe(14500);
    expect(second.currentReservedCents).toBe(14500);
    expect(first.days.at(-1).totalReservedCents).toBe(15500);
    expect(repository.getById(saved.id).initialBalanceCents).toBe(10000);
    expect(() => repository.addAdjustment(saved.id, { date: '2026-02-30', amountCents: 100, note: 'Bad date' })).toThrow(/valid/);
    expect(() => repository.addAdjustment(saved.id, { date: '2026-08-12', amountCents: 0, note: 'Zero' })).toThrow(/nonzero/);
  });
});

it('moves money across fund families on one bank account while rejecting invalid destinations', async () => {
  const source = repository.create(fund({ name: 'Vacation', fundType: 'reserved', allocationCents: 20000, categoryIds: [], createdOn: '2026-08-01' }));
  const destination = repository.create(fund({ name: 'Christmas', fundType: 'sinking', allocationMode: 'manual', initialBalanceCents: 0, categoryIds: [], createdOn: '2026-08-01' }));
  const child = repository.create(fund({ name: 'Stockings', parentId: destination.id, fundType: 'sinking', allocationMode: 'manual', initialBalanceCents: 0, categoryIds: [], createdOn: '2026-08-01' }));
  const move = transferToId => ({ date: '2026-08-13', amountCents: -2500, note: 'Reallocate savings', transferToId });
  repository.addAdjustment(source.id, move(destination.id));
  repository.addAdjustment(source.id, move(child.id));
  const service = new OperationalFundService(repository, { getTransactions: async () => [] });
  const projection = await service.getProjection('plaid:1', '2026-08-13', '2026-08-15');
  expect(projection.currentReservedCents).toBe(20000);
  expect(projection.currentFunds.find(f => f.id === source.id).remainingCents).toBe(15000);
  expect(projection.currentFunds.find(f => f.id === destination.id).remainingCents).toBe(5000);
  const elsewhere = repository.create(fund({ accountKey: 'plaid:2', fundType: 'reserved', categoryIds: [], createdOn: '2026-08-01' }));
  expect(() => repository.addAdjustment(source.id, move(elsewhere.id))).toThrow(/same bank account/);
  expect(() => repository.addAdjustment(source.id, move(source.id))).toThrow(/same bank account/);
  repository.update(destination.id, { active: false });
  expect(() => repository.addAdjustment(source.id, move(child.id))).toThrow(/active/);
  expect(repository.getById(source.id).adjustments).toHaveLength(2);
});

it('archives a family without deleting history and restores its prior active states', async () => {
  const parent = repository.create(fund({ name: 'Wedding', fundType: 'reserved', categoryIds: [], allocationCents: 20000, createdOn: '2026-08-01' }));
  const child = repository.create(fund({ name: 'Flowers', parentId: parent.id, fundType: 'reserved', categoryIds: [12], allocationCents: 3000, createdOn: '2026-08-01' }));
  const disabled = repository.create(fund({ name: 'Disabled child', parentId: parent.id, active: false, categoryIds: [], createdOn: '2026-08-01' }));
  repository.addAdjustment(parent.id, { date: '2026-08-12', amountCents: 500, note: 'Extra saving' });
  const service = new OperationalFundService(repository, { getTransactions: async () => [
    { transactionId: 3, accountKey: 'plaid:1', categoryId: 12, date: '2026-08-12', amount: -10, type: 'actual' },
    { transactionId: 4, accountKey: 'plaid:1', categoryId: 12, date: '2026-08-15', amount: -10, type: 'actual' },
  ] });
  const before = await service.getProjection('plaid:1', '2026-08-13', '2026-08-13');
  repository.archive(parent.id, new Map([[parent.id, before.currentReservedCents], [child.id, 2000]]), '2026-08-13');
  expect(repository.getById(parent.id)).toMatchObject({ active: false, archivedRemainingCents: 22500 });
  expect(repository.getById(child.id).archivedWithParentId).toBe(parent.id);
  expect(repository.getById(parent.id).adjustments).toHaveLength(1);
  expect((await service.getProjection('plaid:1', '2026-08-16', '2026-08-16')).currentReservedCents).toBe(0);
  const history = await service.getRegister(parent.id, '2026-08-16');
  expect(history.some(row => row.transactionId === 3)).toBe(true);
  expect(history.some(row => row.transactionId === 4)).toBe(false);
  expect(() => repository.update(parent.id, { active: true })).toThrow(/Restore/);
  expect(() => repository.restore(child.id)).toThrow(/parent/);
  repository.restore(parent.id);
  expect(repository.getById(parent.id)).toMatchObject({ active: true, archivedAt: null });
  expect(repository.getById(child.id).active).toBe(true);
  expect(repository.getById(disabled.id).active).toBe(false);
});

it('keeps an archived fund archived if its category was reused', () => {
  const original = repository.create(fund({ name: 'Old holiday', categoryIds: [10] }));
  repository.archive(original.id);
  const replacement = repository.create(fund({ name: 'New holiday', categoryIds: [10] }));
  expect(() => repository.restore(original.id)).toThrow(/New holiday/);
  expect(repository.getById(original.id).archivedAt).toBeTruthy();
  expect(repository.getById(original.id).active).toBe(false);
  expect(repository.getById(replacement.id).active).toBe(true);
});

it.each([false, true])('starts a newly enabled monthly schedule at the next anchor, with adjustments=%s', async hasAdjustments => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-17T18:00:00Z'));
  const saved = repository.create(fund({ name: 'Birthdays', fundType: 'sinking', allocationMode: 'manual', initialBalanceCents: 10000, allocationCents: 0, createdOn: '2026-08-14', categoryIds: [20] }));
  if (hasAdjustments) repository.addAdjustment(saved.id, { date: '2026-09-05', amountCents: 2500, note: 'Birthday saving' });
  const transactions = [
    { transactionId: 'old', accountKey: 'plaid:1', categoryId: 20, date: '2026-08-05', amount: -999, type: 'actual' },
    { transactionId: 'gift', accountKey: 'plaid:1', categoryId: 20, date: '2026-10-20', amount: -40, type: 'actual' },
  ];
  const service = new OperationalFundService(repository, { getTransactions: async () => transactions });
  const before = await service.getProjection('plaid:1', '2026-11-17', '2026-11-17');
  const updated = repository.update(saved.id, { allocationMode: 'scheduled', allocationCents: 5000, periodType: 'monthly', anchorDay: 1 });
  expect(updated.scheduleStartedOn).toBe('2026-11-17');
  const after = await service.getProjection('plaid:1', '2026-11-17', '2026-12-01');
  expect(after.currentReservedCents).toBe(before.currentReservedCents);
  expect(after.currentReservedCents).toBe(hasAdjustments ? 8500 : 6000);
  expect(after.days.at(-1).totalReservedCents).toBe(after.currentReservedCents + 5000);
  expect(repository.getAllocationHistory(saved.id)).toEqual([]);
  expect((await service.getProjection('plaid:1', '2026-12-01', '2026-12-01')).currentReservedCents).toBe(after.currentReservedCents + 5000);
  expect(repository.getAllocationHistory(saved.id).map(row => row.periodStart)).toEqual(['2026-12-01']);
});

it('uses the next occurrence within this month and the installation time zone', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-18T02:00:00Z')); // Still Nov 17 in Chicago.
  getDatabase().prepare('INSERT INTO application_settings (key, value, updated_at) VALUES (?, ?, ?)').run('timezone', 'America/Chicago', new Date().toISOString());
  const saved = repository.create(fund({ fundType: 'sinking', allocationMode: 'manual', initialBalanceCents: 10000, categoryIds: [], createdOn: '2026-08-01' }));
  const service = new OperationalFundService(repository, { getTransactions: async () => [] });
  repository.update(saved.id, { allocationMode: 'scheduled', periodType: 'monthly', anchorDay: 20, allocationCents: 5000 });
  expect(repository.getById(saved.id).scheduleStartedOn).toBe('2026-11-17');
  const projected = await service.getProjection('plaid:1', '2026-11-17', '2026-11-20');
  expect(projected.currentReservedCents).toBe(10000);
  expect(projected.days.at(-1).totalReservedCents).toBe(15000);
});

it('removes individual erroneous past allocations without regenerating them or changing other funding', async () => {
  const saved = repository.create(fund({ name: 'Birthdays', fundType: 'sinking', allocationMode: 'scheduled', periodType: 'monthly', anchorDay: 1, initialBalanceCents: 10000, allocationCents: 5000, categoryIds: [], createdOn: '2026-08-01' }));
  repository.addAdjustment(saved.id, { date: '2026-08-12', amountCents: 2500, note: 'Manual addition' });
  const service = new OperationalFundService(repository, { getTransactions: async () => [] });
  const before = await service.getProjection('plaid:1', '2026-11-17', '2026-11-17');
  expect(before.currentReservedCents).toBe(27500);
  repository.removeAllocation(saved.id, '2026-09-01');
  repository.removeAllocation(saved.id, '2026-10-01');
  repository.removeAllocation(saved.id, '2026-10-01'); // Repeated removal is harmless.
  for (let index = 0; index < 2; index++) {
    expect((await service.getProjection('plaid:1', '2026-11-17', '2026-12-01')).currentReservedCents).toBe(17500);
  }
  const history = repository.getAllocationHistory(saved.id);
  expect(history.filter(row => row.removedAt)).toHaveLength(2);
  expect(history.find(row => row.periodStart === '2026-10-01').allocationCents).toBe(5000);
  expect((await service.getRegister(saved.id, '2026-11-17')).find(row => row.periodStart === '2026-10-01')).toMatchObject({ type: 'allocation', removed: true, amount: 50 });
  expect(repository.getById(saved.id).adjustments).toHaveLength(1);
  expect(() => repository.removeAllocation(saved.id, '2026-08-01')).toThrow(/opening balance/);
  repository.update(saved.id, { allocationCents: 9000 });
  const updated = await service.getProjection('plaid:1', '2026-11-17', '2026-12-01');
  expect(updated.currentReservedCents).toBe(17500); // Actual November funding stays $50.
  expect(updated.days.at(-1).totalReservedCents).toBe(26500); // Future funding uses $90.
  closeDatabase();
  configureDatabase(databasePath);
  repository.removeAllocation(saved.id, '2026-11-01');
  expect((await service.getProjection('plaid:1', '2026-11-17', '2026-11-17')).currentReservedCents).toBe(12500);
  expect(repository.getAllocationHistory(saved.id).filter(row => row.removedAt)).toHaveLength(3);
});

it('recalculates operating-fund rollover after removing a recorded allocation', async () => {
  const saved = repository.create(fund({ allocationCents: 10000, periodType: 'monthly', anchorDay: 1, rolloverMode: 'full', createdOn: '2026-08-01', categoryIds: [] }));
  const service = new OperationalFundService(repository, { getTransactions: async () => [] });
  await service.getProjection('plaid:1', '2026-08-15', '2026-08-15');
  expect((await service.getProjection('plaid:1', '2026-10-15', '2026-10-15')).currentReservedCents).toBe(30000);
  repository.removeAllocation(saved.id, '2026-09-01');
  expect((await service.getProjection('plaid:1', '2026-10-15', '2026-10-15')).currentReservedCents).toBe(20000);
});

it('can remove old allocations while disabled and re-enable only future funding', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-17T18:00:00Z'));
  const saved = repository.create(fund({ name: 'Birthdays', fundType: 'sinking', allocationMode: 'scheduled', periodType: 'monthly', anchorDay: 1, initialBalanceCents: 10000, allocationCents: 5000, categoryIds: [], createdOn: '2026-08-14' }));
  repository.addAdjustment(saved.id, { date: '2026-08-20', amountCents: 2500, note: 'Manual funding' });
  const service = new OperationalFundService(repository, { getTransactions: async () => [] });
  await service.getProjection('plaid:1', '2026-11-17', '2026-11-17');
  repository.update(saved.id, { allocationMode: 'manual' });
  let register = await service.getRegister(saved.id, '2026-11-17');
  expect(register.filter(row => row.type === 'opening')).toHaveLength(1);
  expect(register.find(row => row.periodStart === '2026-08-01')?.type).toBe('opening');
  for (const date of ['2026-09-01', '2026-10-01', '2026-11-01']) repository.removeAllocation(saved.id, date);
  expect((await service.getProjection('plaid:1', '2026-11-17', '2026-11-17')).currentReservedCents).toBe(12500);
  repository.update(saved.id, { allocationMode: 'scheduled', periodType: 'monthly', anchorDay: 1, allocationCents: 5000 });
  const reenabled = await service.getProjection('plaid:1', '2026-11-17', '2026-12-01');
  expect(reenabled.currentReservedCents).toBe(12500);
  expect(reenabled.days.at(-1).totalReservedCents).toBe(17500);
  register = await service.getRegister(saved.id, '2026-11-17');
  expect(register.filter(row => row.removed)).toHaveLength(3);
  expect(register.filter(row => row.type === 'opening')).toHaveLength(1);
});

it.each([
  { anchorDay: 1, removedDate: '2026-11-01', nextDate: '2026-12-01' },
  { anchorDay: 20, removedDate: '2026-10-20', nextDate: '2026-11-20' },
])('records new funding on anchor day $anchorDay after an older occurrence was removed', async ({ anchorDay, removedDate, nextDate }) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-17T18:00:00Z'));
  const saved = repository.create(fund({ name: 'Birthdays', fundType: 'sinking', allocationMode: 'scheduled', periodType: 'monthly', anchorDay, initialBalanceCents: 10000, allocationCents: 5000, categoryIds: [], createdOn: '2026-08-14' }));
  const service = new OperationalFundService(repository, { getTransactions: async () => [] });
  await service.getProjection('plaid:1', '2026-11-17', '2026-11-17');
  repository.removeAllocation(saved.id, removedDate);
  const corrected = await service.getProjection('plaid:1', '2026-11-17', '2026-11-17');
  repository.update(saved.id, { allocationMode: 'manual' });
  repository.update(saved.id, { allocationMode: 'scheduled', periodType: 'monthly', anchorDay, allocationCents: 5000 });
  closeDatabase();
  configureDatabase(databasePath);
  const scheduled = await service.getProjection('plaid:1', '2026-11-17', nextDate);
  expect(scheduled.currentReservedCents).toBe(corrected.currentReservedCents);
  expect(scheduled.days.at(-1).totalReservedCents).toBe(corrected.currentReservedCents + 5000);
  // Advance to the real boundary: funding must be saved, not just projected.
  vi.setSystemTime(new Date(`${nextDate}T18:00:00Z`));
  for (let repeat = 0; repeat < 2; repeat++) {
    const actual = await service.getProjection('plaid:1', nextDate, nextDate);
    expect(actual.currentReservedCents).toBe(corrected.currentReservedCents + 5000);
  }
  const history = repository.getAllocationHistory(saved.id);
  expect(history.find(row => row.periodStart === removedDate).removedAt).toBeTruthy();
  expect(history.filter(row => row.periodStart === nextDate)).toHaveLength(1);
  expect(history.find(row => row.periodStart === nextDate)).toMatchObject({ allocationCents: 5000, removedAt: null });
  expect((await service.getRegister(saved.id, nextDate)).find(row => row.periodStart === nextDate)).toMatchObject({ type: 'allocation', removed: false, amount: 50 });
});

it('does not apply a removal from one year to the same monthly anchor in the following year', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-17T18:00:00Z'));
  const saved = repository.create(fund({ fundType: 'sinking', allocationMode: 'scheduled', periodType: 'monthly', anchorDay: 1, initialBalanceCents: 0, allocationCents: 1000, categoryIds: [], createdOn: '2026-08-01' }));
  const service = new OperationalFundService(repository, { getTransactions: async () => [] });
  await service.getProjection('plaid:1', '2026-11-17', '2026-11-17');
  repository.removeAllocation(saved.id, '2026-11-01');
  repository.update(saved.id, { allocationMode: 'manual' });
  repository.update(saved.id, { allocationMode: 'scheduled', periodType: 'monthly', anchorDay: 1 });
  vi.setSystemTime(new Date('2027-11-01T18:00:00Z'));
  await service.getProjection('plaid:1', '2027-11-01', '2027-11-01');
  const history = repository.getAllocationHistory(saved.id);
  expect(history.find(row => row.periodStart === '2026-11-01').removedAt).toBeTruthy();
  expect(history.find(row => row.periodStart === '2027-11-01')).toMatchObject({ allocationCents: 1000, removedAt: null });
});

it.each(['reserved', 'sinking'])('includes recategorized pre-creation spending in %s balances and history when selected', async fundType => {
  const saved = repository.create(fund({ name: 'Gift budget', fundType, allocationMode: 'manual', allocationCents: 10000, initialBalanceCents: 10000, categoryIds: [20], createdOn: '2026-11-01' }));
  let transactions = [
    { transactionId: 'gift', accountKey: 'plaid:1', categoryId: 99, date: '2026-09-10', amount: -40, type: 'actual' },
    { transactionId: 'refund', accountKey: 'plaid:1', categoryId: 20, date: '2026-09-12', amount: 10, type: 'actual' },
    { transactionId: 'other-account', accountKey: 'plaid:2', categoryId: 20, date: '2026-09-10', amount: -999, type: 'actual' },
  ];
  const calls = [];
  const service = new OperationalFundService(repository, { getTransactions: async (start, end) => { calls.push(start); return transactions.filter(row => row.date >= start && row.date <= end); } });
  expect((await service.getProjection('plaid:1', '2026-11-17', '2026-11-17')).currentReservedCents).toBe(10000);
  repository.update(saved.id, { includePriorSpending: true });
  expect((await service.getProjection('plaid:1', '2026-11-17', '2026-11-17')).currentReservedCents).toBe(11000);
  // LM recategorization is visible on the next read; no copied registry is used.
  transactions = transactions.map(row => row.transactionId === 'gift' ? { ...row, categoryId: 20 } : row);
  expect((await service.getProjection('plaid:1', '2026-11-17', '2026-11-17')).currentReservedCents).toBe(7000);
  const register = await service.getRegister(saved.id, '2026-11-17');
  expect(register.filter(row => row.type === 'actual').map(row => row.transactionId).sort()).toEqual(['gift', 'refund']);
  expect(calls).toContain('1900-01-01');
  repository.addExclusion(saved.id, 'gift');
  expect((await service.getProjection('plaid:1', '2026-11-17', '2026-11-17')).currentReservedCents).toBe(11000);
  expect((await service.getRegister(saved.id, '2026-11-17')).find(row => row.transactionId === 'gift').excluded).toBe(true);
  repository.update(saved.id, { includePriorSpending: false });
  expect((await service.getProjection('plaid:1', '2026-11-17', '2026-11-17')).currentReservedCents).toBe(10000);
});

it('includes older spending without backfilling allocations when auto funding is newly enabled', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-17T18:00:00Z'));
  const saved = repository.create(fund({ fundType: 'sinking', allocationMode: 'manual', initialBalanceCents: 10000, categoryIds: [20], createdOn: '2026-10-01', includePriorSpending: true }));
  repository.addAdjustment(saved.id, { date: '2026-10-05', amountCents: 2000, note: 'Extra gift money' });
  const service = new OperationalFundService(repository, { getTransactions: async () => [{ transactionId: 'old-gift', accountKey: 'plaid:1', categoryId: 20, date: '2026-08-15', amount: -30, type: 'actual' }] });
  repository.update(saved.id, { allocationMode: 'scheduled', periodType: 'monthly', anchorDay: 1, allocationCents: 5000 });
  const projected = await service.getProjection('plaid:1', '2026-11-17', '2026-12-01');
  expect(projected.currentReservedCents).toBe(9000);
  expect(projected.days.at(-1).totalReservedCents).toBe(14000);
  expect(repository.getAllocationHistory(saved.id)).toEqual([]);
  const december = await service.getProjection('plaid:1', '2026-12-01', '2026-12-01');
  expect(december.currentReservedCents).toBe(14000);
  expect((await service.getProjection('plaid:1', '2026-12-01', '2026-12-01')).currentReservedCents).toBe(14000);
  expect(repository.getAllocationHistory(saved.id).map(row => row.periodStart)).toEqual(['2026-12-01']);
});

it('persists inclusive end dates and defaults new operating funds to full carry', () => {
  const created = repository.create(fund({ rolloverMode: undefined, allocationEndDate: '2027-01-01' }));
  expect(created).toMatchObject({ rolloverMode: 'full', allocationEndDate: '2027-01-01' });
  expect(repository.update(created.id, { name: 'Fuel' }).allocationEndDate).toBe('2027-01-01');
  expect(() => repository.update(created.id, { allocationEndDate: '2027-02-30' })).toThrow(/end date/);
  expect(repository.update(created.id, { allocationEndDate: null }).allocationEndDate).toBeNull();
});

describe('editing scheduled allocation days', () => {
  const service = () => new OperationalFundService(repository, { getTransactions: async () => [] });
  const monthly = (anchorDay, overrides = {}) => repository.create(fund({
    fundType: 'sinking', periodType: 'monthly', anchorDay, allocationCents: 10000,
    createdOn: '2026-11-21', ...overrides,
  }));
  const project = date => service().getProjection('plaid:1', date, '2027-02-28');
  beforeEach(() => vi.useFakeTimers().setSystemTime(new Date('2026-12-15T12:00:00Z')));

  it('keeps December funding and shifts the next contribution across repeated edits and replay', async () => {
    const item = monthly(1, { allocationCents: 100000 });
    await project(item.createdOn);
    expect((await project('2026-12-15')).currentReservedCents).toBe(100000);
    repository.update(item.id, { anchorDay: 20 });
    repository.update(item.id, { anchorDay: 10 });
    repository.clearCurrentState(item.id);
    const result = await project('2026-12-15');
    expect(result.currentReservedCents).toBe(100000);
    expect(result.currentFunds[0].nextPeriodStart).toBe('2027-01-10');
    expect((await project('2027-01-10')).currentReservedCents).toBe(200000);
    expect(service().getAllocationHistory('plaid:1', '2027-01-10').map(x => x.date))
      .toEqual(['2027-01-10', '2026-12-01']);
  });

  it('schedules twelve Vacation contributions on the 10th through the raised goal', async () => {
    const item = monthly(1, { initialBalanceCents: 250000, allocationCents: 50000, targetCents: 500000 });
    await project(item.createdOn);
    await project('2026-12-15');
    repository.update(item.id, { anchorDay: 10, targetCents: 900000 });
    const result = await service().getProjection('plaid:1', '2026-12-15', '2028-01-10');
    expect(result.currentReservedCents).toBe(300000);
    const increases = result.days.filter((day, i, days) => i && day.totalReservedCents > days[i - 1].totalReservedCents);
    expect(increases.map(day => day.date)).toEqual(Array.from({ length: 12 }, (_, i) =>
      `2027-${String(i + 1).padStart(2, '0')}-10`));
    expect(result.days.at(-1).totalReservedCents).toBe(900000);
  });

  it('caps a catch-up and respects the end date after the edit', async () => {
    const item = monthly(20, { targetCents: 7500, allocationEndDate: '2026-12-12' });
    await project(item.createdOn);
    repository.update(item.id, { anchorDay: 10 });
    expect((await project('2026-12-15')).currentReservedCents).toBe(7500);
    repository.update(item.id, { targetCents: 30000 });
    expect((await project('2027-01-10')).currentReservedCents).toBe(7500);
  });

  it.each([10, 15, 18])('activates an unpaid contribution exactly once on day %i', async day => {
    const item = monthly(20);
    await project(item.createdOn);
    await project('2026-12-15');
    repository.update(item.id, { anchorDay: day });
    expect((await project('2026-12-15')).currentReservedCents).toBe(day > 15 ? 0 : 10000);
    expect((await project('2026-12-21')).currentReservedCents).toBe(10000);
    expect(service().getAllocationHistory('plaid:1', '2026-12-21').map(x => x.date))
      .toEqual([`2026-12-${day}`]);
  });
});

it.each(['operating', 'sinking'])('refreshes the %s register after historical edits without rewriting funding', async fundType => {
  const item = repository.create(fund({ fundType, createdOn: '2026-08-03', initialBalanceCents: 20000,
    allocationCents: 20000, rolloverMode: 'full', tagIds: [1], matchMode: 'all' }));
  const purchase = { accountKey: item.accountKey, categoryId: 10, tagIds: [1], transactionId: 1,
    type: 'pending', date: '2026-08-04', amount: -150 };
  let rows = [purchase];
  const service = new OperationalFundService(repository, { getTransactions: async start => rows.filter(t => t.date >= start) });
  const balance = async (day = '2026-08-18') => (await service.getProjection(item.accountKey, day, day)).currentReservedCents;
  expect(await balance('2026-08-04')).toBe(5000);
  expect(await balance()).toBe(45000);
  repository.update(item.id, { allocationCents: 30000 });
  rows = [{ ...purchase, type: 'actual', transactionId: 2, amount: -120 }];
  expect(await balance()).toBe(48000);
  rows[0].tagIds = [];
  expect(await balance()).toBe(60000);
  rows = [{ ...purchase, amount: -80 }, { ...purchase, transactionId: 3, categoryId: 11, amount: -70 }];
  expect(await balance()).toBe(52000);
  rows[0].date = '2026-08-12';
  expect(await balance()).toBe(52000);
  expect(repository.getAllocationHistory(item.id)[1].carryInCents).toBe(20000);
  rows = [];
  expect(await balance()).toBe(60000);
  expect(await balance('2026-08-24')).toBe(90000);
  expect(repository.getAllocationHistory(item.id).map(r => r.allocationCents)).toEqual([30000, 20000, 20000, 20000]);
});

it('applies both limits to one balance, preserves earned carry and reserves future holds linearly', async () => {
  const item = repository.create(fund({ createdOn: '2026-08-03', allocationCents: 20000,
    rolloverMode: 'full', accumulationCapCents: 5000, openingCapCents: 80000 }));
  const rows = [];
  const service = new OperationalFundService(repository, { getTransactions: async () => rows });
  const project = day => service.getProjection(item.accountKey, day, '2027-01-04');
  const initial = await project('2026-08-03');
  expect(initial.days.at(-1).totalReservedCents).toBe(23 * 20000);
  expect(initial.days.at(-1).boundaryAnnotations[0].resultingRemainingCents).toBe(80000);
  expect((await project('2026-09-14')).currentReservedCents).toBe(50000);
  rows.push({ accountKey: item.accountKey, transactionId: 1, type: 'actual', date: '2026-09-15', categoryId: 10, amount: -125 });
  expect((await project('2026-09-21')).currentReservedCents).toBe(55000);
  expect((await project('2026-11-02')).currentReservedCents).toBe(80000);
  rows.push({ ...rows[0], transactionId: 2, amount: -250, date: '2026-11-03' });
  expect((await project('2026-11-09')).currentReservedCents).toBe(75000);
  rows.push({ ...rows[0], transactionId: 3, amount: -900, date: '2026-11-10' });
  expect((await project('2026-11-10')).currentReservedCents).toBe(0);
  expect((await project('2026-11-16')).currentReservedCents).toBe(20000);
});

it('keeps legacy carry caps and snapshots the rule at each opening across edits', async () => {
  const item = repository.create(fund({ createdOn: '2026-08-03', allocationCents: 20000,
    rolloverMode: 'capped', rolloverCapCents: 7500 }));
  const service = new OperationalFundService(repository, { getTransactions: async () => [] });
  const balance = async day => (await service.getProjection(item.accountKey, day, day)).currentReservedCents;
  await balance('2026-08-03');
  expect(await balance('2026-08-17')).toBe(27500);
  repository.update(item.id, { rolloverMode: 'full', accumulationCapCents: 5000 });
  expect(await balance('2026-08-17')).toBe(27500);
  expect(await balance('2026-08-24')).toBe(32500);
  repository.update(item.id, { accumulationCapCents: null, openingCapCents: 45000 });
  expect(await balance('2026-08-31')).toBe(45000);
  expect(await balance('2026-08-31')).toBe(45000);
  expect(() => repository.update(item.id, { openingCapCents: 19999 })).toThrow(/cover/);
  expect(() => repository.update(item.id, { accumulationCapCents: -1 })).toThrow(/limits/);
});

it('migrates an existing capped fund without changing its reservation or historical carry', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  const migrations = new URL('../db/migrations/', import.meta.url);
  try {
    for (const name of fs.readdirSync(migrations).filter(name => name.endsWith('.sql') && name < '021').sort()) {
      db.exec(fs.readFileSync(new URL(name, migrations), 'utf8'));
    }
    db.exec(`INSERT INTO operational_funds
      (id, account_key, name, allocation_cents, period_type, weekly_start_day, rollover_mode,
       rollover_cap_cents, created_on, created_at, updated_at)
      VALUES (1, 'plaid:1', 'Fuel', 12500, 'weekly', 1, 'capped', 7500, '2026-08-03', 'now', 'now');
      INSERT INTO operational_fund_allocation_history VALUES (1,'2026-08-10','2026-08-16',12500,7500);
      INSERT INTO operational_fund_current_state VALUES (1,'2026-08-10','2026-08-16',12500,7500,19000,'2026-08-11','now');`);
    for (const name of fs.readdirSync(migrations).filter(name => name.endsWith('.sql') && name >= '021').sort()) {
      db.exec(fs.readFileSync(new URL(name, migrations), 'utf8'));
    }
    expect(db.prepare('SELECT monthly_amounts FROM operational_funds').get().monthly_amounts).toBe('{}');
    expect(db.prepare('SELECT * FROM operational_funds').get()).toMatchObject({
      rollover_mode: 'capped', rollover_cap_cents: 7500, accumulation_cap_cents: null, opening_cap_cents: null,
    });
    const history = db.prepare('SELECT * FROM operational_fund_allocation_history').get();
    expect(history.carry_in_cents).toBe(7500);
    expect(JSON.parse(history.rollover_policy)).toEqual({ rolloverMode: 'capped', rolloverCapCents: 7500 });
    expect(db.prepare('SELECT remaining_cents FROM operational_fund_current_state').get().remaining_cents).toBe(19000);
  } finally {
    db.close();
  }
});

it('keeps register and drawdown aligned for purchases before creation within the first week', async () => {
  const item = repository.create(fund({ createdOn: '2026-08-05', rolloverMode: 'full' }));
  const rows = [{ accountKey: item.accountKey, transactionId: 1, type: 'actual', date: '2026-08-04', categoryId: 10, amount: -50 }];
  const service = new OperationalFundService(repository, { getTransactions: async () => rows });
  const project = day => service.getProjection(item.accountKey, day, day);
  expect((await project('2026-08-06')).currentReservedCents).toBe(15000);
  expect((await project('2026-08-12')).currentReservedCents).toBe(30000);
  repository.update(item.id, { includePriorSpending: true });
  expect((await project('2026-08-12')).currentReservedCents).toBe(25000);
});

it('carries through a recorded schedule gap without manufacturing intermediate allocations', async () => {
  const item = repository.create(fund({ createdOn: '2026-08-03', rolloverMode: 'full' }));
  repository.saveAllocationHistory(item.id, [
    { periodStart: '2026-08-03', periodEnd: '2026-08-16', allocationCents: 12000, carryInCents: 0 },
    { periodStart: '2026-08-17', periodEnd: '2026-08-23', allocationCents: 15000, carryInCents: 12000 },
  ]);
  const service = new OperationalFundService(repository, { getTransactions: async () => [] });
  expect((await service.getProjection(item.accountKey, '2026-08-18', '2026-08-18')).currentReservedCents).toBe(27000);
  expect(repository.getAllocationHistory(item.id)).toHaveLength(2);
});

describe('Reset carryover', () => {
  const setup = async (amount = -89.73) => {
    const item = repository.create(fund({ name: 'Dining Out', createdOn: '2026-12-06', weeklyStartDay: 0,
      allocationCents: 20000, rolloverMode: 'full' }));
    const rows = [
      { date: '2026-12-08', amount: -50.43 },
      { date: '2026-12-28', amount },
    ].map((row, i) => ({ ...row, transactionId: i + 1, type: 'actual', accountKey: item.accountKey, categoryId: 10 }));
    const service = new OperationalFundService(repository, { getTransactions: async () => rows });
    const project = day => service.getProjection(item.accountKey, day, '2027-01-03');
    await project(item.createdOn);
    await project('2026-12-30');
    const preview = () => service.previewCarryoverReset(item.id, '2026-12-30');
    return { item, rows, service, project, preview };
  };

  it('releases only this fund’s incoming balance and keeps the reset through corrections and restart', async () => {
    const { item, rows, service, project, preview } = await setup();
    repository.create(fund({ name: 'Child', parentId: item.id, categoryIds: [], createdOn: item.createdOn,
      allocationCents: 10000, fundType: 'reserved' }));
    const history = repository.getAllocationHistory(item.id);
    const reset = await preview();
    expect(reset).toMatchObject({ beforeCents: 65984, carryInCents: 54957, releasedCents: 54957,
      afterCents: 11027, allocationCents: 20000, periodStart: '2026-12-27' });
    expect(repository.getAllocationHistory(item.id)).toEqual(history);
    expect(repository.getById(item.id).carryoverResets).toEqual([]);
    repository.recordCarryoverReset(reset);
    expect(() => repository.recordCarryoverReset(reset)).toThrow(/already reset/);
    closeDatabase();
    configureDatabase(databasePath);
    expect((await project('2026-12-30')).currentReservedCents).toBe(21027);
    await expect(preview()).rejects.toMatchObject({ status: 409 });
    rows[0].amount = -10;
    const result = await project('2026-12-30');
    expect(result.currentFunds[0]).toMatchObject({ ownRemainingCents: 11027, carryInCents: 0 });
    expect(result.days.at(-1).totalReservedCents).toBe(41027);
    rows[1].amount = -100;
    expect((await project('2027-01-03')).currentFunds[0].ownRemainingCents).toBe(30000);
    const register = await service.getRegister(item.id, '2027-01-03');
    expect(register.filter(row => row.type === 'reset')).toEqual([
      expect.objectContaining({ date: '2026-12-30', amount: -549.57, periodStart: '2026-12-27' }),
    ]);
    expect(register.filter(row => row.type === 'allocation')).toHaveLength(5);
  });

  it('never releases already spent carry or creates a negative reservation', async () => {
    const { project, preview } = await setup(-300);
    const reset = await preview();
    expect(reset).toMatchObject({ releasedCents: 44957, afterCents: 0 });
    repository.recordCarryoverReset(reset);
    expect((await project('2026-12-30')).currentReservedCents).toBe(0);
    expect((await project('2027-01-03')).currentReservedCents).toBe(20000);
  });

  it('refuses exhausted, inactive and non-operating funds', async () => {
    const { item, preview } = await setup(-800);
    await expect(preview()).rejects.toMatchObject({ status: 409 });
    repository.update(item.id, { active: false });
    await expect(preview()).rejects.toMatchObject({ status: 400 });
    repository.update(item.id, { active: true, fundType: 'reserved' });
    await expect(preview()).rejects.toMatchObject({ status: 400 });
  });
});

it.each([[100, 300], [450, 650], [650, 800], [800, 800]])(
  'caps the weekly fund at $800 with $%i remaining and no growth limit',
  async (remaining, expected) => {
    const item = repository.create(fund({ createdOn: '2026-08-03', allocationCents: 20000,
      rolloverMode: 'full', openingCapCents: 80000 }));
    const rows = remaining === 800 ? [] : [{ accountKey: item.accountKey, transactionId: 1,
      type: 'actual', date: '2026-08-25', categoryId: 10, amount: remaining - 800 }];
    const service = new OperationalFundService(repository, { getTransactions: async () => rows });
    await service.getProjection(item.accountKey, '2026-08-03', '2026-08-03');
    const forecast = await service.getProjection(item.accountKey, '2026-08-30', '2026-08-31');
    expect(forecast.currentReservedCents).toBe(remaining * 100);
    expect(forecast.days.at(-1).boundaryAnnotations[0].resultingRemainingCents).toBe(expected * 100);
    const actual = await service.getProjection(item.accountKey, '2026-08-31', '2026-08-31');
    expect(actual.currentReservedCents).toBe(expected * 100);
  }
);

it('forecasts seasonal holds, honors zero and preserves posted amounts across edits', async () => {
  const item = repository.create(fund({ createdOn: '2026-08-31', monthlyAmounts: { '09': 22000, '10': 0 },
    rolloverMode: 'full', openingCapCents: 30000 }));
  const service = new OperationalFundService(repository, { getTransactions: async () => [] });
  const project = day => service.getProjection(item.accountKey, day, '2026-11-02');
  const first = await project('2026-08-31');
  const boundary = date => first.days.find(day => day.date === date).boundaryAnnotations[0];
  expect(boundary('2026-09-07')).toMatchObject({ allocationCents: 22000, carryInCents: 8000, reservedDeltaCents: 22000 });
  expect(boundary('2026-10-05').allocationCents).toBe(0);
  expect(boundary('2026-11-02').allocationCents).toBe(15000);
  expect((await project('2026-09-07')).currentFunds[0].allocationCents).toBe(22000);
  repository.update(item.id, { monthlyAmounts: { '09': 27000 } });
  const edited = await project('2026-09-07');
  expect(edited.currentFunds[0].allocationCents).toBe(22000);
  expect(edited.days.find(day => day.date === '2026-09-14').boundaryAnnotations[0].allocationCents).toBe(27000);
  expect(() => repository.update(item.id, { monthlyAmounts: { '09': 31000 } })).toThrow(/cover/);
  for (const monthlyAmounts of [{ '13': 0 }, { '02': -5 }, { '04': 0.5 }, []]) {
    expect(() => repository.update(item.id, { monthlyAmounts })).toThrow(/Monthly/);
  }
  expect(repository.update(item.id, { monthlyAmounts: {} }).monthlyAmounts).toEqual({});
});

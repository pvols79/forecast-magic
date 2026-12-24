import { describe, expect, it, vi } from 'vitest';
import { normalizeReviewTransaction, transactionFingerprint } from '../domain/duplicateReview';
import { DuplicateReviewService } from './duplicateReviewService';

const testTagNames = new Map([
  [1, 'LM Manual'],
  [2, 'Forecast Magic Pending'],
  [3, 'Household'],
  [4, 'matched_import'],
  [5, 'n8n_proc'],
]);

const raw = overrides => ({
  id: 1,
  plaid_account_id: 1,
  date: '2026-08-14',
  amount: '20.79',
  payee: 'Spotify Family',
  source: 'manual',
  category_id: 10,
  notes: 'Manual note',
  tag_ids: [1],
  recurring_id: null,
  ...overrides,
});

const fingerprints = (manualRaw, importedRaw) => ({
  manualFingerprint: transactionFingerprint(normalizeReviewTransaction(manualRaw, new Map(), testTagNames)),
  importedFingerprint: transactionFingerprint(normalizeReviewTransaction(importedRaw, new Map(), testTagNames)),
});

const setup = ({ updateError, updateReturn, deleteError, manualSource = 'manual' } = {}) => {
  const manual = raw({
    id: 1,
    source: manualSource,
    tag_ids: manualSource === 'api' ? [5] : manualSource === 'manual' ? [1] : [],
  });
  let imported = raw({
    id: 2, source: 'plaid', date: '2026-08-15', payee: 'SPOTIFY USA',
    category_id: 11, notes: 'Imported note', tag_ids: [2],
  });
  const calls = [];
  const lunchMoney = {
    getRawTransactions: vi.fn(async () => [manual, imported]),
    getCategories: vi.fn(async () => [
      { id: 10, name: 'Entertainment' }, { id: 11, name: 'Subscriptions' },
    ]),
    getTags: vi.fn(async () => [
      { id: 1, name: 'LM Manual' },
      { id: 2, name: 'Forecast Magic Pending' },
      { id: 3, name: 'Household' },
      { id: 4, name: 'matched_import' },
      { id: 5, name: 'n8n_proc' },
    ]),
    createTag: vi.fn(async tag => ({ id: 4, name: tag.name, archived: false })),
    getTransaction: vi.fn(async id => String(id) === '1' ? manual : imported),
    updateTransaction: vi.fn(async (id, update) => {
      calls.push(['update', String(id), update]);
      if (updateError) throw updateError;
      imported = { ...imported, ...update };
      if (updateReturn !== undefined) return updateReturn;
      return imported;
    }),
    deleteTransaction: vi.fn(async id => {
      calls.push(['delete', String(id)]);
      if (deleteError) throw deleteError;
      return true;
    }),
  };
  const ignored = new Set();
  const repository = {
    listIgnoredPairIds: vi.fn(() => ignored),
    ignore: vi.fn(pair => {
      ignored.add(`${pair.manualTransactionId}:${pair.importedTransactionId}`);
      return pair;
    }),
  };
  const settings = { get: vi.fn(() => 'UTC') };
  return { service: new DuplicateReviewService(lunchMoney, repository, settings), manual, imported, calls, repository };
};

describe('DuplicateReviewService', () => {
  it('filters ignored pairs across scans and keeps similar unignored pairs independent', async () => {
    const { service, repository } = setup();
    expect((await service.scan('plaid:1', { anchorDate: '2026-08-15' })).candidates).toHaveLength(1);
    service.ignore({ accountKey: 'plaid:1', manualTransactionId: '1', importedTransactionId: '2' });
    expect(repository.ignore).toHaveBeenCalled();
    expect((await service.scan('plaid:1', { anchorDate: '2026-08-15' })).candidates).toHaveLength(0);
  });

  it('updates the imported transaction before deleting the manual transaction', async () => {
    const { service, manual, imported, calls } = setup();
    const result = await service.resolve({
      accountKey: 'plaid:1', manualTransactionId: '1', importedTransactionId: '2',
      ...fingerprints(manual, imported),
    });
    expect(calls.map(call => call.slice(0, 2))).toEqual([['update', '2'], ['delete', '1']]);
    expect(calls[0][2]).toMatchObject({
      payee: 'Spotify Family', category_id: 10,
      notes: 'Imported note\n\nManual note: Manual note', tag_ids: [4],
    });
    expect(calls[0][2]).not.toHaveProperty('date');
    expect(calls[0][2]).not.toHaveProperty('amount');
    expect(result).toMatchObject({ keptTransactionId: '2', deletedTransactionId: '1' });
  });

  it('re-fetches the imported transaction when Lunch Money update response is sparse', async () => {
    const { service, manual, imported, calls } = setup({ updateReturn: { id: 2 } });

    const result = await service.resolve({
      accountKey: 'plaid:1', manualTransactionId: '1', importedTransactionId: '2',
      ...fingerprints(manual, imported),
    });

    expect(calls.map(call => call.slice(0, 2))).toEqual([['update', '2'], ['delete', '1']]);
    expect(result).toMatchObject({ keptTransactionId: '2', deletedTransactionId: '1' });
  });

  it('copies placeholder custom tags onto the kept import before deleting the placeholder', async () => {
    const { service, manual, imported, calls } = setup({ manualSource: 'api' });
    manual.tag_ids = [5, 3, 99];
    imported.tag_ids = [2, 3];
    await service.resolve({
      accountKey: 'plaid:1', manualTransactionId: '1', importedTransactionId: '2',
      ...fingerprints(manual, imported),
    });
    expect(calls.map(call => call.slice(0, 2))).toEqual([['update', '2'], ['delete', '1']]);
    expect(calls[0][2].tag_ids).toEqual([3, 4, 99]);
  });

  it('detects and safely resolves an API-created transaction paired with an imported transaction', async () => {
    const { service, manual, imported, calls } = setup({ manualSource: 'api' });
    const scan = await service.scan('plaid:1', { anchorDate: '2026-08-15' });
    expect(scan.candidates).toHaveLength(1);
    expect(scan.candidates[0]).toMatchObject({
      confidence: 'medium',
      manual: { source: 'api', origin: 'manual' },
      imported: { source: 'plaid', origin: 'imported' },
    });

    await service.resolve({
      accountKey: 'plaid:1', manualTransactionId: '1', importedTransactionId: '2',
      ...fingerprints(manual, imported),
    });
    expect(calls.map(call => call.slice(0, 2))).toEqual([['update', '2'], ['delete', '1']]);
  });

  it('does not treat recurring-created transactions as duplicate placeholders', async () => {
    const { service } = setup({ manualSource: 'recurring' });
    const scan = await service.scan('plaid:1', { anchorDate: '2026-08-15' });
    expect(scan.candidates).toHaveLength(0);
  });

  it('does not delete the manual transaction when the metadata update fails', async () => {
    const { service, manual, imported, calls } = setup({ updateError: new Error('Update failed') });
    await expect(service.resolve({
      accountKey: 'plaid:1', manualTransactionId: '1', importedTransactionId: '2',
      ...fingerprints(manual, imported),
    })).rejects.toThrow('Update failed');
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe('update');
  });

  it('surfaces a deletion failure after the imported metadata update succeeds', async () => {
    const { service, manual, imported, calls } = setup({ deleteError: new Error('Delete failed') });
    await expect(service.resolve({
      accountKey: 'plaid:1', manualTransactionId: '1', importedTransactionId: '2',
      ...fingerprints(manual, imported),
    })).rejects.toThrow('Delete failed');
    expect(calls.map(call => call.slice(0, 2))).toEqual([['update', '2'], ['delete', '1']]);
  });

  it('returns only high and medium candidates in the read-only reporting summary', async () => {
    const { service } = setup();
    const summary = await service.getReportingSummary('plaid:1', '2026-08-15');
    expect(summary).toMatchObject({
      window: { startDate: '2026-07-17', endDate: '2026-08-15' },
      needsReview: 1,
      confidenceCounts: { high: 0, medium: 1, low: 0 },
    });
    expect(summary.candidates[0]).toMatchObject({
      confidence: 'medium',
      manual: { transactionId: '1', amountCents: -2079, source: 'manual' },
      imported: { transactionId: '2', amountCents: -2079, source: 'plaid' },
    });
    expect(summary.candidates[0]).not.toHaveProperty('manualFingerprint');
    expect(summary.candidates[0]).not.toHaveProperty('mergePreview');
  });

  it('stops when either transaction changed after the scan', async () => {
    const { service, manual, imported, calls } = setup();
    await expect(service.resolve({
      accountKey: 'plaid:1', manualTransactionId: '1', importedTransactionId: '2',
      ...fingerprints({ ...manual, payee: 'Old name' }, imported),
    })).rejects.toMatchObject({ status: 409 });
    expect(calls).toEqual([]);
  });

  it('supports specified notes during resolution', async () => {
    const { service, manual, imported, calls } = setup();
    await service.resolve({
      accountKey: 'plaid:1', manualTransactionId: '1', importedTransactionId: '2',
      ...fingerprints(manual, imported),
      notesPreference: 'specified',
      specifiedNotes: 'Clean memo',
    });
    expect(calls[0][2]).toMatchObject({ notes: 'Clean memo' });
  });

  it('preflights n8n-created transactions against nearby existing rows', async () => {
    const { service } = setup();
    const result = await service.preflight({
      accountKey: 'plaid:1',
      date: '2026-08-14',
      amount: 20.79,
      payee: 'Spotify Family',
      externalId: 'n8n-test',
    });
    expect(result).toMatchObject({
      shouldCreate: false,
      duplicateRisk: true,
    });
    expect(result.amountDateMatches).toHaveLength(1);
  });
  it.each([
    ['DUTCH BROS', 'VENMO', true],
    ['DUTCH BROS', 'Dutch Bros Coffee', false],
    ['Aaron Williams', 'Eden Williams', true],
    ['VENMO', 'VENMO', true],
    ['Sarah Kopacko', 'Sarah Kopacko', false],
    ['', '', true],
  ])('preflight allows uncertain or unrelated payees: %s / %s', async (payee, existingPayee, shouldCreate) => {
    const { service } = setup();
    const lunchMoney = service.lunchMoney;
    lunchMoney.getRawTransactions.mockResolvedValue([
      raw({ payee: existingPayee, amount: '40', source: 'plaid' }),
    ]);
    const result = await service.preflight({ accountKey: 'plaid:1', date: '2026-08-14', amount: 40, payee });
    expect(result.shouldCreate).toBe(shouldCreate);
    expect(result.amountDateMatches).toHaveLength(shouldCreate ? 0 : 1);
  });

  it('blocks a replay of the exact email even if its payee changed', async () => {
    const { service } = setup();
    const lunchMoney = service.lunchMoney;
    lunchMoney.getRawTransactions.mockResolvedValue([raw({ external_id: 'email-1' })]);
    expect(await service.preflight({ accountKey: 'plaid:1', date: '2026-08-14', amount: 40,
      payee: 'Other', externalId: 'email-1' })).toMatchObject({ shouldCreate: false, reason: 'exact_external_id' });
  });

  it('allows the December 11 payment despite an earlier $40 payment to Georgette', async () => {
    const { service } = setup();
    service.lunchMoney.getRawTransactions.mockResolvedValue([raw({ id: 2563650355, source: 'plaid', date: '2026-12-07', amount: '40', payee: 'Georgette Seay', notes: 'Venmo transaction ID: 4744964393888275021' })]);
    const result = await service.preflight({ accountKey: 'plaid:1', date: '2026-12-11', amount: 40, payee: 'Venmo - Georgette Seay', notes: 'Venmo Transaction ID: 4750024103624748187' });
    expect(result.shouldCreate).toBe(true);
    expect(result.amountDateMatches).toEqual([]);
    expect(result.unrelatedAmountDateMatches[0].venmoPaymentComparison).toBe('different');
  });

  it('blocks a second email for the same Venmo payment even with a generic imported payee', async () => {
    const { service } = setup();
    service.lunchMoney.getRawTransactions.mockResolvedValue([raw({ source: 'plaid', amount: '40', payee: 'VENMO', notes: 'Venmo transaction ID: 4750024103624748187' })]);
    expect(await service.preflight({ accountKey: 'plaid:1', date: '2026-08-14', amount: 40, payee: 'Georgette Seay', notes: 'Venmo\nTransaction ID\n4750024103624748187' })).toMatchObject({ shouldCreate: false });
  });

  it('scans an explicit audit period rather than the UI default 30 days', async () => {
    const { service } = setup();
    const lunchMoney = service.lunchMoney;
    const result = await service.getReportingSummary('plaid:1', '2026-10-16', {
      startDate: '2025-12-27', endDate: '2026-10-21',
    });
    expect(lunchMoney.getRawTransactions).toHaveBeenCalledWith('2025-12-27', '2026-10-21', { includeMetadata: true });
    expect(result.window).toEqual({ startDate: '2025-12-27', endDate: '2026-10-21' });
  });

});

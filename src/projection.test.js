import { describe, expect, it } from 'vitest';
import { projectCashFlow } from './projection';
import { LunchMoneyService } from '../server/services/lunchMoneyService.js';
import { applyOperationalFunds } from './availableToSpend.js';
import { detectDuplicateCandidates, normalizeReviewTransaction, buildMetadataMerge } from '../server/domain/duplicateReview.js';

const checkingAccount = { id: 1, source: 'plaid', key: 'plaid:1', name: 'Checking', balance: 3000 };
const savingsAccount = { id: 2, source: 'manual', key: 'manual:2', name: 'Savings', balance: 500 };
const balanceOn = (projection, date) => projection.dailyBalances.find(day => day.date === date)?.balance;

describe('projectCashFlow', () => {
  it('deducts an LM Manual mortgage and an n8n placeholder, then stops the extra deduction after resolving an import', () => {
    const service = new LunchMoneyService();
    const tags = new Map([[1, 'LM Manual'], [2, 'n8n_proc'], [3, 'matched_import']]);
    const mortgage = {
      id: 1, plaid_account_id: 1, date: '2026-09-14', payee: 'Rocket Mortgage',
      amount: '2043.79', source: 'manual', tag_ids: [1], recurring_id: 20, is_pending: false,
    };
    const n8n = {
      id: 2, plaid_account_id: 1, date: '2026-09-15', payee: 'Purchase',
      amount: '100.00', source: 'api', tag_ids: [2], is_pending: false,
    };
    const project = (balance, raw) => projectCashFlow(
      [{ ...checkingAccount, balance }],
      raw.map(t => service.normalizeTransaction(t, '2026-09-15', tags)),
      'plaid:1', 1, { anchorDate: '2026-09-15' }
    );
    const projection = project(3000, [mortgage, n8n]);
    expect(projection.openingBalance.adjustmentEvents).toHaveLength(2);
    expect(balanceOn(projection, '2026-09-15')).toBeCloseTo(856.21);
    expect(applyOperationalFunds(projection, {
      currentReservedCents: 20000,
      days: [{ date: '2026-09-15', totalReservedCents: 20000 }],
    }).openingBalance.availableToSpend).toBeCloseTo(656.21);

    const imported = { ...mortgage, id: 3, date: '2026-09-15', source: 'plaid', tag_ids: [] };
    const [candidate] = detectDuplicateCandidates({
      transactions: [mortgage, imported].map(t => normalizeReviewTransaction(t, new Map(), tags)),
    });
    expect(candidate.manual.id).toBe('1');
    const mergedImport = { ...imported, ...buildMetadataMerge(candidate.manual, candidate.imported, { matchedImportTagId: 3 }).update };
    expect(mergedImport.tag_ids).not.toContain(1);
    expect(mergedImport.tag_ids).toContain(3);
    const resolved = project(956.21, [mergedImport, n8n]);
    expect(resolved.openingBalance.adjustmentEvents).toHaveLength(1);
    expect(balanceOn(resolved, '2026-09-15')).toBeCloseTo(856.21);
  });

  it('keeps verified replacement cash impact independent of audit annotations', () => {
    const service = new LunchMoneyService();
    const raw = { id: 42, plaid_account_id: 1, date: '2026-09-05', amount: '75',
      payee: 'Retained payment', source: 'manual', is_pending: true, tag_ids: [1] };
    const anchor = '2026-10-16';
    const tags = new Map([[1, 'LM Manual']]);
    const entry = { accountKey: 'plaid:1', transactionId: '42',
      snapshot: { date: raw.date, amountCents: -7500, source: raw.source } };
    const project = event => projectCashFlow([checkingAccount], [event], 'plaid:1', 1, { anchorDate: anchor });
    const before = project(service.normalizeTransaction(raw, anchor, tags));
    expect(balanceOn(before, anchor)).toBe(2925);
    const verified = project(service.normalizeTransaction(raw, anchor, tags, [entry]));
    const imported = project(service.normalizeTransaction({ ...raw, source: 'plaid', is_pending: false, tag_ids: [] }, anchor));
    expect(verified.dailyBalances).toEqual(before.dailyBalances);
    expect(verified.openingBalance.adjustmentEvents).toHaveLength(1);
    expect(balanceOn(imported, anchor)).toBe(3000);
  });

  it('projects deterministic daily ledger balances from normalized events', () => {
    const projection = projectCashFlow(
      [checkingAccount],
      [
        { id: 'spotify', accountKey: 'plaid:1', date: '2026-08-12', description: 'Spotify', amount: -20.79, type: 'future' },
        { id: 'paycheck', accountKey: 'plaid:1', date: '2026-08-14', description: 'Cisco paycheck', amount: 6323.30, type: 'future' },
        { id: 'mortgage', accountKey: 'plaid:1', date: '2026-08-15', description: 'Mortgage', amount: -2940, type: 'future' },
      ],
      'plaid:1',
      1,
      { anchorDate: '2026-08-11' }
    );

    expect(balanceOn(projection, '2026-08-11')).toBe(3000);
    expect(balanceOn(projection, '2026-08-12')).toBeCloseTo(2979.21);
    expect(balanceOn(projection, '2026-08-14')).toBeCloseTo(9302.51);
    expect(balanceOn(projection, '2026-08-15')).toBeCloseTo(6362.51);
  });

  it('does not duplicate recurring projections with a matching real transaction', () => {
    const projection = projectCashFlow(
      [checkingAccount],
      [
        { id: 'transaction:spotify', accountKey: 'plaid:1', date: '2026-08-12', description: 'Spotify', amount: -20.79, type: 'pending', transactionId: 20, recurringId: 10 },
        { id: 'recurring:spotify', accountKey: 'plaid:1', date: '2026-08-12', description: 'Spotify', amount: -20.79, type: 'recurring-projected', recurringId: 10 },
      ],
      'plaid:1',
      1,
      { anchorDate: '2026-08-11' }
    );

    expect(balanceOn(projection, '2026-08-12')).toBeCloseTo(2979.21);
  });

  it('ignores events from other accounts', () => {
    const projection = projectCashFlow(
      [checkingAccount, savingsAccount],
      [{ id: 'other', accountKey: 'manual:2', date: '2026-08-12', description: 'Other account', amount: -1000, type: 'future' }],
      'plaid:1',
      1,
      { anchorDate: '2026-08-11' }
    );
    expect(balanceOn(projection, '2026-08-12')).toBe(3000);
  });

  it('applies missed recurring occurrences on or before the anchor as opening adjustments', () => {
    const projection = projectCashFlow(
      [checkingAccount],
      [
        { id: 'past', accountKey: 'plaid:1', date: '2026-08-10', description: 'Past missed bill', amount: -100, type: 'recurring-projected', recurringId: 10 },
        { id: 'today', accountKey: 'plaid:1', date: '2026-08-11', description: 'Today missed bill', amount: -200, type: 'recurring-projected', recurringId: 11 },
        { id: 'future', accountKey: 'plaid:1', date: '2026-08-12', description: 'Future bill', amount: -300, type: 'recurring-projected', recurringId: 12 },
      ],
      'plaid:1',
      1,
      { anchorDate: '2026-08-11' }
    );

    expect(balanceOn(projection, '2026-08-11')).toBe(2700);
    expect(balanceOn(projection, '2026-08-12')).toBe(2400);
    expect(projection.historicalMissedEvents).toHaveLength(2);
    expect(projection.openingBalance).toMatchObject({
      syncedAccountBalance: 3000,
      adjustmentTotal: -300,
      ledgerBalance: 2700,
      anchorDateEventTotal: 0,
      projectedLedgerBalance: 2700,
    });
    expect(projection.openingBalance.adjustmentEvents).toHaveLength(2);
    expect(projection.keyEvents).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ description: 'Past missed bill' }),
    ]));
    expect(projection.keyEvents).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ description: 'Starting Balance' }),
    ]));
  });

  it('applies a manually created recurring transaction not reflected in the synced balance', () => {
    const projection = projectCashFlow(
      [checkingAccount],
      [{
        id: 'transaction:paycheck',
        accountKey: 'plaid:1',
        date: '2026-08-10',
        description: 'Cisco paycheck',
        amount: 9045.15,
        type: 'actual',
        recurringId: 20,
        lunchMoneySource: 'recurring',
      }],
      'plaid:1',
      1,
      { anchorDate: '2026-08-11' }
    );

    expect(balanceOn(projection, '2026-08-11')).toBeCloseTo(12045.15);
    expect(projection.historicalMissedEvents).toHaveLength(0);
    expect(projection.openingBalance.adjustmentEvents).toEqual([
      expect.objectContaining({ description: 'Cisco paycheck', amount: 9045.15 }),
    ]);
  });

  it('does not reapply an imported posted transaction already reflected in the synced balance', () => {
    const projection = projectCashFlow(
      [checkingAccount],
      [{
        id: 'transaction:posted-paycheck',
        accountKey: 'plaid:1',
        date: '2026-08-10',
        description: 'Posted paycheck',
        amount: 9045.15,
        type: 'actual',
        recurringId: 20,
        lunchMoneySource: 'plaid',
      }],
      'plaid:1',
      1,
      { anchorDate: '2026-08-11' }
    );

    expect(balanceOn(projection, '2026-08-11')).toBe(3000);
  });

  it('applies an n8n API placeholder on a Plaid account until Duplicate Review removes it', () => {
    const projection = projectCashFlow(
      [checkingAccount],
      [{
        id: 'transaction:n8n-purchase',
        accountKey: 'plaid:1',
        date: '2026-08-10',
        description: 'Email-created purchase',
        amount: -125,
        type: 'actual',
        lunchMoneySource: 'api',
        balanceTreatment: 'unreflected',
        tagNames: ['Forecast Magic Pending'],
      }],
      'plaid:1',
      1,
      { anchorDate: '2026-08-11' }
    );

    expect(balanceOn(projection, '2026-08-11')).toBe(2875);
    expect(projection.openingBalance.adjustmentEvents).toEqual([
      expect.objectContaining({ description: 'Email-created purchase', amount: -125 }),
    ]);
  });

  it('does not silently cancel an unresolved API/imported duplicate pair', () => {
    const projection = projectCashFlow(
      [checkingAccount],
      [
        {
          id: 'transaction:n8n-purchase', accountKey: 'plaid:1', date: '2026-08-10',
          description: 'Walmart', amount: -50.42, type: 'actual', lunchMoneySource: 'api',
          balanceTreatment: 'unreflected', tagNames: ['Forecast Magic Pending'],
        },
        {
          id: 'transaction:plaid-purchase', accountKey: 'plaid:1', date: '2026-08-10',
          description: 'Walmart', amount: -50.42, type: 'actual', lunchMoneySource: 'plaid',
          balanceTreatment: 'included',
        },
      ],
      'plaid:1',
      1,
      { anchorDate: '2026-08-11' }
    );

    // The synced balance already contains the imported row. Applying the API
    // placeholder exposes the unresolved duplicate until the Admin resolves it.
    expect(balanceOn(projection, '2026-08-11')).toBeCloseTo(2949.58);
    expect(projection.openingBalance.adjustmentEvents).toHaveLength(1);
  });

  it('does not reapply historical untagged API transactions to the synced balance', () => {
    const projection = projectCashFlow(
      [checkingAccount],
      [
        { id: 'transaction:1', accountKey: 'plaid:1', date: '2026-08-01', description: 'Amazon', amount: -62.83, type: 'actual', lunchMoneySource: 'api', balanceTreatment: 'included' },
        { id: 'transaction:2', accountKey: 'plaid:1', date: '2026-08-02', description: 'Groceries', amount: -364.26, type: 'actual', lunchMoneySource: 'api', balanceTreatment: 'included' },
      ],
      'plaid:1',
      1,
      { anchorDate: '2026-09-05' }
    );

    expect(balanceOn(projection, '2026-09-05')).toBe(3000);
    expect(projection.openingBalance.adjustmentEvents).toHaveLength(0);
  });

  it('reports anchor-date activity separately in the opening reconciliation', () => {
    const projection = projectCashFlow(
      [checkingAccount],
      [{
        id: 'transaction:pending-bill',
        accountKey: 'plaid:1',
        date: '2026-08-11',
        description: 'Pending bill',
        amount: -100,
        type: 'pending',
      }],
      'plaid:1',
      1,
      { anchorDate: '2026-08-11' }
    );

    expect(projection.openingBalance).toMatchObject({
      syncedAccountBalance: 3000,
      adjustmentTotal: 0,
      ledgerBalance: 3000,
      anchorDateEventTotal: -100,
      projectedLedgerBalance: 2900,
    });
    expect(projection.openingBalance.anchorDateEvents).toEqual([
      expect.objectContaining({ description: 'Pending bill', amount: -100 }),
    ]);
  });
});

describe('recurring satisfaction before opening', () => {
  const anchorDate = '2026-12-19';
  const bill = { accountKey: 'plaid:1', date: anchorDate, recurringId: 12, amount: -40, type: 'recurring-projected' };
  const actual = { ...bill, type: 'actual', transactionId: 100, balanceTreatment: 'unreflected' };
  const forecast = (events, months = 1) => projectCashFlow([checkingAccount], events, 'plaid:1', months, { anchorDate });
  it.each([1, 6, 12, 36])('counts a matched bill once over %s months', months => {
    const result = forecast([bill, actual], months);
    expect(result.openingBalance.ledgerBalance).toBe(2960);
    expect(result.historicalMissedEvents).toHaveLength(0);
    expect(result.dailyBalances.at(-1).balance).toBe(2960);
    expect(forecast([bill, { ...actual, balanceTreatment: 'included' }], months).openingBalance.ledgerBalance).toBe(3000);
  });
  it('consumes one occurrence per linked transaction and ignores unrelated same-dollar purchases', () => {
    const other = { ...bill, date: '2026-12-17' };
    expect(forecast([other, bill, actual]).historicalMissedEvents).toEqual([other]);
    expect(forecast([bill, { ...actual, recurringId: null }]).openingBalance.ledgerBalance).toBe(2920);
    expect(forecast([bill, { ...actual, date: '2026-12-17' }]).openingBalance.ledgerBalance).toBe(2960);
  });
});

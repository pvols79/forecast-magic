import { describe, expect, it } from 'vitest';
import {
  buildMetadataMerge, compareVenmoPayments, detectDuplicateCandidates, normalizeReviewTransaction,
} from './duplicateReview';

const tagNames = new Map([
  [1, 'LM Manual'],
  [2, 'Forecast Magic Pending'],
  [3, 'Household'],
  [4, 'matched_import'],
  [5, 'n8n_proc'],
  [6, 'Birthday - Amy'],
  [7, 'Christmas - Phil'],
  [8, 'n8n_processed'],
  [9, 'n8n_created'],
  [10, 'N8N Pending'],
]);

const transaction = overrides => {
  const source = overrides.source || 'manual';
  const tagIds = overrides.tag_ids ?? (
    source === 'manual' ? [1] : source === 'api' ? [5] : []
  );
  return normalizeReviewTransaction({
    id: overrides.id || Math.random().toString(),
  plaid_account_id: 1,
  date: '2026-08-14',
  amount: '20.79',
  payee: 'Spotify',
  source,
  category_id: 10,
  notes: '',
    tag_ids: tagIds,
  ...overrides,
  }, new Map([[10, 'Entertainment'], [11, 'Subscriptions']]), tagNames);
};

const scan = (transactions, options = {}) => detectDuplicateCandidates({ transactions, ...options });

describe('duplicate transaction detection', () => {
  it('never offers different Venmo payment IDs as a duplicate pair', () => {
    expect(scan([
      transaction({ id: 1, source: 'api', payee: 'Georgette Seay', amount: '40', notes: 'Venmo transaction ID: 4750024103624748187' }),
      transaction({ id: 2, source: 'plaid', payee: 'Georgette Seay', amount: '40', notes: 'Venmo transaction ID: 4744964393888275021' }),
    ], { includeLow: true })).toEqual([]);
  });

  it('compares long IDs exactly and treats conflicting combined notes as ambiguous', () => {
    expect(compareVenmoPayments('Venmo transaction ID: 4750024103624748187', 'Venmo transaction ID: 4750024103624748188')).toBe('different');
    expect(compareVenmoPayments('Venmo transaction ID: 11; Venmo transaction ID: 12', 'Venmo transaction ID: 11')).toBe('ambiguous');
    expect(compareVenmoPayments('Venmo transaction ID: 11', '')).toBe('unknown');
  });
  it('classifies a close manual/imported pair with a similar payee as high confidence', () => {
    const candidates = scan([
      transaction({ id: 1, source: 'manual', payee: 'Spotify Family' }),
      transaction({ id: 2, source: 'plaid', payee: 'SPOTIFY FAMILY USA', date: '2026-08-15' }),
    ]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ confidence: 'high', reasons: expect.arrayContaining(['Exact amount', 'Similar payee']) });
  });

  it('treats an API-created transaction as user-entered for duplicate review', () => {
    const candidates = scan([
      transaction({ id: 1, source: 'api', payee: 'Walmart', amount: '50.4200' }),
      transaction({ id: 2, source: 'plaid', payee: 'Walmart', amount: '50.4200' }),
    ]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      confidence: 'high',
      reasons: expect.arrayContaining(['API-created plus imported']),
      manual: { id: '1', source: 'api', origin: 'manual', role: 'placeholder' },
      imported: { id: '2', source: 'plaid', origin: 'imported' },
    });
  });

  it('shows a strong four-day API-created/imported match as low confidence', () => {
    const candidates = scan([
      transaction({
        id: 1,
        source: 'api',
        date: '2026-09-05',
        payee: 'Google One',
        amount: '21.9400',
        category_id: 11,
      }),
      transaction({
        id: 2,
        source: 'plaid',
        date: '2026-09-09',
        payee: 'Google One',
        amount: '21.9400',
        category_id: 11,
      }),
    ]);

    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      confidence: 'low',
      daysApart: 4,
      reasons: expect.arrayContaining([
        'Exact amount',
        'API-created plus imported',
        '4-day date difference',
        'Similar payee',
        'Same category',
      ]),
    });
  });

  it('shows weak placeholder matches within five days as low confidence', () => {
    expect(scan([
      transaction({ id: 1, source: 'api', date: '2026-09-05', payee: 'Google One', category_id: 11 }),
      transaction({ id: 2, source: 'plaid', date: '2026-09-09', payee: 'Unrelated Merchant', category_id: 11 }),
    ])).toMatchObject([{ confidence: 'low' }]);

    expect(scan([
      transaction({ id: 3, source: 'manual', date: '2026-09-05', payee: 'Google One', category_id: 11, tag_ids: [] }),
      transaction({ id: 4, source: 'plaid', date: '2026-09-09', payee: 'Google One', category_id: 11 }),
    ])).toEqual([]);
  });

  it('does not match API-created and imported transactions more than five days apart', () => {
    expect(scan([
      transaction({ id: 1, source: 'api', date: '2026-09-03', payee: 'Google One', category_id: 11 }),
      transaction({ id: 2, source: 'plaid', date: '2026-09-09', payee: 'Google One', category_id: 11 }),
    ], { includeLow: true })).toEqual([]);
  });

  it('does not treat recurring-created rows as duplicate-review placeholders', () => {
    const candidates = scan([
      transaction({
        id: 1,
        source: 'recurring',
        payee: 'Rocket Mortgage',
        amount: '2043.7900',
        recurring_id: 3147769,
      }),
      transaction({
        id: 2,
        source: 'plaid',
        payee: 'Rocket Mortgage',
        amount: '2043.7900',
        date: '2026-08-17',
        recurring_id: 3147769,
      }),
    ]);

    expect(candidates).toEqual([]);
  });

  it('shows exact-amount nearby-date placeholder pairs as low when payee and category evidence is weak', () => {
    const transactions = [
      transaction({ id: 1, source: 'manual', payee: 'Family music plan', category_id: null }),
      transaction({ id: 2, source: 'plaid', payee: 'PAYMENT PROCESSOR 8842', date: '2026-08-16', category_id: null }),
    ];
    expect(scan(transactions)).toMatchObject([{ confidence: 'low' }]);
  });

  it('shows plausible three-day weak placeholder matches as low confidence', () => {
    const transactions = [
      transaction({ id: 1, source: 'manual', payee: 'Family music plan', category_id: null }),
      transaction({ id: 2, source: 'plaid', payee: 'PAYMENT PROCESSOR 8842', date: '2026-08-17', category_id: null }),
    ];
    expect(scan(transactions)).toMatchObject([{ confidence: 'low' }]);
  });

  it('never matches different accounts, amounts, or dates outside three days', () => {
    const manual = transaction({ id: 1, source: 'manual' });
    expect(scan([manual, transaction({ id: 2, source: 'plaid', plaid_account_id: 2 })])).toEqual([]);
    expect(scan([manual, transaction({ id: 3, source: 'plaid', amount: '21.79' })])).toEqual([]);
    expect(scan([manual, transaction({ id: 4, source: 'plaid', date: '2026-08-20' })])).toEqual([]);
  });

  it('does not treat manual/manual or imported/imported pairs as the primary duplicate scenario', () => {
    expect(scan([
      transaction({ id: 1, source: 'manual' }),
      transaction({ id: 2, source: 'manual' }),
    ])).toEqual([]);
    expect(scan([
      transaction({ id: 3, source: 'plaid' }),
      transaction({ id: 4, source: 'plaid' }),
    ])).toEqual([]);
  });

  it('keeps plaid-source rows importable even when they inherited n8n notes', () => {
    const inheritedImport = transaction({
      id: 1,
      source: 'plaid',
      notes: 'Created from Capital One Gmail alert by n8n.',
    });
    expect(inheritedImport).toMatchObject({ origin: 'imported', automationCreated: true });
    expect(scan([
      transaction({ id: 2, source: 'api' }),
      inheritedImport,
    ], { includeLow: true })).toHaveLength(1);
    expect(scan([
      inheritedImport,
      transaction({ id: 3, source: 'plaid', notes: '' }),
    ], { includeLow: true })).toEqual([]);
  });

  it('excludes previously matched imports from duplicate suggestions', () => {
    expect(scan([
      transaction({ id: 1, source: 'api', amount: '75.00' }),
      transaction({ id: 2, source: 'plaid', amount: '75.00', tag_ids: [4] }),
    ])).toEqual([]);
  });

  it('does not match different amounts even when names and dates are close', () => {
    expect(scan([
      transaction({ id: 1, source: 'manual', payee: 'Britainy Harris', amount: '40.00' }),
      transaction({ id: 2, source: 'plaid', payee: 'Esteban Hernandez', amount: '75.00' }),
    ])).toEqual([]);
  });

  it('keeps plaid-source rows importable when marked by non-CapOne n8n workflows', () => {
    const byNote = transaction({
      id: 1,
      source: 'plaid',
      notes: 'Created from Venmo Gmail alert by n8n.',
    });
    const byExternalId = transaction({
      id: 2,
      source: 'plaid',
      external_id: 'n8n-venmo-gmail-message-id',
    });

    expect(byNote).toMatchObject({ origin: 'imported' });
    expect(byExternalId).toMatchObject({ origin: 'imported' });
    expect(scan([
      transaction({ id: 3, source: 'api' }),
      byNote,
      byExternalId,
    ], { includeLow: true })).toHaveLength(1);
  });

  it('allows n8n API placeholders to match imported rows with weak payee text inside five days', () => {
    const candidates = scan([
      transaction({
        id: 1,
        source: 'api',
        date: '2026-10-03',
        payee: 'VENMO',
        amount: '75.00',
        notes: 'Created from Venmo payment email by n8n.',
      }),
      transaction({
        id: 2,
        source: 'plaid',
        date: '2026-10-05',
        payee: 'Esteban Hernandez',
        amount: '75.00',
      }),
    ]);

    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      confidence: 'medium',
      reasons: expect.arrayContaining(['n8n-created placeholder']),
    });
  });

  it('suppresses only the exact ignored pair', () => {
    const manual = transaction({ id: 1, source: 'manual' });
    const firstImported = transaction({ id: 2, source: 'plaid' });
    const secondImported = transaction({ id: 3, source: 'plaid' });
    const candidates = scan([manual, firstImported, secondImported], {
      ignoredPairIds: new Set(['1:2']),
    });
    expect(candidates.map(candidate => candidate.id)).toEqual(['1:3']);
  });

  it('keeps only the best one-to-one pairings for repeated Venmo charges', () => {
    const candidates = scan([
      transaction({ id: 'manual-21-75', source: 'api', date: '2026-09-21', payee: 'VENMO', amount: '75.00', category_id: null }),
      transaction({ id: 'manual-22-30', source: 'api', date: '2026-09-22', payee: 'VENMO', amount: '30.00', category_id: null }),
      transaction({ id: 'manual-25-30', source: 'api', date: '2026-09-25', payee: 'VENMO', amount: '30.00', category_id: null }),
      transaction({ id: 'imported-21-venmo-75', source: 'plaid', date: '2026-09-21', payee: 'Venmo', amount: '75.00', category_id: 10 }),
      transaction({ id: 'imported-21-esteban-75', source: 'plaid', date: '2026-09-21', payee: 'Esteban Hernandez', amount: '75.00', category_id: 10 }),
      transaction({ id: 'imported-22-venmo-30', source: 'plaid', date: '2026-09-22', payee: 'Venmo', amount: '30.00', category_id: 10 }),
      transaction({ id: 'imported-25-venmo-30', source: 'plaid', date: '2026-09-25', payee: 'Venmo', amount: '30.00', category_id: 10 }),
    ], { includeLow: true });

    expect(candidates.map(candidate => candidate.id)).toEqual([
      'manual-21-75:imported-21-venmo-75',
      'manual-22-30:imported-22-venmo-30',
      'manual-25-30:imported-25-venmo-30',
    ]);
  });

  it('prefers the closest strongest Dutch Bros pairing when same amounts repeat', () => {
    const candidates = scan([
      transaction({ id: 'manual-29', source: 'api', date: '2026-09-29', payee: 'Dutch Bros. Coffee', amount: '30.00', category_id: 10 }),
      transaction({ id: 'imported-25', source: 'plaid', date: '2026-09-25', payee: 'DUTCH BROS', amount: '30.00', category_id: 10 }),
      transaction({ id: 'imported-01', source: 'plaid', date: '2026-10-01', payee: 'Dutch Bros. Coffee', amount: '30.00', category_id: 10 }),
    ], { includeLow: true });

    expect(candidates.map(candidate => candidate.id)).toEqual(['manual-29:imported-01']);
  });

  it('keeps separate one-to-one pairs when both sides are unique', () => {
    const candidates = scan([
      transaction({
        id: 'api-current',
        source: 'api',
        date: '2026-10-03',
        payee: 'Esteban Hernandez',
        amount: '75.00',
        category_id: 10,
        notes: 'Created from Venmo payment email by n8n.',
      }),
      transaction({
        id: 'manual-old',
        source: 'manual',
        date: '2026-09-21',
        payee: 'Britainy Harris',
        amount: '75.00',
        category_id: null,
      }),
      transaction({
        id: 'imported-current',
        source: 'plaid',
        date: '2026-10-05',
        payee: 'Esteban Hernandez',
        amount: '75.00',
        category_id: 10,
      }),
      transaction({
        id: 'imported-old',
        source: 'plaid',
        date: '2026-09-21',
        payee: 'Esteban Hernandez',
        amount: '75.00',
        category_id: 10,
      }),
    ], { includeLow: true });

    expect(candidates.map(candidate => candidate.id)).toEqual([
      'api-current:imported-current',
      'manual-old:imported-old',
    ]);
  });
});

describe('duplicate metadata merge', () => {
  it('preserves imported identity fields while applying manual metadata', () => {
    const manual = transaction({
      id: 1, source: 'manual', payee: 'Spotify Family', category_id: 10,
      notes: 'Family plan', tag_ids: [1, 2], recurring_id: 8,
    });
    const imported = transaction({
      id: 2, source: 'plaid', payee: 'SPOTIFY USA', category_id: 11,
      notes: 'Imported note', tag_ids: [2, 3], recurring_id: null,
      date: '2026-08-15', amount: '20.79',
    });
    const merge = buildMetadataMerge(manual, imported);

    expect(merge.update).toEqual({
      payee: 'Spotify Family',
      category_id: 10,
      notes: 'Imported note\n\nManual note: Family plan',
      tag_ids: [3],
      recurring_id: '8',
    });
    expect(merge.update).not.toHaveProperty('id');
    expect(merge.update).not.toHaveProperty('date');
    expect(merge.update).not.toHaveProperty('amount');
    expect(merge.update).not.toHaveProperty('plaid_account_id');
    expect(merge.conflicts).toMatchObject({ payee: true, category: true, notes: true, recurring: false });
  });

  it('merges recipient and other non-placeholder tags from both records exactly once', () => {
    const manual = transaction({ source: 'api', tag_ids: [5, 6, 3, 8, 9, 99] });
    const imported = transaction({ source: 'plaid', tag_ids: [1, 2, 3, 7, 10] });
    const merge = buildMetadataMerge(manual, imported, { matchedImportTagId: 4 });
    expect(merge.update.tag_ids).toEqual([3, 4, 6, 7, 8, 9, 99]);
    expect(manual.tagIds).toEqual([5, 6, 3, 8, 9, 99]);
    expect(imported.tagIds).toEqual([1, 2, 3, 7, 10]);
  });

  it('can keep the imported payee when resolving a duplicate', () => {
    const manual = transaction({ id: 1, source: 'api', payee: 'Capone Email Name' });
    const imported = transaction({ id: 2, source: 'plaid', payee: 'Target' });

    const merge = buildMetadataMerge(manual, imported, { payeePreference: 'imported' });

    expect(merge.update.payee).toBe('Target');
    expect(merge.summary).toContain('Use payee: Target');
  });

  it('can use a specified payee when resolving a duplicate', () => {
    const manual = transaction({ id: 1, source: 'api', payee: 'Dirty email payee' });
    const imported = transaction({ id: 2, source: 'plaid', payee: 'Imported payee' });

    const merge = buildMetadataMerge(manual, imported, {
      payeePreference: 'specified',
      specifiedPayee: 'Clean Merchant',
    });

    expect(merge.update.payee).toBe('Clean Merchant');
    expect(merge.summary).toContain('Use payee: Clean Merchant');
  });

  it('can use specified notes when resolving a duplicate', () => {
    const manual = transaction({ id: 1, source: 'api', notes: 'Email text' });
    const imported = transaction({ id: 2, source: 'plaid', notes: 'Bank text' });

    const merge = buildMetadataMerge(manual, imported, {
      notesPreference: 'specified',
      specifiedNotes: 'Clean notes',
    });

    expect(merge.update.notes).toBe('Clean notes');
  });
});

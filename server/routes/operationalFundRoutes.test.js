import { describe, expect, it, vi } from 'vitest';
import { createOperationalFundRouter, sanitizeProjection } from './operationalFundRoutes';

const projection = {
  currentReservedCents: 125000,
  currentFunds: [
    {
      id: 1,
      name: 'Weekly Fuel',
      remainingCents: 2500,
      householdVisible: true,
      transactions: [{
        transactionId: 10,
        accountKey: 'plaid:1',
        categoryId: 20,
        date: '2026-08-13',
        description: 'Fuel',
        amount: -50,
        type: 'actual',
        excluded: false,
        spendingCents: 5000,
        startingRemainingCents: 7500,
        coveredCents: 5000,
        overBudgetCents: 0,
        remainingAfterCents: 2500,
      }],
    },
    { id: 2, name: 'Emergency', remainingCents: 100000, householdVisible: false, transactions: [] },
  ],
  days: [{
    date: '2026-08-13',
    totalReservedCents: 125000,
    funds: [
      { id: 1, name: 'Weekly Fuel', remainingCents: 2500, householdVisible: true },
      { id: 2, name: 'Emergency', remainingCents: 100000, householdVisible: false },
    ],
    boundaryAnnotations: [
      { fundId: 1, name: 'Weekly Fuel' },
      { fundId: 2, name: 'Emergency' },
    ],
    transactionDrawdowns: [
      { fundId: 1, name: 'Weekly Fuel' },
      { fundId: 2, name: 'Emergency' },
    ],
  }],
};

describe('Operational Fund projection presentation', () => {
  it('keeps hidden Funds in Household totals while removing their details', () => {
    const household = sanitizeProjection(projection, false);

    expect(household.currentReservedCents).toBe(125000);
    expect(household.days[0].totalReservedCents).toBe(125000);
    expect(household.currentFunds.map(fund => fund.name)).toEqual(['Weekly Fuel']);
    expect(household.currentFunds[0].transactions).toHaveLength(1);
    expect(household.currentFunds[0].transactions[0]).not.toHaveProperty('accountKey');
    expect(household.currentFunds[0].transactions[0]).not.toHaveProperty('categoryId');
    expect(household.currentFunds[0].transactions[0]).toMatchObject({
      description: 'Fuel',
      spendingCents: 5000,
      coveredCents: 5000,
      remainingAfterCents: 2500,
    });
    expect(household.days[0].funds.map(fund => fund.name)).toEqual(['Weekly Fuel']);
    expect(household.days[0].boundaryAnnotations).toHaveLength(1);
    expect(household.days[0].transactionDrawdowns).toHaveLength(1);
  });

  it('leaves the complete projection available to Admin', () => {
    expect(sanitizeProjection(projection, true)).toBe(projection);
  });
});

it('does not expose hidden child names or transactions through a visible parent', () => {
  const nested = {
    ...projection,
    currentFunds: [{ ...projection.currentFunds[0], children: [{ id: 3, name: 'Private gifts', householdVisible: false }], transactions: [
      { ...projection.currentFunds[0].transactions[0], fundId: 1 },
      { ...projection.currentFunds[0].transactions[0], fundId: 3, description: 'Private purchase' },
      { ...projection.currentFunds[0].transactions[0], fundId: 1, type: 'adjustment', description: 'Private local reason' },
    ] }],
    days: [{ ...projection.days[0], funds: [{ ...projection.days[0].funds[0], children: [{ name: 'Private gifts' }] }] }],
  };
  const shared = sanitizeProjection(nested, false);
  expect(shared.currentFunds[0].transactions).toHaveLength(1);
  expect(JSON.stringify(shared)).not.toContain('Private');
});

it('requires admin, explicit confirmation and a matching live preview for a carryover reset', async () => {
  const repository = { recordCarryoverReset: vi.fn() };
  const service = { previewCarryoverReset: vi.fn(async (fundId, resetOn) =>
    ({ fundId, resetOn, periodStart: '2026-12-27', releasedCents: 54957, beforeCents: 65984, afterCents: 11027 })) };
  const router = createOperationalFundRouter(repository, service, { get: () => 'UTC' });
  const stack = suffix => router.stack.find(layer => layer.route?.path === '/:id/carryover-reset' + suffix).route.stack;
  const reply = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
  for (const suffix of ['', '/preview']) {
    stack(suffix)[0].handle({ isAdmin: false }, reply);
    expect(reply.status).toHaveBeenLastCalledWith(401);
  }
  const params = { id: '1' };
  await stack('/preview').at(-1).handle({ params }, reply);
  const preview = reply.json.mock.calls.at(-1)[0];
  const confirm = body => stack('').at(-1).handle({ params, body }, reply);
  await confirm({ preview });
  expect(reply.status).toHaveBeenLastCalledWith(400);
  for (const edit of [{ beforeCents: 80000 }, { periodStart: '2026-12-20' }, { fundId: 2 }]) {
    await confirm({ confirmed: true, preview: { ...preview, ...edit } });
    expect(reply.status).toHaveBeenLastCalledWith(409);
  }
  expect(repository.recordCarryoverReset).not.toHaveBeenCalled();
  await confirm({ confirmed: true, preview });
  expect(repository.recordCarryoverReset).toHaveBeenCalledWith(preview);
  expect(reply.status).toHaveBeenLastCalledWith(201);
});

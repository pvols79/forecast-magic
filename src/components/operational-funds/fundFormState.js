// Manual/all-time funds store null schedule fields. Form controls require
// concrete defaults when an allocation schedule is enabled.
export const createFundFormValue = (accountKey, fund = {}) => ({
  accountKey,
  name: '',
  fundType: 'operating',
  allocationMode: 'scheduled',
  allocationCents: 0,
  initialBalanceCents: 0,
  periodType: 'weekly',
  rolloverMode: 'full',
  allocationEndDate: null,
  rolloverCapCents: null,
  targetCents: null,
  householdVisible: false,
  active: true,
  includePriorSpending: false,
  ...fund,
  weeklyStartDay: fund?.weeklyStartDay ?? 1,
  anchorMonth: fund?.anchorMonth ?? 1,
  anchorDay: fund?.anchorDay ?? 1,
  categoryIds: fund?.categoryIds ?? [],
  tagIds: fund?.tagIds ?? [],
  matchMode: fund?.matchMode ?? 'any',
});

export const toggleSinkingAutoAllocation = (current, enabled) => ({
  ...createFundFormValue(current.accountKey, current),
  allocationMode: enabled ? 'scheduled' : 'manual',
  periodType: enabled
    ? (!current.periodType || current.periodType === 'all-time' ? 'monthly' : current.periodType)
    : 'all-time',
  rolloverMode: enabled ? 'full' : 'none',
});

// Display an older carry-only ceiling as a total without rewriting untouched policies.
export const fundMaximum = fund => {
  if (fund.rolloverMode === 'none') return null;
  if (fund.rolloverMode !== 'capped') return fund.openingCapCents ?? null;
  return Math.min(fund.allocationCents + fund.rolloverCapCents, fund.openingCapCents ?? Infinity);
};

export const changeCarry = (fund, choice, maximum = '') => ({
  ...fund,
  rolloverMode: choice === 'off' ? 'none' : 'full',
  rolloverCapCents: null,
  accumulationCapCents: null,
  openingCapCents: choice === 'maximum' ? maximum : null,
});

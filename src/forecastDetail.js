import { formatCurrency } from './utils';
import { addDays } from '../server/domain/periods.js';

// The floor uses the same available balance as the chart, including all holds.
// Cover today plus the next 90 days even when the visible chart is shorter.
export const getNinetyDayLow = (days, anchorDate) => {
  const endDate = addDays(anchorDate, 90);
  const covered = days.filter(day => day.date >= anchorDate && day.date <= endDate);
  if (!covered.length || covered.at(-1).date !== endDate) return null;
  return covered.reduce((low, day) => day.availableBalance < low.availableBalance ? day : low);
};

export const allocationStatus = (fund, state) => {
  if (fund.archivedAt) return { label: 'Archived', color: 'gray' };
  if (!fund.active) return { label: 'Disabled', color: 'gray' };
  if (fund.allocationMode !== 'scheduled' || fund.periodType === 'all-time') return { label: 'Auto off', color: 'gray' };
  if (!state) return { label: 'Auto enabled · calculating', color: 'gray' };
  if (fund.allocationEndDate && state.nextPeriodStart > fund.allocationEndDate) {
    return { label: 'No further allocations · ends ' + fund.allocationEndDate, color: 'gray' };
  }
  const own = state.ownRemainingCents ?? state.remainingCents;
  if (fund.fundType === 'sinking' && fund.targetCents != null && own >= fund.targetCents) {
    return { label: 'Auto paused · goal reached', color: 'orange' };
  }
  return { label: 'Auto active', color: 'green' };
};

const cents = amount => Math.round(amount * 100);
export function balanceWalkthrough(opening, events = []) {
  const base = opening.baseline;
  const start = base?.workingBalanceCents ?? cents(opening.syncedAccountBalance);
  let running = start;
  const adjustments = opening.adjustmentEvents || [];
  const recurring = e => e.type === 'recurring-projected';
  const groups = [
    ['Deposits', adjustments.filter(e => !recurring(e) && !e.priorId && e.amount > 0)],
    ['Withdrawals', adjustments.filter(e => !recurring(e) && !e.priorId && e.amount < 0)],
    ['Settlement and amount changes', adjustments.filter(e => e.priorId)],
    ['Unmatched bills due through today', adjustments.filter(e => recurring(e) && e.amount < 0)],
    ['Unmatched deposits due through today', adjustments.filter(e => recurring(e) && e.amount > 0)],
    ['Other activity today', opening.anchorDateEvents || []],
  ];
  const steps = groups.map(([label, items]) => {
    const before = running;
    const rows = items.map(e => {
      running += cents(e.amount);
      return { ...e, running };
    });
    return { label, rows, change: running - before, running };
  });
  const working = steps[2].running;
  const outstanding = events.filter(e => (e.verifiedEarly || e.date <= opening.date) && e.lmOutstanding);
  const adjusted = cents(opening.syncedAccountBalance) + outstanding.reduce((n,e) => n + cents(e.lmAmount), 0);
  return { start, steps, working, outstanding, adjusted, difference: base ? working - adjusted : null };
}

// Explain consecutive model outputs, including releases and manual fund changes.
export function dailyMovement(days, index) {
  const previous = days[index - 1];
  const current = days[index];
  if (!previous || !current) return null;
  return {
    previousAvailable: cents(previous.availableBalance),
    activity: cents(current.ledgerBalance) - cents(previous.ledgerBalance),
    fundImpact: cents(previous.reservedOperationalFunds) - cents(current.reservedOperationalFunds),
    available: cents(current.availableBalance),
  };
}

export function periodOpening(row) {
  return row.resultingRemainingCents ?? row.carryInCents + row.allocationCents;
}

// Future operating balances assume no additional discretionary purchases.
// Only the scheduled hold is a commitment in the cash forecast.
export function boundaryLines(row) {
  const money = cents => formatCurrency(cents / 100);
  const name = row.sourceFundName && row.sourceFundId !== row.fundId
    ? row.name + ' / ' + row.sourceFundName : row.sourceFundName || row.name;
  if (row.fundType === 'operating') {
    return [name + ' · planned hold ' + money(row.allocationCents)];
  }
  return [name + ' · new funding ' + money(row.allocationCents),
    'Projected opening ' + money(periodOpening(row)) + ' (includes ' + money(row.carryInCents) + ' carried)'];
}

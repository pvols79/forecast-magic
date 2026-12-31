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

// Advisory only. A shared bank suffix or payment description cannot identify a payee.
const generic = new Set(('the and inc llc corp co company bank federal national first credit union payment payments ' +
  'recurring transaction withdrawal deposit direct payroll paycheck salary ach transfer online auto loan debit card').split(' '));
function payeeKey(description) {
  return (String(description || '').normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
    .match(/[\p{L}\p{N}]+/gu) || []).filter(word => !generic.has(word) && !/^\d+$/.test(word)).join('');
}

export function recurringWarnings(manual, recurring, today) {
  const warnings = [];
  for (const entry of manual) {
    if (entry.lunchMoneySource !== 'manual' || entry.recurringId != null ||
        entry.modelTreatment !== 'projected' || entry.date <= today) continue;
    const name = payeeKey(entry.description);
    const cents = Math.round(entry.amount * 100);
    if (name.length < 3 || !cents) continue;
    let best;
    for (const candidate of recurring) {
      if (candidate.modelTreatment !== 'projected' || candidate.accountKey !== entry.accountKey ||
          candidate.date !== entry.date) continue;
      const other = Math.round(candidate.amount * 100);
      const gap = Math.abs(cents - other);
      if (!other || gap * 10 > Math.min(Math.abs(cents), Math.abs(other))) continue;
      const payee = payeeKey(candidate.description);
      const exact = name === payee;
      if (!exact && !(Math.min(name.length, payee.length) >= 5 &&
          (name.startsWith(payee) || payee.startsWith(name)) &&
          Math.min(name.length, payee.length) >= 0.8 * Math.max(name.length, payee.length))) continue;
      if (!best || (exact && !best.exact) || (exact === best.exact && gap < best.gap)) {
        best = { entry, candidate, gap, exact };
      }
    }
    if (best) warnings.push(best);
  }
  return warnings;
}

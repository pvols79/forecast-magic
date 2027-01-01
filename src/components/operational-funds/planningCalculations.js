import { addDays, getPeriodForDate } from '../../../server/domain/periods';

// Use only complete periods in the fund's own register. Empty periods matter.
export function spendingHistory(fund, today, rows, count) {
  if (!today || !fund.createdOn || fund.periodType === 'all-time') return [];
  const start = fund.includePriorSpending
    ? rows.reduce((date, row) => row.fundId === fund.id && !row.excluded &&
      ['actual', 'pending'].includes(row.type) && row.date < date ? row.date : date, fund.createdOn)
    : fund.createdOn;
  const periods = [];
  let boundary = getPeriodForDate(fund, today).start;
  while (periods.length < count) {
    const end = addDays(boundary, -1);
    const period = getPeriodForDate(fund, end);
    if (period.start < start || period.start >= boundary) break;
    periods.push({ start: period.start, end, net: 0, hold: fund.monthlyAmounts?.[period.start.slice(5, 7)] ?? fund.allocationCents });
    boundary = period.start;
  }
  for (const row of rows) {
    if (row.fundId !== fund.id || row.excluded || !['actual', 'pending'].includes(row.type)) continue;
    const period = periods.find(p => row.date >= p.start && row.date <= p.end);
    if (period) period.net -= Math.round(row.amount * 100);
  }
  return periods;
}

// A baseline scenario, without speculative purchases or changes to saved funding.
export function goalPlan(fund, state, today) {
  if (!today || !state || fund.targetCents == null) return null;
  const balance = state.ownRemainingCents ?? state.remainingCents;
  const gap = Math.max(0, fund.targetCents - balance);
  if (!gap || !fund.active || fund.allocationMode !== 'scheduled' || fund.periodType === 'all-time') return { gap };
  const end = fund.allocationEndDate;
  if (!end && !fund.allocationCents) return { gap };
  const removed = new Set(fund.removedAllocationPeriods);
  let date = getPeriodForDate(fund, today).nextStart;
  let slots = 0;
  let reached = null;
  // Bound work on extreme goals and distant deadlines.
  for (let n = 0; date && (!end || date <= end); n++) {
    if (n >= 5200) return { gap, tooFar: true };
    if (!removed.has(date) && (!fund.scheduleStartedOn || date > fund.scheduleStartedOn)) {
      slots++;
      if (!reached && slots * fund.allocationCents >= gap) reached = date;
      if (!end && reached) break;
    }
    date = getPeriodForDate(fund, date).nextStart;
  }
  return { gap, reached, slots, shortfall: Math.max(0, gap - slots * fund.allocationCents),
    required: end && slots ? Math.ceil(gap / slots) : null };
}

// Use the current balance once. Only the change in opening money is new.
export function draftGoal(value, saved, state, today) {
  if (value.fundType !== 'sinking' || value.allocationMode !== 'scheduled' ||
      !value.active || !value.allocationEndDate || value.targetCents == null ||
      !today || (saved?.id && !state)) return null;
  const own = state?.ownRemainingCents ?? state?.remainingCents ?? 0;
  const remainingCents = Math.max(0, own + (value.initialBalanceCents ?? 0) - (saved?.initialBalanceCents ?? 0));
  const plan = goalPlan(value, { remainingCents }, today);
  if (plan?.shortfall && value.allocationCents > 0) {
    plan.alternative = goalPlan({ ...value, allocationEndDate: null }, { remainingCents }, today)?.reached;
  }
  return plan;
}

export function fundSeries(days, id) {
  if (!days?.length) return [];
  const points = [];
  for (let i = 0; i <= 90; i++) {
    const day = days[i];
    if (!day || day.date !== addDays(days[0].date, i)) return [];
    const roots = day.operationalFunds || [];
    const item = roots.find(root => root.id === id) ??
      roots.flatMap(root => root.children || []).find(child => child.id === id);
    // A cumulative operating hold is not the balance available to this fund.
    if (!Number.isSafeInteger(item?.remainingCents)) return [];
    points.push({ date: day.date, cents: item.remainingCents, grouped: !!item.children?.length });
  }
  return points;
}

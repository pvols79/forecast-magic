import { createHash } from 'node:crypto';
import { addDays, getPeriodForDate } from './periods.js';
import { matchesFundSelectors } from './fundMatching.js';

const fundTypeFor = fund => fund.fundType || (fund.periodType === 'all-time' ? 'reserved' : 'operating');
export const getFundSpendingStart = fund => fund.includePriorSpending ? '1900-01-01' : fund.createdOn || fund.createdAt?.slice(0, 10);

const allocationModeFor = fund => fund.allocationMode || (fundTypeFor(fund) === 'reserved' ? 'manual' : 'scheduled');

// The original period may no longer match the Fund's current schedule after
// disabling or editing it. Identify opening funding using its recorded bounds.
export const isOpeningFundAllocation = (fund, allocation) => fundTypeFor(fund) === 'sinking'
  && fund.createdOn >= allocation.periodStart
  && fund.createdOn <= allocation.periodEnd;


const isMappedTransaction = (fund, transaction, startDate, endDate, anchorDate) => {
  if (transaction.accountKey !== fund.accountKey) return false;
  if (getFundSpendingStart(fund) && transaction.date < getFundSpendingStart(fund)) return false;
  if (!matchesFundSelectors(fund, transaction)) return false;
  if (transaction.amount === 0) return false;
  if (transaction.date < startDate || transaction.date > endDate) return false;
  if (transaction.date > anchorDate) return false;
  return transaction.type === 'actual' || transaction.type === 'pending';
};

const isFutureMappedTransaction = (fund, transaction, date) =>
  transaction.accountKey === fund.accountKey &&
  matchesFundSelectors(fund, transaction) &&
  !fund.excludedTransactionIds.includes(String(transaction.transactionId)) &&
  transaction.amount !== 0 &&
  transaction.date === date &&
  ['actual', 'pending', 'future'].includes(transaction.type);

// Rows in the projection index are ascending by date. Keep the standalone
// calculator compatible with callers passing an unsorted transaction list.
const lowerBound = (rows, date) => {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (rows[mid].date < date) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

const transactionsForPeriod = (fund, transactions, period, throughDate, anchorDate) =>
  (fund.byOpening ? transactions.slice(
    fund.includePriorSpending && (fund.periodType === 'all-time' || period.start === fund.historicalSpendingPeriodStart)
      ? 0 : lowerBound(transactions, period.start),
    lowerBound(transactions, throughDate + 'T')) : transactions).filter(transaction => isMappedTransaction(
    fund,
    transaction,
    fund.includePriorSpending && (fund.periodType === 'all-time' || period.start === fund.historicalSpendingPeriodStart)
      ? getFundSpendingStart(fund) : period.start,
    throughDate,
    anchorDate
  )).map(transaction => ({
    ...transaction,
    excluded: fund.excludedTransactionIds.includes(String(transaction.transactionId)),
  })).sort((left, right) => left.date.localeCompare(right.date) || String(left.transactionId).localeCompare(String(right.transactionId)));

export const getRolloverCarry = (remainingCents, mode, capCents) => {
  if (mode === 'full') return Math.max(0, remainingCents);
  if (mode === 'capped') return Math.min(Math.max(0, remainingCents), Math.max(0, capCents || 0));
  return 0;
};

// A single spendable balance. Limit only growth above the carry that
// entered this period, then leave room for the actual next allocation.
const recordedAt = (fund, date) => fund.byOpening
  ? fund.byOpening.get(date) : fund.recordedAllocationHistory?.find(row => row.periodStart === date);

const nextFunding = (fund, state, date, anchorDate) => {
  if (fundTypeFor(fund) === 'sinking') {
    const carryInCents = state.remainingCents;
    return { carryInCents, allocationCents: contributionForBoundary(fund, carryInCents, date, anchorDate) };
  }
  const allocationCents = contributionForBoundary(fund, 0, date, anchorDate);
  const recorded = date <= anchorDate && recordedAt(fund, date);
  const policy = recorded?.rolloverPolicy ?? fund;
  let carryInCents = getRolloverCarry(state.remainingCents, policy.rolloverMode, policy.rolloverCapCents);
  if (policy.accumulationCapCents != null) {
    carryInCents = Math.min(carryInCents, state.carryInCents + policy.accumulationCapCents);
  }
  if (policy.openingCapCents != null) {
    carryInCents = Math.min(carryInCents, Math.max(0, policy.openingCapCents - allocationCents));
  }
  return { carryInCents, allocationCents };
};

const annotateTransactions = (transactions, startingCents) => {
  let balanceCents = startingCents;
  let remainingCents = Math.max(0, balanceCents);
  const annotated = transactions.map(transaction => {
    const amountCents = Math.round(transaction.amount * 100);
    const spendingCents = Math.max(0, -amountCents);
    const refundCents = Math.max(0, amountCents);
    const potentialCoveredCents = Math.min(remainingCents, spendingCents);
    const potentialOverBudgetCents = spendingCents - potentialCoveredCents;
    const coveredCents = transaction.excluded ? 0 : potentialCoveredCents;
    const overBudgetCents = transaction.excluded ? 0 : potentialOverBudgetCents;
    const startingRemainingCents = remainingCents;
    if (!transaction.excluded) balanceCents += amountCents;
    remainingCents = Math.max(0, balanceCents);
    const restoredCents = Math.max(0, remainingCents - startingRemainingCents);
    return {
      ...transaction,
      spendingCents,
      refundCents,
      restoredCents,
      startingRemainingCents,
      coveredCents,
      overBudgetCents,
      remainingAfterCents: remainingCents,
      potentialCoveredCents,
      potentialOverBudgetCents,
    };
  });
  return { annotated, remainingCents, balanceCents };
};

const stateForPeriod = (fund, period, allocationCents, carryInCents, transactions, throughDate, anchorDate) => {
  // Discard incoming carry even if older transactions change later. Reapply
  // all of this period's activity to its own allocation exactly once.
  if (fundTypeFor(fund) === 'operating' && fund.carryoverResets?.some(reset =>
    reset.periodStart === period.start && reset.resetOn <= throughDate)) {
    carryInCents = 0;
  }
  const periodTransactions = [
    ...transactionsForPeriod(fund, transactions, period, throughDate, anchorDate),
    ...(fund.adjustments || []).filter(entry => entry.date >= (fund.includePriorSpending && period.start === fund.historicalSpendingPeriodStart ? (fund.createdOn < period.start ? fund.createdOn : period.start) : period.start) && entry.date <= throughDate).map(entry => ({
      transactionId: `adjustment:${entry.id}`, date: entry.date, description: entry.note,
      amount: entry.amountCents / 100, type: 'adjustment', excluded: false,
    })),
  ].sort((a, b) => a.date.localeCompare(b.date) || (a.type === 'adjustment' ? -1 : b.type === 'adjustment' ? 1 : String(a.transactionId).localeCompare(String(b.transactionId))));
  const drawdown = annotateTransactions(periodTransactions, allocationCents + carryInCents);
  return {
    fundId: fund.id,
    periodStart: period.start,
    periodEnd: period.end,
    allocationCents,
    carryInCents,
    remainingCents: drawdown.remainingCents,
    balanceCents: drawdown.balanceCents,
    calculatedThrough: throughDate,
    periodTransactions: drawdown.annotated,
  };
};

const initialPeriodAllocation = fund => fundTypeFor(fund) === 'sinking'
  ? fund.initialBalanceCents
  : fund.allocationCents;

const contributionForBoundary = (fund, remainingCents, date, anchorDate) => {
  if (fund.removedAllocationPeriods?.includes(date)) return 0;
  // Saved past contributions are actual funding, not today's schedule applied
  // retroactively. Keep their amounts when replaying spending or adjustments.
  const recorded = date <= anchorDate && recordedAt(fund, date);
  if (recorded) return recorded.allocationCents;
  if (fund.allocationEndDate && date > fund.allocationEndDate) return 0;
  if (fund.scheduleStartedOn && date <= fund.scheduleStartedOn) return 0;
  if (allocationModeFor(fund) !== 'scheduled') return 0;
  const trial = fund.scenarioAllocation;
  const proposed = trial && date >= trial.from && date <= trial.through ? trial.amountCents : undefined;
  if (fundTypeFor(fund) === 'operating') return proposed ?? fund.monthlyAmounts?.[date.slice(5, 7)] ?? fund.allocationCents;
  if (fundTypeFor(fund) !== 'sinking' || fund.targetCents == null) return proposed ?? fund.allocationCents;
  return Math.min(proposed ?? fund.allocationCents, Math.max(0, fund.targetCents - remainingCents));
};

export const calculateCurrentFundState = (fund, checkpoint, transactions, anchorDate) => {
  const currentPeriod = getPeriodForDate(fund, anchorDate);
  const allocationHistory = [];
  const recordPeriod = state => {
    if (allocationModeFor(fund) === 'scheduled' && fund.periodType !== 'all-time' && (!fund.scheduleStartedOn || state.periodStart > fund.scheduleStartedOn || recordedAt(fund, state.periodStart))) {
      allocationHistory.push({
        periodStart: state.periodStart,
        periodEnd: state.periodEnd,
        allocationCents: state.allocationCents,
        carryInCents: state.carryInCents,
      });
    }
    return { ...state, allocationHistory };
  };

  if (fund.periodType === 'all-time') {
    return stateForPeriod(
      fund,
      currentPeriod,
      initialPeriodAllocation(fund),
      0,
      transactions,
      anchorDate,
      anchorDate
    );
  }

  if (!checkpoint || checkpoint.periodStart > currentPeriod.start) {
    return recordPeriod(stateForPeriod(
      fund,
      currentPeriod,
      fundTypeFor(fund) === 'operating' ? contributionForBoundary(fund, 0, currentPeriod.start, anchorDate) : initialPeriodAllocation(fund),
      0,
      transactions,
      anchorDate,
      anchorDate
    ));
  }

  // Preserve recorded boundaries even after a schedule edit. Never
  // manufacture extra contributions between two recorded openings.
  const starts = (fund.recordedAllocationHistory || []).map(row => row.periodStart)
    .filter(start => start >= checkpoint.periodStart && start <= currentPeriod.start).sort();
  const following = new Map(starts.slice(1).map((start, i) => [starts[i], start]));
  const replayPeriod = start => {
    const nextStart = following.get(start);
    if (nextStart) return { start, nextStart, end: addDays(nextStart, -1) };
    const scheduled = getPeriodForDate(fund, start);
    return { ...scheduled, start };
  };
  let period = replayPeriod(checkpoint.periodStart);
  let state = stateForPeriod(
    fund,
    period,
    fund.removedAllocationPeriods?.includes(period.start) ? 0
      : period.start === currentPeriod.start && fundTypeFor(fund) === 'operating' && !recordedAt(fund, period.start)
        ? contributionForBoundary(fund, checkpoint.carryInCents, period.start, anchorDate)
        : checkpoint.allocationCents,
    checkpoint.carryInCents,
    transactions,
    period.start === currentPeriod.start ? anchorDate : period.end,
    anchorDate
  );
  recordPeriod(state);

  while (period.start < currentPeriod.start) {
    period = replayPeriod(period.nextStart);
    const { carryInCents, allocationCents } = nextFunding(fund, state, period.start, anchorDate);
    state = stateForPeriod(
      fund,
      period,
      allocationCents,
      carryInCents,
      transactions,
      period.start === currentPeriod.start ? anchorDate : period.end,
      anchorDate
    );
    recordPeriod(state);
  }

  return { ...state, allocationHistory };
};

const publicFundState = (fund, state) => ({
  id: fund.id,
  parentId: fund.parentId,
  occasionDate: fund.occasionDate,
  purchasedOn: fund.purchasedOn,
  adjustments: fund.adjustments || [],
  accountKey: fund.accountKey,
  name: fund.name,
  fundType: fundTypeFor(fund),
  allocationMode: allocationModeFor(fund),
  scheduleStartedOn: fund.scheduleStartedOn,
  includePriorSpending: fund.includePriorSpending,
  allocationCents: state.allocationCents,
  scheduledAllocationCents: fund.allocationCents,
  initialBalanceCents: fund.initialBalanceCents,
  carryInCents: state.carryInCents,
  remainingCents: state.remainingCents,
  periodType: fund.periodType,
  periodStart: state.periodStart,
  periodEnd: state.periodEnd,
  nextPeriodStart: getPeriodForDate(fund, state.periodStart).nextStart,
  allocationEndDate: fund.allocationEndDate,
  targetCents: fund.targetCents,
  householdVisible: fund.householdVisible,
  categoryIds: fund.categoryIds,
  tagIds: fund.tagIds || [],
  matchMode: fund.matchMode || 'any',
  transactions: state.periodTransactions,
  allocationHistory: state.allocationHistory || [],
});

// A closed period affects its successor only through its closing balance.
// Rebuild the daily signed totals from fresh matches on every request. Resume
// at the first changed day’s opening, including deletions and category moves.
// No raw bank transactions are cached. Configuration changes force full replay.
function replay(fund, checkpoint, rows, anchor, cache, metrics) {
  rows.sort((a, b) => a.date.localeCompare(b.date));
  const calculate = start => calculateCurrentFundState(fund, start, rows, anchor);
  if (!cache || !checkpoint || fund.periodType === 'all-time') return calculate(checkpoint);
  const key = JSON.stringify([fund.accountKey, fund.id]);
  const signature = createHash('sha256').update(JSON.stringify([anchor, fund, checkpoint])).digest('hex');
  const daily = new Map();
  const excluded = new Set(fund.excludedTransactionIds);
  for (const row of rows) {
    if (!excluded.has(String(row.transactionId))) {
      daily.set(row.date, (daily.get(row.date) || 0) + Math.round(row.amount * 100));
    }
  }
  const previous = cache.get(key);
  let start = checkpoint;
  let prefix = [];
  if (previous?.signature === signature) {
    let dirty = anchor;
    for (const [a, b] of [[daily, previous.daily], [previous.daily, daily]]) {
      for (const [date, net] of a) if (date < dirty && net !== b.get(date)) dirty = date;
    }
    // Always recompute the open period, including display-only edits.
    const index = previous.history.findLastIndex(p => p.periodStart <= dirty);
    if (index > 0) {
      prefix = previous.history.slice(0, index);
      start = previous.history[index];
      if (metrics) metrics.reusedPeriods = (metrics.reusedPeriods || 0) + index;
    }
  }
  const state = calculate(start);
  state.allocationHistory = [...prefix, ...state.allocationHistory];
  cache.delete(key);
  if (daily.size <= 4096 && state.allocationHistory.length <= 4096) {
    if (cache.size >= 128) cache.delete(cache.keys().next().value);
    cache.set(key, { signature, daily, history: state.allocationHistory.map(p => ({ ...p })) });
  }
  return state;
}

export const projectOperationalFunds = ({ funds, checkpoints = new Map(), transactions = [], accountKey, anchorDate, endDate, replayCache, metrics }) => {
  const activeFunds = funds.filter(fund => fund.active && (!accountKey || fund.accountKey === accountKey));
  // Avoid scanning the entire historical register per fund per future day.
  const futureByDate = new Map();
  const historical = new Map(activeFunds.map(f => [f.id, []]));
  const starts = new Map(activeFunds.map(fund => [fund.id, fund.includePriorSpending
    ? getFundSpendingStart(fund)
    : checkpoints.get(fund.id)?.periodStart || getPeriodForDate(fund, anchorDate).start]));
  // A category on one fund and a tag on another can collide even when each
  // selector has a unique owner. Never silently draw down two reservations.
  for (const transaction of transactions) {
    if (transaction.date > anchorDate && transaction.date <= endDate) {
      if (!futureByDate.has(transaction.date)) futureByDate.set(transaction.date, []);
      futureByDate.get(transaction.date).push(transaction);
    }
    const matches = activeFunds.filter(fund => {
      if (transaction.date > anchorDate) return transaction.date <= endDate && isFutureMappedTransaction(fund, transaction, transaction.date);
      if (!isMappedTransaction(fund, transaction, starts.get(fund.id), anchorDate, anchorDate)) return false;
      historical.get(fund.id).push(transaction);
      return !fund.excludedTransactionIds?.includes(String(transaction.transactionId));
    });
    if (matches.length > 1) {
      const error = new Error(`Transaction ${transaction.transactionId || transaction.id} (${transaction.date}, ${transaction.description || 'transaction'}) matches more than one fund: ${matches.map(fund => fund.name).join(', ')}. Change the category/tag rules or exclude it from all but one fund.`);
      error.status = 409;
      throw error;
    }
  }
  const currentStates = activeFunds.map(fund => ({
    fund,
    state: replay({ ...fund, byOpening: new Map(fund.recordedAllocationHistory?.map(p => [p.periodStart, p])) },
      checkpoints.get(fund.id), historical.get(fund.id), anchorDate, replayCache, metrics),
  }));
  const runningFunds = new Map(currentStates.map(({ fund, state }) => [
    fund.id,
    {
      ...publicFundState(fund, state),
      balanceCents: state.balanceCents,
      projectedReserveCents: state.remainingCents,
    },
  ]));
  const days = [];

  for (let date = anchorDate; date <= endDate; date = addDays(date, 1)) {
    const boundaryAnnotations = [];
    const transactionDrawdowns = [];

    if (date > anchorDate) {
      for (const fund of activeFunds) {
        let fundState = runningFunds.get(fund.id);
        if (fundState.nextPeriodStart === date) {
          const previousRemainingCents = fundState.remainingCents;
          const { carryInCents, allocationCents } = nextFunding(fund, fundState, date, anchorDate);
          // Never credit hypothetical savings against future planned spending.
          const resultingRemainingCents = allocationCents + carryInCents;
          const projectedReserveCents = fundState.projectedReserveCents + allocationCents;
          const period = getPeriodForDate(fund, date);
          boundaryAnnotations.push({
            fundType: fundTypeFor(fund),
            fundId: fund.id,
            name: fund.name,
            allocationCents,
            carryInCents,
            previousRemainingCents,
            resultingRemainingCents,
            reservedDeltaCents: allocationCents,
            projectedReserveCents,
          });
          fundState = {
            ...fundState,
            carryInCents,
            remainingCents: resultingRemainingCents,
            balanceCents: resultingRemainingCents,
            projectedReserveCents,
            periodStart: date,
            periodEnd: period.end,
            nextPeriodStart: period.nextStart,
          };
        }

        const todaysTransactions = (futureByDate.get(date) || []).filter(transaction => isFutureMappedTransaction(fund, transaction, date));
        const drawdown = annotateTransactions(todaysTransactions, fundState.balanceCents);
        const spendingCents = drawdown.annotated.reduce((sum, transaction) => sum + transaction.spendingCents, 0);
        const refundCents = drawdown.annotated.reduce((sum, transaction) => sum + transaction.refundCents, 0);
        const coveredCents = drawdown.annotated.reduce((sum, transaction) => sum + transaction.coveredCents, 0);
        const restoredCents = drawdown.annotated.reduce((sum, transaction) => sum + transaction.restoredCents, 0);
        if (spendingCents > 0 || refundCents > 0) {
          transactionDrawdowns.push({
            fundId: fund.id,
            name: fund.name,
            spendingCents,
            coveredCents,
            refundCents,
            restoredCents,
            remainingCents: drawdown.remainingCents,
          });
          fundState = {
            ...fundState,
            remainingCents: drawdown.remainingCents,
            balanceCents: drawdown.balanceCents,
            projectedReserveCents: fundState.projectedReserveCents - coveredCents + restoredCents,
          };
        }
        const adjustmentCents = (fund.adjustments || []).filter(entry => entry.date === date).reduce((sum, entry) => sum + entry.amountCents, 0);
        if (adjustmentCents) {
          const balanceCents = fundState.balanceCents + adjustmentCents;
          const remainingCents = Math.max(0, balanceCents);
          fundState = { ...fundState, balanceCents, remainingCents,
            projectedReserveCents: fundState.projectedReserveCents + remainingCents - fundState.remainingCents };
        }
        runningFunds.set(fund.id, fundState);
      }
    }

    const totalReservedCents = [...runningFunds.values()].reduce((sum, fund) => sum + fund.projectedReserveCents, 0);
    days.push({
      date,
      totalReservedCents,
      funds: [...runningFunds.values()].map(fund => ({
        id: fund.id,
        name: fund.name,
        remainingCents: fund.remainingCents,
        projectedReserveCents: fund.projectedReserveCents,
        targetCents: fund.targetCents,
        fundType: fundTypeFor(fund),
        allocationMode: allocationModeFor(fund),
        householdVisible: fund.householdVisible,
      })),
      boundaryAnnotations,
      transactionDrawdowns,
    });
  }

  return {
    currentFunds: currentStates.map(({ fund, state }) => publicFundState(fund, state)),
    currentReservedCents: days[0]?.totalReservedCents || 0,
    days,
  };
};

// Reserve calculations use the flat funds once. Presentation rolls children into
// their parent; the parent's own balance is the unassigned part of that total.
export const rollUpFundProjection = (projection, funds) => {
  const byId = new Map(funds.map(fund => [fund.id, fund]));
  const rootId = id => byId.get(id)?.parentId || id;
  const group = states => {
    const roots = states.filter(state => !byId.get(state.id)?.parentId);
    return roots.map(root => {
      const children = states.filter(state => byId.get(state.id)?.parentId === root.id);
      if (!children.length) return root;
      const sum = key => [root, ...children].reduce((total, state) => total + (state[key] || 0), 0);
      return { ...root, children, ownRemainingCents: root.remainingCents,
        remainingCents: sum('remainingCents'), projectedReserveCents: sum('projectedReserveCents'),
        transactions: [root, ...children].flatMap(state => (state.transactions || []).map(row => ({ ...row, fundId: state.id, subFundName: state.id === root.id ? 'Unassigned' : state.name }))).sort((a, b) => a.date.localeCompare(b.date)),
      };
    });
  };
  const annotations = rows => rows.map(row => ({ ...row, sourceFundId: row.fundId, sourceFundName: row.name,
    fundId: rootId(row.fundId), name: byId.get(rootId(row.fundId))?.name || row.name }));
  return { ...projection, currentFunds: group(projection.currentFunds), days: projection.days.map(day => ({ ...day,
    funds: group(day.funds), boundaryAnnotations: annotations(day.boundaryAnnotations), transactionDrawdowns: annotations(day.transactionDrawdowns),
  })) };
};

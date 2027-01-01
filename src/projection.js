import { satisfiedProjections } from './recurringMatch.js';
import { isUnreflectedTransaction } from './transactionBalance.js';
const monthLabel = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });



function getUTCDateString(date) {
  const year = date.getUTCFullYear();
  const month = (date.getUTCMonth() + 1).toString().padStart(2, '0');
  const day = date.getUTCDate().toString().padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getLocalDateString(date) {
  const year = date.getFullYear();
  const month = (date.getMonth() + 1).toString().padStart(2, '0');
  const day = date.getDate().toString().padStart(2, '0');
  return `${year}-${month}-${day}`;
}

const eventAffectsSelectedAccount = (event, selectedAccount) => {
  if (event.accountKey) return event.accountKey === selectedAccount.key;
  return false;
};

const isOpeningAdjustment = (event, anchorDate) =>
  (event.verifiedEarly || event.date <= anchorDate) && (
    event.type === 'recurring-projected'
    || isUnreflectedTransaction(event)
    // Compatibility for normalized events produced before balanceTreatment.
    || event.lunchMoneySource === 'recurring'
  );

const getOpeningAdjustmentEvents = (events, predicate) =>
  events
    .filter(predicate)
    .sort((a, b) => new Date(a.date) - new Date(b.date));

export const projectCashFlow = (accounts, cashFlowEvents, selectedAccountId, projectionHorizonMonths, options = {}) => {
  const selectedAccount = accounts.find(acc => acc.key === selectedAccountId);
  if (!selectedAccount) return null;

  const anchorDate = options.anchorDate || getLocalDateString(new Date());
  const projectionStartDate = new Date(`${anchorDate}T00:00:00Z`);
  const projectionEndDate = new Date(projectionStartDate);
  projectionEndDate.setUTCMonth(projectionStartDate.getUTCMonth() + projectionHorizonMonths);
  if (options.endDate) projectionEndDate.setTime(new Date(`${options.endDate}T00:00:00Z`).getTime());

  const accountEvents = cashFlowEvents.filter(event => eventAffectsSelectedAccount(event, selectedAccount));
  const baseline = selectedAccount.baseline;
  // Missing baseline rows remain incorporated until a fresh reconciliation.
  // Keep their occurrence identity without introducing a synthetic cash event.
  const missing = (baseline?.verifiedFuture || []).filter(row => row.recurringId != null &&
    !accountEvents.some(e => e.verifiedId === row.id))
    .map(row => ({ transactionId: row.id, recurringId: row.recurringId, date: row.date }));
  const satisfied = satisfiedProjections([...accountEvents, ...missing]);
  const selectedApiEvents = accountEvents
    .filter(event => !satisfied.has(event))
    .filter(event => event.balanceInference !== 'baseline')
    .filter(event => !(event.date <= anchorDate && event.balanceInference === 'observed-balance-change'))
    .filter(event => event.verifiedEarly || event.date <= getUTCDateString(projectionEndDate))
    .filter(event => event.type === 'recurring-projected'
      || isUnreflectedTransaction(event)
      || event.lunchMoneySource === 'recurring'
      || event.date >= anchorDate)
    .filter(event => event.type !== 'actual'
      || event.date > anchorDate
      || isUnreflectedTransaction(event)
      || event.lunchMoneySource === 'recurring');

  const openingAdjustmentEvents = getOpeningAdjustmentEvents(
    selectedApiEvents,
    event => isOpeningAdjustment(event, anchorDate)
  );
  const openingAdjustmentTotal = openingAdjustmentEvents
    .reduce((sum, event) => sum + Math.round(event.amount * 100), 0) / 100;
  const historicalMissedEvents = getOpeningAdjustmentEvents(
    selectedApiEvents,
    event => event.type === 'recurring-projected' && event.date <= anchorDate
  );
  const projectedTransactions = selectedApiEvents.filter(event => !isOpeningAdjustment(event, anchorDate));

  projectedTransactions.sort((a, b) => new Date(a.date) - new Date(b.date));

  const byDate = new Map();
  for (const event of projectedTransactions) {
    if (!byDate.has(event.date)) byDate.set(event.date, []);
    byDate.get(event.date).push(event);
  }
  const dailyBalances = [];
  const negativeBalanceAlerts = [];
  const syncedAccountBalance = parseFloat(selectedAccount.balance);
  const startingCents = baseline?.workingBalanceCents ?? Math.round(syncedAccountBalance * 100);
  const startingBalance = (startingCents + Math.round(openingAdjustmentTotal * 100)) / 100;
  const openingBalance = {
    date: anchorDate,
    syncedAccountBalance,
    ...(baseline && { baseline }),
    adjustmentEvents: openingAdjustmentEvents,
    adjustmentTotal: openingAdjustmentTotal,
    ledgerBalance: startingBalance,
  };
  const keyEvents = [];
  let currentBalance = startingBalance;
  let monthlyChange = 0;
  let monthlyCredit = 0;
  let monthlyDebit = 0;
  let currentMonth = projectionStartDate.getUTCMonth();
  let lastDayOfMonthBalance = currentBalance;

  for (let d = new Date(projectionStartDate); d <= projectionEndDate; d.setUTCDate(d.getUTCDate() + 1)) {
    const dateStr = getUTCDateString(d);
    const dayMonth = d.getUTCMonth();

    // Check for month change
    if (dayMonth !== currentMonth) {
      // Add subtotal for the previous month
      const prevDay = new Date(d);
      prevDay.setUTCDate(d.getUTCDate() - 1);

      keyEvents.push({
        date: getUTCDateString(prevDay),
        description: `Monthly Subtotal (${monthLabel.format(prevDay)})`,
        amount: monthlyChange,
        monthlyCredit: monthlyCredit,
        monthlyDebit: monthlyDebit,
        is_subtotal: true,
        balance: lastDayOfMonthBalance
      });
      monthlyChange = 0; // Reset for the new month
      monthlyCredit = 0;
      monthlyDebit = 0;
      currentMonth = dayMonth;
    }
    
    const todaysTransactions = byDate.get(dateStr) || [];

    todaysTransactions.forEach(t => {
        currentBalance = (Math.round(currentBalance * 100) + Math.round(t.amount * 100)) / 100;
        monthlyChange += parseFloat(t.amount);
        if (parseFloat(t.amount) > 0) {
          monthlyCredit += parseFloat(t.amount);
        } else {
          monthlyDebit += parseFloat(t.amount);
        }
        keyEvents.push({ ...t, balance: currentBalance });
    });

    // Check for negative balance after all transactions for the day
    if (currentBalance < 0 && todaysTransactions.length > 0) {
        negativeBalanceAlerts.push({ date: dateStr, balance: currentBalance, transaction: todaysTransactions[todaysTransactions.length - 1] || { description: 'Daily Activity' }});
    }

    dailyBalances.push({ date: dateStr, balance: currentBalance });
    lastDayOfMonthBalance = currentBalance;
  }

  // Add subtotal for the last month in the projection
  keyEvents.push({
    date: getUTCDateString(projectionEndDate),
    description: `Monthly Subtotal (${monthLabel.format(projectionEndDate)})`,
    amount: monthlyChange,
    monthlyCredit: monthlyCredit,
    monthlyDebit: monthlyDebit,
    is_subtotal: true,
    balance: currentBalance
  });

  const anchorDateEvents = projectedTransactions.filter(event => event.date === anchorDate);
  openingBalance.anchorDateEvents = anchorDateEvents;
  openingBalance.anchorDateEventTotal = anchorDateEvents
    .reduce((sum, event) => sum + Math.round(event.amount * 100), 0) / 100;
  openingBalance.projectedLedgerBalance = dailyBalances[0]?.balance ?? startingBalance;

  const openingSet = new Set(openingAdjustmentEvents);
  const projectedSet = new Set(projectedTransactions);

  const eventDecisions = cashFlowEvents.filter(event => eventAffectsSelectedAccount(event, selectedAccount))
    .map(event => ({
      ...event,
      modelTreatment: openingSet.has(event) ? 'opening'
        : projectedSet.has(event) ? 'projected'
          : satisfied.has(event) ? 'recurring-satisfied'
            : event.date > getUTCDateString(projectionEndDate) ? 'outside-horizon' : 'included-in-bank',
      todayImpact: openingSet.has(event) || (projectedSet.has(event) && event.date === anchorDate)
        ? Number(event.amount) : 0,
    }));
  return { dailyBalances, keyEvents, negativeBalanceAlerts, historicalMissedEvents, openingBalance, eventDecisions };
};

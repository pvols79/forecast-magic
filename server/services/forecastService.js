import { refreshReader } from './forecastRefresh.js';
import { applyOperationalFunds } from '../../src/availableToSpend.js';
import { projectCashFlow } from '../../src/projection.js';
import { selectUpcomingEvents } from '../../src/upcomingEvents.js';
import { addDays } from '../domain/periods.js';

const addMonths = (dateString, months) => {
  const [year, month, day] = dateString.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.toISOString().slice(0, 10);
};

const recurringLookback = dateString => {
  const [year, month] = dateString.split('-').map(Number);
  return new Date(Date.UTC(year, month - 4, 1)).toISOString().slice(0, 10);
};


export async function loadForecast(lm, funds, accountKey, anchorDate, persist = true) {
  const read = lm.getForecastLedger && lm.getTransactions ? refreshReader(lm, accountKey, anchorDate, {}) : undefined;
  const projectionEndDate = addMonths(anchorDate, 6);
  const transactionStartDate = recurringLookback(anchorDate) < addDays(anchorDate, -59)
    ? recurringLookback(anchorDate)
    : addDays(anchorDate, -59);
  const loadLedger = async () => {
    if (lm.getForecastLedger) return lm.getForecastLedger(accountKey, transactionStartDate, projectionEndDate, anchorDate, read, persist);
    const accounts = [...await lm.getManualAccounts(), ...await lm.getPlaidAccounts()];
    return { account: accounts.find(a => a.key === accountKey),
      transactions: await lm.getTransactions(transactionStartDate, projectionEndDate, anchorDate) };
  };
  let fundInputs;
  const [ledger, recurringData, fundProjection] = await Promise.all([
    loadLedger(),
    lm.getRecurringData(recurringLookback(anchorDate), projectionEndDate, { forecast: true, persist }),
    funds.getProjection(accountKey, anchorDate, projectionEndDate, { persist, read, grouped: true, capture: value => { fundInputs = value; } }),
  ]);
  const { account, transactions } = ledger;

  if (!account) {
    const error = new Error('Selected account was not found.');
    error.status = 404;
    throw error;
  }

  return { account, transactions, recurringEvents: recurringData.events.filter(e => e.accountKey === accountKey), fundProjection, fundInputs,
    accountKey, anchorDate, projectionEndDate, uncertain: Boolean(ledger.balanceUncertain) };
}

// Calculations on a captured input perform no upstream reads or writes.
export function calculateForecast({ account, transactions, recurringEvents, fundProjection,
  accountKey, anchorDate, projectionEndDate }, extra = []) {
  const ledgerProjection = projectCashFlow(
    [account],
    [...transactions, ...recurringEvents, ...extra],
    accountKey,
    6,
    { anchorDate, endDate: projectionEndDate }
  );
  const projection = applyOperationalFunds(ledgerProjection, fundProjection);
  const currentFunds = fundProjection.currentFunds || [];
  const upcomingEvents = selectUpcomingEvents(
    ledgerProjection.keyEvents,
    ledgerProjection.historicalMissedEvents,
    anchorDate
  );

  return { projection, currentFunds, upcomingEvents };
}

export const applyOperationalFunds = (ledgerProjection, operationalFundProjection = {}) => {
  if (!ledgerProjection) return null;

  const fundDays = new Map((operationalFundProjection.days || []).map(day => [day.date, day]));
  const dailyBalances = ledgerProjection.dailyBalances.map(day => {
    const fundDay = fundDays.get(day.date) || {
      totalReservedCents: 0,
      funds: [],
      boundaryAnnotations: [],
    };
    const reservedOperationalFunds = fundDay.totalReservedCents / 100;
    const availableBalance = (Math.round(day.balance * 100) - fundDay.totalReservedCents) / 100;
    return {
      ...day,
      ledgerBalance: day.balance,
      reservedOperationalFunds,
      availableBalance,
      balance: availableBalance,
      operationalFunds: fundDay.funds,
      operationalFundAnnotations: fundDay.boundaryAnnotations,
      operationalFundDrawdowns: fundDay.transactionDrawdowns || [],
    };
  });

  const negativeBalanceAlerts = dailyBalances
    .filter(day => day.availableBalance < 0)
    .filter(day => ledgerProjection.keyEvents.some(event => event.date === day.date && !event.is_subtotal) || day.operationalFundAnnotations.length > 0)
    .map(day => ({
      date: day.date,
      balance: day.availableBalance,
      transaction: ledgerProjection.keyEvents.filter(event => event.date === day.date && !event.is_subtotal).at(-1) || {
        description: 'Fund Allocation',
      },
    }));

  return {
    ...ledgerProjection,
    fundsComplete: dailyBalances.every(day => {
      if (operationalFundProjection.noActiveFunds === true && !fundDays.size &&
          operationalFundProjection.currentReservedCents === 0 && operationalFundProjection.currentFunds?.length === 0) return true;
      const data = fundDays.get(day.date);
      return Number.isSafeInteger(data?.totalReservedCents) && data.totalReservedCents >= 0 &&
        Array.isArray(data.funds) && (!operationalFundProjection.currentFunds?.length || data.funds.length > 0);
    }),
    ledgerDailyBalances: ledgerProjection.dailyBalances,
    dailyBalances,
    negativeBalanceAlerts,
    operationalFunds: operationalFundProjection.currentFunds || [],
    currentReservedOperationalFunds: (operationalFundProjection.currentReservedCents || 0) / 100,
    openingBalance: ledgerProjection.openingBalance ? {
      ...ledgerProjection.openingBalance,
      reservedOperationalFunds: dailyBalances[0]?.reservedOperationalFunds || 0,
      availableToSpend: dailyBalances[0]?.availableBalance ?? ledgerProjection.openingBalance.ledgerBalance,
    } : null,
  };
};

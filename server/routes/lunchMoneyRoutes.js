import { refreshForecast } from '../services/forecastRefresh.js';
import { OperationalFundService } from '../services/operationalFundService.js';
import { sanitizeProjection } from './operationalFundRoutes.js';
import { Router } from 'express';
import { requireAdmin } from '../auth.js';
import { LunchMoneyService } from '../services/lunchMoneyService.js';

export const createLunchMoneyRouter = (service = new LunchMoneyService()) => {
  const router = Router();
  const funds = new OperationalFundService(undefined, service);
  router.get('/manual-accounts', async (request, response) => response.json({ accounts: await service.getManualAccounts() }));
  router.get('/plaid-accounts', async (request, response) => response.json({ accounts: await service.getPlaidAccounts() }));
  router.get('/categories', requireAdmin, async (request, response) => response.json({ categories: await service.getCategories() }));
  router.get('/tags', requireAdmin, async (request, response) => response.json({ tags: await service.getTags() }));
  router.get('/forecast-ledger', async (request, response) => {
    const { accountKey, anchorDate, endDate } = request.query;
    if (!/^(plaid|manual):[0-9]+$/.test(accountKey) ||
        ![anchorDate, endDate].every(date => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date))) ||
        endDate < anchorDate) return response.status(400).json({ error: 'Invalid forecast request.' });
    const [year, month] = anchorDate.split('-').map(Number);
    const start = new Date(Date.UTC(year, month - 4, 1)).toISOString().slice(0, 10);
    if (request.query.withFunds === 'true') {
      const { ledger, projection, timings } = await refreshForecast(service, funds, accountKey, start, endDate, anchorDate);
      const admin = request.isAdmin && request.query.view !== 'household';
      if (admin) response.set('Server-Timing', Object.entries(timings)
        .filter(([name]) => name !== 'reusedPeriods').map(([name, ms]) => name + ';dur=' + ms.toFixed(1)).join(', '));
      // Allocation history has a dedicated endpoint. Don't ship it on each chart refresh.
      const result = sanitizeProjection(projection, admin);
      for (const fund of result.currentFunds) {
        delete fund.allocationHistory;
        for (const child of fund.children || []) delete child.allocationHistory;
      }
      return response.json({ ...ledger, fundProjection: result, ...(admin && { timings }) });
    }
    response.json(await service.getForecastLedger(accountKey, start, endDate, anchorDate));
  });
  router.get('/transactions', async (request, response) => response.json({
    transactions: await service.getTransactions(request.query.startDate, request.query.endDate, request.query.anchorDate),
  }));
  router.get('/recurring', async (request, response) => response.json(
    request.query.includeOccurrences === 'true'
      ? await service.getRecurringData(request.query.startDate, request.query.endDate, { forecast: true })
      : { events: (await service.getRecurringData(request.query.startDate, request.query.endDate, { forecast: true, persist: false })).events }
  ));
  return router;
};

import { Router } from 'express';
import { requireAdmin } from '../auth.js';
import { LunchMoneyService } from '../services/lunchMoneyService.js';

export const createLunchMoneyRouter = (service = new LunchMoneyService()) => {
  const router = Router();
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
    response.json(await service.getForecastLedger(accountKey, start, endDate, anchorDate));
  });
  router.get('/transactions', async (request, response) => response.json({
    transactions: await service.getTransactions(request.query.startDate, request.query.endDate, request.query.anchorDate),
  }));
  router.get('/recurring', async (request, response) => response.json(
    request.query.includeOccurrences === 'true'
      ? await service.getRecurringData(request.query.startDate, request.query.endDate, { forecast: true })
      : { events: await service.getRecurring(request.query.startDate, request.query.endDate) }
  ));
  return router;
};

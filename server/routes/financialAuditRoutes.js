import { Router } from 'express';
import { requireAuditIngest, requireAuditRead } from '../auth.js';
import { AuditClearanceService } from '../services/auditClearanceService.js';
import { FinancialAuditService } from '../services/financialAuditService.js';
import { LunchMoneyReadService } from '../services/lunchMoneyReadService.js';

export const createFinancialAuditRouter = (
  service = new FinancialAuditService(),
  readGuard = requireAuditRead,
  ingestGuard = requireAuditIngest,
  reader = new LunchMoneyReadService(),
  clearances = new AuditClearanceService(),
  clearanceWriteGuard = ingestGuard
) => {
  const router = Router();
  router.get('/clearances', readGuard, (request, response) => {
    response.json(clearances.list(request.query.accountKey));
  });
  router.post('/clearances', clearanceWriteGuard, async (request, response) => {
    response.status(201).json(await clearances.clear(request.body || {}));
  });
  router.delete('/clearances/:transactionId', clearanceWriteGuard, (request, response) => {
    response.json(clearances.revoke(request.query.accountKey, request.params.transactionId));
  });
  router.get('/lunch-money/reference', readGuard, async (request, response) => {
    response.json(await reader.getReferenceData());
  });
  router.get('/reconciliation-data', readGuard, async (request, response) => {
    response.json(await reader.getTransactions({
      accountKey: request.query.accountKey,
      startDate: request.query.startDate,
      endDate: request.query.endDate,
      paddingDays: request.query.paddingDays == null ? 5 : Number(request.query.paddingDays),
      offset: request.query.offset == null ? 0 : Number(request.query.offset),
      limit: request.query.limit == null ? 200 : Number(request.query.limit),
    }));
  });
  router.get('/runs/latest', readGuard, (request, response) => {
    response.json(service.getLatest(request.query.accountKey));
  });

  router.get('/runs/:runId', readGuard, (request, response) => {
    response.json(service.getRun(Number(request.params.runId)));
  });

  router.get('/balance-comparison', readGuard, (request, response) => {
    response.json(service.getBalanceBridge(request.query.accountKey));
  });

  router.get('/transactions', readGuard, (request, response) => {
    response.json(service.getTransactions(request.query.accountKey, {
      source: request.query.source,
      pending: request.query.pending == null ? undefined : request.query.pending === 'true',
    }));
  });

  router.get('/findings', readGuard, (request, response) => {
    response.json(service.getFindings(request.query.accountKey, {
      severity: request.query.severity,
      category: request.query.category,
    }));
  });

  router.get('/findings/:findingKey', readGuard, (request, response) => {
    response.json(service.getFinding(request.query.accountKey, request.params.findingKey));
  });

  router.get('/tag-compliance', readGuard, (request, response) => {
    response.json(service.getTagCompliance(request.query.accountKey));
  });

  router.get('/sync-health', readGuard, (request, response) => {
    response.json(service.getSyncHealth(request.query.accountKey));
  });

  return router;
};

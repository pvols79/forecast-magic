import { describe, expect, it, vi } from 'vitest';
import { createRequireBearerToken, requireAdmin } from '../auth.js';
import { createFinancialAuditRouter } from './financialAuditRoutes.js';

const pass = (request, response, next) => next();

const invokeGuard = (expectedToken, authorization) => {
  const result = { status: null, body: null, headers: {}, nextCalled: false };
  const response = {
    status(value) {
      result.status = value;
      return this;
    },
    json(value) {
      result.body = value;
      return this;
    },
    set(name, value) {
      result.headers[name] = value;
      return this;
    },
  };
  createRequireBearerToken(expectedToken, { configurationName: 'Audit read API' })(
    { headers: { authorization } }, response, () => { result.nextCalled = true; }
  );
  return result;
};

const routeFor = (router, path) => router.stack.find(layer => layer.route?.path === path).route;

describe('Financial Audit API', () => {
  it('restricts clearance writes to the write guard while allowing read-only register access', () => {
    const writeGuard = vi.fn();
    const router = createFinancialAuditRouter({}, pass, writeGuard, {});
    const routes = router.stack.filter(layer => layer.route?.path.startsWith('/clearances')).map(layer => layer.route);
    expect(routes.find(route => route.methods.get).stack[0].handle).toBe(pass);
    expect(routes.find(route => route.methods.post).stack[0].handle).toBe(writeGuard);
    expect(routes.find(route => route.methods.delete).stack[0].handle).toBe(writeGuard);
    const response = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();
    requireAdmin({ isAdmin: false, headers: { authorization: 'Bearer audit-read' } }, response, next);
    expect(response.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });
  it('serves live reconciliation data with read authorization and no upload', async () => {
    const reader = { getTransactions: vi.fn(async () => ({ transactions: [] })) };
    const router = createFinancialAuditRouter({}, pass, pass, reader);
    const route = routeFor(router, '/reconciliation-data');
    expect(route.stack[0].handle).toBe(pass);
    const json = vi.fn();
    await route.stack.at(-1).handle({ query: { accountKey: 'plaid:1', startDate: '2026-10-01', endDate: '2026-10-10' } }, { json });
    expect(reader.getTransactions).toHaveBeenCalledWith({ accountKey: 'plaid:1', startDate: '2026-10-01', endDate: '2026-10-10', paddingDays: 5, offset: 0, limit: 200 });
    expect(json).toHaveBeenCalledWith({ transactions: [] });
  });
  it('fails closed and accepts only the configured Bearer token', () => {
    expect(invokeGuard('', 'Bearer anything')).toMatchObject({
      status: 503,
      body: { error: 'Audit read API access is not configured.' },
      nextCalled: false,
    });
    expect(invokeGuard('audit-secret', 'Bearer wrong')).toMatchObject({
      status: 401,
      headers: { 'WWW-Authenticate': 'Bearer' },
      nextCalled: false,
    });
    expect(invokeGuard('audit-secret', 'Bearer audit-secret')).toMatchObject({
      status: null,
      nextCalled: true,
    });
  });

  it('retires evidence uploads and new snapshots while preserving history', () => {
    const paths = createFinancialAuditRouter({}, pass, pass, {}).stack.map(layer => layer.route.path);
    expect(paths).toContain('/runs/latest');
    expect(paths).not.toContain('/runs');
    expect(paths.some(path => path.startsWith('/evidence'))).toBe(false);
  });
});

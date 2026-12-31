import { configureDatabase, closeDatabase } from '../db/database.js';
import { runMigrations } from '../db/migrate.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFinancialAuditMcpServer, createFinancialAuditWriteMcpServer } from './financialAuditMcp.js';
import { reconciliationGuidance } from '../services/lunchMoneyReadService.js';

const connections = [];

afterEach(async () => {
  await Promise.all(connections.splice(0).map(connection => connection.close()));
});

describe('Forecast Magic audit MCP server', () => {
  it('redirects missing snapshots and historical upload instructions to live reads', async () => {
    const server = createFinancialAuditMcpServer({
      service: {
        getLatest: () => ({ status: 'not_assessable', recommendation: 'Upload CSV with an Ingest Token' }),
        getBalanceBridge: () => { throw Object.assign(new Error('No completed audit exists.'), { status: 404 }); },
      },
    });
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    connections.push(client, server);
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    for (const name of ['get_latest_financial_health', 'compare_capital_one_and_lunch_money']) {
      const response = await client.callTool({ name, arguments: { accountKey: 'plaid:1' } });
      expect(response.isError).not.toBe(true);
      expect(response.structuredContent.auditContext).toMatchObject({
        auditRequirements: reconciliationGuidance,
        uploadRequired: false, ingestTokenRequired: false, attachmentReconciliationBlocked: false,
        nextTools: ['get_lunch_money_reference_data', 'query_lunch_money_transactions'],
      });
      const text = JSON.parse(response.content[0].text);
      expect(text.auditContext).toEqual(response.structuredContent.auditContext);
      expect(text.historicalData).toEqual(response.structuredContent.result);
    }
  });
  it('runs a model-led audit through live reads without uploading or saving evidence', async () => {
    const calls = [];
    const reader = { getTransactions: async input => { calls.push(input); return { transactions: [], pagination: { hasMore: false } }; } };
    const server = createFinancialAuditMcpServer({ service: {}, reader, settings: { get: () => 'UTC' } });
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    connections.push(client, server);
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    for (const requirement of Object.values(reconciliationGuidance)) {
      expect(client.getInstructions()).toContain(requirement);
    }
    const response = await client.callTool({ name: 'run_financial_health_audit', arguments: {
      accountKey: 'plaid:1', startDate: '2026-09-01', endDate: '2026-10-10',
    } });
    expect(response.isError).not.toBe(true);
    expect(calls[0]).toMatchObject({ accountKey: 'plaid:1', startDate: '2026-09-01', endDate: '2026-10-10', paddingDays: 5 });
    expect(response.structuredContent.result.pagination.hasMore).toBe(false);
    const names = (await client.listTools()).tools.map(tool => tool.name);
    expect(names).toContain('get_lunch_money_reference_data');
    expect(names).toContain('query_lunch_money_transactions');
  });
  it('publishes read-only conversational audit tools with structured results', async () => {
    const service = {
      getBalanceBridge: accountKey => ({ accountKey, unexplainedAvailableDifferenceCents: 0 }),
    };
    const server = createFinancialAuditMcpServer({ service, settings: { get: () => 'UTC' } });
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    connections.push(client, server);
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const tools = await client.listTools();
    expect(tools.tools.map(tool => tool.name)).toContain('compare_capital_one_and_lunch_money');
    expect(tools.tools.every(tool => tool.annotations?.readOnlyHint === true)).toBe(true);
    expect(tools.tools.every(tool => tool.annotations?.destructiveHint === false)).toBe(true);

    const response = await client.callTool({
      name: 'compare_capital_one_and_lunch_money',
      arguments: { accountKey: 'plaid:123' },
    });
    expect(response.structuredContent).toMatchObject({
      auditContext: { uploadRequired: false, ingestTokenRequired: false, attachmentReconciliationBlocked: false },
      result: { accountKey: 'plaid:123', unexplainedAvailableDifferenceCents: 0 },
    });
  });

  it('retains historical lookups without server-side reconciliation', async () => {
    const service = {
      getAuditFindings: input => ({
        auditId: input.auditId,
        findings: [],
        pagination: { hasMore: false },
      }),
      getAuditEvidence: input => ({
        auditId: input.auditId,
        finding: { key: input.findingKey },
        evidence: {},
      }),
    };
    const server = createFinancialAuditMcpServer({ service, settings: { get: () => 'UTC' } });
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    connections.push(client, server);
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const names = (await client.listTools()).tools.map(tool => tool.name);
    expect(names).toEqual(expect.arrayContaining(['audit_get_findings', 'audit_get_evidence']));
    expect(names).not.toContain('audit_run');
  });
  it('isolates explicit clearance mutations to the write server and validates confirmation', async () => {
    const clearances = {
      clear: vi.fn(async input => ({ ...input, verifiedAt: '2026-10-16' })),
      revoke: vi.fn(() => ({ revoked: true })), list: vi.fn(() => []),
    };
    const server = createFinancialAuditWriteMcpServer({ clearances });
    const client = new Client({ name: 'write-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    connections.push(client, server);
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const tools = (await client.listTools()).tools;
    expect(tools.map(tool => tool.name)).toEqual(expect.arrayContaining([
      'list_verified_clearances', 'record_verified_clearance', 'revoke_verified_clearance',
    ]));
    expect(tools).toHaveLength(5);
    expect(tools.find(tool => tool.name === 'record_verified_clearance').annotations.readOnlyHint).toBe(false);
    const input = { accountKey: 'plaid:1', transactionId: '42', confirmedPosted: true,
      reason: 'CSV row 3; sole retained representation of bank posting.' };
    const response = await client.callTool({ name: 'record_verified_clearance', arguments: input });
    expect(response.structuredContent.result).toMatchObject(input);
    expect(clearances.clear).toHaveBeenCalledWith(input);
    const invalid = await client.callTool({ name: 'record_verified_clearance', arguments: { ...input, confirmedPosted: false } });
    expect(invalid.isError).toBe(true);
    expect(clearances.clear).toHaveBeenCalledTimes(1);
    await client.callTool({ name: 'revoke_verified_clearance', arguments: { accountKey: 'plaid:1', transactionId: '42' } });
    expect(clearances.revoke).toHaveBeenCalledWith('plaid:1', '42');
  });

});

it('saves a validation via write MCP and verifies it via both servers', async () => {
  configureDatabase(':memory:');
  try {
    runMigrations();
    const input = { accountKey: 'plaid:42', verifiedAt: new Date().toISOString(),
      startDate: new Date().toISOString().slice(0,10), included: [['1', -4000]],
      verifiedFuture: [{ id: '2', cents: -1234, date: new Date(Date.now() + 86400000).toISOString().slice(0,10),
        alreadyIncluded: true, bankStatus: 'pending', evidence: 'Synthetic pending statement' }],
      confirmedReconciled: true, workingBalanceCents: 2063652, reason: 'Test evidence' };
    for (const [index, server] of [createFinancialAuditWriteMcpServer({ lunchMoney: {
      settingsRepository: { get: () => 'UTC' },
      getTransactions: async () => [{ accountKey: input.accountKey, transactionId: 1, date: input.startDate, amount: -40 },
        { accountKey: input.accountKey, transactionId: 2, date: input.verifiedFuture[0].date, amount: -12.34 }],
    } }), createFinancialAuditMcpServer()].entries()) {
      const client = new Client({ name: 'verification', version: '1' });
      const [a,b] = InMemoryTransport.createLinkedPair();
      connections.push(client, server);
      await Promise.all([server.connect(b), client.connect(a)]);
      const write = { name: 'record_forecast_validation', arguments: input };
      if (!index) {
        const invalid = await client.callTool({ ...write, arguments: { ...input,
          verifiedFuture: [{ ...input.verifiedFuture[0], alreadyIncluded: false }] } });
        expect(invalid.isError).toBe(true);
        const first = await client.callTool(write);
        expect(first.structuredContent.result.affectsBalance).toBe(true);
        expect((await client.callTool(write)).structuredContent).toEqual(first.structuredContent);
      } else expect((await client.listTools()).tools.map(t => t.name)).not.toContain(write.name);
      const read = await client.callTool({ name: 'get_forecast_validation', arguments: { accountKey: input.accountKey } });
      expect(read.structuredContent.result).toMatchObject({ verifiedAt: input.verifiedAt, workingBalanceCents: 2063652, verifiedFuture: input.verifiedFuture, verifiedFutureNetCents: -1234 });
    }
  } finally { closeDatabase(); }
});

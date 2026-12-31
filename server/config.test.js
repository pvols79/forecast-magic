import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it('disables copied sample tokens for reporting, MCP reads and legacy writes', async () => {
  vi.stubEnv('REPORTING_API_TOKEN', 'replace-with-a-separate-long-random-value');
  vi.stubEnv('AUDIT_READ_TOKEN', 'replace-with-a-separate-long-random-value');
  vi.stubEnv('AUDIT_INGEST_TOKEN', 'replace-with-another-long-random-value');
  const { config } = await import('./config.js');
  expect(config).toMatchObject({ reportingApiToken: '', auditReadToken: '', auditIngestToken: '' });
});

it('preserves independent configured machine credentials', async () => {
  vi.stubEnv('REPORTING_API_TOKEN', 'report-test');
  vi.stubEnv('AUDIT_READ_TOKEN', 'read-test');
  vi.stubEnv('AUDIT_INGEST_TOKEN', 'write-test');
  const { config } = await import('./config.js');
  expect(config).toMatchObject({ reportingApiToken: 'report-test', auditReadToken: 'read-test', auditIngestToken: 'write-test' });
});

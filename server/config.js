import crypto from 'node:crypto';
import path from 'node:path';

const projectRoot = process.cwd();

// Older sample environments shipped literal values for optional machine credentials.
const machineToken = value => {
  const token = value?.trim() || '';
  return token.startsWith('replace-with-') ? '' : token;
};

export const config = {
  port: Number(process.env.PORT || 3000),
  databasePath: path.resolve(process.env.DATABASE_PATH || path.join(projectRoot, 'data', 'app.db')),
  distPath: path.resolve(projectRoot, 'dist'),
  adminPassword: process.env.ADMIN_PASSWORD || '',
  sessionSecret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  reportingApiToken: machineToken(process.env.REPORTING_API_TOKEN),
  auditReadToken: machineToken(process.env.AUDIT_READ_TOKEN),
  auditIngestToken: machineToken(process.env.AUDIT_INGEST_TOKEN),
  auditPendingWarningBusinessDays: Number(process.env.AUDIT_PENDING_WARNING_BUSINESS_DAYS || 3),
  auditPendingCriticalBusinessDays: Number(process.env.AUDIT_PENDING_CRITICAL_BUSINESS_DAYS || 5),
  auditStatementFreshHours: Number(process.env.AUDIT_STATEMENT_FRESH_HOURS || 36),
  auditEngineEnabled: process.env.AUDIT_ENGINE_ENABLED !== 'false',
  lunchMoneyApiKey: process.env.LUNCH_MONEY_API_KEY || '',
  lunchMoneyBaseUrl: process.env.LUNCH_MONEY_API_BASE_URL || 'https://api.lunchmoney.dev/v2',
  isProduction: process.env.NODE_ENV === 'production',
};

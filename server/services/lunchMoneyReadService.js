import { LunchMoneyService } from './lunchMoneyService.js';
import { normalizeAuditTransaction } from '../domain/financialAudit.js';
import { addDays } from '../domain/periods.js';
import { getTransactionBalanceTreatment } from '../../src/transactionBalance.js';
import { AuditClearanceRepository } from '../repositories/auditClearanceRepository.js';
import { applyAuditClearance, buildClearanceRegister } from '../domain/auditClearance.js';

import { reconciliationGuidance } from '../reconciliation/skill/guidance.js';
export { reconciliationGuidance };

const badRequest = message => Object.assign(new Error(message), { status: 400 });
const validDate = value => typeof value === 'string'
  && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
  && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

export class LunchMoneyReadService {
  constructor(lunchMoney = new LunchMoneyService(), clearances = new AuditClearanceRepository()) {
    this.lunchMoney = lunchMoney;
    this.clearances = clearances;
  }

  async getReferenceData() {
    const [manual, plaid, categories, tags] = await Promise.all([
      this.lunchMoney.getManualAccounts(), this.lunchMoney.getPlaidAccounts(),
      this.lunchMoney.getCategories(), this.lunchMoney.getTags(),
    ]);
    return { timezone: this.lunchMoney.settingsRepository?.get('timezone') || 'UTC',
      fetchedAt: new Date().toISOString(), accounts: [...manual, ...plaid], categories, tags,
      guidance: reconciliationGuidance };
  }

  async getTransactions({ accountKey, startDate, endDate, paddingDays = 0, offset = 0, limit = 200 }) {
    if (!/^(manual|plaid):[^:]+$/.test(accountKey || '')) throw badRequest('A compound accountKey is required.');
    if (!validDate(startDate) || !validDate(endDate) || startDate > endDate) {
      throw badRequest('Provide a valid startDate and endDate in YYYY-MM-DD order.');
    }
    if (!Number.isInteger(paddingDays) || paddingDays < 0 || paddingDays > 5
      || !Number.isInteger(offset) || offset < 0
      || !Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw badRequest('paddingDays must be 0-5, offset nonnegative, and limit 1-500.');
    }
    const queryStart = addDays(startDate, -paddingDays);
    const queryEnd = addDays(endDate, paddingDays);
    const [reference, raw] = await Promise.all([
      this.getReferenceData(),
      this.lunchMoney.getAllRawTransactions({ start_date: queryStart, end_date: queryEnd, include_metadata: true }),
    ]);
    const account = reference.accounts.find(item => item.key === accountKey);
    if (!account) throw Object.assign(new Error('Account was not found in Lunch Money.'), { status: 404 });
    const tags = new Map(reference.tags.map(tag => [tag.id, tag.name]));
    const categories = new Map(reference.categories.map(category => [category.id, category.name]));
    const clearances = this.clearances.list(accountKey);
    const transactions = raw.filter(item => (
      item.manual_account_id != null ? `manual:${item.manual_account_id}` : `plaid:${item.plaid_account_id}`
    ) === accountKey).map(item => {
      const normalized = applyAuditClearance(normalizeAuditTransaction(item, tags), clearances);
      return {
        ...normalized,
        categoryName: categories.get(normalized?.categoryId) || null,
        balanceTreatment: normalized?.auditClearance ? 'included' : normalized ? getTransactionBalanceTreatment({
          accountSource: accountKey.split(':')[0], lunchMoneySource: normalized.source,
          isPending: normalized.isPending, tagNames: normalized.tagNames,
        }) : 'unknown',
        normalizationWarning: normalized ? null : 'Inspect raw data; this record could not be normalized.',
        raw: item,
      };
    }).sort((a, b) => String(a.raw.date).localeCompare(String(b.raw.date))
      || String(a.raw.id).localeCompare(String(b.raw.id)));
    const page = transactions.slice(offset, offset + limit);
    const nextOffset = offset + page.length < transactions.length ? offset + page.length : null;
    return {
      fetchedAt: new Date().toISOString(), account,
      requestedRange: { startDate, endDate }, queriedRange: { startDate: queryStart, endDate: queryEnd },
      pagination: { offset, limit, returned: page.length, total: transactions.length, nextOffset, hasMore: nextOffset !== null },
      amountConvention: 'amountCents is in LM base currency: positive inflow, negative outflow. raw preserves LM amount, currency, conversion, and metadata; LM raw amounts use the opposite sign.',
      guidance: reconciliationGuidance,
      clearanceRegister: buildClearanceRegister(clearances, transactions, { startDate: queryStart, endDate: queryEnd }),
      transactions: page,
    };
  }
}

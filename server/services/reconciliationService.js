import crypto from 'node:crypto';
import { ReconciliationRepository } from '../repositories/reconciliationRepository.js';
import { AuditClearanceRepository } from '../repositories/auditClearanceRepository.js';
import { LunchMoneyService } from './lunchMoneyService.js';
import { normalizeAuditTransaction } from '../domain/financialAudit.js';
import { applyAuditClearance, buildClearanceRegister } from '../domain/auditClearance.js';
import { addDays } from '../domain/periods.js';
import { validEvidenceDate, parseReconciliationCsv, parsePendingText, validateEvidenceReview } from '../domain/reconciliationEvidence.js';
import { reconcileEvidence } from '../domain/reconciliation.js';
import { extractScreenshotText } from './reconciliationOcr.js';

const badRequest = message => Object.assign(new Error(message), { status: 400 });
export const assertReconciliationAccount = key => {
  if (!/^(plaid|manual):\d+$/.test(key || '')) throw badRequest('Select a Lunch Money account for the evidence.');
};
const accountKeyFor = row => row.manual_account_id != null ? `manual:${row.manual_account_id}` : row.plaid_account_id != null ? `plaid:${row.plaid_account_id}` : null;

export const reconciliationLedger = (raw, accountKey, tags, clearances) => {
  const records = new Map(); const limitations = []; const structural = [];
  const collect = row => {
    if (!row || typeof row !== 'object' || row.id == null) return;
    const existing = records.get(String(row.id));
    if (existing && ['amount', 'date', 'source', 'is_pending'].some(key => existing[key] != null && row[key] != null && existing[key] !== row[key])) {
      throw Object.assign(new Error('Lunch Money data changed while pages were being fetched. Run reconciliation again.'), { status: 409 });
    }
    records.set(String(row.id), { ...existing, ...row });
    for (const child of row.children || []) collect(child);
  };
  raw.forEach(collect);
  const ledger = [];
  for (const row of records.values()) {
    const key = accountKeyFor(row);
    if (row.is_group_parent) {
      if (!(row.children || []).length && key === accountKey) limitations.push(`LM group #${row.id} did not include its underlying transactions.`);
      if (key === accountKey) structural.push({ transactionId: String(row.id), disposition: 'group_parent_excluded', reason: 'Underlying bank transactions are reconciled individually.' });
      continue;
    }
    if (key !== accountKey) continue;
    if (row.split_parent_id != null) {
      if (!records.has(String(row.split_parent_id))) limitations.push(`Split child LM #${row.id} has no parent in the fetched data.`);
      structural.push({ transactionId: String(row.id), disposition: 'split_child_excluded', parentId: String(row.split_parent_id), reason: 'The original unsplit bank amount is reconciled once.' });
      continue;
    }
    const normalized = normalizeAuditTransaction(row, tags);
    if (!normalized) { limitations.push(`LM #${row.id} could not be normalized.`); structural.push({ transactionId: String(row.id), disposition: 'unreadable' }); continue; }
    if (row.currency && row.currency.toLowerCase() !== 'usd') limitations.push(`LM #${row.id} uses ${row.currency}; verify its USD conversion separately.`);
    ledger.push(applyAuditClearance(normalized, clearances));
  }
  return { transactions: ledger, structural, limitations, uniqueRawCount: [...records.values()].filter(row => accountKeyFor(row) === accountKey).length };
};

export class ReconciliationService {
  constructor({ repository = new ReconciliationRepository(), lunchMoney = new LunchMoneyService(), clearances = new AuditClearanceRepository(), ocr = extractScreenshotText } = {}) {
    Object.assign(this, { repository, lunchMoney, clearances, ocr });
    this.running = new Set();
  }
  create(accountKey) { assertReconciliationAccount(accountKey); return this.repository.create(accountKey); }
  latest(accountKey) { assertReconciliationAccount(accountKey); return this.repository.latest(accountKey); }
  async upload(sessionId, kind, filename, content) {
    this.repository.getSession(sessionId);
    if (!['auto', 'capital_one', 'venmo', 'pending'].includes(kind)) throw badRequest('Choose Capital One CSV, Venmo CSV, or pending screenshot.');
    if (!Buffer.isBuffer(content) || !content.length || content.length > 10 * 1024 * 1024) throw badRequest('Select a nonempty evidence file up to 10 MB.');
    const safeFilename = String(filename || 'evidence').split(/[\\/]/).at(-1).split('').filter(char => char.charCodeAt(0) >= 32).join('').slice(0, 180);
    let mimeType = 'text/csv'; let extractedText; let extraction;
    if (kind === 'auto' && [137, 255].includes(content[0])) kind = 'pending';
    if (kind === 'pending') {
      const png = content.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      const jpeg = content[0] === 255 && content[1] === 216 && content[2] === 255;
      if (!png && !jpeg) throw badRequest('Pending screenshots must be PNG or JPEG images.');
      mimeType = png ? 'image/png' : 'image/jpeg';
      let warning;
      try { extractedText = await this.ocr(content); }
      catch (error) { warning = error.message; extractedText = ''; }
      extraction = parsePendingText(extractedText);
      if (warning) extraction.warnings.push(warning);
    } else {
      extractedText = content.toString('utf8');
      if (extractedText.includes('\0')) throw badRequest('Select a CSV export, not a spreadsheet workbook or PDF.');
      extraction = parseReconciliationCsv(extractedText, kind);
      kind = extraction.kind;
    }
    if (extraction.rows.length > 10000) throw badRequest('Use CSV exports with at most 10,000 rows per file.');
    const id = this.repository.saveEvidence(sessionId, { kind, filename: safeFilename, mimeType, content,
      sha256: crypto.createHash('sha256').update(content).digest('hex'), extractedText, extraction });
    return this.repository.getEvidence(sessionId, id);
  }
  review(sessionId, evidenceId, input) {
    const original = this.repository.getEvidence(sessionId, evidenceId);
    const review = validateEvidenceReview(input, original.kind);
    if (review.useDocument !== false) {
      const originalKeys = original.extraction.rows.map(row => row.key);
      if (originalKeys.some(key => !review.rows.some(row => row.key === key))) throw badRequest('Keep every original row in the review. Exclude a row with a reason instead of deleting it.');
      for (const row of review.rows) {
        const source = original.extraction.rows.find(item => item.key === row.key);
        row.sourceRow = source?.sourceRow ?? row.sourceRow ?? 'manual';
      }
    }
    this.repository.saveReview(sessionId, evidenceId, review);
    return this.repository.getSession(sessionId);
  }
  async run(sessionId, anchorDate, decisions) {
    if (this.running.has(sessionId)) throw Object.assign(new Error('This reconciliation is already running.'), { status: 409 });
    this.running.add(sessionId);
    try {
      let session = this.repository.getSession(sessionId);
      if (!session.evidence.length) throw badRequest('Upload evidence first.');
      if (decisions != null) {
        if (!Array.isArray(decisions) || decisions.length > 10000) throw badRequest('Manual evidence matches must be an array of at most 10,000 decisions.');
        if (JSON.stringify(decisions) !== JSON.stringify(session.decisions)) {
          this.repository.saveDecisions(sessionId, decisions); session = this.repository.getSession(sessionId);
        }
      }
      // Run on a derived view. Only explicit edits create a saved review.
      const evidence = session.evidence.map(file => {
        if (file.review) return file;
        const capture = file.filename.match(/\d{4}-\d{2}-\d{2}/)?.[0];
        const rows = file.extraction.rows.map(row => {
          if (file.kind === 'pending') return { ...row, date: row.date || (validEvidenceDate(capture) ? capture : anchorDate),
            relevant: Boolean(row.description && row.amountCents), exclusionReason: 'Unreadable screenshot row' };
          if (file.kind === 'venmo') {
            const source = row.amountCents < 0 ? row.fundingSource : row.destination;
            const relevant = !row.issue && Boolean(row.amountCents && source) && !/venmo balance/i.test(source)
              && /^complete(d)?$/i.test(row.status);
            return { ...row, relevant, exclusionReason: relevant ? '' : row.issue || 'No completed external payment' };
          }
          return { ...row, exclusionReason: row.issue || (row.relevant ? '' : 'Zero amount') };
        });
        return { ...file, review: { ...file.extraction, rows, useDocument: true } };
      });
      const included = evidence.filter(file => file.review.useDocument !== false);
      const bank = included.filter(file => file.kind === 'capital_one');
      const suffixes = new Set(bank.flatMap(file => file.review.rows.map(row => row.accountSuffix).filter(Boolean)));
      const dates = included.flatMap(file => file.kind === 'capital_one' ? [file.review.coverageStart, file.review.coverageEnd]
        : file.review.rows.filter(row => row.relevant).map(row => row.date)).filter(Boolean).sort();
      const startDate = dates[0] || anchorDate;
      const endDate = dates.at(-1) || anchorDate;
      const queriedRange = { startDate: addDays(startDate, -5), endDate: addDays(endDate, 5), paddingDays: 5 };
      const [manualAccounts, plaidAccounts, tags, raw] = await Promise.all([
        this.lunchMoney.getManualAccounts(), this.lunchMoney.getPlaidAccounts(), this.lunchMoney.getTags(),
        this.lunchMoney.getAllRawTransactions({ start_date: queriedRange.startDate, end_date: queriedRange.endDate,
          include_metadata: true, include_children: true, include_group_children: true, include_split_parents: true }),
      ]);
      const account = [...manualAccounts, ...plaidAccounts].find(item => item.key === session.accountKey);
      if (!account) throw badRequest('This session account is no longer available in Lunch Money.');
      const entries = this.clearances.list(session.accountKey);
      const snapshot = reconciliationLedger(raw, session.accountKey, new Map(tags.map(tag => [Number(tag.id), tag.name])), entries);
      if (suffixes.size > 1) snapshot.limitations.push('The bank exports contain multiple account numbers. Check the selected account.');
      for (const file of included.filter(file => file.kind === 'venmo' && !file.reviewedAt)) {
        for (const row of file.review.rows.filter(row => row.relevant)) {
          const source = row.amountCents < 0 ? row.fundingSource : row.destination;
          const suffix = source.match(/(\d{4})$/)?.[1];
          if (suffix && suffixes.size && /checking|savings/i.test(source) && !suffixes.has(suffix)) {
            row.relevant = false;
            row.exclusionReason = 'Different bank account number';
          }
        }
      }
      if (!bank.some(file => file.review.rows.some(row => row.relevant))) snapshot.limitations.push('No usable posted bank rows. Only supporting evidence can be checked.');
      for (const file of included.filter(file => file.kind !== 'capital_one')) {
        if (!file.review.noRelevantRows && !file.review.rows.some(row => row.relevant)) snapshot.limitations.push(`${file.filename} provided no usable supporting rows. ${file.extraction.warnings.join(' ')}`);
      }
      for (const file of bank) {
        for (const row of file.review.rows.filter(row => !row.relevant && (row.issue || row.amountCents))) {
          snapshot.limitations.push(`Excluded bank transaction in ${file.filename}, line ${row.sourceRow}: ${row.exclusionReason}. This prevents a full-coverage verdict.`);
        }
      }
      const result = reconcileEvidence({ evidence, transactions: snapshot.transactions, account, anchorDate, queriedRange,
        clearanceRegister: buildClearanceRegister(entries, snapshot.transactions, queriedRange), limitations: snapshot.limitations, decisions: session.decisions });
      result.sourceSnapshot = { uniqueRawRecordCount: snapshot.uniqueRawCount, accountingRecordCount: snapshot.transactions.length,
        structuralRecords: snapshot.structural, allLunchMoneyPagesRead: true, splitAndGroupPolicy: 'Split parents once; grouped bank transactions individually; structural containers excluded.' };
      const runId = this.repository.saveRun(sessionId, session.revision, result);
      return { ...this.repository.getSession(sessionId), completedRunId: runId };
    } finally { this.running.delete(sessionId); }
  }
}

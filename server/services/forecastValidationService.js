import { identity } from '../domain/forecastBaseline.js';
import { getDateInTimezone } from '../domain/periods.js';
import { getDatabase, withTransaction } from '../db/database.js';

export function getForecastValidation(accountKey) {
  return getDatabase().prepare(`SELECT verified_at AS verifiedAt, saved_at AS savedAt,
    json_extract(baseline_json, '$.day') AS baselineDay, working_balance_cents AS workingBalanceCents, evidence_reason AS reason
    FROM forecast_validations WHERE account_key=? ORDER BY id DESC LIMIT 1`).get(accountKey) || null;
}
export function recordForecastValidation({ accountKey, verifiedAt, workingBalanceCents, reason, confirmedReconciled }, baseline = null, approval = null) {
  const time = Date.parse(verifiedAt);
  if (!/^plaid:\d+$/.test(accountKey || '') || !Number.isFinite(time) ||
      !/(Z|[+-]\d\d:\d\d)$/.test(verifiedAt) || time > Date.now() ||
      !Number.isSafeInteger(workingBalanceCents) || confirmedReconciled !== true ||
      typeof reason !== 'string' || !reason.trim() || reason.length > 4000) {
    throw Object.assign(new Error('Account, timestamp with timezone, exact working balance in cents, explicit reconciliation confirmation and evidence reason are required.'), { status: 400 });
  }
  return withTransaction(() => {
    approval?.check();
    const previous = getForecastValidation(accountKey);
    if (previous && time < Date.parse(previous.verifiedAt)) throw Object.assign(new Error('A newer validation already exists.'), { status: 409 });
    if (previous && time === Date.parse(previous.verifiedAt)) {
      if (previous.workingBalanceCents !== workingBalanceCents || previous.reason !== reason.trim()) {
        throw Object.assign(new Error('Conflicting validation at this time.'), { status: 409 });
      }
      return { ...previous, accountKey, affectsBalance: Boolean(previous.baselineDay) };
    }
    getDatabase().prepare(`INSERT INTO forecast_validations(account_key,verified_at,saved_at,working_balance_cents,evidence_reason,baseline_json,approved_by,oauth_grant_id)
      VALUES(?,?,?,?,?,?,?,?)`).run(accountKey, verifiedAt, new Date().toISOString(), workingBalanceCents, reason.trim(), baseline && JSON.stringify(baseline),
        approval?.name ?? null, approval?.grantId ?? null);
    if (approval) getDatabase().prepare('INSERT INTO fm_events(name,event,created) VALUES(?,?,?)')
      .run(approval.name, 'Approved OAuth checkpoint for ' + accountKey, Date.now());
    return { ...getForecastValidation(accountKey), accountKey, affectsBalance: Boolean(baseline) };
  });
}

export function loadBaseline(key) {
  const row = getDatabase().prepare('SELECT baseline_json FROM forecast_validations WHERE account_key=? ORDER BY id DESC LIMIT 1').get(key);
  return row?.baseline_json ? JSON.parse(row.baseline_json) : null;
}

export async function captureBaseline(input, service, approval = null) {
  const { accountKey, verifiedAt, startDate, included } = input;
  const day = getDateInTimezone(new Date(verifiedAt), service.settingsRepository.get('timezone') || 'UTC');
  if (startDate > day || Date.parse(day) - Date.parse(startDate) > 366 * 86400000) throw Error('Invalid evidence range.');
  const rows = (await service.getTransactions(startDate, day, day))
    .filter(t => t.accountKey === accountKey && t.date >= startDate && t.date <= day).map(identity);
  const expected = new Map(included.map(([id, cents]) => [id, cents]));
  if (!rows.length || rows.length !== expected.size || included.length !== expected.size ||
      new Set(rows.map(r => r.id)).size !== rows.length || rows.some(r => expected.get(r.id) !== r.cents)) {
    throw Error('The live LM register differs from the reconciled IDs or amounts. Recheck before saving.');
  }
  return recordForecastValidation(input, { start: startDate, day, rows }, approval);
}

import { decodeBaseline } from "../db/checkpointStorage.js";
import { identity } from '../domain/forecastBaseline.js';
import { getDateInTimezone } from '../domain/periods.js';
import { getDatabase, withTransaction } from '../db/database.js';

export function getForecastValidation(accountKey) {
  const result = getDatabase().prepare(`SELECT verified_at AS verifiedAt, saved_at AS savedAt,
    json_extract(baseline_json, '$.day') AS baselineDay, working_balance_cents AS workingBalanceCents, evidence_reason AS reason
    FROM forecast_validations WHERE account_key=? ORDER BY id DESC LIMIT 1`).get(accountKey);
  if (!result) return null;
  const base = loadBaseline(accountKey);
  return { ...result, accountKey, resolvedFuture: base?.resolvedFuture || [], verifiedFuture: base?.verifiedFuture || [],
    verifiedFutureNetCents: (base?.verifiedFuture || []).reduce((sum, row) => sum + row.cents, 0) };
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
      const saved = loadBaseline(accountKey);
      const signature = data => JSON.stringify([data?.start, data?.day,
        data?.rows.map(row => [row.id, row.date, row.cents]).sort(), data?.verifiedFuture || [], data?.resolvedFuture || []]);
      if (signature(saved) !== signature(baseline) || previous.workingBalanceCents !== workingBalanceCents || previous.reason !== reason.trim()) {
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
  return row?.baseline_json ? decodeBaseline(row.baseline_json) : null;
}

export async function captureBaseline(input, service, approval = null) {
  const { accountKey, verifiedAt, startDate, included } = input;
  const day = getDateInTimezone(new Date(verifiedAt), service.settingsRepository.get('timezone') || 'UTC');
  if (startDate > day || Date.parse(day) - Date.parse(startDate) > 366 * 86400000) throw Error('Invalid evidence range.');
  const verifiedFuture = input.verifiedFuture ?? [];
  let end = day;
  let net = 0;
  for (const item of verifiedFuture) {
    net += item.cents;
    if (!/^\d+$/.test(item.id) || typeof item.id !== 'string' || !Number.isSafeInteger(item.cents) ||
        !Number.isSafeInteger(net) || !item.cents || item.alreadyIncluded !== true ||
        !['pending', 'posted'].includes(item.bankStatus) || typeof item.evidence !== 'string' || !item.evidence.trim() ||
        !/^\d{4}-\d{2}-\d{2}$/.test(item.date) || item.date <= day ||
        !Number.isFinite(Date.parse(item.date)) || new Date(item.date).toISOString().slice(0,10) !== item.date ||
        Date.parse(item.date) - Date.parse(day) > 366 * 86400000) {
      throw Error('Future inclusion requires a later LM date within 366 days, signed cents and explicit bank evidence.');
    }
    if (item.date > end) end = item.date;
  }
  const previous = loadBaseline(accountKey);
  const previousTime = getForecastValidation(accountKey)?.verifiedAt;
  for (const prior of previous?.verifiedFuture || []) if (prior.date > end) end = prior.date;
  const live = (await service.getTransactions(startDate, end, day))
    .filter(t => t.accountKey === accountKey && t.date >= startDate && t.date <= end);
  const rows = live.filter(t => t.date <= day).map(identity);
  const expected = new Map(included.map(([id, cents]) => [id, cents]));
  if (!rows.length || rows.length !== expected.size || included.length !== expected.size ||
      new Set(rows.map(r => r.id)).size !== rows.length || rows.some(r => expected.get(r.id) !== r.cents)) {
    throw Error('The live LM register differs from the reconciled IDs or amounts. Recheck before saving.');
  }
  for (const item of verifiedFuture) {
    const matches = live.filter(t => String(t.transactionId) === item.id);
    const t = matches[0];
    if (expected.has(item.id) || matches.length !== 1 || t.date !== item.date ||
        identity(t).cents !== item.cents || t.type === 'recurring-projected') {
      throw Error('Duplicate or mismatched verified future LM transaction. Reconcile again.');
    }
    expected.set(item.id, item.cents);
    rows.push({ ...identity(t), early: item.bankStatus, outstanding: t.balanceTreatment === 'unreflected',
      description: t.description });
  }
  const resolvedFuture = input.resolvedFuture ?? [];
  const resolved = new Set();
  const used = new Set();
  const byId = new Map(rows.map(row => [row.id, row]));
  // Repeating an identical approved request must be idempotent even after the
  // resolved ID has left the active register.
  if (previousTime !== getForecastValidation(accountKey)?.verifiedAt) throw Error('Checkpoint changed during verification. Reconcile again.');
  const retry = Date.parse(previousTime) === Date.parse(verifiedAt);
  if (!retry) {
    for (const resolution of resolvedFuture) {
      const { id, outcome, replacementId, evidence } = resolution;
      const prior = previous?.rows.find(row => row.id === id && row.early);
      if (!prior || prior.date < startDate || resolved.has(id) || live.some(t => String(t.transactionId) === id) ||
          !evidence?.trim() || !['reversed', 'replaced'].includes(outcome)) {
        throw Error('Resolution requires a missing prior exception and independent evidence.');
      }
      resolved.add(id);
      if (outcome === 'reversed' && replacementId != null) throw Error('A reversal cannot specify a replacement.');
      if (outcome === 'replaced') {
        const next = byId.get(replacementId);
        if (!next || used.has(next.id) || previous.rows.some(row => row.id === next.id) ||
            Math.sign(next.cents) !== Math.sign(prior.cents) ||
            (next.recurringId != null && prior.recurringId != null && next.recurringId !== prior.recurringId)) {
          throw Error('Provide a distinct, reconciled replacement with matching direction and occurrence.');
        }
        used.add(next.id);
        next.recurringId ??= prior.recurringId;
        next.recurringDate = prior.recurringDate ?? prior.date;
      }
    }
    for (const prior of previous?.rows || []) {
      const next = byId.get(prior.id);
      if (prior.early && prior.date >= startDate && !next && !resolved.has(prior.id)) {
        throw Error('Reverify the previously included future transaction or resolve it before saving.');
      }
      if (next && (prior.early || prior.recurringDate)) {
        next.recurringId ??= prior.recurringId;
        next.recurringDate = prior.recurringDate ?? prior.date;
      }
    }
  }
  return recordForecastValidation(input, { start: startDate, day, rows, verifiedFuture, resolvedFuture }, approval);
}

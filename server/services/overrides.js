import { getDatabase, withTransaction } from '../db/database.js';
import { addDays, getDateInTimezone } from '../domain/periods.js';
import { matchOccurrences } from '../../src/recurringMatch.js';

export function reject(message, status = 409) {
  throw Object.assign(new Error(message), { status });
}

export function versions(key, history = false) {
  const db = getDatabase();
  return db.prepare(`SELECT revision, payload, changed_at FROM recurring_override_versions
    WHERE (? IS NULL OR account_key = ?) ${history ? '' : 'AND revision IN (SELECT max(revision) FROM recurring_override_versions GROUP BY account_key, occurrence)'}
    ORDER BY revision DESC`).all(key ?? null, key ?? null)
    .map(row => ({ ...JSON.parse(row.payload), revision: row.revision, changedAt: row.changed_at }));
}

export function append(row, automatic = false) {
  return withTransaction(db => {
    const latest = db.prepare('SELECT max(revision) AS rev FROM recurring_override_versions WHERE account_key=? AND occurrence=?')
      .get(row.accountKey, row.id).rev ?? 0;
    if (latest !== row.revision) {
      if (automatic) return;
      reject('Override changed. Refresh before editing.');
    }
    const { lastInsertRowid } = db.prepare('INSERT INTO recurring_override_versions(account_key, occurrence, payload) VALUES (?,?,?)')
      .run(row.accountKey, row.id, JSON.stringify(row));
    return { ...row, revision: Number(lastInsertRowid) };
  });
}

export const todayFor = lm => getDateInTimezone(new Date(), lm.settingsRepository.get('timezone') || 'UTC');
export const cadence = item => JSON.stringify(item.recurrence ?? item.schedule ?? [item.cadence, item.granularity, item.quantity]);
const cents = e => Math.round(e.amount * 100);
export const effective = row => row.skip ? 0 : row.amountCents ?? row.currentCents ?? row.originalCents;
export function summary(row) {
  const type = row.skip ? 'Skip' : row.date && row.amountCents != null ? 'Combined' : row.date ? 'Date' : 'Amount';
  return { ...row, type, effectiveDate: row.date || row.originalDate, effectiveCents: effective(row),
    differenceCents: effective(row) - (row.currentCents ?? row.originalCents) };
}

export function linkPayments(item, rows, actuals, account) {
  const belongs = a => account ? a.accountKey === account : rows.some(r => r.accountKey === a.accountKey);
  const matches = item.matches || item;
  const dates = [...new Set([...rows.map(r => r.originalDate),...(matches.expected_occurrence_dates || matches.occurrences || []).map(x => x.date || x),
    ...(matches.missing_transaction_dates || matches.missing_dates_within_range || [])])].map(date => ({ date }));
  const payments = (matches.found_transactions || matches.transactions_within_range || []).map(p => {
    const transactionId = p.transaction_id ?? p.id;
    const actual = actuals.find(a => belongs(a) && a.transactionId != null && String(a.transactionId) === String(transactionId));
    return { transactionId, date: actual?.date ?? p.date, recurringDate: p.date,
      amountCents: actual ? cents(actual) : p.amount == null ? null : -Math.round(Number(p.to_base ?? p.amount) * 100) };
  });
  for (const a of actuals) {
    if (String(a.recurringId) === String(item.id) && belongs(a) &&
        !payments.some(p => String(p.transactionId) === String(a.transactionId))) {
      payments.push({ transactionId: a.transactionId, date: a.date, amountCents: cents(a) });
    }
  }
  const linked = matchOccurrences(dates, payments);
  const used = new Set(linked.values());
  const moved = rows.filter(r => r.date && !dates.some(d => d.date === r.originalDate && linked.has(d)))
    .map(row => ({ date: row.date, row }));
  const secondary = matchOccurrences(moved, payments.filter(p => !used.has(p)));
  // LM can report the posting date instead of the scheduled date. After
  // nearby and moved matches, pair only an unambiguous same-month remainder.
  // Never use this fallback for a date LM explicitly lists as missing.
  const missing = new Set(matches.missing_transaction_dates || matches.missing_dates_within_range || []);
  const expected = new Set((matches.expected_occurrence_dates || matches.occurrences || []).map(x => x.date || x));
  const settled = new Set([...secondary.keys()].map(o => o.row.originalDate));
  const taken = new Set([...used, ...secondary.values()].map(p => String(p.transactionId)));
  const unmatched = dates.filter(d => !linked.has(d) && !settled.has(d.date) && expected.has(d.date) && !missing.has(d.date));
  for (const month of new Set(unmatched.map(d => d.date.slice(0,7)))) {
    const due = unmatched.filter(d => d.date.startsWith(month));
    if (due.length !== 1) continue;
    const candidates = payments.filter(p => p.transactionId != null && !taken.has(String(p.transactionId)) &&
      (p.recurringDate || p.date)?.startsWith(month));
    if (candidates.length === 1) {
      linked.set(due[0], candidates[0]);
      taken.add(String(candidates[0].transactionId));
    }
  }
  return { dates, linked, secondary, moved, payments };
}

// Associate payments once against the original schedule before considering moved dates.
export function applyOverrides(lm, items, events, records, actuals, today, persist) {
  const status = [];
  const applied = new Map();
  for (const item of items) {
    const rows = records.filter(r => String(item.id) === String(r.recurringId));
    if (!rows.length) continue;
    const occurrences = lm.normalizeRecurringOccurrences(item);
    const { dates, linked, secondary, moved } = linkPayments(item, rows, actuals);
    for (const row of rows) {
      const occurrence = occurrences.find(o => o.accountKey === row.accountKey && o.date === row.originalDate);
      const event = events.find(e => e.accountKey === row.accountKey && e.id === row.id);
      const actual = linked.get(dates.find(d => d.date === row.originalDate)) || secondary.get(moved.find(d => d.row === row));
      const identity = occurrence || (actual && occurrences.find(o => o.accountKey === row.accountKey &&
        o.transactionId != null && String(o.transactionId) === String(actual.transactionId)));
      const valid = identity && cadence(item) === row.cadence && Math.sign(cents(identity)) === Math.sign(row.originalCents);
      // A changed schedule needs explicit review. Never silently reactivate a suspended edit.
      const state = !valid ? 'Needs Review' : actual ? 'Resolved' : row.status !== 'Active' ? 'Needs Review' :
        !event || (row.amountCents != null && cents(event) !== row.originalCents) ? 'Needs Review' : 'Active';
      const next = { ...row, status: state, actual: valid ? actual : undefined, currentCents: occurrence ? cents(occurrence) : row.originalCents };
      status.push(next);
      if (event && state !== 'Needs Review') applied.set(event, next);
    }
  }
  for (const row of records) if (!status.some(s => s.revision === row.revision)) status.push({ ...row, status: 'Needs Review' });
  for (const row of status) {
    const old = records.find(r => r.revision === row.revision);
    if (persist && (old.status !== row.status || JSON.stringify(old.actual) !== JSON.stringify(row.actual) ||
        old.currentCents !== row.currentCents)) Object.assign(row, append(row, true));
  }
  const consumed = new Map();
  for (const row of status) {
    if (row.actual?.transactionId == null) continue;
    const key = row.accountKey + '/' + row.recurringId;
    if (!consumed.has(key)) consumed.set(key, []);
    consumed.get(key).push(row.actual.transactionId);
  }
  const adjusted = events.flatMap(original => {
    const ids = consumed.get(original.accountKey + '/' + original.recurringId);
    const e = ids ? { ...original, foundTransactionIds:[...new Set([...original.foundTransactionIds,...ids])] } : original;
    const row = applied.get(original);
    if (!row) return [e];
    if (row.skip || row.status === 'Resolved') return [];
    return [{ ...e, date: row.date || e.date, amount: effective(row) / 100, originalDate: e.date,
      originalCents: cents(e), overrideRevision: row.revision, description: e.description + ' (override)' }];
  });
  return { events: adjusted, status: status.map(r => ({ ...summary(r), overdue: r.status === 'Active' && !r.skip && (r.date || r.originalDate) < today })) };
}

export async function manageOverrides(lm, op, input) {
  const { accountKey, id, revision } = input;
  const today = todayFor(lm);
  const all = versions(accountKey);
  const old = all.find(r => r.id === id);
  if (op === 'reset') {
    if (!old || old.status === 'Reset' || old.status === 'Resolved') reject('No editable override.');
    return summary(append({ ...old, revision, status: 'Reset' }));
  }
  if (op === 'history') return { rows: versions(accountKey, true).filter(r => !id || r.id === id).map(summary) };
  const end = addDays(today, 366);
  const data = await lm.getRecurringData(today, end, { forecast: true, inspect: accountKey, persist: false });
  const eligible = data.originals.filter(e => e.accountKey === accountKey && e.date >= today && e.date <= end &&
    !data.status.some(r => r.id === e.id && r.status === 'Resolved'))
    .map(e => ({ id: e.id, accountKey, recurringId: e.recurringId, name: e.description,
      description: e.recurringDescription, note: e.note, originalDate: e.date,
      originalCents: cents(e), cadence: e.cadence, revision: all.find(r => r.id === e.id)?.revision ?? 0 }));
  if (op === 'list') {
    const filter = r => input.recurringId == null || String(r.recurringId) === String(input.recurringId);
    return { today, end, eligible: eligible.filter(filter), rows: [...data.status, ...all.filter(r =>
      !data.status.some(s => s.id === r.id)).map(summary)].filter(filter) };
  }
  const source = eligible.find(r => r.id === id);
  if (!source || source.revision !== revision || source.originalCents !== input.expectedCents) reject('Occurrence changed or fulfilled. Refresh and review it.');
  if (op === 'create' && old && old.status !== 'Reset') reject('Edit the existing override.');
  if (op === 'update' && (!old || ['Reset','Resolved'].includes(old.status))) reject('No editable override.');
  const date = input.date && input.date !== source.originalDate ? input.date : null;
  const amountCents = input.amountCents != null && input.amountCents !== source.originalCents ? input.amountCents : null;
  if (date && (date < today || date > end)) reject('Choose a date within the next 366 days.', 400);
  if (amountCents != null && Math.sign(amountCents) !== Math.sign(source.originalCents)) reject('Keep the original income or expense direction.', 400);
  if (input.skip ? date || amountCents != null : !date && amountCents == null) reject('Change the amount or date, or select skip alone.', 400);
  if (op === 'update' && old.cadence !== source.cadence) reject('Schedule changed. Reset and select a new occurrence.');
  const row = { ...source, currentCents: source.originalCents, date, amountCents, skip: !!input.skip, reason: input.reason || '', status: 'Active' };
  if (op === 'preview') {
    const previous = data.status.find(r => r.id === id && r.status === 'Active');
    const movements = new Map();
    const add = (d, n) => movements.set(d, (movements.get(d) || 0) + n);
    add(previous?.effectiveDate || source.originalDate, -(previous?.effectiveCents ?? source.originalCents));
    add(date || source.originalDate, effective(row));
    let delta = 0;
    return { ...summary(row), changes: [...movements].sort(([a],[b]) => a.localeCompare(b)).map(([day, n]) =>
      ({ date: day, deltaCents: delta += n })) };
  }
  return summary(append(row));
}

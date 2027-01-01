import { addDays } from '../domain/periods.js';
import { todayFor, linkPayments, versions } from './overrides.js';

function totals(rows) {
  const result = {};
  for (const key of ['expected','actual','remaining']) {
    const amounts = rows.map(r => r[key + 'Cents']).filter(Number.isFinite);
    const income = amounts.reduce((sum,n) => sum + Math.max(n,0),0);
    const expenses = amounts.reduce((sum,n) => sum - Math.min(n,0),0);
    result[key] = { income, expenses, net:income-expenses };
  }
  result.projectedNet = result.actual.net + result.remaining.net;
  result.incomplete = rows.some(r => r.status === 'Needs Review' || (r.actual && r.actualCents == null));
  return result;
}

export async function recurringMonth(lm, { accountKey, month }) {
  const today = todayFor(lm);
  month ??= today.slice(0,7);
  const start = month + '-01';
  const last = new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).toISOString().slice(0,10);
  const end = addDays(today,366);
  const { items, occurrences, actuals, events, status } = await lm.getRecurringData(
    addDays(start,-3),addDays(last,3),{ forecast:true, inspect:accountKey, persist:false, monthly:true });
  const latest = new Map(versions(accountKey).map(r => [r.id,r]));
  const transactions = new Map(actuals.filter(a => a.accountKey === accountKey).map(a => [String(a.transactionId),a]));
  const rows = [];
  const seen = new Set();
  for (const item of items) {
    const group = occurrences.filter(o => o.accountKey === accountKey && o.recurringId === item.id);
    if (!group.length) continue;
    const edits = status.filter(r => r.recurringId === item.id);
    // A settled move may leave only the posting date in LM's occurrence list.
    // Keep the original identity so the linked payment appears in the moved month.
    for (const edit of edits) {
      if (edit.status === 'Resolved' && !group.some(o => o.date === edit.originalDate)) {
        group.push({ ...group[0], date:edit.originalDate, amount:edit.currentCents / 100, status:'expected' });
      }
    }
    const { linked, secondary, payments } = linkPayments(item,edits,actuals,accountKey);
    const byDate = new Map([...linked].map(([o,p]) => [o.date,p]));
    for (const [o,p] of secondary) byDate.set(o.row.originalDate,p);
    // LM also returns the posting day. Don't create another occurrence on that date.
    const matched = new Set(byDate.values());
    for (const p of payments) {
      if (!matched.has(p) && p.recurringDate && !byDate.has(p.recurringDate)) byDate.set(p.recurringDate,p);
    }
    const m = item.matches || item;
    const expected = new Set((m.expected_occurrence_dates || m.occurrences || []).map(v => v.date || v));
    for (const o of group) {
      const id = 'recurring:' + item.id + ':' + o.date;
      const edit = edits.find(r => r.id === id);
      const actual = byDate.get(o.date);
      if (o.status === 'matched' && !expected.has(o.date) && !actual && !edit) continue;
      seen.add(id);
      const review = edit?.status === 'Needs Review';
      const date = review ? o.date : edit?.effectiveDate || o.date;
      if (!date.startsWith(month)) continue;
      const tx = actual && transactions.get(String(actual.transactionId));
      const originalCents = Math.round(o.amount * 100);
      const skipped = !review && edit?.skip && !actual;
      const expectedCents = skipped ? 0 : review || actual && edit?.skip ? originalCents : edit?.effectiveCents ?? originalCents;
      const pending = tx?.type === 'pending' || (tx?.type === 'actual' && tx.balanceTreatment === 'unreflected' &&
        ['manual','api'].includes(tx.lunchMoneySource?.toLowerCase()));
      const state = review ? 'Needs Review' : actual ?
        (pending ? 'Pending' : tx?.type === 'future' || actual.date > today ? 'Scheduled' :
          tx?.type === 'actual' ? 'Posted' : 'Linked') :
        skipped ? 'Skipped' : date < today ? 'Overdue' : 'Upcoming';
      const future = actual && actual.date > today;
      const editable = !actual && !review && o.date >= today && o.date <= end &&
        events.some(e => e.accountKey === accountKey && e.id === id);
      rows.push({ id, accountKey, recurringId:item.id, name:o.description, description:item.description?.trim(),
        originalDate:o.date, originalCents, date, expectedCents, status:state, actual,
        actualCents:future ? null : actual?.amountCents ?? null,
        remainingCents:future ? actual.amountCents ?? expectedCents : actual ? 0 : expectedCents,
        editable, revision:latest.get(id)?.revision ?? 0, override:edit });
    }
  }
  for (const r of status) {
    if (!seen.has(r.id) && r.originalDate.startsWith(month) && r.status === 'Needs Review') {
      rows.push({ id:r.id, accountKey, name:r.name, description:r.description, date:r.originalDate,
        originalDate:r.originalDate, originalCents:r.originalCents, status:r.status, override:r, revision:r.revision });
    }
  }
  rows.sort((a,b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  return { accountKey, month, today, end, rows, totals:totals(rows) };
}

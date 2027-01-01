import { projectOperationalFunds, rollUpFundProjection } from '../domain/operationalFunds.js';
import { createHash, randomUUID } from 'node:crypto';
import { calculateForecast, loadForecast } from './forecastService.js';
import { reject, todayFor, versions } from './overrides.js';
import { OperationalFundRepository } from '../repositories/operationalFundRepository.js';
import { OperationalFundService } from './operationalFundService.js';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const cents = n => Math.round(n * 100);
const lifecycle = f => f.archivedAt ? 'archived' : !f.active ? 'disabled' : f.purchasedOn ? 'purchased' : 'active';
const cache = new Map();
const cursors = new Map();
function pin(store, value) {
  const now = Date.now();
  for (const [id, entry] of store) if (entry.expires <= now) store.delete(id);
  if (store.size >= 48) store.delete(store.keys().next().value);
  const id = randomUUID();
  store.set(id, { ...value, expires: now + 300000 });
  setTimeout(() => store.delete(id),300000).unref();
  return id;
}

export function inventory(rows, query, principal) {
  const { accountKey, cursor, limit = 50, ...filter } = query;
  const configRevision = digest(rows);
  const binding = digest([principal, accountKey, configRevision, filter]);
  const page = cursors.get(cursor);
  if (cursor && (page?.binding !== binding || page.expires <= Date.now())) reject('Stale cursor. Restart the inventory.');
  const start = page?.offset || 0;
  const selected = rows.find(row => row.id === filter.fundId);
  if (filter.fundId && !selected) reject('Unknown fund.', 404);
  const matching = rows.filter(f => (!filter.status || lifecycle(f) === filter.status) &&
    (!filter.parentId || f.parentId === filter.parentId) &&
    (!selected || (filter.includeChildren !== false && f.parentId === selected.id)));
  const funds = matching.slice(start, start + limit).map(f => {
    const { id, parentId, name, active, archivedAt, fundType } = f;
    return { ...(filter.detail === 'full' || selected ? f : { id, parentId, name, active, archivedAt, fundType }), status: lifecycle(f) };
  });
  return { accountKey, schemaVersion: 1, configRevision, ...(selected ? { configuration: selected, children: funds } : { funds }),
    total: matching.length, returned: funds.length,
    nextCursor: start + limit < matching.length ? pin(cursors, { binding, offset: start + limit }) : null };
}

export const daily = projection => projection.dailyBalances.map(d => ({
  date: d.date, ledgerCents: cents(d.ledgerBalance), reservedCents: cents(d.reservedOperationalFunds),
  availableCents: cents(d.availableBalance),
}));
const low = (days, field) => days.reduce((a,b) => a[field] <= b[field] ? a : b);
const summary = days => ({ firstClose: days[0], ending: days.at(-1), lowestAvailable: low(days,'availableCents'), lowestLedger: low(days,'ledgerCents') });

export function breaches(days, field, threshold) {
  const intervals = [];
  let current;
  for (const day of days) {
    if (day[field] >= threshold) {
      if (current) current.recovery = day.date;
      current = null;
    } else {
      if (!current) {
        current = { first: day.date, trough: day, recovery: null };
        intervals.push(current);
      }
      if (day[field] < current.trough[field]) current.trough = day;
      current.gapCents = threshold - current.trough[field];
    }
  }
  return intervals;
}

export function simulate(input, changes) {
  const events = [...input.recurringEvents];
  const extra = [];
  const allocations = new Map();
  const used = new Set();
  for (const change of changes) {
    if (change.date && (change.date <= input.anchorDate || change.date > input.projectionEndDate)) reject('Choose a future date within the run.', 400);
    if (change.type === 'allocation') {
      const fund = input.fundInputs?.funds.find(f => f.id === change.fundId);
      if (!fund || fund.allocationMode !== 'scheduled' || allocations.has(fund.id) ||
        change.from <= input.anchorDate || change.through > input.projectionEndDate || change.from > change.through ||
        (fund.openingCapCents != null && change.amountCents > fund.openingCapCents)) reject('Invalid fund or allocation window.',400);
      allocations.set(fund.id, change);
    } else if (change.type === 'cash') {
      extra.push({ date: change.date, accountKey: input.accountKey, amount: change.amountCents / 100, type: 'future', description: 'Scenario' });
    } else {
      const index = events.findIndex(e => e.id === change.id && e.accountKey === input.accountKey && e.date > input.anchorDate);
      if (index < 0 || used.has(change.id)) reject('Unknown or conflicting occurrence.', 400);
      used.add(change.id);
      if (change.type === 'skip') events.splice(index, 1);
      else {
        if (change.amountCents != null && Math.sign(change.amountCents) !== Math.sign(events[index].amount)) reject('Use skip or preserve payment direction.',400);
        events[index] = { ...events[index], date: change.date ?? events[index].date,
        amount: change.amountCents == null ? events[index].amount : change.amountCents / 100 };
      }
    }
  }
  let fundProjection = input.fundProjection;
  if (allocations.size) {
    const funds = input.fundInputs.funds.map(f => ({ ...f, scenarioAllocation:allocations.get(f.id) }));
    fundProjection = rollUpFundProjection(projectOperationalFunds({ ...input.fundInputs, funds }), funds);
  }
  return calculateForecast({ ...input, recurringEvents: events, fundProjection }, extra).projection;
}

function trace(projection) {
  const rows = projection.eventDecisions.map(e => ({
    id: e.id ?? e.transactionId, date: e.date, originalDate: e.originalDate, source: e.type, description: e.description, recurringId:e.recurringId,
    revision: e.overrideRevision, treatment: e.modelTreatment, amountCents: cents(e.amount),
    effectCents: ['opening','projected'].includes(e.modelTreatment) ? cents(e.amount) : 0,
  }));
  for (const day of projection.dailyBalances) {
    for (const r of day.operationalFundAnnotations || []) rows.push({ date: day.date, source: 'allocation',
      fundId: r.sourceFundId ?? r.fundId, description: r.sourceFundName ?? r.name, effectCents: -r.allocationCents });
    for (const r of day.operationalFundDrawdowns || []) rows.push({ date: day.date, source: 'drawdown',
      fundId: r.sourceFundId ?? r.fundId, description: r.sourceFundName ?? r.name, effectCents: r.coveredCents - r.restoredCents });
  }
  return rows;
}

function balances(day, fundId, own) {
  const root = day.operationalFunds.find(f => f.id === fundId);
  const item = root || day.operationalFunds.flatMap(f => f.children || []).find(f => f.id === fundId);
  if (!item) return { date: day.date, available: false };
  const children = own ? item.children || [] : [];
  const ids = new Set([fundId, ...(own ? [] : (item.children || []).map(c => c.id))]);
  const included = r => ids.has(r.sourceFundId ?? r.fundId);
  const remainingCents = item.ownRemainingCents != null && own ? item.ownRemainingCents : item.remainingCents;
  return { date: day.date, remainingCents, reservedCents: item.projectedReserveCents - children.reduce((n,c) => n + c.projectedReserveCents,0),
    targetGapCents: item.targetCents == null ? null : Math.max(0,item.targetCents - (item.ownRemainingCents ?? remainingCents)),
    funding: (day.operationalFundAnnotations || []).filter(included), drawdowns: day.operationalFundDrawdowns.filter(included) };
}

export async function forecastRead(name, q, principal, lm, repo = new OperationalFundRepository()) {
  if (!principal) reject('Authorization required.',403);
  const timezone = lm.settingsRepository.get('timezone') || 'UTC';
  if (name === 'list_forecast_accounts') {
    const accounts = (await Promise.all([lm.getManualAccounts(), lm.getPlaidAccounts()])).flat();
    return { timezone, accounts: accounts.map(a => ({ accountKey:a.key, name:a.name, currency:a.currency ?? null,
      baselineEligible:a.key.startsWith('plaid:') })) };
  }
  const { accountKey, fundId } = q;
  const rows = repo.listByAccount(accountKey, { includeDisabled:true }).sort((a,b) => a.id-b.id);
  if (name === 'list_funds' || name === 'get_fund_configuration') return inventory(rows,q,principal);
  if (fundId && !rows.some(f => f.id === fundId)) reject('Unknown fund.',404);
  const revision = digest(rows);
  const anchor = todayFor(lm);
  const latest = () => versions(accountKey)[0]?.revision ?? 0;
  const overrideRevision = latest();
  let runId = q.runId;
  if (!runId) {
    const input = await loadForecast(lm, new OperationalFundService(repo,lm),accountKey,anchor,false);
    if (digest(repo.listByAccount(accountKey).sort((a,b) => a.id-b.id)) !== revision) reject('Configuration changed. Refresh.');
    const { projection } = calculateForecast(input);
    if (latest() !== overrideRevision) reject('Overrides changed. Refresh.');
    runId = pin(cache,{ principal, input, revision, overrideRevision, timezone, projection, computedAt:new Date().toISOString() });
  }
  const run = cache.get(runId);
  if (!run || run.principal !== principal || run.input.accountKey !== accountKey || run.revision !== revision || run.timezone !== timezone || run.overrideRevision !== overrideRevision ||
      run.input.anchorDate !== anchor || run.expires <= Date.now()) reject('Stale run. Request a new forecast.');
  const { input, projection } = run;
  const from = q.from || anchor;
  const through = q.through || input.projectionEndDate;
  if (from < anchor || through > input.projectionEndDate || through < from) reject('Range outside six-month forecast.',400);
  const within = r => r.date >= from && r.date <= through;
  const days = daily(projection).filter(within);
  const meta = { runId, accountKey, timezone, anchor, through, from, horizon: input.projectionEndDate, engineVersion: 2,
    computedAt:run.computedAt, dataAsOf:input.account.lastUpdated, currency: input.account.currency ?? null, configRevision:revision, overrideRevision,
    openingSource: input.account.baseline ? 'verified' : 'synced', baselineEligible: accountKey.startsWith('plaid:'),
    warnings: [...(input.account.baseline?.issues || []), ...(input.uncertain ? ['Review ledger'] : [])] };
  if (name === 'get_forecast') return { ...meta, ...summary(days),
    validation: { verifiedAt:input.account.baseline?.verifiedAt ?? null, baselineDay:input.account.baseline?.day ?? null, uncertain:input.uncertain },
    openingLedgerCents: from === anchor ?
    cents(projection.openingBalance.ledgerBalance) : daily(projection).filter(d => d.date < from).at(-1).ledgerCents,
    ...(q.detail === 'daily' && { days }) };
  if (name === 'run_forecast_scenario') {
    const eligible = new Set(projection.eventDecisions.filter(e => e.type === 'recurring-projected' &&
      e.modelTreatment === 'projected' && e.date > anchor).map(e => e.id));
    if (q.changes.some(change => change.id && !eligible.has(change.id))) reject('Occurrence unavailable in this run.',400);
    const scenario = simulate(input,q.changes);
    const changed = daily(scenario);
    const fundDeltas = q.changes.filter(c => c.type === 'allocation').map(({fundId}) => ({
      fundId, endingDeltaCents: balances(scenario.dailyBalances.at(-1),fundId,true).reservedCents -
        balances(projection.dailyBalances.at(-1),fundId,true).reservedCents,
    }));
    const deltas = changed.map((d,i) => ({ date:d.date, deltaCents:d.availableCents - days[i].availableCents }));
    return { ...meta, base:summary(days), scenario:summary(changed), changes:q.changes, deltas, fundDeltas,
      firstAffected:deltas.find(d => d.deltaCents)?.date ?? null, endingDeltaCents:deltas.at(-1).deltaCents,
      baseShortfalls:breaches(days,'availableCents',0), scenarioShortfalls:breaches(changed,'availableCents',0) };
  }
  if (name === 'get_fund_projection') {
    const series = projection.dailyBalances.filter(within).map(d => balances(d,fundId,q.scope === 'own'));
    return { ...meta, fundId, scope:q.scope, targetReached:series.find(d => d.targetGapCents === 0)?.date ?? null, days:series };
  }
  if (name === 'get_fund_reservations') {
    const day = projection.dailyBalances.find(d => d.date === from);
    const states = projection.operationalFunds.flatMap(f => [f,...(f.children || [])]);
    return { ...meta, date:from, totalCents:days[0].reservedCents, funds:rows.filter(f => !fundId || f.id === fundId).map(f => {
      const state = states.find(s => s.id === f.id);
      return { fundId:f.id, parentId:f.parentId, name:f.name, status:lifecycle(f), own:balances(day,f.id,true), combined:balances(day,f.id,false),
        ...(state && from === anchor && { allocationCents:state.allocationCents, carryInCents:state.carryInCents,
          activity:state.transactions.filter(t => !t.fundId || t.fundId === f.id).map(t => ({ id:t.transactionId, date:t.date, amountCents:cents(t.amount), excluded:t.excluded })) }) };
    }) };
  }
  const events = trace(projection).filter(r => (within(r) || (from === anchor && r.treatment === 'opening')) &&
    (!fundId || r.fundId === fundId) && (!q.source || q.source === r.source) && (!q.status || q.status === r.treatment) &&
    (!q.direction || (q.direction === 'in' ? r.effectCents > 0 : r.effectCents < 0)));
  if (name === 'find_cash_flow_shortfalls') return { ...meta, basis:q.basis, thresholdCents:q.thresholdCents,
    intervals:breaches(days,q.basis + 'Cents',q.thresholdCents).map(i => ({ ...i, drivers:events.filter(e => e.date >= i.first && e.date <= i.trough.date && e.effectCents < 0) })) };
  if (name === 'explain_forecast') return { ...meta, days,
    opening: { startingCashCents: input.account.baseline?.workingBalanceCents ?? cents(input.account.balance),
      adjustmentCents:cents(projection.openingBalance.adjustmentTotal), ledgerCents:cents(projection.openingBalance.ledgerBalance) },
    events:events.filter(e => !q.eventId || String(e.id) === q.eventId) };
  if (name === 'list_forecast_assumptions') return { ...meta, assumptions: [
    { owner:'FM', rule:'hold scheduled allocations in full', editable:false },
    { owner:'LM', rule:'missing recurring occurrences', editable:false },
    { owner:'FM', rule:'occurrence exceptions', editable:true },
  ], funds:rows.map(f => ({ fundId:f.id, allocationCents:f.allocationCents, monthlyAmounts:f.monthlyAmounts, rolloverMode:f.rolloverMode, openingCapCents:f.openingCapCents })) };
  return { ...meta, events };
}

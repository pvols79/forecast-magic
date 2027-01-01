import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createFinancialAuditMcpServer, createFinancialAuditWriteMcpServer } from '../mcp/financialAuditMcp.js';
import { closeDatabase, configureDatabase, getDatabase } from '../db/database.js';
import { runMigrations } from '../db/migrate.js';
import { OperationalFundRepository } from '../repositories/operationalFundRepository.js';
import { LunchMoneyService } from './lunchMoneyService.js';
import { execute } from './forecastOperations.js';
import { versions } from './overrides.js';
import { projectCashFlow } from '../../src/projection.js';
import { applyOperationalFunds } from '../../src/availableToSpend.js';
import { daily } from './forecastRead.js';

const accountKey = 'plaid:1';
const actor = { id:'admin', read:true, write:true, accounts:[accountKey] };
const anchor = '2026-12-20';
const dates = ['2027-01-01','2027-02-01','2027-03-01'];
const account = { key:accountKey, balance:1000, currency:'USD', lastUpdated:anchor + 'T00:00:00Z' };
const lm = new LunchMoneyService({ get:() => 'UTC' });
const repo = new OperationalFundRepository();
const call = (name,input = {},user = actor) => execute(name,{accountKey,...input},user,lm);
const change = { id:'recurring:7:2027-01-01', revision:0, expectedCents:-2500, date:'2026-12-31', amountCents:-4000 };
const load = (end = '2027-03-31') => lm.getRecurringData(anchor,end,{forecast:true});
const writes = () => getDatabase().prepare('SELECT total_changes() AS n').get().n;
let item, actuals;
beforeEach(() => {
  configureDatabase(':memory:'); runMigrations();
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(new Date(anchor+'T12:00:00Z'));
  item = { id:7, recurrence:{ cadence:'monthly' }, transaction_criteria:{plaid_account_id:1, amount:25, payee:'Utility'},
    matches:{ expected_occurrence_dates:dates, missing_transaction_dates:dates, found_transactions:[] } };
  actuals = [];
  lm.get = vi.fn(async path => {
    if (path !== '/recurring') throw Error('Unexpected upstream request');
    return { recurring:[item] };
  });
  lm.getTransactions = async () => actuals;
  lm.getPlaidAccounts = async () => [account];
});
afterEach(() => { vi.useRealTimers(); closeDatabase(); });

it('previews across a year without writes, edits one occurrence and retains reset history', async () => {
  const before = writes();
  expect((await call('preview_override',change)).changes).toEqual([
    {date:'2026-12-31',deltaCents:-4000},{date:dates[0],deltaCents:-1500}]);
  expect(writes()).toBe(before);
  const saved = await call('create_override',change);
  expect((await load('2026-12-31')).events.map(e=>[e.date,e.amount])).toEqual([['2026-12-31',-40]]);
  await expect(call('create_override',change)).rejects.toThrow();
  const edited = await call('update_override',{...change, revision:saved.revision, date:undefined});
  await call('create_override',{id:'recurring:7:'+dates[1], expectedCents:-2500, revision:0,skip:true});
  expect((await load()).events.map(e=>[e.date,e.amount])).toEqual([[dates[0],-40],[dates[2],-25]]);
  await call('reset_override',{id:change.id,revision:edited.revision});
  expect((await load()).events.map(e=>e.amount)).toEqual([-25,-25]);
  expect((await call('get_override_history',{id:change.id})).rows.map(r=>r.status)).toEqual(['Reset','Active','Active']);
});

it('inherits changed pay for a date-only exception and suspends on cadence or account drift', async () => {
  item.transaction_criteria.amount = -200;
  await call('create_override',{...change,amountCents:undefined,expectedCents:20000});
  item.transaction_criteria.amount = -250;
  expect((await load()).events[0]).toMatchObject({ date:change.date, amount:250 });
  item.recurrence.cadence = 'weekly';
  expect((await load()).events[0].date).toBe(dates[0]);
  expect(versions(accountKey)[0].status).toBe('Needs Review');
  item.transaction_criteria.plaid_account_id = 2;
  expect((await load()).events[0].accountKey).toBe('plaid:2');
  item.active = false;
  expect((await load()).events).toHaveLength(0);
});

it('keeps overdue overrides outstanding until a linked actual replaces the forecast once', async () => {
  await call('create_override',change);
  vi.setSystemTime(new Date('2027-01-03T00:00:00Z'));
  expect((await call('list_overrides')).rows[0].overdue).toBe(true);
  actuals.push({ accountKey, transactionId:42, recurringId:7, date:'2026-12-31', amount:-42, type:'actual' });
  item.matches.found_transactions.push({date:'2026-12-31', transaction_id:42});
  expect((await load()).events.map(e=>e.date)).toEqual(dates.slice(1));
  expect(versions(accountKey)[0]).toMatchObject({status:'Resolved',actual:{transactionId:42,amountCents:-4200}});
});

it('pins a six-month forecast, agrees with the dashboard and simulates without writes', async () => {
  await call('create_override',change);
  const before = writes();
  const run = await call('get_forecast',{detail:'daily'});
  const dashboard = projectCashFlow([account],(await lm.getRecurringData(anchor,run.horizon,{forecast:true,persist:false})).events,
    accountKey,6,{anchorDate:anchor});
  expect(run.days).toEqual(daily(applyOperationalFunds(dashboard)));
  expect(run.ending.availableCents).toBe(91000);
  const args = {runId:run.runId,changes:[]};
  const empty = await call('run_forecast_scenario',args);
  expect(empty.scenario).toEqual(empty.base);
  expect((await call('run_forecast_scenario',{...args,changes:[{type:'cash',date:'2026-12-25',amountCents:-60000}]})).endingDeltaCents).toBe(-60000);
  expect(writes()).toBe(before);
  await expect(call('get_forecast',{runId:run.runId},{...actor,id:'other'})).rejects.toThrow('Stale');
});

it('lists complete offline families, rejects stale cursors and counts children once', async () => {
  const make = (name, amount, extra={}) => repo.create({ accountKey, name, fundType:'sinking', allocationMode:'manual',
    initialBalanceCents:amount, periodType:'all-time', allocationCents:0,...extra });
  const root = make('Savings',4000);
  const child = make('One',1500,{parentId:root.id});
  make('Two',2500,{parentId:root.id});
  make('Zero',0);
  make('Disabled',0,{active:false});
  const old = make('Old',0);
  make('Old child',0,{parentId:old.id});
  repo.archive(old.id);
  let cursor, first;
  const rows = [];
  do {
    const result = await call('list_funds',{detail:'full',limit:1,cursor});
    cursor = result.nextCursor;
    first ||= cursor;
    rows.push(...result.funds);
  } while (cursor);
  expect(rows).toHaveLength(7);
  expect((await call('get_fund_configuration',{fundId:child.id})).configuration).toEqual(child);
  expect(lm.get).not.toHaveBeenCalled();
  const run = await call('get_forecast');
  const report = await call('get_fund_reservations',{runId:run.runId,fundId:root.id});
  expect(report.funds[0]).toMatchObject({own:{reservedCents:4000},combined:{reservedCents:8000}});
  expect(run.firstClose.availableCents).toBe(92000);
  repo.update(child.id,{name:'Renamed'});
  await expect(call('list_funds',{limit:1,detail:'full',cursor:first})).rejects.toThrow('Stale');
  await expect(call('get_fund_configuration',{accountKey:'plaid:2',fundId:child.id})).rejects.toThrow('Permission');
});

it('isolates read and write MCP catalogs and serves offline inventory via SDK', async () => {
  for (const write of [false,true]) {
    const server = (write ? createFinancialAuditWriteMcpServer : createFinancialAuditMcpServer)({
      forecastActor:{...actor,read:!write,write} });
    const client = new Client({name:'fixture',version:'1'});
    const [a,b] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(b); await client.connect(a);
      const names = (await client.listTools()).tools.map(t=>t.name);
      expect(names.includes('create_override')).toBe(write);
      expect(names.includes('get_forecast')).toBe(!write);
      expect(names.includes('get_recurring_month')).toBe(!write);
      if (!write) expect((await client.callTool({name:'list_funds',arguments:{accountKey}})).structuredContent.total).toBe(0);
    } finally { await client.close(); await server.close(); }
  }
});

it('recomputes a temporary child allocation without changing the parent or writing allocations', async () => {
  const root = repo.create({ accountKey, name:'Parent', fundType:'sinking', allocationMode:'manual',
    periodType:'all-time', initialBalanceCents:4000, allocationCents:0 });
  const child = repo.create({ accountKey, parentId:root.id, name:'Child', fundType:'sinking',
    allocationMode:'scheduled', periodType:'monthly', anchorDay:1, initialBalanceCents:1500,
    createdOn:'2026-12-01', allocationCents:2500 });
  const before = writes();
  const run = await call('get_forecast');
  const result = await call('run_forecast_scenario',{ runId:run.runId, changes:[{
    type:'allocation',fundId:child.id,from:'2027-01-01',through:'2027-01-31',amountCents:5000 }] });
  expect(result.endingDeltaCents).toBe(-2500);
  expect(result.fundDeltas[0].endingDeltaCents).toBe(2500);
  expect((await call('get_forecast',{runId:run.runId})).ending).toEqual(run.ending);
  expect(writes()).toBe(before);
});

it('keeps two moved occurrences distinct and rejects financial direction flips', async () => {
  await expect(call('create_override',{...change,amountCents:100})).rejects.toThrow('direction');
  await call('create_override',{...change,date:dates[1]});
  await call('create_override',{...change,id:'recurring:7:'+dates[1],date:dates[2],amountCents:-4200});
  expect((await load()).events.map(e=>e.amount)).toEqual([-40,-42,-25]);
  item.transaction_criteria.amount=45;
  expect((await load()).events.map(e=>e.amount)).toEqual([-45,-45,-45]);
  expect(versions(accountKey).map(r=>r.status)).toEqual(['Needs Review','Needs Review']);
});

it('keeps moved payments resolved on repeated reads when the actual arrives on its new date', async () => {
  await call('create_override',{...change,date:'2027-01-20'});
  actuals.push({accountKey,transactionId:89,recurringId:7,date:'2027-01-20',amount:-49,type:'future'});
  for (let i=0;i<2;i++) expect((await load()).events.map(e=>e.date)).toEqual(dates.slice(1));
  expect(versions(accountKey)[0].actual.amountCents).toBe(-4900);
});

it('serves the shared configuration over admin HTTP and rejects household requests', async () => {
  const { default: express } = await import('express');
  const { forecastRoutes } = await import('../routes/forecastRoutes.js');
  const app = express();
  app.use((req,res,next) => { req.isAdmin = req.get('X-Fixture') === 'admin'; next(); });
  app.use('/api/v2',forecastRoutes());
  const server = app.listen(0,'127.0.0.1');
  await new Promise(resolve => server.once('listening',resolve));
  try {
    const root = 'http://127.0.0.1:' + server.address().port + '/api/v2';
    const headers = { 'X-Fixture':'admin' };
    const url = root + '/funds?accountKey=plaid:1';
    expect([401,403]).toContain((await fetch(url)).status);
    expect(await (await fetch(url,{headers})).json()).toEqual(await call('list_funds'));
    const schema = await (await fetch(root + '/contracts',{headers})).json();
    expect(schema.preview_override.write).toBe(false);
    expect(schema.update_override.write).toBe(true);
  } finally { server.close(); }
});

it('retains the verified balance through override edits and subsequent pending settlement', async () => {
  const { captureBaseline, loadBaseline } = await import('./forecastValidationService.js');
  const pending = { accountKey, date:anchor, amount:-20, transactionId:51, type:'pending',
    description:'Test purchase', lunchMoneySource:'plaid', isPending:true, bankId:'hold' };
  actuals.push(pending);
  await captureBaseline({ accountKey, startDate:anchor, verifiedAt:anchor+'T09:00:00Z',
    workingBalanceCents:98000, reason:'Fixture bank statement', confirmedReconciled:true, included:[['51',-2000]] },lm);
  const before = loadBaseline(accountKey);
  await call('create_override',change);
  expect((await call('get_forecast')).firstClose.ledgerCents).toBe(98000);
  actuals = [{ ...pending, transactionId:52, bankId:'posted',pendingId:'hold',isPending:false,type:'actual',amount:-22 }];
  expect((await call('get_forecast')).firstClose.ledgerCents).toBe(97800);
  expect(loadBaseline(accountKey)).toEqual(before);
});

it('surfaces complete stored fields even when zero or disabled', async () => {
  const f = repo.create({accountKey,name:'Fuel',allocationMode:'scheduled',periodType:'weekly',
    allocationCents:1000, fundType:'operating', rolloverMode:'full', monthlyAmounts:{'12':0}, active:false});
  const result = await call('list_funds',{detail:'full'});
  const expected = ('id archivedAt archivedOn archivedWithParentId archivedRemainingCents parentId occasionDate purchasedOn ' +
    'carryoverResets adjustments accountKey name fundType allocationMode scheduleStartedOn scheduleDays removedAllocationPeriods ' +
    'monthlyAmounts allocationCents initialBalanceCents periodType weeklyStartDay anchorMonth anchorDay rolloverMode ' +
    'accumulationCapCents openingCapCents rolloverCapCents allocationEndDate targetCents householdVisible active createdOn ' +
    'predictivePlanning includePriorSpending createdAt updatedAt categoryIds tagIds matchMode excludedTransactionIds').split(' ');
  expect(Object.keys(f).sort()).toEqual(expected.sort());
  expect(result.funds[0]).toEqual({...f,status:'disabled'});
  expect(result.funds[0]).toMatchObject({active:false,monthlyAmounts:{'12':0},targetCents:null});
});

it('distinguishes recurring schedules with the same payee by their Lunch Money notes', async () => {
  lm.get.mockResolvedValue({ recurring: [
    { ...item, overrides: { notes: '  Home  ' } },
    { ...item, id:8, notes:'Cabin' },
    { ...item, id:9, notes:' ' },
  ] });
  const { eligible } = await call('list_overrides');
  expect(eligible.filter(e => e.originalDate === dates[0]).map(e => [e.recurringId,e.name,e.note]))
    .toEqual([[7,'Utility','Home'],[8,'Utility','Cabin'],[9,'Utility',null]]);
});

it('keeps recurring descriptions separate from the payee even with empty notes', async () => {
  lm.get.mockResolvedValue({ recurring: [
    { ...item, description:' Home ', notes:'' },
    { ...item, id:8, description:'Cabin', notes:'' },
    { ...item, id:9, description:' ', notes:'Other' },
  ] });
  const { eligible } = await call('list_overrides');
  expect(eligible.filter(e => e.originalDate === dates[0]).map(e => [e.recurringId,e.name,e.description]))
    .toEqual([[7,'Utility','Home'],[8,'Utility','Cabin'],[9,'Utility',null]]);
});

const monthView = month => call('get_recurring_month',{month});
it('moves one occurrence between months, preserves neighbors and restores the original', async () => {
  const saved = await call('create_override',change);
  const before = writes();
  const dec = await monthView();
  expect(dec.month).toBe('2026-12');
  expect(dec.rows).toMatchObject([{ date:'2026-12-31',originalDate:dates[0],expectedCents:-4000,editable:true }]);
  expect(dec.totals.projectedNet).toBe(-4000);
  expect((await monthView('2027-01')).rows).toHaveLength(0);
  expect((await monthView('2027-02')).rows).toMatchObject([{expectedCents:-2500}]);
  expect(writes()).toBe(before);
  await call('reset_override',{id:change.id,revision:saved.revision});
  expect((await monthView('2027-01')).rows).toMatchObject([{originalDate:dates[0],expectedCents:-2500,editable:true}]);
  expect((await monthView()).rows).toHaveLength(0);
});

it('shows posted and pending matches once, protects them and separates scheduled income', async () => {
  const days = ['2026-12-01','2026-12-08','2026-12-15','2026-12-22'];
  item.matches = { expected_occurrence_dates:days, missing_transaction_dates:days.slice(1),
    found_transactions:[{date:'2026-12-02',transaction_id:10}] };
  item.description = 'Home';
  actuals = [
    { type:'actual', date:'2026-12-02',transactionId:10,amount:-24 },
    { type:'pending', date:days[1],transactionId:11,amount:-22 },
    { type:'future', date:days[3],transactionId:12,amount:100 },
    { type:'actual', date:days[2],transactionId:13,amount:-20,accountKey:'plaid:2' },
  ].map(a => ({accountKey,recurringId:7,...a}));
  const result = await monthView();
  expect(result.rows.map(r=>r.status)).toEqual(['Posted','Pending','Overdue','Scheduled']);
  expect(result.rows.every(r=>!r.editable && r.description==='Home')).toBe(true);
  expect(result.totals.actual.expenses).toBe(4600);
  expect(result.totals.remaining.income).toBe(10000);
  expect(result.totals.projectedNet).toBe(2900);
  await expect(monthView('2026-13')).rejects.toThrow('Invalid');
});

it('shows skipped items without reserving money and suspends conflicting edits', async () => {
  const saved = await call('create_override',{id:change.id,revision:0,expectedCents:-2500,skip:true});
  const result = await monthView('2027-01');
  expect(result.rows[0].status).toBe('Skipped');
  expect(result.totals.projectedNet).toBe(0);
  await call('update_override',{...change,date:undefined,revision:saved.revision});
  item.transaction_criteria.amount = 27;
  const review = await monthView('2027-01');
  expect(review.rows[0].status).toBe('Needs Review');
  expect(review.totals.projectedNet).toBe(-2700);
});

it('retains the original identity after a moved payment settles on its new date', async () => {
  await call('create_override',change);
  vi.setSystemTime(new Date('2027-01-03T12:00:00Z'));
  item.matches = {expected_occurrence_dates:dates.slice(1),missing_transaction_dates:dates.slice(1),
    found_transactions:[{date:change.date,transaction_id:54}]};
  actuals = [{transactionId:54, date:change.date, amount:-40, accountKey, recurringId:7,type:'actual'}];
  expect((await monthView('2026-12')).rows).toMatchObject([
    {id:change.id,originalDate:dates[0],date:change.date,status:'Posted',actualCents:-4000,editable:false},
  ]);
  expect((await monthView('2027-01')).rows).toHaveLength(0);
});

it('pairs early variable bills and late payments without duplicating posting days or stealing January', async () => {
  vi.setSystemTime(new Date('2026-12-31T12:00:00Z'));
  const schedule = (id,payee,amount,expected,found) => ({
    ...item, id, transaction_criteria:{plaid_account_id:1,payee,amount},
    matches:{expected_occurrence_dates:expected,missing_transaction_dates:[],
      found_transactions:found.map(([date,transaction_id])=>({date,transaction_id}))},
  });
  lm.get.mockResolvedValue({recurring:[
    schedule(1,'Mortgage',2043.79,['2026-12-01','2027-01-01'],[['2026-12-11',11],['2026-12-31',31]]),
    schedule(2,'Utility',200,['2026-12-20'],[['2026-12-15',15]]),
    schedule(3,'Utility',1.25,['2026-12-19'],[['2026-12-15',16]]),
  ]});
  actuals = [[1,11,11,-2043.79],[1,31,31,-2043.79],[2,15,15,-173.33],[3,16,15,-1.25]]
    .map(([recurringId,transactionId,day,amount])=>({accountKey,recurringId,transactionId,
      date:'2026-12-'+day,amount,type:'actual',lunchMoneySource:day===31?'manual':'plaid',
      balanceTreatment:day===31?'unreflected':'included'}));
  const dec = await monthView();
  expect(dec.rows.map(r=>[r.date,r.actual?.transactionId,r.status])).toEqual([
    ['2026-12-01',11,'Posted'],['2026-12-19',16,'Posted'],['2026-12-20',15,'Posted']]);
  expect(dec.totals.remaining.expenses).toBe(0);
  expect(dec.totals.actual.expenses).toBe(221837);
  expect(dec.totals.expected.expenses).toBe(224504);
  expect((await monthView('2027-01')).rows).toMatchObject([{status:'Pending',actual:{transactionId:31}}]);
});

it('does not clear an explicitly missing payment with a distant link or guess between two links', async () => {
  item.matches = {expected_occurrence_dates:['2026-12-01'],missing_transaction_dates:['2026-12-01'],
    found_transactions:[{date:'2026-12-11',transaction_id:11}]};
  expect((await monthView()).rows[0].status).toBe('Overdue');
  item.matches.missing_transaction_dates = [];
  item.matches.found_transactions.push({date:'2026-12-12',transaction_id:12});
  expect((await monthView()).rows[0].status).toBe('Overdue');
});

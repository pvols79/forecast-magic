import { recurringMonth } from './recurringMonth.js';
import { z } from 'zod';
import { forecastRead } from './forecastRead.js';
import { manageOverrides, reject } from './overrides.js';
import { LunchMoneyService } from './lunchMoneyService.js';

const accountKey = z.string().regex(/^(manual|plaid):\d+$/);
const fundId = z.coerce.number().int().positive();
const date = z.iso.date();
const money = z.number().int().min(-100000000000).max(100000000000);
const id = z.string().min(1).max(180);
const revision = z.number().int().nonnegative();
const optional = field => field.optional();
const range = { accountKey, runId: optional(z.uuid()), from: optional(date), through: optional(date) };
const page = { accountKey, limit: optional(z.coerce.number().int().min(1).max(100)), cursor: optional(z.uuid()) };
const patch = { accountKey, id, revision, expectedCents: money, date: optional(date), amountCents: optional(money),
  reason: optional(z.string().trim().max(500)), skip: optional(z.boolean()) };
const change = z.discriminatedUnion('type', [
  z.strictObject({ type:z.literal('allocation'), fundId, from:date, through:date, amountCents:money.nonnegative() }),
  z.strictObject({ type:z.literal('cash'), date, amountCents:money }),
  z.strictObject({ type:z.literal('move'), id, date }),
  z.strictObject({ type:z.literal('resize'), id, amountCents:money }),
  z.strictObject({ type:z.literal('skip'), id }),
]);
const op = (path, fields, description, action, method = 'get') => ({
  path, schema:z.strictObject(fields), description, action, method, write:['create','update','reset'].includes(action),
});
export const operations = {
  list_forecast_accounts:op('/forecast-accounts',{},'List available accounts and baseline eligibility.'),
  get_forecast:op('/forecast',{ ...range, detail:optional(z.enum(['summary','daily'])) },'Start here for cash questions. Six-month forecast in signed cents. Reuse runId for five minutes.'),
  list_forecast_events:op('/forecast/events',{ ...range, source:optional(id), status:optional(id), direction:optional(z.enum(['in','out'])), fundId:optional(fundId) },'List opening and future decisions for this run.'),
  list_funds:op('/funds',{ ...page, parentId:optional(fundId), status:optional(z.enum(['active','disabled','archived','purchased'])),detail:optional(z.enum(['summary','full'])) },'List all funds and subfunds including inactive ones. Use full and follow every cursor for all settings.'),
  get_fund_configuration:op('/funds/:fundId/configuration',{ ...page, fundId, includeChildren:optional(z.union([z.boolean(),z.stringbool()])) },'Read stored rules, adjustments, exclusions and children independently of live data.'),
  get_fund_reservations:op('/forecast/reservations',{ ...range, fundId:optional(fundId) },'Read reserves on from date or today. Parent combined totals already include children.'),
  get_fund_projection:op('/funds/:fundId/projection',{ ...range, fundId, scope:z.enum(['own','combined']).default('own') },'Inspect daily holds and contributions by fund.'),
  find_cash_flow_shortfalls:op('/forecast/shortfalls',{ ...range, thresholdCents:z.coerce.number().int().default(0), basis:z.enum(['ledger','available']).default('available') },'Find consecutive closing balances strictly below threshold. Null recovery means none in range.'),
  explain_forecast:op('/forecast/explanation',{ ...range, eventId:optional(id), fundId:optional(fundId) },'Explain daily balances and contributing decisions.'),
  list_forecast_assumptions:op('/forecast/assumptions',{ accountKey, runId:optional(z.uuid()) },'Read funding rules and their owners.'),
  run_forecast_scenario:op('/forecast/scenarios',{ accountKey, runId:z.uuid(), changes:z.array(change).max(25) },'Simulate cash or one-time recurring changes on a pinned forecast without saving.',null,'post'),
  get_recurring_month:op('/recurring/month',{ accountKey, month:optional(z.string().regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/)) },'Read one effective recurring month (YYYY-MM), including linked payments, skips, overrides and totals.','month'),
  list_overrides:op('/overrides',{ accountKey, recurringId:optional(z.coerce.number().int()) },'List overrides, review flags and eligible future occurrences.','list'),
  get_override_history:op('/overrides/history',{ accountKey, id:optional(id) },'Read prior versions and resolution evidence.','history'),
  preview_override:op('/overrides/preview',patch,'Preview balance changes versus current forecast in signed cents.','preview','post'),
  create_override:op('/overrides',patch,'Save one forecast exception only on explicit user request.','create','post'),
  update_override:op('/overrides',patch,'Replace an override by occurrence ID and current revision.','update','put'),
  reset_override:op('/overrides/reset',{ accountKey,id,revision },'Restore the LM expectation and retain history.','reset','post'),
};

export async function execute(name, raw, actor, lm = new LunchMoneyService()) {
  const operation = operations[name];
  if (!actor?.id || !(operation.write ? actor.write : actor.read)) reject('Permission denied.',403);
  const parsed = operation.schema.safeParse(raw);
  if (!parsed.success) reject('Invalid forecast input. Check dates, IDs and signed integer cents.',400);
  const input = parsed.data;
  if (input.accountKey && actor.accounts && !actor.accounts.includes(input.accountKey)) reject('Permission denied.',403);
  if (operation.action === 'month') return recurringMonth(lm,input);
  if (operation.action) return manageOverrides(lm,operation.action,input);
  const result = await forecastRead(name,input,actor.id,lm);
  if (result.accounts && actor.accounts) result.accounts = result.accounts.filter(a => actor.accounts.includes(a.accountKey));
  return result;
}

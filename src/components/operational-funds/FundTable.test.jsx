import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChakraProvider } from '@chakra-ui/react';
import { fundGroups, fundSchedule, nextAllocation } from './fundSchedule';
import FundTable, { FundSummary } from './FundTable';
import { FundOverview } from './FundInspector';

const root = { id: 1, name: 'Christmas', active: true, fundType: 'sinking', allocationMode: 'manual' };
const gifts = { ...root, id: 2, name: 'Gifts', parentId: 1, allocationMode: 'scheduled', periodType: 'monthly' };
const food = { ...gifts, id: 3, name: 'Food' };
const funds = [root, gifts, food];
const annotation = (fund, allocationCents) => ({
  fundId: 1, name: root.name, sourceFundId: fund.id, sourceFundName: fund.name, allocationCents,
});
const days = [
  { date: '2026-12-28', reservedOperationalFunds: 1250, operationalFundAnnotations: [annotation(gifts, 900)] },
  { date: '2026-12-30', operationalFundAnnotations: [annotation(food, 0)] },
  { date: '2027-01-05', operationalFundAnnotations: [annotation(gifts, 15000)] },
  { date: '2027-01-08', operationalFundAnnotations: [annotation(food, 2500)] },
  { date: '2027-01-27', operationalFundAnnotations: [annotation(root, 5000)] },
  { date: '2027-01-28', operationalFundAnnotations: [annotation(food, 2500)] },
];

it('uses the next positive date per source and counts tomorrow through day 30 once', () => {
  const schedule = fundSchedule(days);
  expect(schedule.total).toBe(22500);
  expect(nextAllocation(schedule.forFund(1))).toMatchObject({ date: '2027-01-05', amount: 15000 });
  expect(nextAllocation(schedule.forFund(1, true)).amount).toBe(5000);
  expect(nextAllocation(schedule.forFund(3)).date).toBe('2027-01-08');
  expect(nextAllocation(schedule.forFund(99))).toBeNull();
  expect(fundSchedule([])).toBeNull();
});

it('combines only contributions on the same date', () => {
  const schedule = fundSchedule([days[0], {date: '2027-01-05', operationalFundAnnotations:
    [annotation(gifts, 15000), annotation(food, 2500)]}, days[4]]);
  expect(nextAllocation(schedule.forFund(1)).amount).toBe(17500);
  expect(nextAllocation(schedule.forFund(2)).amount).toBe(15000);
});

it('keeps independently archived children separate from a later parent snapshot', () => {
  const archived = funds.map(f => ({...f, archivedAt: '2026-12-20'}));
  archived[1].archivedWithParentId = root.id;
  expect(fundGroups(archived, true)).toEqual([
    {root: archived[0], children: [archived[1]]}, {root: archived[2], children: []},
  ]);
  expect(fundGroups(archived, false)).toEqual([]);
});

it('renders the account and parent totals, unassigned share and exact next allocation', () => {
  const states = new Map([[1, {remainingCents: 125000, ownRemainingCents: 15000}],
    [2, {remainingCents: 80000}], [3, {remainingCents: 30000}]]);
  const schedule = fundSchedule(days);
  const html = renderToStaticMarkup(<ChakraProvider>
    <FundSummary days={days} schedule={schedule}/>
    <FundTable groups={fundGroups(funds, false)} states={states} selectedId={1} schedule={schedule}/>
    <FundOverview fund={root} state={states.get(1)} members={funds} states={states} entries={schedule.forFund(1)}/>
  </ChakraProvider>);
  for (const text of ['$1,250.00', '$225.00', 'Unassigned', 'Christmas / Gifts', 'Jan 5, 2027', '+$150.00']) expect(html).toContain(text);
  expect(html).not.toContain('+$175.00');
});

it('separates the actual operating reserve from the next scheduled hold', () => {
  const fund = { id: 5, name: 'Dining', fundType: 'operating' };
  const state = { periodStart: '2026-12-27', periodEnd: '2027-01-02', allocationCents: 20000,
    carryInCents: 54957, remainingCents: 65984 };
  const entries = [{ date: '2027-01-03', name: 'Dining', owner: 5, allocationCents: 20000,
    carryInCents: 60000, resultingRemainingCents: 80000 }];
  const html = renderToStaticMarkup(<ChakraProvider>
    <FundOverview fund={fund} state={state} members={[fund]} entries={entries} />
  </ChakraProvider>);
  for (const text of ['$549.57', '-$89.73', '$659.84', '+$200.00']) expect(html).toContain(text);
  expect(html).not.toContain('$800.00');
});

it('shows the lowest available amount after holds in the first 90 days', () => {
  const forecast = [{ date: '2027-01-01', availableBalance: 100 }, { date: '2027-04-01', availableBalance: -20 },
    { date: '2027-04-02', availableBalance: -40 }];
  const html = renderToStaticMarkup(<ChakraProvider><FundSummary days={forecast} /></ChakraProvider>);
  expect(html).toContain('-$20.00');
  expect(html).not.toContain('-$40.00');
});

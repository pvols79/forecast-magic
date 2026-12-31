import { suggestPlan, previewHolds } from './predictivePlanning';
import { useState } from 'react';
import { Box, Button, Heading, HStack, Select, Stack, Text } from '@chakra-ui/react';
import { getApiErrorMessage, getFundRegister } from '../../backendApi';
import { dateText, money } from './FundTable';
import { goalPlan, spendingHistory } from './planningCalculations';

function SpendingPanel({ fund, today }) {
  const [count, setCount] = useState(13);
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = async () => {
    setBusy(true);
    setError('');
    setRows(null);
    try { setRows(await getFundRegister(fund.id)); }
    catch (err) { setError(getApiErrorMessage(err)); }
    finally { setBusy(false); }
  };
  const periods = rows ? spendingHistory(fund, today, rows, count) : [];
  const average = Math.round(periods.reduce((sum, p) => sum + p.net, 0) / (periods.length || 1));
  const over = periods.filter(p => p.net > p.hold).length;
  return <Stack spacing={2}>
    <Heading size="sm">Spending history</Heading>
    <HStack>
      <Select size="sm" aria-label="Completed periods" value={count} onChange={e => setCount(Number(e.target.value))}>
        {[4, 8, 13, 26, 52].map(n => <option key={n} value={n}>Last {n} periods</option>)}
      </Select>
      <Button size="sm" flexShrink={0} isLoading={busy} onClick={load}>{rows ? 'Refresh' : 'Review spending'}</Button>
    </HStack>
    {error && <Text role="alert">{error}</Text>}
    {rows && !periods.length && <Text>No complete periods available yet.</Text>}
    {!!periods.length && <>
      <Text fontWeight="semibold">{money(average)} average net spending · {periods.length} complete periods</Text>
      <Text>{over} of {periods.length} exceeded your current plan. Highest net spending was {money(Math.max(...periods.map(p => p.net)))}.</Text>
      <Text fontSize="sm">Includes matching posted and pending spending less deposits and refunds, including periods with no spending. Excludes subfunds and excluded transactions. Missing history can lower the average.</Text>
      {fund.predictivePlanning && <Suggestions fund={fund} today={today} periods={periods} rows={rows} />}
      <Box as="details">
        <Box as="summary" cursor="pointer">Compare periods with current settings</Box>
        {periods.map(p => <HStack key={p.start} justify="space-between" fontSize="sm" py={1}>
          <Text>{dateText(p.start)}</Text><Text>{money(p.net)} vs {money(p.hold)} planned</Text>
        </HStack>)}
      </Box>
    </>}
  </Stack>;
}

export default function FundPlanning({ fund, state, today }) {
  if (!today || fund.archivedAt) return null;
  if (fund.fundType === 'operating') return <SpendingPanel key={fund.id} fund={fund} today={today} />;
  const plan = goalPlan(fund, state, today);
  if (!plan) return null;
  return <Stack spacing={1} fontSize="sm">
    <Heading size="sm">Goal · {money(fund.targetCents)}</Heading>
    {!plan.gap ? <Text>Goal reached. Existing savings stay reserved.</Text> : <>
      <Text>{money(plan.gap)} still needed.</Text>
      {plan.tooFar ? <Text>Schedule exceeds the planning range.</Text> : plan.slots == null ?
        <Text>No automatic contributions planned.</Text> : <>
          {plan.reached && <Text fontWeight="semibold">On track for {dateText(plan.reached)}</Text>}
          {fund.allocationEndDate && <>
            <Text>{plan.slots} eligible dates through {dateText(fund.allocationEndDate)}.</Text>
            {plan.shortfall > 0 && <Text fontWeight="bold">{money(plan.shortfall)} short at the current rate.</Text>}
            {plan.required != null && <Text>To meet the deadline, allocate at least {money(plan.required)} per period.</Text>}
          </>}
        </>}
    </>}
    <Text>Uses this fund’s own balance and assumes no further spending or adjustments. Estimates leave your schedule unchanged.</Text>
  </Stack>;
}

function Suggestions({ fund, today, periods, rows }) {
  const [scenario, setScenario] = useState('');
  const plan = suggestPlan(fund, periods, spendingHistory(fund, today, rows, 156));
  if (!plan) return <Text fontSize="sm">Suggestions need at least four complete periods and positive net spending. Check register coverage before changing your plan.</Text>;
  const months = Object.entries(plan.seasonal).sort();
  const preview = scenario ? previewHolds(fund, today, plan, scenario === 'seasonal') : [];
  const total = key => preview.reduce((sum, row) => sum + row[key], 0);
  const delta = total('proposed') - total('current');
  const tooHigh = fund.openingCapCents != null && Math.max(plan.base, ...preview.map(p => p.proposed)) > fund.openingCapCents;
  return <Stack spacing={2} p={3} borderWidth="1px" borderRadius="md" fontSize="sm">
    <Heading size="sm">Predictive planning</Heading>
    <Text fontWeight="semibold">{plan.status} · {money(plan.base)} suggested per period</Text>
    <Text>Current base {money(fund.allocationCents)}. The suggestion averages {plan.trimmed ? 'typical periods only' : 'all selected periods'}. Check category splits before adopting it.</Text>
    {!!plan.unusual.length && <Box as="details">
      <Box as="summary" cursor="pointer">Review unusual periods ({plan.unusual.length}) · {plan.trimmed ? 'omitted from suggestion' : 'included in suggestion'}</Box>
      {plan.unusual.map(p => <Text key={p.start}>{dateText(p.start)} · {money(p.net)} net</Text>)}
    </Box>}
    <Text fontWeight="semibold">Seasonal suggestions</Text>
    <Text>Based on up to 156 completed periods, comparing the same month across at least two years.</Text>
    {!months.length && <Text>No repeating monthly pattern found with enough history.</Text>}
    {months.map(([month, amount]) => <Text key={month}>{new Date(2000, Number(month) - 1, 1).toLocaleString('en-US', { month: 'long' })} · {money(amount)} per period{fund.monthlyAmounts?.[month] != null && ' · saved override takes priority'}</Text>)}
    <Select size="sm" aria-label="Preview allocations" value={scenario} onChange={e => setScenario(e.target.value)}>
      <option value="">Preview next 90 days…</option>
      <option value="base">Suggested base</option>
      {!!months.length && <option value="seasonal">Suggested base and seasonal amounts</option>}
    </Select>
    {tooHigh && <Text fontWeight="bold">Suggestion exceeds the maximum fund balance. Review the cap before adopting it.</Text>}
    {scenario && (!preview.length ? <Text>No eligible allocations in the next 90 days.</Text> : <>
      <Text>Scheduled holds would total {money(total('proposed'))} versus {money(total('current'))} under your saved plan ({money(Math.abs(delta))} {delta < 0 ? 'less' : 'more'}).</Text>
      <Text>New allocations only. Existing overrides stay in place. This preview excludes rollover, purchases and releases.</Text>
      <Box as="details"><Box as="summary" cursor="pointer">Compare allocation dates</Box>
        {preview.map(p => <Text key={p.date}>{dateText(p.date)} · {money(p.current)} → {money(p.proposed)}{p.override && ' · override'}</Text>)}
      </Box>
    </>)}
    <Text>Preview only. To adopt a suggestion, edit the allocation or monthly overrides in Fund settings.</Text>
  </Stack>;
}

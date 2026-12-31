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

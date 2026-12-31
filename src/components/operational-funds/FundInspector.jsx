import FundPlanning from './FundPlanning';
import { fundMaximum } from './fundFormState';
import { Badge, Box, Button, Heading, HStack, Progress, Text, VStack, useColorModeValue } from '@chakra-ui/react';
import { allocationStatus } from '../../forecastDetail';
import { dateText, money, source } from './FundTable';
import { nextAllocation } from './fundSchedule';

const Line = ({ label, value }) => <HStack w="full" justify="space-between" align="baseline" fontSize="sm">
  <Text overflowWrap="anywhere">{label}</Text><Text textAlign="right" fontWeight="semibold">{value}</Text>
</HStack>;

export function FundOverview({ fund, state, members, states, entries, onSelect }) {
  const note = useColorModeValue('blue.50', 'blue.900');
  const due = nextAllocation(entries);
  const own = state?.ownRemainingCents ?? state?.remainingCents;
  const parts = members.map(member => ({
    member, amount: member.id === fund.id ? own : member.archivedAt ? member.archivedRemainingCents : states.get(member.id)?.remainingCents,
  }));
  const colors = ['gray.400','blue.500','teal.500','purple.400','orange.400'];
  return <VStack align="stretch" spacing={3}>
    {fund.fundType === 'operating' && !fund.archivedAt && state?.periodStart && <>
      <Heading size="sm">Current period{members.length > 1 ? ' · Unassigned' : ''}</Heading>
      <Text fontSize="xs">{dateText(state.periodStart)} – {dateText(state.periodEnd)}</Text>
      <Line label="Carried in" value={money(state.carryInCents)} />
      <Line label="Period funding" value={money(state.allocationCents)} />
      <Line label="Net change from activity" value={money(own - state.carryInCents - state.allocationCents)} />
      <Line label="Still reserved" value={money(own)} />
    </>}
    {members.length > 1 && <>
      <HStack borderRadius="full" overflow="hidden" spacing={0} bg="gray.200" h="10px">
        {parts.map(({member, amount}, i) => <Box key={member.id} h="full" bg={colors[i % colors.length]} w={((amount || 0) / (state?.remainingCents || 1) * 100) + '%'} />)}
      </HStack>
      {parts.map(({member, amount}, i) => <HStack key={member.id}>
        <Box boxSize={2} borderRadius="full" flexShrink={0} bg={colors[i % colors.length]} />
        <Button variant="link" size="sm" whiteSpace="normal" textAlign="left" mr="auto" onClick={() => onSelect(member.id, !i)}>{i ? member.name : 'Unassigned'}</Button>
        <Text fontSize="sm" fontWeight="semibold">{money(amount)}</Text>
      </HStack>)}
    </>}
    {fund.targetCents != null && <>
      <Line label={members.length > 1 ? 'Parent goal' : 'Goal'} value={money(own) + ' / ' + money(fund.targetCents)} />
      {own != null && <Progress aria-label="Goal progress" value={own} max={fund.targetCents || 1} size="sm" />}
    </>}
    {!fund.archivedAt && <VStack align="stretch" bg={note} rounded="md" p={4}>
      {due ? <>
        <Heading size="sm">Next allocation · {dateText(due.date)}</Heading>
        {members.length === 1 && fund.fundType !== 'operating' && <Line label="Projected carry" value={money(due.rows[0].carryInCents)} />}
        {due.rows.map(row => <Line key={row.owner} label={source(row)} value={'+' + money(row.allocationCents)} />)}
        {fund.fundType === 'operating' && <Text fontSize="sm">The forecast reserves each scheduled hold in full. Unused money is carried or released when the period closes.</Text>}
        <Line label="Available cash impact" value={'−' + money(due.amount)} />
        {members.length === 1 && fund.fundType !== 'operating' && <Line label="Projected opening" value={money(due.rows[0].resultingRemainingCents)} />}
      </> : <Text fontSize="sm">{entries ? 'No upcoming allocation in the projected period.' : 'Allocation forecast unavailable.'}</Text>}
    </VStack>}
  </VStack>;
}

export function FundFunding({ fund, state, entries, categories, tags, schedule }) {
  const status = allocationStatus(fund, state);
  const names = (ids, items) => ids?.map(id => items.find(item => Number(item.id) === id)?.name || '#' + id).join(', ') || 'None';
  return <VStack align="stretch" spacing={3}>
    <Heading size="sm">{fund.name} settings</Heading>
    <Box><Badge colorScheme={status.color}>{status.label}</Badge></Box>
    {fund.fundType !== 'operating' && <Line label="Opening balance" value={money(fund.fundType === 'sinking' ? fund.initialBalanceCents : fund.allocationCents)} />}
    <Line label="Contribution" value={fund.allocationMode === 'scheduled' ? money(fund.allocationCents) + ' · ' + fund.periodType : 'Manual'} />
    {fund.allocationMode === 'scheduled' && <Line label="Last eligible date" value={fund.allocationEndDate || 'No end date'} />}
    {fund.fundType === 'operating' && <Line label="Carry over" value={fund.rolloverMode === 'none' ? 'Off'
      : fundMaximum(fund) != null ? 'Maximum fund balance ' + money(fundMaximum(fund)) : 'Unlimited'} />}
    {fund.fundType === 'operating' && fund.rolloverMode !== 'none' && fund.accumulationCapCents != null &&
      <Line label="Existing growth limit per period" value={money(fund.accumulationCapCents)} />}
    {fund.fundType === 'operating' && Object.entries(fund.monthlyAmounts || {}).sort().map(([month, amount]) =>
      <Line key={month} label={new Date(2000, Number(month) - 1, 1).toLocaleString('en-US', { month: 'long' }) + ' per period'} value={money(amount)} />)}
    <FundPlanning fund={fund} state={state} today={schedule?.today} />
    <Line label="Categories" value={names(fund.categoryIds, categories)} />
    <Line label="Tags" value={names(fund.tagIds, tags)} />
    {!!fund.categoryIds?.length && !!fund.tagIds?.length && <Line label="Match" value={fund.matchMode === 'all' ? 'Category and tag' : 'Category or tag'} />}
    {!!entries?.length && <>
      <Heading size="sm">Allocations through {dateText(schedule.through)}</Heading>
      {entries.map(row => <Line key={row.date + ':' + row.owner} label={dateText(row.date) + ' · ' + source(row)} value={'+' + money(row.allocationCents)} />)}
    </>}
  </VStack>;
}

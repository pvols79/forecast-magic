import { Fragment, useState } from 'react';
import { Badge, Box, Button, HStack, Input, Select, Table, Tbody, Td, Text, Th, Thead, Tr, useColorModeValue } from '@chakra-ui/react';
import { formatCurrency } from '../../utils';
import { allocationStatus, getNinetyDayLow } from '../../forecastDetail';
import { nextAllocation } from './fundSchedule';

export const money = cents => cents == null ? '—' : formatCurrency(cents / 100);
export const dateText = date => new Date(date + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
export const source = row => row.sourceFundName && row.sourceFundId !== row.fundId ? row.name + ' / ' + row.sourceFundName : row.name;

export function FundSummary({ days, schedule }) {
  const low = days?.length && days.every(day => Number.isFinite(day.availableBalance))
    ? getNinetyDayLow(days, days[0].date) : null;
  return <HStack justify="space-between" align="start" flexWrap="wrap" py={4} gap={3}>
    <Box><Text fontSize="sm">Total reserved</Text><Text fontSize="2xl" fontWeight="bold">{formatCurrency(days?.[0]?.reservedOperationalFunds) || '—'}</Text></Box>
    {low && <Box>
      <Text fontSize="sm">90-day low · Available to Spend</Text>
      <Text fontSize="2xl" fontWeight="bold" color={low.availableBalance < 0 ? 'red.500' : undefined}>{formatCurrency(low.availableBalance)}</Text>
      <Text fontSize="xs">{dateText(low.date)} · Includes scheduled holds</Text>
    </Box>}
    {schedule && <Box as="details" maxW="100%">
      <Box as="summary" cursor="pointer" fontWeight="semibold" py={2}>Next 30 days · {money(schedule.total)} in allocations</Box>
      <Box maxH="240px" overflow="auto">
        {!schedule.upcoming.length && <Text>No allocations scheduled.</Text>}
        {schedule.upcoming.map(row => <HStack key={row.date + ':' + row.owner} justify="space-between" gap={4} py={1}>
          <Text fontSize="sm">{dateText(row.date)} · {source(row)}</Text><b>+{money(row.allocationCents)}</b>
        </HStack>)}
      </Box>
    </Box>}
  </HStack>;
}

export default function FundTable({ groups, states, selectedId, schedule, onSelect, archived }) {
  const [query, setQuery] = useState('');
  const [type, setType] = useState('');
  const [expanded, setExpanded] = useState(() => [selectedId]);
  const [sort, setSort] = useState({ key: '', direction: 1 });
  const selectedBg = useColorModeValue('blue.50', 'blue.900');
  const muted = useColorModeValue('gray.50', 'gray.800');
  const matches = f => (!type || type === f.fundType) && f.name.toLowerCase().includes(query.trim().toLowerCase());
  const visible = groups.filter(g => matches(g.root) || g.children.some(matches));
  const parents = visible.filter(g => g.children.length).map(g => g.root.id);
  const all = parents.every(id => expanded.includes(id));
  const balance = f => archived ? f.archivedRemainingCents : states.get(f.id)?.remainingCents;
  const next = (f, own) => nextAllocation(schedule?.forFund(f.id, own));
  const sortValue = f => ({ name: f.name.toLowerCase(), balance: balance(f), date: next(f)?.date })[sort.key];
  if (sort.key) visible.sort((a,b) => {
    const x = sortValue(a.root), y = sortValue(b.root);
    if (x == null || y == null) return Number(x == null) - Number(y == null);
    return (x < y ? -1 : x > y ? 1 : 0) * sort.direction;
  });
  const header = (key, label) => <Th isNumeric={key !== 'name'} aria-sort={sort.key === key ? (sort.direction === 1 ? 'ascending' : 'descending') : 'none'}>
    <Button size="xs" variant="ghost" px={0} onClick={() => setSort({ key, direction: sort.key === key ? -sort.direction : 1 })}>
      {label}{sort.key === key ? (sort.direction === 1 ? ' ↑' : ' ↓') : ''}
    </Button>
  </Th>;
  const row = (fund, { child = false, own = false, children = [], open = false } = {}) => {
    const { id } = fund;
    const state = states.get(id);
    const active = selectedId === id && !own;
    const due = next(fund, own);
    const status = allocationStatus(fund, state);
    const disabled = !fund.active || (fund.parentId && !states.has(fund.parentId) && schedule);
    const fallback = disabled ? 'Disabled' : !schedule ? '—' : status.color === 'green'
      ? 'None through ' + dateText(schedule.through) : status.label;
    return <Tr key={own ? 'own' : id} bg={active ? selectedBg : child ? muted : undefined}
      cursor="pointer" onClick={() => onSelect(id, own)}>
      <Td>
        <HStack spacing={1} pl={child ? 6 : 0}>
          {!!children.length && <Button size="xs" variant="ghost" aria-label={'Toggle ' + fund.name} aria-expanded={open}
            onClick={e => { e.stopPropagation(); setExpanded(open ? expanded.filter(i => i !== id) : [...expanded, id]); }}>
            {open ? '▾' : '▸'}
          </Button>}
          <Button variant="link" fontSize="sm" color="inherit" whiteSpace="normal" overflowWrap="anywhere" textAlign="left"
            fontWeight={child ? 'normal' : 'semibold'} aria-pressed={active}>
            {own ? 'Unassigned' : fund.name}
          </Button>
        </HStack>
      </Td>
      <Td display={{ base: 'none', md: 'table-cell' }}>{!own && <Badge colorScheme={({ sinking: 'green', operating: 'blue', reserved: 'purple' })[fund.fundType]}>{fund.fundType}</Badge>}</Td>
      <Td isNumeric fontWeight="semibold">{money(own ? state?.ownRemainingCents ?? state?.remainingCents : balance(fund))}</Td>
      {!archived && <Td isNumeric whiteSpace="normal">{due ? <>
        <Text fontWeight="semibold">+{money(due.amount)}</Text>
        <Text fontSize="xs">{dateText(due.date)}</Text>
        {!!children.length && <Text fontSize="xs">{due.rows.map(r => r.owner === id ? 'Unassigned' : r.sourceFundName).join(' + ')}</Text>}
      </> : <Text fontSize="xs">{fallback}</Text>}</Td>}
    </Tr>;
  };
  return <Box borderWidth="1px" rounded="lg" minW={0}>
    <HStack p={3} flexWrap="wrap">
      <Input type="search" size="sm" minW="140px" flex="1" aria-label="Search funds and subfunds" placeholder="Search funds and subfunds" value={query} onChange={e => {
        const value = e.target.value;
        setQuery(value);
        if (value.trim()) setExpanded(groups.filter(g => g.children.some(child => child.name.toLowerCase().includes(value.trim().toLowerCase()))).map(g => g.root.id));
      }} />
      <Select size="sm" w="auto" aria-label="Fund type" value={type} onChange={e => {
        setType(e.target.value);
        if (e.target.value) setExpanded(groups.filter(g => g.children.some(child => child.fundType === e.target.value)).map(g => g.root.id));
      }}>
        <option value="">All types</option>{['operating','sinking','reserved'].map(t => <option key={t} value={t}>{t[0].toUpperCase()+t.slice(1)}</option>)}
      </Select>
      {!!parents.length && <Button variant="link" size="sm" onClick={() => setExpanded(all ? [] : parents)}>{all ? 'Collapse all' : 'Expand all'}</Button>}
    </HStack>
    <Box overflow="auto" maxH="68vh">
      <Table size="sm" sx={{ 'td, th': { px: 2, py: 3 }, 'tr > td:first-of-type': { minWidth: '105px' } }}>
        <Thead position="sticky" top={0} bg={muted} zIndex={1}><Tr>{header('name','Fund')}<Th display={{ base: 'none', md: 'table-cell' }}>Type</Th>{header('balance', archived ? 'At archive' : 'Reserved')}{!archived && header('date','Next allocation')}</Tr></Thead>
        <Tbody>{visible.map(({root, children}) => {
          const open = expanded.includes(root.id);
          return <Fragment key={root.id}>
            {row(root, {children, open})}
            {open && !!children.length && !archived && row(root, {child:true, own:true})}
            {open && children.map(f => row(f, {child:true}))}
          </Fragment>;
        })}</Tbody>
      </Table>
      {!visible.length && <Text p={4}>No matching funds.</Text>}
    </Box>
    <Text p={3} fontSize="xs">{archived ? 'Archived balances are historical snapshots.' : 'Parent totals include subfunds. Next allocation includes only contributions due on the date shown.'}</Text>
  </Box>;
}

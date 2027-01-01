import { Fragment, useEffect, useState } from 'react';
import { Alert, Badge, Box, Button, Checkbox, FormControl, FormLabel, Heading, HStack, Input,
  Select, SimpleGrid, Stack, Table, Tbody, Td, Text, Th, Thead, Tr } from '@chakra-ui/react';
import { loadRecurringMonth, loadOverrides, changeOverride, getApiErrorMessage } from '../backendApi';
import { dateText, money } from './operational-funds/FundTable';

const signed = n => (n > 0 ? '+' : '') + money(n);
const monthText = month => new Date(month + '-01T12:00:00').toLocaleDateString('en-US', { month:'long', year:'numeric' });
const colors = { Posted:'green', Pending:'yellow', Upcoming:'blue', Overdue:'red', Skipped:'gray', 'Needs Review':'orange', Scheduled:'purple' };

function Editor({ data, source, focus, close, run, busy }) {
  const edit = source.override || {};
  const { id } = source;
  const [amount,setAmount] = useState(edit.amountCents == null ? '' : String(Math.abs(edit.amountCents)/100));
  const [date,setDate] = useState(edit.date || '');
  const [skip,setSkip] = useState(edit.skip || false);
  const [reason,setReason] = useState(edit.reason || '');
  const [preview,setPreview] = useState(null);
  const payload = source && { accountKey:source.accountKey, id, revision:source.revision, expectedCents:source.originalCents,
    skip, reason, date:skip || !date ? undefined : date,
    amountCents:skip || !amount ? undefined : Math.sign(source.originalCents) * Math.round(Number(amount)*100) };
  const ready = source && !busy && (skip || ((date && date !== source.originalDate) ||
    (amount && Number(amount) > 0 && payload.amountCents !== source.originalCents)));
  return <Box as="form" borderWidth="1px" borderRadius="md" p={4} onChangeCapture={() => setPreview(null)}
    onSubmit={event => { event.preventDefault(); if (ready) run(preview ? edit.id ? 'update' : 'create' : 'preview', payload, setPreview); }}>
    <Stack as="fieldset" disabled={busy} spacing={3}>
      <Heading size="sm">{source.name} · {dateText(source.originalDate)} · {money(source.originalCents)}</Heading>
        <Checkbox isChecked={skip} onChange={e => setSkip(e.target.checked)}>Skip this occurrence</Checkbox>
        {!skip && <SimpleGrid columns={{ base:1, md:2 }} spacing={3}>
          <FormControl><FormLabel>New date</FormLabel><Input autoFocus={focus === "date"} type="date" min={data.today} max={data.end} value={date} onChange={e => setDate(e.target.value)} /></FormControl>
          <FormControl><FormLabel>New {source.originalCents < 0 ? 'expense' : 'income'} amount</FormLabel>
            <Input autoFocus={focus === "amount"} type="number" min="0.01" step="0.01" value={amount} placeholder={money(Math.abs(source.originalCents))} onChange={e => setAmount(e.target.value)} /></FormControl>
        </SimpleGrid>}
        <FormControl><FormLabel>Reason (optional)</FormLabel><Input value={reason} maxLength={500} onChange={e => setReason(e.target.value)} /></FormControl>
        <Text fontSize="sm">Blank fields keep the Lunch Money value. Only this occurrence changes.</Text>
        {preview && <Box bg="blue.50" color="blue.900" p={3} rounded="md" role="status">
          <Text fontWeight="bold">Projected balance change from your current plan</Text>
          {preview.changes.map(p => <Text key={p.date}>{dateText(p.date)} onward · {signed(p.deltaCents)}</Text>)}
        </Box>}

      <HStack><Button type="submit" colorScheme="blue" isDisabled={!Boolean(ready)}>{preview ? 'Save override' : 'Preview change'}</Button>
        <Button type="button" onClick={close} isDisabled={busy}>Cancel</Button></HStack>
    </Stack>
  </Box>;
}

export default function Overrides({ account, onChanged }) {
  const [data,setData] = useState(null);
  const [month,setMonth] = useState();
  const [history,setHistory] = useState(null);
  const [filter,setFilter] = useState({ status:'', direction:'', only:false, search:'' });
  const [error,setError] = useState('');
  const [edit,setEdit] = useState(null);
  const [busy,setBusy] = useState(false);
  const accountKey = account.key;
  const [revision,refresh] = useState(0);
  useEffect(() => {
    let live = true;
    setBusy(true);
    setError('');
    setData(null);
    setEdit(null);
    loadRecurringMonth(accountKey,month).then(result => {
      if (live) setData(result);
    }).catch(err => { if (live) setError(getApiErrorMessage(err)); }).finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  },[accountKey,month,revision]);
  const run = async (action,payload,preview) => {
    setError(''); setBusy(true);
    try {
      const result = await changeOverride(action,payload);
      if (action === 'preview') preview(result);
      else {
        setEdit(null);
        setHistory(null);
        setMonth((result.status === 'Reset' ? result.originalDate : result.effectiveDate).slice(0,7));
        refresh(n => n+1);
        onChanged();
      }
    } catch (err) { setError(getApiErrorMessage(err)); }
    finally { setBusy(false); }
  };
  const navigate = offset => {
    const date = new Date(data.month + '-01T00:00:00Z');
    date.setUTCMonth(date.getUTCMonth()+offset);
    setMonth(date.toISOString().slice(0,7));
  };
  const toggleHistory = async () => {
    if (history) return setHistory(null);
    setBusy(true);
    try { setHistory((await loadOverrides(accountKey,true)).rows); }
    catch (err) { setError(getApiErrorMessage(err)); }
    finally { setBusy(false); }
  };
  const reset = row => {
    if (window.confirm('Restore this occurrence to the Lunch Money schedule?')) {
      run('reset',{ accountKey, id:row.id, revision:row.revision });
    }
  };
  const field = key => ({ value:filter[key], onChange:e => setFilter({ ...filter, [key]:e.target.value }) });
  const rows = data?.rows.filter(r => (!filter.status || filter.status === r.status) &&
    (!filter.direction || (r.originalCents < 0 ? 'Expenses' : 'Income') === filter.direction) &&
    (!filter.only || r.override) && [r.name,r.description].join(' ').toLowerCase().includes(filter.search.trim().toLowerCase()));
  const editCell = (r,focus,label) => r.editable ?
    <Button size="sm" variant="link" colorScheme="blue" isDisabled={busy} onClick={() => setEdit({id:r.id,focus})}
      aria-label={'Edit ' + focus + ' for ' + r.name + ' ' + label}>{label}</Button> : label;
  return <Stack spacing={5} py={4}>
    <HStack justify="space-between" wrap="wrap">
      <Heading size="md">Recurring · {account.name}</Heading>
      <HStack>
        <Button size="sm" isDisabled={busy} onClick={() => { setHistory(null); refresh(n => n+1); }}>Refresh</Button>
        <Button size="sm" isDisabled={busy} onClick={toggleHistory}>{history ? 'Hide history' : 'Override history'}</Button>
      </HStack>
    </HStack>
    {error && <Alert status="error">{error}</Alert>}
    {history && <Box borderWidth="1px" rounded="md" maxH="300px" overflow="auto">
      <Table size="sm"><Thead><Tr>{['Changed (UTC)','Payee','Original','Override','Status','Reason'].map(t => <Th key={t}>{t}</Th>)}</Tr></Thead>
        <Tbody>{history.map(r => <Tr key={r.revision}><Td>{r.changedAt}</Td><Td>{r.name}<Text fontSize="xs">{r.description}</Text></Td>
          <Td>{dateText(r.originalDate)} · {money(r.originalCents)}</Td>
          <Td>{r.status === 'Reset' ? 'Restored' : r.skip ? 'Skipped' : dateText(r.effectiveDate) + ' · ' + money(r.effectiveCents)}</Td>
          <Td>{r.status}</Td><Td>{r.reason}</Td></Tr>)}</Tbody></Table>
      {!history.length && <Text p={4}>No overrides yet.</Text>}
    </Box>}
    {!data && busy && <Text role="status">Loading recurring activity…</Text>}
    {!data && error && <Button onClick={() => setMonth(undefined)}>Return to current month</Button>}
    {data && <>
      <HStack justify="center" wrap="wrap">
        <Button size="sm" aria-label="Previous month" isDisabled={busy} onClick={() => navigate(-1)}>‹</Button>
        <Heading size="md" minW="165px" textAlign="center">{monthText(data.month)}</Heading>
        <Button size="sm" aria-label="Next month" isDisabled={busy} onClick={() => navigate(1)}>›</Button>
        <Button size="sm" variant="outline" isDisabled={busy} onClick={() => { setMonth(undefined); refresh(n=>n+1); }}>Today</Button>
      </HStack>
      <SimpleGrid columns={{base:2,lg:4}} spacing={3}>
        {['expected','actual','remaining'].map(key => <Box key={key} p={4} rounded="lg" borderWidth="1px">
          <Text textTransform="capitalize" fontWeight="semibold">{key}</Text>
          <HStack justify="space-between"><Text fontSize="sm">Income</Text><Text>{money(data.totals[key].income)}</Text></HStack>
          <HStack justify="space-between"><Text fontSize="sm">Expenses</Text><Text>{money(data.totals[key].expenses)}</Text></HStack>
        </Box>)}
        <Box p={4} rounded="lg" bg="blue.50" color="blue.900"><Text fontWeight="semibold">Projected net</Text>
          <Text fontSize="2xl" fontWeight="bold">{signed(data.totals.projectedNet)}</Text><Text fontSize="xs">Actual + remaining</Text></Box>
      </SimpleGrid>
      <Text fontSize="sm">Full month by scheduled date. Actual includes pending payments. Future linked transactions count toward remaining. Select a blue date or amount to change one occurrence.</Text>
      {data.totals.incomplete && <Alert status="warning">Totals are provisional. Check flagged schedules and any missing payment details in Lunch Money.</Alert>}
      <HStack wrap="wrap">
        <Input size="sm" maxW="260px" placeholder="Search payee or description" {...field('search')}/>
        <Select size="sm" maxW="155px" aria-label="Direction" {...field('direction')}><option value="">All activity</option><option>Income</option><option>Expenses</option></Select>
        <Select size="sm" maxW="165px" aria-label="Status" {...field('status')}><option value="">All statuses</option>{[...Object.keys(colors),'Linked'].map(t => <option key={t}>{t}</option>)}</Select>
        <Checkbox isChecked={filter.only} onChange={e => setFilter({...filter,only:e.target.checked})}>Overrides only</Checkbox>
      </HStack>
      <Box overflowX="auto" borderWidth="1px" rounded="lg"><Table size="sm" variant="simple">
        <Thead><Tr><Th>Date</Th><Th>Payee</Th><Th>Description</Th><Th isNumeric>Expected</Th><Th isNumeric>Actual / linked</Th><Th>Status</Th></Tr></Thead>
        <Tbody>{rows.map(r => <Fragment key={r.id}><Tr>
          <Td py={4} whiteSpace="nowrap">{r.date !== r.originalDate && <Text as="del" display="block" opacity={0.65}>{dateText(r.originalDate)}</Text>}
            {editCell(r,'date',dateText(r.date))}</Td>
          <Td fontWeight="semibold">{r.name}</Td><Td>{r.description !== r.name && r.description}
            {r.override?.reason && <Text fontSize="xs">Reason · {r.override.reason}</Text>}</Td>
          <Td isNumeric>{r.expectedCents != null && r.expectedCents !== r.originalCents && <Text as="del" display="block" opacity={0.65}>{money(r.originalCents)}</Text>}
            {editCell(r,'amount',money(r.expectedCents))}</Td>
          <Td isNumeric>{money(r.actual?.amountCents)}{r.actual && <Text fontSize="xs">{dateText(r.actual.date)} · {r.actual.transactionId != null && 'LM #' + r.actual.transactionId}</Text>}</Td>
          <Td><HStack wrap="wrap"><Badge colorScheme={colors[r.status]}>{r.status}</Badge>
            {r.override && <Badge colorScheme="purple">{r.status === 'Needs Review' ? 'Suspended' : 'Overridden'}</Badge>}
            {r.override && !r.actual && <Button size="xs" isDisabled={busy} onClick={() => reset(r)}>Restore</Button>}</HStack></Td>
        </Tr>
        {edit?.id === r.id && <Tr><Td colSpan={6}><Editor key={edit.focus} source={r} data={data} focus={edit.focus} close={() => setEdit(null)} run={run} busy={busy}/></Td></Tr>}
        </Fragment>)}</Tbody>
      </Table>{!rows.length && <Text p={5}>{data.rows.length ? 'No matching occurrences.' : 'No recurring activity this month.'}</Text>}</Box>
    </>}
  </Stack>;
}

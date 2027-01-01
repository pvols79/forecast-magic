import { useEffect, useState } from 'react';
import { Alert, Badge, Box, Button, Checkbox, FormControl, FormLabel, Heading, HStack, Input,
  Select, SimpleGrid, Stack, Table, Tbody, Td, Text, Th, Thead, Tr } from '@chakra-ui/react';
import { loadOverrides, changeOverride, getApiErrorMessage } from '../backendApi';
import { dateText, money } from './operational-funds/FundTable';

const current = row => ['Active','Needs Review'].includes(row.status);
const signed = n => (n > 0 ? '+' : '') + money(n);
const original = r => r.currentCents ?? r.originalCents;

function Editor({ data, edit, close, run, busy }) {
  const [item,setItem] = useState(String(edit.recurringId ?? ''));
  const [id,setId] = useState(edit.id || '');
  const [amount,setAmount] = useState(edit.amountCents == null ? '' : String(Math.abs(edit.amountCents)/100));
  const [date,setDate] = useState(edit.date || '');
  const [skip,setSkip] = useState(edit.skip || false);
  const [reason,setReason] = useState(edit.reason || '');
  const [preview,setPreview] = useState(null);
  const eligible = data.eligible.filter(e => edit.id ? e.id === edit.id : !data.rows.some(r => r.id === e.id && r.status !== 'Reset'));
  const source = eligible.find(e => e.id === id);
  const options = [...new Map([...eligible].sort((a,b) => b.originalDate.localeCompare(a.originalDate))
    .map(e => [String(e.recurringId), e])).entries()]
    .map(([key,e]) => {
      const detail = e.description && e.description !== e.name.trim()
        ? e.description
        : money(e.originalCents) + ' · ' + dateText(e.originalDate);
      return [key, e.name + ' · ' + detail];
    })
    .sort((a,b) => a[1].localeCompare(b[1]));
  const payload = source && { accountKey:source.accountKey, id, revision:source.revision, expectedCents:source.originalCents,
    skip, reason, date:skip || !date ? undefined : date,
    amountCents:skip || !amount ? undefined : Math.sign(source.originalCents) * Math.round(Number(amount)*100) };
  const ready = source && !busy && (skip || ((date && date !== source.originalDate) ||
    (amount && Number(amount) > 0 && payload.amountCents !== source.originalCents)));
  return <Box as="form" borderWidth="1px" borderRadius="md" p={4} onChangeCapture={() => setPreview(null)}
    onSubmit={event => { event.preventDefault(); if (ready) run(preview ? edit.id ? 'update' : 'create' : 'preview', payload, setPreview); }}>
    <Stack spacing={3}>
      <Heading size="sm">{edit.id ? 'Edit override' : 'Add override'}</Heading>
      <SimpleGrid columns={{ base:1, md:2 }} spacing={3}>
        <FormControl><FormLabel>Recurring item</FormLabel><Select value={item} isDisabled={!!edit.id} placeholder="Select income or expense"
          onChange={e => { setItem(e.target.value); setId(''); }}>
          {options.map(([key,name]) => <option key={key} value={key}>{name}</option>)}
        </Select></FormControl>
        <FormControl><FormLabel>Occurrence</FormLabel><Select value={id} isDisabled={!item || !!edit.id} placeholder="Select date and amount" onChange={e => setId(e.target.value)}>
          {eligible.filter(e => String(e.recurringId) === item).sort((a,b) => a.originalDate.localeCompare(b.originalDate))
            .map(e => <option key={e.id} value={e.id}>{dateText(e.originalDate)} · {money(e.originalCents)}</option>)}
        </Select></FormControl>
      </SimpleGrid>
      {!eligible.length && <Text>No eligible upcoming occurrences. Review the schedule in Lunch Money.</Text>}
      {source && <>
        <Checkbox isChecked={skip} onChange={e => setSkip(e.target.checked)}>Skip this occurrence</Checkbox>
        {!skip && <SimpleGrid columns={{ base:1, md:2 }} spacing={3}>
          <FormControl><FormLabel>New date</FormLabel><Input type="date" min={data.today} max={data.end} value={date} onChange={e => setDate(e.target.value)} /></FormControl>
          <FormControl><FormLabel>New {source.originalCents < 0 ? 'expense' : 'income'} amount</FormLabel>
            <Input type="number" min="0.01" step="0.01" value={amount} placeholder={money(Math.abs(source.originalCents))} onChange={e => setAmount(e.target.value)} /></FormControl>
        </SimpleGrid>}
        <FormControl><FormLabel>Reason (optional)</FormLabel><Input value={reason} maxLength={500} onChange={e => setReason(e.target.value)} /></FormControl>
        <Text fontSize="sm">Blank fields keep the Lunch Money value. Only this occurrence changes.</Text>
        {preview && <Box bg="blue.50" color="blue.900" p={3} rounded="md" role="status">
          <Text fontWeight="bold">Projected balance change from your current plan</Text>
          {preview.changes.map(p => <Text key={p.date}>{dateText(p.date)} onward · {signed(p.deltaCents)}</Text>)}
        </Box>}
      </>}
      <HStack><Button type="submit" colorScheme="blue" isDisabled={!Boolean(ready)}>{preview ? 'Save override' : 'Preview change'}</Button>
        <Button onClick={close} isDisabled={busy}>Cancel</Button></HStack>
    </Stack>
  </Box>;
}

export default function Overrides({ account, onChanged }) {
  const [data,setData] = useState({ rows:[], eligible:[] });
  const [history,setHistory] = useState([]);
  const [error,setError] = useState('');
  const [edit,setEdit] = useState(null);
  const [busy,setBusy] = useState(false);
  const [filter,setFilter] = useState({ status:'Current', item:'', from:'', through:'', type:'' });
  const accountKey = account.key;
  const [revision,refresh] = useState(0);
  useEffect(() => {
    let live = true;
    setBusy(true);
    setError('');
    Promise.all([loadOverrides(accountKey),loadOverrides(accountKey,true)]).then(([result, past]) => {
      if (live) { setData(result); setHistory(past.rows); }
    }).catch(err => { if (live) setError(getApiErrorMessage(err)); }).finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  },[accountKey,revision]);
  const run = async (action,payload,preview) => {
    setError(''); setBusy(true);
    try {
      const result = await changeOverride(action,payload);
      if (action === 'preview') preview(result);
      else { setEdit(null); refresh(n => n+1); onChanged(); }
    } catch (err) { setError(getApiErrorMessage(err)); }
    finally { setBusy(false); }
  };
  const active = data.rows.filter(r => r.status === 'Active');
  const impact = sign => active.filter(r => Math.sign(original(r)) === sign).reduce((sum,r) => sum + sign*r.differenceCents,0);
  const field = key => ({ value:filter[key], onChange:e => setFilter({ ...filter, [key]:e.target.value }) });
  const rows = (filter.status === 'History' ? history : data.rows).filter(r =>
    (filter.status === 'Current' ? current(r) : ['History','All',r.status].includes(filter.status)) &&
    r.name.toLowerCase().includes(filter.item.toLowerCase()) && (!filter.type || filter.type === r.type) &&
    (!filter.from || r.effectiveDate >= filter.from) && (!filter.through || r.effectiveDate <= filter.through));
  return <Stack spacing={4} w="100%" p={4} borderWidth="1px" rounded="md">
    <HStack justify="space-between" flexWrap="wrap"><Heading size="md">Overrides · {account.name}</Heading>
      <HStack><Button size="sm" isLoading={busy} onClick={() => { setEdit(null); refresh(n => n+1); }}>Refresh</Button>
        <Button size="sm" colorScheme="blue" isDisabled={busy || !!edit} onClick={() => setEdit({})}>Add Override</Button></HStack></HStack>
    <Text fontSize="sm">Use the account selector above to switch accounts. Changes affect projected balances only. Lunch Money and verified balances stay unchanged.</Text>
    <SimpleGrid minChildWidth="135px" spacing={3}>
      {[['Active',active.length],['Upcoming',active.filter(r => !r.skip && !r.overdue).length],['Income change',signed(impact(1))],
        ['Expense change',signed(impact(-1))],['Review or overdue',data.rows.filter(r => r.status === 'Needs Review' || r.overdue).length]]
        .map(([label,value]) => <Box key={label} borderWidth="1px" rounded="md" p={3}><Text fontSize="sm">{label}</Text><Text fontWeight="bold" fontSize="lg">{value}</Text></Box>)}
    </SimpleGrid>
    {error && <Alert status="error">{error}</Alert>}
    {edit && <Editor key={edit.id || 'new'} data={data} edit={edit} close={() => setEdit(null)} run={run} busy={busy} />}
    <SimpleGrid minChildWidth="140px" spacing={2}>
      <Input size="sm" aria-label="Recurring item" placeholder="Filter by name" {...field('item')} />
      <Select size="sm" aria-label="Status" {...field('status')}>{['Current','All','Active','Resolved','Needs Review','Reset','History'].map(s => <option key={s}>{s}</option>)}</Select>
      <Select size="sm" aria-label="Type" placeholder="All types" {...field('type')}>{['Amount','Date','Combined','Skip'].map(s => <option key={s}>{s}</option>)}</Select>
      {['from','through'].map(key => <Input size="sm" key={key} type="date" aria-label={'Effective date ' + key} {...field(key)} />)}
    </SimpleGrid>
    <Box overflowX="auto"><Table size="sm"><Thead><Tr>{['Item / account','Original','Override','Difference','Type','Reason','Status / actual','Actions'].map(h => <Th key={h}>{h}</Th>)}</Tr></Thead>
      <Tbody>{rows.map(r => <Tr key={r.revision}>
        <Td>{r.name}<Text fontSize="xs">{account.name} · #{r.recurringId}</Text>{filter.status === 'History' && <Text>{r.changedAt} UTC</Text>}</Td>
        <Td>{r.originalDate}<br/>{money(r.originalCents)}</Td><Td>{r.skip ? 'Skipped' : <>{r.effectiveDate}<br/>{money(r.effectiveCents)}</>}</Td>
        <Td>{signed(r.differenceCents)}</Td><Td>{r.type}</Td><Td maxW="200px" overflowWrap="anywhere">{r.reason}</Td>
        <Td><Badge colorScheme={r.overdue || r.status === 'Needs Review' ? 'orange' : r.status === 'Active' ? 'blue' : 'gray'}>{r.overdue ? 'Overdue' : r.status}</Badge>
          {r.actual && <Text>{r.actual.date} · {money(r.actual.amountCents)} · LM #{r.actual.transactionId}</Text>}</Td>
        <Td>{filter.status !== 'History' && current(r) && <HStack>
          {data.eligible.some(e => e.id === r.id) && <Button size="xs" isDisabled={busy} onClick={() => setEdit(r)}>Edit</Button>}
          <Button size="xs" isDisabled={busy} onClick={() => window.confirm('Restore the Lunch Money schedule for this occurrence?') && run('reset',{ accountKey,id:r.id,revision:r.revision })}>Reset</Button>
        </HStack>}</Td>
      </Tr>)}</Tbody></Table></Box>
    {!busy && !rows.length && <Text>No matching overrides.</Text>}
    {data.rows.some(r => r.status === 'Needs Review') && <Text>Review the changed schedule in Lunch Money. Overrides marked Needs Review are suspended until you edit or reset them.</Text>}
  </Stack>;
}

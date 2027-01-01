import FundProjection from "./FundProjection";
import { registerView } from './registerView';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, AlertIcon, Badge, Box, Button, Drawer, DrawerBody, DrawerCloseButton,
  DrawerContent, DrawerHeader, DrawerOverlay, FormControl, FormLabel, Heading,
  HStack, Input, Select, Grid, Spinner, Text, Tabs, TabList, Tab, TabPanels, TabPanel,
  useColorModeValue, useDisclosure, VStack,
} from '@chakra-ui/react';
import { FaPlus } from 'react-icons/fa';
import { formatCurrency } from '../../utils';
import {
  archiveOperationalFund, restoreOperationalFund, addFundAdjustment, createOperationalFund, deleteOperationalFund, excludeFundTransaction,
  getApiErrorMessage, getOperationalFundProjection, getCategories, getTags, getFundRegister, getOperationalFunds,
  includeFundTransaction, updateOperationalFund, removeFundAllocation,
} from '../../backendApi';
import CarryoverReset from './CarryoverReset';
import OperationalFundForm from './OperationalFundForm';
import FundTable, { FundSummary, money } from './FundTable';
import { FundOverview, FundFunding } from './FundInspector';
import { fundGroups, fundSchedule } from './fundSchedule';
import { addDays } from '../../../server/domain/periods';
import AllocationHistory from './AllocationHistory';

const OperationalFundsManager = ({ accountKey, currentStates, days, onChanged }) => {
  const [tab, setTab] = useState(0);
  const inspector = useRef(null);
  const [extended, setExtended] = useState(null);
  const [error, setError] = useState('');
  const base = useMemo(() => fundSchedule(days), [days]);
  const schedule = extended?.base === base ? extended.schedule : base;
  useEffect(() => {
    if (!base) return;
    const through = addDays(base.today, 366);
    const needsMore = currentStates?.flatMap(f => [f, ...(f.children || [])]).some(f =>
      f.allocationMode === 'scheduled' && f.periodType !== 'all-time' && !base.forFund(f.id, true).length
      && (!f.allocationEndDate || f.allocationEndDate > base.through));
    if (!needsMore || base.through >= through) return;
    let stale = false;
    getOperationalFundProjection(accountKey, base.today, through, false).then(result => {
      if (stale) return;
      const extra = result.days.filter(day => day.date > base.through)
        .map(day => ({ date: day.date, operationalFundAnnotations: day.boundaryAnnotations }));
      setExtended({ base, schedule: fundSchedule([...days, ...extra]) });
    }).catch(err => { if (!stale) setError(getApiErrorMessage(err)); });
    return () => { stale = true; };
  }, [accountKey, base, currentStates, days]);
  const [funds, setFunds] = useState([]);
  const [categories, setCategories] = useState([]);
  const [tags, setTags] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [editingFund, setEditingFund] = useState(null);
  const [register, setRegister] = useState([]);
  const [showArchived, setShowArchived] = useState(false);
  const [scope, setScope] = useState('period');
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('all');
  const [childFilter, setChildFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [registerLoading, setRegisterLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);
  const [adjustment, setAdjustment] = useState({ amount: '', note: '', fundId: '', transferToId: '' });
  const form = useDisclosure();
  const adjust = useDisclosure();
  const bg = useColorModeValue('white', 'gray.700');
  const mutedBg = useColorModeValue('gray.50', 'gray.800');
  const load = useCallback(async () => {
    if (!accountKey) return;
    setLoading(true);
    try {
      const [nextFunds, nextCategories, nextTags] = await Promise.all([getOperationalFunds(accountKey), getCategories(), getTags()]);
      setFunds(nextFunds); setCategories(nextCategories); setTags(nextTags);

    } catch (err) { setError(getApiErrorMessage(err)); }
    finally { setLoading(false); }
  }, [accountKey]);
  useEffect(() => { setError(''); setChildFilter(''); load(); }, [load]);
  const states = useMemo(() => new Map((currentStates || []).flatMap(state => [state, ...(state.children || [])]).map(state => [state.id, state])), [currentStates]);
  const groups = useMemo(() => fundGroups(funds, showArchived), [funds, showArchived]);
  const selected = groups.flatMap(g => [g.root, ...g.children]).find(f => f.id === selectedId) || groups[0]?.root;
  const activeId = selected?.id;
  useEffect(() => { setQuery(''); setKind('all'); }, [activeId, accountKey, showArchived]);
  const entries = useMemo(() => showArchived ? [] : schedule?.forFund(activeId), [showArchived, schedule, activeId]);
  const select = (id, own = false) => {
    setSelectedId(id);
    if (activeId !== id) setRegister([]);
    setScope('period');
    setChildFilter(own ? String(id) : '');
    setTab(own ? 1 : 0);
    if (window.matchMedia('(max-width: 62em)').matches) inspector.current?.scrollIntoView({ block: 'start' });
  };
  const state = selected?.archivedAt ? { remainingCents: selected.archivedRemainingCents,
    ownRemainingCents: (selected.archivedRemainingCents || 0) - funds.filter(child => child.archivedWithParentId === activeId).reduce((sum, child) => sum + (child.archivedRemainingCents || 0), 0),
    periodStart: selected.createdOn } : states.get(activeId);
  const children = groups.find(g => g.root.id === activeId)?.children || [];
  const members = selected ? [selected, ...children] : [];
  const adjustable = members.filter(member => member.active && member.fundType !== 'operating'
    && (!member.parentId || funds.find(parent => parent.id === member.parentId)?.active));
  const archivedParent = editingFund?.parentId && funds.find(f => f.id === editingFund.parentId && f.archivedAt);
  useEffect(() => {
    if (!activeId || tab !== 1) return;
    let stale = false;
    setRegisterLoading(true);
    getFundRegister(activeId).then(rows => { if (!stale) setRegister(rows); })
      .catch(err => { if (!stale) { setError(getApiErrorMessage(err)); setRegister([]); } })
      .finally(() => { if (!stale) setRegisterLoading(false); });
    return () => { stale = true; };
  }, [activeId, revision, currentStates, tab]);
  const changed = async () => { await load(); setRevision(v => v + 1); onChanged(); };
  const save = async value => {
    setSaving(true); setError('');
    try {
      if (editingFund?.id) await updateOperationalFund(editingFund.id, value);
      else await createOperationalFund(value);
      form.onClose(); await changed();
    } catch (err) { setError(getApiErrorMessage(err)); }
    finally { setSaving(false); }
  };
  const edit = fund => { setEditingFund(fund); form.onOpen(); };
  const addChild = () => edit({ accountKey, name: '', parentId: activeId, fundType: 'sinking', allocationMode: 'manual', initialBalanceCents: 0, allocationCents: 0, periodType: 'all-time', rolloverMode: 'full', categoryIds: [], householdVisible: selected.householdVisible, active: true });
  const setArchive = async fund => {
    if (!fund.archivedAt && !window.confirm(`Archive ${fund.name}${fund.parentId ? '' : ' and its sub-funds'}? Its remaining reservation will be released to available-to-spend. History will be kept. Move the remaining money first if you want another fund to hold it.`)) return;
    setSaving(true); setError('');
    try {
      if (fund.archivedAt) await restoreOperationalFund(fund.id);
      else await archiveOperationalFund(fund.id);
      form.onClose(); await changed();
    } catch (err) { setError(getApiErrorMessage(err)); }
    finally { setSaving(false); }
  };
  const remove = async fund => {
    if (!window.confirm(`Delete ${fund.name} permanently, including its settings and local history? Any remaining reservation will become available to spend. Lunch Money transactions will remain. Archive instead to preserve history.`)) return;
    setError('');
    try { await deleteOperationalFund(fund.id); await changed(); form.onClose(); }
    catch (err) { setError(getApiErrorMessage(err)); }
  };
  const toggleExclusion = async row => {
    setError('');
    try {
      if (row.excluded) await includeFundTransaction(row.fundId, row.transactionId);
      else await excludeFundTransaction(row.fundId, row.transactionId);
      await changed();
    } catch (err) { setError(getApiErrorMessage(err)); }
  };
  const removeAllocation = async row => {
    if (!window.confirm(`Remove the ${formatCurrency(row.amount)} allocation dated ${row.date} from ${row.subFundName}? Its balance and forecast reservation will be recalculated. Lunch Money transactions will remain unchanged.`)) return;
    setError(''); setSaving(true);
    try { await removeFundAllocation(row.fundId, row.periodStart); await changed(); }
    catch (err) { setError(getApiErrorMessage(err)); }
    finally { setSaving(false); }
  };
  const saveAdjustment = async event => {
    event.preventDefault(); setSaving(true); setError('');
    try {
      await addFundAdjustment(Number(adjustment.fundId), {
        amountCents: Math.round(Number(adjustment.amount) * 100), note: adjustment.note,
        ...(adjustment.transferToId ? { transferToId: Number(adjustment.transferToId) } : {}),
      });
      adjust.onClose(); await changed();
    } catch (err) { setError(getApiErrorMessage(err)); }
    finally { setSaving(false); }
  };
  const period = childFilter ? states.get(Number(childFilter)) ?? state : state;
  const rows = registerView(register, period, { childFilter, scope, query, kind });
  return (<>
    <Box bg={bg} borderRadius="md" borderWidth="1px" p={{ base: 3, lg: 5 }}>
      <HStack justify="space-between" flexWrap="wrap" gap={2} mb={3}>
        <Heading size="lg">{showArchived ? 'Archived funds' : 'Funds'}</Heading>
        <HStack flexWrap="wrap">
          <Button variant="outline" onClick={() => { setSelectedId(null); setScope('period'); setChildFilter(''); setTab(0); setShowArchived(!showArchived); }}>
            {showArchived ? 'View current funds' : 'View archived funds'}
          </Button>
          <Button colorScheme="blue" leftIcon={<FaPlus />} onClick={() => edit(null)}>New fund</Button>
        </HStack>
      </HStack>
      {error && <Alert status="error" mb={4}><AlertIcon />{error}</Alert>}
      {!showArchived && <FundSummary days={days} schedule={schedule} />}
      {loading && !funds.length ? <Spinner /> : !selected ? <Text>{showArchived ? 'No archived funds.' : 'Create a fund to start reserving money.'}</Text> :
        <Grid templateColumns={{ base: 'minmax(0,1fr)', lg: 'minmax(0,1.8fr) minmax(350px,1fr)' }} alignItems="start" gap={4}>
          <FundTable key={String(showArchived)} groups={groups} states={states} selectedId={activeId} schedule={schedule} onSelect={select} archived={showArchived} />
          <VStack ref={inspector} align="stretch" spacing={3} p={4} borderWidth="1px" rounded="lg" minW={0}>
            <HStack justify="space-between">
              <Badge>{selected.fundType}</Badge>
              <Button variant="link" size="sm" onClick={() => edit(selected)}>Settings</Button>
            </HStack>
            {selected.parentId && groups.some(g => g.root.id === selected.parentId) &&
              <Button variant="link" alignSelf="start" size="sm" onClick={() => select(selected.parentId)}>← {funds.find(f => f.id === selected.parentId)?.name}</Button>}
            <Heading size="md" overflowWrap="anywhere">{selected.name}</Heading>
            <Text><Text as="strong" fontSize="2xl">{money(state?.remainingCents)}</Text> {showArchived ? 'at archive' : 'reserved'}</Text>
            {selected.archivedAt && <Alert status="info">Archived {selected.archivedOn}. Restoring recalculates the balance with current categories and schedules.</Alert>}
            <Tabs key={activeId} index={tab} onChange={setTab} size="sm" isLazy>
              <TabList overflowX="auto" sx={{ "& button": { px: 2 } }}><Tab>Overview</Tab><Tab>Activity</Tab><Tab>Funding</Tab><Tab>Projection</Tab></TabList>
              <TabPanels>
                <TabPanel px={0}><FundOverview fund={selected} state={state} members={members} states={states} entries={entries} onSelect={select} /></TabPanel>
                <TabPanel px={0}>
            {scope === 'period' && period?.periodStart && <Text fontSize="xs" mb={2}>{period.periodEnd ? period.periodStart + ' – ' + period.periodEnd : 'Since ' + period.periodStart}</Text>}
            <HStack justify="space-between" mb={3} flexWrap="wrap" gap={2}><Heading size="sm">Activity register</Heading><HStack flexWrap="wrap" maxW="100%"><Select aria-label="Register period" size="sm" value={scope} onChange={event => setScope(event.target.value)}><option value="period">Current period</option><option value="all">{selected.includePriorSpending ? 'All matching history' : 'Since fund creation'}</option></Select>{children.length > 0 && <Select aria-label="Register sub-fund" size="sm" value={childFilter} onChange={event => setChildFilter(event.target.value)}><option value="">Entire fund</option>{members.map(member => <option key={member.id} value={member.id}>{member.id === activeId ? 'Unassigned' : member.name}</option>)}</Select>}</HStack></HStack>
            <Text fontSize="sm" color="gray.500" mb={3}>{selected.includePriorSpending ? 'Earlier matching category/tag activity is included in this fund’s balance. ' : 'Activity before fund creation is not included. Change this in Fund settings if needed. '}Funding, adjustments, spending, deposits, and refunds. Adjustments only change reserved money; they do not create bank transactions.</Text>
            <HStack mb={2} flexWrap="wrap">
              <Input size="sm" flex="1" minW="140px" aria-label="Search register" placeholder="Payee, date or ID" value={query} onChange={event => setQuery(event.target.value)} />
              <Select size="sm" w="auto" aria-label="Activity type" value={kind} onChange={event => setKind(event.target.value)}>
                <option value="all">All activity</option>
                <option value="spending">Spending</option>
                <option value="inflows">Deposits and refunds</option>
                <option value="pending">Pending</option>
                <option value="funding">Fund changes</option>
                <option value="excluded">Excluded or removed</option>
              </Select>
              {(query || kind !== 'all') && <Button size="xs" onClick={() => { setQuery(''); setKind('all'); }}>Clear filters</Button>}
            </HStack>
            {registerLoading ? <Spinner /> : !rows.length ? <Text color="gray.500">No matching activity.</Text> : <Box maxH="45vh" overflow="auto">
              {rows.map(row => <Box key={row.fundId + ':' + row.transactionId} borderBottomWidth="1px" py={3}>
                <Text fontSize="xs">{row.date} · {row.subFundName}</Text>
                <HStack justify="space-between" fontSize="sm">
                  <Text overflowWrap="anywhere">{row.description}</Text>
                  <Text fontWeight="bold" textDecoration={row.removed || row.excluded ? 'line-through' : undefined}>{formatCurrency(row.amount)}</Text>
                </HStack>
                {row.impact && <Text fontSize="xs" mt={1}>
                  {row.amount < 0 ? 'Covered ' + money(row.impact.coveredCents) : 'Restored ' + money(row.impact.restoredCents)}
                  {row.impact.overBudgetCents > 0 && ' · Above reserve ' + money(row.impact.overBudgetCents)}
                  {' · Remaining after ' + money(row.impact.remainingAfterCents)}
                </Text>}
                <HStack justify="space-between" mt={1}>
                  <Badge>{row.removed ? 'Removed' : row.excluded ? 'Excluded' : row.type}</Badge>
                  {!selected.archivedAt && !funds.find(fund => fund.id === row.fundId)?.archivedAt && row.type === 'allocation' && !row.removed && <Button size="xs" colorScheme="red" variant="outline" isDisabled={saving} onClick={() => removeAllocation(row)}>Remove allocation</Button>}{!selected.archivedAt && !funds.find(fund => fund.id === row.fundId)?.archivedAt && ['actual', 'pending'].includes(row.type) && <Button size="xs" onClick={() => toggleExclusion(row)}>{row.excluded ? 'Re-include' : 'Exclude'}</Button>}
                </HStack>
              </Box>)}
            </Box>}
                </TabPanel>
                <TabPanel px={0} maxH="50vh" overflow="auto"><FundFunding key={activeId + ":" + revision} fund={selected} state={state} entries={entries} categories={categories} tags={tags} schedule={schedule} /></TabPanel>
                <TabPanel px={0} maxH="50vh" overflow="auto"><FundProjection fund={selected} days={days} /></TabPanel>
              </TabPanels>
            </Tabs>
            {!showArchived && <HStack flexWrap="wrap" bg={mutedBg} p={2}>
              <Button colorScheme="blue" size="sm" isDisabled={!adjustable.length} onClick={() => { setAdjustment({ amount: '', note: '', fundId: String(adjustable[0]?.id || ''), transferToId: '' }); adjust.onOpen(); }}>Adjust / move money</Button>
              {selected.active && selected.fundType === 'operating' &&
                <CarryoverReset key={activeId} fundId={activeId} onChanged={changed}
                  disabled={saving || !(state?.carryInCents > 0 && (state.ownRemainingCents ?? state.remainingCents) > 0)} />}
              {!selected.parentId && <Button size="sm" onClick={addChild}>Add subfund</Button>}
            </HStack>}
          </VStack>
        </Grid>}
    </Box>
    <Drawer isOpen={form.isOpen} onClose={form.onClose} size="lg"><DrawerOverlay /><DrawerContent><DrawerCloseButton /><DrawerHeader>{editingFund?.id ? 'Fund settings' : editingFund?.parentId ? 'Add sub-fund' : 'Create fund'}</DrawerHeader><DrawerBody>{error && <Alert status="error" mb={4}><AlertIcon />{error}</Alert>}{!editingFund?.archivedAt && <OperationalFundForm today={base?.today} state={states.get(editingFund?.id)} accountKey={accountKey} categories={categories} tags={tags} funds={funds} fund={editingFund} onSave={save} onCancel={form.onClose} saving={saving} />}{archivedParent && <Text>Restore {archivedParent.name} first.</Text>}{editingFund?.id && <Button mt={6} mr={3} colorScheme="blue" isLoading={saving} isDisabled={Boolean(archivedParent)} onClick={() => setArchive(editingFund)}>{editingFund.archivedAt ? 'Restore fund' : 'Archive fund'}</Button>}{editingFund?.id && <Button mt={6} colorScheme="red" variant="outline" onClick={() => remove(editingFund)}>Delete fund</Button>}</DrawerBody></DrawerContent></Drawer>
      <Drawer isOpen={adjust.isOpen} onClose={adjust.onClose} size="md"><DrawerOverlay /><DrawerContent><DrawerCloseButton /><DrawerHeader>Adjust reserved money</DrawerHeader><DrawerBody>{error && <Alert status="error" mb={4}><AlertIcon />{error}</Alert>}<Box as="form" onSubmit={saveAdjustment}><VStack spacing={4} align="stretch"><Text>Record a deposit or withdrawal from the fund without changing the opening balance. Use a negative amount to remove money.</Text><FormControl isRequired><FormLabel>Fund</FormLabel><Select value={adjustment.fundId} onChange={event => setAdjustment({ ...adjustment, fundId: event.target.value, transferToId: '' })}>{adjustable.map(member => <option value={member.id} key={member.id}>{member.name}</option>)}</Select></FormControl><FormControl isRequired><FormLabel>Amount (+ add / − remove)</FormLabel><Input type="number" step="0.01" required value={adjustment.amount} onChange={event => setAdjustment({ ...adjustment, amount: event.target.value })} /></FormControl><FormControl><FormLabel>Move removed money to (optional)</FormLabel><Select value={adjustment.transferToId} onChange={event => setAdjustment({ ...adjustment, transferToId: event.target.value })}><option value="">Adjustment only — no destination</option>{funds.filter(member => member.id !== Number(adjustment.fundId) && member.fundType !== 'operating' && !member.archivedAt && member.active && (!member.parentId || funds.find(parent => parent.id === member.parentId)?.active)).map(member => <option value={member.id} key={member.id}>{member.parentId ? `${funds.find(parent => parent.id === member.parentId)?.name} / ` : ''}{member.name}</option>)}</Select><Text fontSize="sm" color="gray.500" mt={2}>{adjustment.transferToId ? 'Enter a negative amount. The same amount will be added to the destination fund.' : 'Adjustment only changes this fund. Removing money releases it to available-to-spend; adding money reserves it. No bank transaction is created.'}</Text></FormControl><FormControl isRequired><FormLabel>Reason</FormLabel><Input required value={adjustment.note} onChange={event => setAdjustment({ ...adjustment, note: event.target.value })} /></FormControl><Button type="submit" colorScheme="blue" isLoading={saving}>Record entry</Button></VStack></Box></DrawerBody></DrawerContent></Drawer>
    <AllocationHistory accountKey={accountKey} currentStates={currentStates} revision={revision} onRemove={removeAllocation} saving={saving} />
    </>
  );
};
export default OperationalFundsManager;

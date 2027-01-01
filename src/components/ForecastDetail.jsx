import { createContext, useContext, useState } from 'react';
import { balanceWalkthrough, dailyMovement, periodOpening, recurringWarnings } from '../forecastDetail';
import {
  Badge, Box, Button, Heading, HStack, Table, Tbody, Td, Text, Th, Thead, Tr, VStack, useColorModeValue,
} from '@chakra-ui/react';
import { formatCurrency } from '../utils';

const money = cents => formatCurrency((cents || 0) / 100);
const signed = amount => `${amount > 0 ? '+' : ''}${formatCurrency(Number(amount || 0))}`;
const decision = event => event.verifiedEarly && event.balanceInference === 'baseline'
  ? 'Already reconciled · no additional cash effect'
  : event.priorId
  ? 'Updates LM #' + event.priorId + ' (' + money(event.priorCents) + ')'
  : ({
  opening: event.balanceInference === 'since-baseline' ? 'Change since reconciliation' : event.type === 'recurring-projected' ? 'Missing recurring occurrence → opening adjustment'
    : event.lunchMoneySource === 'recurring' ? 'LM recurring transaction → opening adjustment'
      : `Assumed outstanding → opening adjustment${event.tagNames?.length ? ` (${event.tagNames.join(', ')})` : event.isPending || event.is_pending ? ' (LM pending flag)' : ''}`,
  projected: `Applied on ${event.date}`,
  'included-in-bank': event.balanceInference === 'baseline' ? 'Covered by baseline' : event.balanceInference ? 'Inferred from previous balance observations' : 'Assumed included in synced balance',
  'outside-horizon': 'Outside the calculated horizon',
  'recurring-satisfied': 'Skipped: an LM transaction satisfies this recurring occurrence',
})[event.modelTreatment] || event.modelTreatment;

const Expanded = createContext(true);
const pageSize = 50;

const ReportTable = ({ headers, rows, numericFrom = headers.length - 2 }) => {
  const bg = useColorModeValue('white', 'gray.700');
  const expanded = useContext(Expanded);
  const [page, setPage] = useState(0);
  const last = Math.ceil(rows.length / pageSize) - 1;
  const current = Math.min(page, last);
  const from = current * pageSize;
  if (!expanded && rows.length > pageSize) return null;
  return !rows.length ? <Text color="gray.500" mt={3}>None in the queried range.</Text> :
    <Box mt={3}>
    {last > 0 && <HStack justify="end" my={2} fontSize="sm">
      <Text>{from + 1}–{Math.min(from + pageSize, rows.length)} of {rows.length}</Text>
      <Button size="xs" isDisabled={!current} onClick={() => setPage(current - 1)}>Previous</Button>
      <Button size="xs" isDisabled={current === last} onClick={() => setPage(current + 1)}>Next</Button>
    </HStack>}
    <Box key={current} overflow="auto" maxH="440px"><Table size="sm"><Thead position="sticky" top={0} bg={bg} zIndex={1}><Tr>{headers.map((header, index) => <Th key={header} isNumeric={index >= numericFrom}>{header}</Th>)}</Tr></Thead><Tbody>
      {rows.slice(from, from + pageSize).map((row, index) => <Tr key={index}>{row.map((cell, column) => <Td key={column} isNumeric={column >= numericFrom} whiteSpace={column >= numericFrom ? 'nowrap' : undefined}>{cell}</Td>)}</Tr>)}
    </Tbody></Table></Box></Box>;
};

const Section = ({ title, children, open = false }) => {
  const [expanded, setExpanded] = useState(open);
  return <Box as="details" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}
    borderTopWidth="1px" py={4}>
    <Box as="summary" cursor="pointer" fontWeight="semibold">{title}</Box>
    <Expanded.Provider value={expanded}>{children}</Expanded.Provider>
  </Box>;
};

const ForecastDetail = ({ projection, account }) => {
  const bg = useColorModeValue('white', 'gray.700');
  const totalBg = useColorModeValue('blue.50', 'blue.900');
  if (!projection?.openingBalance) return null;
  const { integrity } = projection;
  const opening = projection.openingBalance;
  const events = projection.eventDecisions || [];
  const visibleEvents = events.filter(event => event.modelTreatment !== 'outside-horizon');
  const lmEvents = visibleEvents.filter(event => event.type !== 'recurring-projected');
  const recurringEvents = visibleEvents.filter(event => event.type === 'recurring-projected');
  const warnings = recurringWarnings(lmEvents, recurringEvents, opening.date);
  const fundRoots = projection.operationalFunds || [];
  const funds = fundRoots.flatMap(root => [{ ...root, displayName: root.name }, ...(root.children || []).map(child => ({ ...child, displayName: `${root.name} → ${child.name}` }))]);
  const allocations = projection.dailyBalances.flatMap(day => (day.operationalFundAnnotations || []).map(row => ({ ...row, date: day.date })));
  const drawdowns = projection.dailyBalances.flatMap(day => (day.operationalFundDrawdowns || []).map(row => ({ ...row, date: day.date })));
  const eventRows = list => list.map(event => [
    <Box key="event"><Text>{event.date} · {event.description}</Text><Text fontSize="xs" color="gray.500">{event.transactionId ? `LM #${event.transactionId}` : `Recurring #${event.recurringId}`} · {event.lunchMoneySource || event.type}{event.auditClearance ? ' · verified retained replacement' : ''}</Text></Box>,
    decision(event), signed(event.lmAmount ?? event.amount), signed(event.todayImpact),
  ]);
  const { start, steps, working, adjusted, outstanding, difference } = balanceWalkthrough(opening, events);
  const line = (label, value, bold = false) => <HStack justify="space-between" py={2} gap={4}
    fontWeight={bold ? 'bold' : 'normal'} borderTopWidth={bold ? '1px' : 0}>
    <Text>{label}</Text><Text whiteSpace="nowrap" fontVariantNumeric="tabular-nums">{value}</Text>
  </HStack>;
  const breakdown = step => !step.rows.length ? null :
    <Section key={step.label} title={<Box as="span">{step.label} ({step.rows.length})
      <Box as="span" float="right">{signed(step.change / 100)}</Box></Box>}>
      <ReportTable headers={['Date', 'Activity', 'Change', 'Running balance']} rows={step.rows.map(e => [
        e.date, [e.description, e.transactionId && 'LM #' + e.transactionId,
          e.priorId && decision(e) + ' to ' + signed(e.lmAmount)].filter(Boolean).join(' · '),
        signed(e.amount), money(e.running),
      ])} />
    </Section>;
  return <VStack align="stretch" spacing={4}>
    <Box><Heading size="lg">Forecast Detail</Heading><Text mt={1}>{account?.name} · {opening.date}</Text></Box>
    <Box bg={bg} borderWidth="1px" borderRadius="md" p={5}>
      <Heading size="md" mb={2}>1. Current working balance</Heading>
      {line(opening.baseline ? 'Reconciled on ' + opening.baseline.day : 'Lunch Money synced balance', money(start))}
      <Text fontSize="sm" color="gray.500">{opening.baseline ? 'Only changes since reconciliation are added.' : 'Outstanding transactions adjust the synced balance.'} Expand a row to follow each change.</Text>
      {steps.slice(0,3).map(breakdown)}
      {line('Working balance before recurring items', money(working), true)}
      {opening.baseline && <Section title={difference ? 'Check Lunch Money · ' + signed(difference / 100) + ' difference' : 'Matches adjusted Lunch Money balance'} open={Boolean(difference)}>
        <Text fontSize="sm">This comparison checks the starting cash. It adds nothing to the forecast.</Text>
        {line('LM synced balance', formatCurrency(opening.syncedAccountBalance))}
        {!!outstanding.length && <ReportTable headers={['Date','Outstanding activity','LM ID','Amount']} rows={outstanding.map(e => [e.date,e.description,e.transactionId,signed(e.lmAmount)])} />}
        {line('Adjusted LM balance', money(adjusted), true)}
        {line('Working balance minus adjusted LM', signed(difference / 100))}
      </Section>}
      {!!opening.baseline?.verifiedFuture?.length && <Section title="Future-dated transactions already included in baseline">
        <Text fontSize="sm">Verified {opening.baseline.verifiedAt}. The LM date identifies the obligation. Only changes since verification affect working cash.</Text>
        <ReportTable headers={['LM date / transaction', 'Current status', 'Included', 'Change']} rows={opening.baseline.verifiedFuture.map(row => [
          `${row.date} · #${row.id} · ${row.description || 'Transaction'} (${row.bankStatus} at verification)`,
          row.status + (row.replacementId ? ' · LM #' + row.replacementId : ''), signed(row.cents / 100), signed(row.changeCents / 100),
        ])} />
      </Section>}
      {opening.baseline?.issues?.map(issue => <Text key={issue} fontSize="sm">{issue}</Text>)}
      <Heading size="md" mt={5} mb={2}>2. Bills and income through today</Heading>
      <Text fontSize="sm" mb={2}>Unmatched occurrences stay in the forecast until matched. Future activity applies on its scheduled date.</Text>
      {steps.slice(3,5).map(breakdown)}
      {!steps.slice(3).some(step => step.rows.length) && <Text>No additional activity due today.</Text>}
      {line('Adjusted opening ledger', formatCurrency(opening.ledgerBalance))}
      {breakdown(steps[5])}
      {line('Projected ledger today', formatCurrency(opening.projectedLedgerBalance), true)}
      <Heading size="md" mt={5} mb={2}>3. Money set aside</Heading>
      {fundRoots.map(fund => <Box key={fund.id ?? fund.name}>{line(fund.name, money(-fund.remainingCents))}</Box>)}
      {line('Total reserved including sub-funds', signed(-opening.reservedOperationalFunds), true)}
      {projection.fundsComplete === false && <Text fontWeight="bold">Incomplete fund data. Available cash may be overstated.</Text>}
      <HStack justify="space-between" bg={totalBg} p={4} borderRadius="md" mt={3}><Heading size="sm">Available to Spend Today</Heading><Text fontSize="2xl" fontWeight="bold">{formatCurrency(opening.availableToSpend)}</Text></HStack>
      <Text fontSize="xs" color="gray.500" mt={3}>LM balance {formatCurrency(opening.syncedAccountBalance)} · Updated {account?.lastUpdated || 'not supplied by Lunch Money'}. Calculated {new Date(projection.generatedAt).toLocaleString("en-US", { timeZone: projection.timezone })} {projection.timezone}.</Text>
      <Text fontSize="xs" color="gray.500">LM activity queried {projection.queryStartDate} through {projection.queryEndDate}. Future commitments affect their scheduled dates. Verified early activity is already included. The model checks at least 90 days even when the chart shows less.</Text>
    </Box>
    <Box bg={bg} borderWidth="1px" borderRadius="md" p={{ base: 4, lg: 5 }}>
      <Heading size="md" mb={3}>Transaction and fund details</Heading>
      <Section title="Daily balances from the chart">
        <Text fontSize="sm">Previous available plus account activity and the change in available cash from fund reservations equals the chart balance.</Text>
        <ReportTable numericFrom={1} headers={['Date', 'Previous available', 'Account activity', 'Fund impact', 'Available']} rows={projection.dailyBalances.slice(1).map((day, index) => {
          const move = dailyMovement(projection.dailyBalances, index + 1);
          return [day.date, money(move.previousAvailable), signed(move.activity / 100), signed(move.fundImpact / 100), money(move.available)];
        })} />
      </Section>
      <Section title={`Lunch Money transactions · ${lmEvents.length} records, including future-dated`}>
        <Text fontSize="sm" color="gray.500" mt={2}>The model applies outstanding activity once. Audit annotations do not change these amounts. The amount column shows the full transaction. Today’s impact shows only the change applied to the starting balance.</Text>
        {warnings.map(({ entry, candidate }) => <Box key={entry.transactionId} my={2} px={3} py={2}
          borderLeftWidth="3px" borderColor="orange.400" fontSize="sm">
          <Text fontWeight="semibold">Possible duplicate · {entry.date}</Text>
          <Text>Manual · {entry.description} · {signed(entry.amount)} (LM #{entry.transactionId})</Text>
          <Text>Recurring · {candidate.description} · {signed(candidate.amount)} (#{candidate.recurringId})</Text>
          <Text>Both count. Check whether these are separate transactions.</Text>
        </Box>)}
        <ReportTable headers={['Activity / source', 'Model treatment', 'Amount', 'Today’s impact']} rows={eventRows(lmEvents)} />
      </Section>
      <Section title={`Recurring forecasts · ${recurringEvents.length} supplied missing occurrences`}>
        <ReportTable headers={['Occurrence', 'Model treatment', 'Amount', 'Today’s impact']} rows={eventRows(recurringEvents)} />
        <Heading size="sm" mt={4}>Recurring schedule decisions</Heading>
        <Text fontSize="sm">Lunch Money can list the scheduled date and the linked payment date separately. Only projected amounts affect the forecast again. Future commitments affect cash on their scheduled dates.</Text>
        <ReportTable headers={['Occurrence', 'Model treatment', 'Scheduled amount', 'Today’s impact']} rows={(projection.recurringOccurrences || []).map(row => {
          const event = recurringEvents.find(event => String(event.recurringId) === String(row.recurringId) && (event.originalDate || event.date) === row.date);
          const treatment = row.overrideStatus === 'Active' ? (row.skipped ? 'Skipped by override' :
            'Override · ' + row.overrideDate + ' · ' + signed(row.overrideCents / 100))
            : row.overrideStatus === 'Resolved' ? 'Override fulfilled by linked activity'
            : row.overrideStatus === 'Needs Review' ? 'Override suspended · check Recurring'
            : event ? decision(event) : row.status === 'matched' ? `Linked payment${row.transactionId ? ` · LM #${row.transactionId}` : ''} · no extra projection`
            : row.status === 'missing' ? 'No prediction: nearby found transaction satisfies this occurrence (within 3 days)' : 'Scheduled date only · LM reports no missing payment';
          return [`${row.date} · ${row.description} · #${row.recurringId}`, treatment, signed(row.amount), signed(event?.todayImpact)];
        })} />
      </Section>
      <Section title={`Fund reservations · ${formatCurrency(opening.reservedOperationalFunds)} held today`}>
        <Text fontSize="sm" color="gray.500" mt={2}>A parent&apos;s combined hold includes its sub-funds. Only the combined hold is deducted. Each sub-fund still requires its own funding.</Text>
        <ReportTable headers={['Fund / sub-fund', 'Type / current period', 'Reserved here only', 'Combined hold']} rows={funds.map(fund => [
          fund.displayName, `${fund.fundType} · ${fund.periodStart}${fund.periodEnd ? ` – ${fund.periodEnd}` : ' onward'}`,
          money(fund.ownRemainingCents ?? fund.remainingCents), fund.parentId ? 'Included above' : money(fund.remainingCents),
        ])} />
        <Heading size="sm" mt={4}>Funding and rollover behind each balance</Heading>
        <ReportTable headers={['Fund / sub-fund', 'Funding mode', 'Period funding', 'Carry-in']} rows={funds.map(fund => [
          fund.displayName, fund.allocationMode === 'scheduled' ? (fund.allocationEndDate ? 'Scheduled through ' + fund.allocationEndDate : 'Scheduled') : 'Manual / opening funding', money(fund.allocationCents), money(fund.carryInCents),
        ])} />
        <Heading size="sm" mt={4}>Spending, deposits, refunds, and adjustments used by the funds</Heading>
        <ReportTable headers={['Fund activity', 'Treatment', 'Amount', 'Covered / restored']} rows={fundRoots.flatMap(root => (root.transactions || []).map(row => [
          `${row.date} · ${root.name}${row.subFundName ? ` → ${row.subFundName}` : ''} · ${row.description}`,
          row.excluded ? 'Excluded from fund only' : row.type === 'adjustment' ? 'Reservation adjustment; no bank transaction' : row.overBudgetCents ? `${money(row.overBudgetCents)} exceeds this fund’s funding` : 'Included in remaining reservation',
          signed(row.amount), row.excluded ? '—' : row.type === 'adjustment' ? 'Adjustment' : money((row.coveredCents || 0) + (row.restoredCents || 0)),
        ]))} />
      </Section>
      <Section title={`Future fund period changes · ${allocations.length} occurrences`}>
        <Text fontSize="sm" color="gray.500" mt={2}>Each operating hold reduces Available to Spend by the scheduled amount. Actual spending determines carryover when the period closes. Savings openings include prior savings and new funding. Only new funding reduces availability.</Text>
        <ReportTable numericFrom={2} headers={['Date / fund', 'Source', 'New hold or funding', 'Available impact', 'Projected opening']} rows={allocations.map(row => [
          `${row.date} · ${row.name}`, row.sourceFundName || row.name, money(row.allocationCents),
          signed(-(row.reservedDeltaCents ?? row.allocationCents) / 100),
          row.fundType === 'operating' ? 'Depends on spending' : money(periodOpening(row)) + ' (' + money(row.carryInCents) + ' carried)',
        ])} />
      </Section>
      <Section title={`Future spending against funds · ${drawdowns.length} changes`}>
        <ReportTable headers={['Date / fund', 'Source', 'Covered spending', 'Reserved inflows']} rows={drawdowns.map(row => [
          `${row.date} · ${row.name}`, row.sourceFundName || row.name, money(row.coveredCents), money(row.restoredCents),
        ])} />
      </Section>
      {integrity && <Box py={3} borderTopWidth="1px">
        <Heading size="sm">Daily balance checks</Heading>
        {integrity.issue ? <Text role="alert" color="red.500">{integrity.date && integrity.date + ' · '}{integrity.issue}
          {integrity.difference != null && ' · Difference ' + money(integrity.difference)}</Text>
          : <Text>Cash activity, fund holds and Available to Spend agree across {integrity.days} days through {integrity.end}.</Text>}
        <Text fontSize="sm">Checks the arithmetic using loaded data. Missing transactions or incorrect categories can still affect the result.</Text>
      </Box>}
      {projection.timings && <Section title="Refresh performance">
        <Text fontSize="sm">Times overlap. Total includes the separate recurring request, network and calculation through chart preparation.</Text>
        {Object.entries({ elapsed: 'Total before rendering', total: 'Ledger and funds server request',
          transactions: 'Lunch Money transactions and tags', history: 'Read fund history',
          model: 'Calculate funds', writes: 'Save fund changes', browser: 'Browser calculation' })
          .filter(([key]) => Number.isFinite(projection.timings[key]))
          .map(([key, label]) => <Box key={key}>{line(label, projection.timings[key].toFixed(1) + ' ms')}</Box>)}
        {line('Completed periods reused', projection.timings.reusedPeriods || 0)}
      </Section>}
      <Badge mt={3}>Read-only calculation report</Badge>
    </Box>
  </VStack>;
};
export default ForecastDetail;

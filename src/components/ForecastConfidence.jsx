import { useEffect, useState } from 'react';
import { Alert, AlertIcon, Badge, Box, HStack, Text, Tooltip } from '@chakra-ui/react';
import { assessForecastConfidence } from '../forecastConfidence';
import { formatCurrency } from '../utils';

export default function ForecastConfidence({ account, projection, error, previous, showTransactions }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 60000); return () => clearInterval(timer); }, []);
  const result = assessForecastConfidence({ account, projection, error, previous, now });
  const date = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : 'Not supplied';
  return <Alert status={result.status === 'Current' ? 'success' : result.status === 'Cannot assess' ? 'error' : 'warning'} borderRadius="md" alignItems="start">
    <AlertIcon /><Box minW={0} w="100%" as="details">
      <Tooltip hasArrow placement="bottom-start" label={[result.issues[0]?.title || 'No calculation warnings',
        ...Object.entries(result.points || {}).map(([name, points]) => name + ' ' + points + ' pts'),
        'Select for details'].join(' · ')}>
        <Box as="summary" cursor="pointer">
          <HStack as="span" display="inline-flex" flexWrap="wrap">
            <Text as="span" fontWeight="bold">Forecast Confidence</Text>
            <Badge fontSize="lg" colorScheme={result.color}>{result.score == null ? result.status : `${result.score}/100 · ${result.rating}`}</Badge>
            <Text as="span" fontSize="sm">{result.issues.length ? `${result.issues.length} observations` : 'View details'}</Text>
          </HStack>
        </Box>
      </Tooltip>
      <Text fontSize="sm" mt={2}>The score summarizes checks on the available data. It never changes the calculation.</Text>
      <Text fontSize="sm">{Object.entries(result.points || {}).map(([key, n], i) => key + ' ' + n + '/' + [30,25,20,15,10][i]).join(' · ')}</Text>
      <Text fontSize="sm">Balance updated {date(result.balanceAt)} · Calculated {date(result.calculatedAt)}</Text>
      <Text fontSize="sm">Last saved reconciliation {date(projection?.review?.completedAt)} · A recent, reconciled report earns 10 points. Manual reviews outside the app are unavailable.</Text>
      {result.pendingCount > 0 && <Text fontSize="sm">{result.pendingCount} opening placeholders: {formatCurrency(result.pendingCents / 100)}. Ordinary pending activity is not itself an error.</Text>}
      {result.issues.map(issue => <Box key={issue.code} mt={3}><Text fontWeight="semibold" fontSize="sm">{issue.title}</Text><Text fontSize="sm">{issue.detail}</Text>{issue.events?.length > 0 && <><Text fontSize="sm">{issue.events.length} records · net {formatCurrency(issue.amountCents / 100)}</Text>{showTransactions && <Box maxH="180px" overflowY="auto">{issue.events.map((event, index) => <Text key={`${event.id}:${index}`} fontSize="xs">{event.date} · {event.description} · {formatCurrency(event.amount)} · #{event.id}</Text>)}</Box>}</>}</Box>)}
    </Box>
  </Alert>;
}

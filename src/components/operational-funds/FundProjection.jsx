import { Box, Heading, HStack, Stack, Text, useColorModeValue } from '@chakra-ui/react';
import { Chart, CategoryScale, LinearScale, LineElement, PointElement, Filler, Tooltip } from 'chart.js';
import { Line } from 'react-chartjs-2';
import { dateText, money } from './FundTable';
import { fundSeries } from './planningCalculations';

Chart.register(CategoryScale, LinearScale, LineElement, PointElement, Filler, Tooltip);

export default function FundProjection({ fund, days }) {
  const ink = useColorModeValue('#4A5568', '#CBD5E0');
  const blue = useColorModeValue('#1976C4', '#63B3ED');
  const points = fundSeries(days, fund.id);
  if (!points.length) return <Text>No complete 90-day projection available for this fund.</Text>;
  const first = points[0];
  const last = points.at(-1);
  const labels = points.map(p => dateText(p.date));
  const data = { labels, datasets: [{
    label: fund.name, data: points.map(p => p.cents), stepped: 'before',
    fill: 'origin', borderColor: blue, backgroundColor: blue + '30',
    borderWidth: 2, pointRadius: 0, pointHoverRadius: 4,
  }] };
  const options = {
    responsive: true, maintainAspectRatio: false, animation: false,
    interaction: { intersect: false, mode: 'index' },
    plugins: { legend: { display: false }, tooltip: { callbacks: { label: ctx => money(ctx.parsed.y) } } },
    scales: {
      x: { grid: { display: false }, ticks: { color: ink, maxRotation: 0, maxTicksLimit: 5,
        callback: i => labels[i].split(',')[0] } },
      y: { beginAtZero: true, suggestedMax: 100, grid: { color: ink + '26' },
        ticks: { color: ink, maxTicksLimit: 6, callback: cents => money(cents) } },
    },
  };
  return <Stack spacing={3}>
    <Heading size="sm">90-day projection</Heading>
    <HStack justify="space-between">
      {[first, last].map(p => <Box key={p.date} textAlign={p === first ? 'left' : 'right'}>
        <Text fontSize="xs">{dateText(p.date)}</Text><Text fontWeight="bold">{money(p.cents)}</Text>
      </Box>)}
    </HStack>
    <Box h="220px" minW={0} position="relative">
      <Line data={data} options={options} aria-label={fund.name + ' projected balance over 90 days'} />
    </Box>
    <Text fontSize="sm">Includes scheduled funding and known transactions{first.grouped ? ', including subfunds' : ''}. Assumes no additional spending. Operating balances follow rollover limits.</Text>
    <Box as="details" fontSize="sm"><Box as="summary" cursor="pointer">Balance changes</Box>
      {points.filter((p, i) => !i || p.cents !== points[i - 1].cents).map(p =>
        <HStack key={p.date} justify="space-between" py={1}><Text>{dateText(p.date)}</Text><Text>{money(p.cents)}</Text></HStack>)}
    </Box>
  </Stack>;
}

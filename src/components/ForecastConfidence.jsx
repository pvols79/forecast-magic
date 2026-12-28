import { useEffect, useState } from 'react';
import { Badge, Box, Text } from '@chakra-ui/react';
import { assessForecastConfidence } from '../forecastConfidence';

export default function ForecastConfidence({ account, projection, error }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  const { score, rating, color, issues, summary } = assessForecastConfidence({ account, projection, error, now });
  const more = issues.length > 2;
  return <Box as={more ? 'details' : 'div'} borderWidth="1px" borderRadius="md" p={3}>
    <Box as={more ? 'summary' : 'div'} cursor={more ? 'pointer' : undefined}>
      <Text as="span" fontWeight="semibold">Forecast Confidence</Text>
      <Badge mx={3} colorScheme={color}>{score != null && score + '/100 · '}{rating}</Badge>
      <Text as="span" fontSize="sm">{issues.slice(0,2).join(' · ') || summary}{more && ' · +' + (issues.length - 2)}</Text>
    </Box>
    {more && <Text fontSize="sm" mt={2}>{issues.slice(2).join(' · ')}</Text>}
  </Box>;
}

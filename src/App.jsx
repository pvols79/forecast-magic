import Overrides from "./components/Overrides";
import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Alert, Box, Button, Container, Flex, Heading, HStack, Icon, IconButton, Image,
  SimpleGrid, Spinner, Text as ChakraText, VStack, useColorMode, useColorModeValue,
} from '@chakra-ui/react';
import { MdError } from 'react-icons/md';
import { FaMoon, FaSun } from 'react-icons/fa';
import ApiKeyInput from './components/ApiKeyInput';
import AccountSelector from './components/AccountSelector';
import ProjectionHorizonSelector from './components/ProjectionHorizonSelector';
import CashFlowChart from './components/CashFlowChart';
import KeyEvents from './components/KeyEvents';
import NegativeBalanceAlerts from './components/NegativeBalanceAlerts';
import LegalNotice from './components/LegalNotice';
import AdminMetrics from './components/AdminMetrics';
import HouseholdFundSummaries from './components/HouseholdFundSummaries';
import SettingsMenu from './components/SettingsMenu';
import ViewModeControl from './components/ViewModeControl';
import BrandMark from './components/BrandMark';
import OperationalFundsManager from './components/operational-funds/OperationalFundsManager';
import AdminWorkflow from './components/AdminWorkflow';
import DuplicateReview from './components/DuplicateReview';
import ShareReportButton from './components/ShareReportButton';
import { getAccounts, getRecurringData, getPlaidAccounts, getForecastLedger } from './lunchmoney';
import { projectCashFlow } from './projection';
import { applyOperationalFunds } from './availableToSpend';
import { addDays } from '../server/domain/periods';
import { getNinetyDayLow } from './forecastDetail';
import ForecastDetail from './components/ForecastDetail';
import { checkForecast } from './forecastIntegrity';
import ForecastConfidence from './components/ForecastConfidence';
import {
  clearApiKey, getApiErrorMessage, getAuthStatus,
  getSettings, loginAdmin, logoutAdmin, saveApiKey, updateTimezone,
} from './backendApi';

const getDateInTimezone = (date, timezone) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
};

const addMonths = (dateString, months) => {
  const [year, month, day] = dateString.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.toISOString().slice(0, 10);
};

const recurringLookback = dateString => {
  const [year, month] = dateString.split('-').map(Number);
  return new Date(Date.UTC(year, month - 4, 1)).toISOString().slice(0, 10);
};

function App() {
  const [authStatus, setAuthStatus] = useState(null);
  const [settings, setSettings] = useState(null);
  const [isAdminView, setIsAdminView] = useState(false);
  const [accounts, setAccounts] = useState([]);
  const [selectedAccountId, setSelectedAccountId] = useState(() => localStorage.getItem('lm_selected_account_id'));
  const [projectionHorizon, setProjectionHorizon] = useState(() => {
    const storedHorizon = localStorage.getItem('lm_projection_horizon');
    return storedHorizon ? parseInt(storedHorizon, 10) : 3;
  });
  const [projection, setProjection] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [activePage, setActivePage] = useState('forecast');
  const [fundRefresh, setFundRefresh] = useState(0);
  const [duplicateScanRequest, setDuplicateScanRequest] = useState(0);
  const projectionRequest = useRef(0);
  const { colorMode, toggleColorMode } = useColorMode();

  const bg = useColorModeValue('brand.100', 'brand.900');
  const headerBg = useColorModeValue('brand.200', 'brand.800');
  const panelBg = useColorModeValue('white', 'gray.700');

  useEffect(() => {
    const initialize = async () => {
      setLoading(true);
      try {
        const [nextAuthStatus, nextSettings] = await Promise.all([getAuthStatus(), getSettings()]);
        let timezone = nextSettings.timezone;
        if (!timezone) {
          timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
          await updateTimezone(timezone);
        }
        setAuthStatus(nextAuthStatus);
        setIsAdminView(nextAuthStatus.isAdmin);
        setSettings({ ...nextSettings, timezone });
      } catch (initializationError) {
        setError(`Unable to connect to the local application server. ${getApiErrorMessage(initializationError)}`);
      } finally {
        setLoading(false);
      }
    };
    initialize();
  }, []);

  useEffect(() => {
    if (selectedAccountId) localStorage.setItem('lm_selected_account_id', selectedAccountId);
    else localStorage.removeItem('lm_selected_account_id');
  }, [selectedAccountId]);

  useEffect(() => {
    localStorage.setItem('lm_projection_horizon', projectionHorizon.toString());
  }, [projectionHorizon]);

  useEffect(() => {
    if (!settings?.apiKeyConfigured) return;
    setLoading(true);
    setError(null);
    Promise.all([getAccounts(), getPlaidAccounts()])
      .then(([manualAccounts, plaidAccounts]) => {
        const allAccounts = [...manualAccounts, ...plaidAccounts];
        setAccounts(allAccounts);
        const storedAccountId = localStorage.getItem('lm_selected_account_id');
        const storedAccount = storedAccountId
          ? allAccounts.find(account => account.key === storedAccountId || String(account.id) === storedAccountId)
          : null;
        setSelectedAccountId(storedAccount?.key || allAccounts[0]?.key || null);
      })
      .catch(accountError => setError(`Error fetching data from Lunch Money. ${getApiErrorMessage(accountError)}`))
      .finally(() => setLoading(false));
  }, [settings?.apiKeyConfigured]);

  const handleApiKeySubmit = async key => {
    setLoading(true);
    setError(null);
    try {
      await saveApiKey(key);
      setSettings(current => ({ ...current, apiKeyConfigured: true }));
    } catch (apiKeyError) {
      setError(getApiErrorMessage(apiKeyError));
    } finally {
      setLoading(false);
    }
  };

  const handleClearApiKey = async () => {
    try {
      await clearApiKey();
      setSettings(current => ({ ...current, apiKeyConfigured: false }));
      setAccounts([]);
      setSelectedAccountId(null);
      setProjection(null);
      setError(null);
      localStorage.removeItem('lm_selected_account_id');
    } catch (clearError) {
      setError(getApiErrorMessage(clearError));
    }
  };

  const handleRefresh = async () => {
    if (!settings?.apiKeyConfigured) return;
    setLoading(true);
    setError(null);
    try {
      const [manualAccounts, plaidAccounts] = await Promise.all([getAccounts(), getPlaidAccounts()]);
      const allAccounts = [...manualAccounts, ...plaidAccounts];
      const selectedStillExists = allAccounts.some(account => account.key === selectedAccountId);
      setAccounts(allAccounts);
      setSelectedAccountId(selectedStillExists ? selectedAccountId : allAccounts[0]?.key || null);
      setFundRefresh(value => value + 1);
    } catch (refreshError) {
      setError(`Error refreshing data from Lunch Money. ${getApiErrorMessage(refreshError)}`);
      throw refreshError;
    } finally {
      setLoading(false);
    }
  };

  const handleLogin = async password => {
    try {
      await loginAdmin(password);
      const nextAuth = await getAuthStatus();
      setAuthStatus(nextAuth);
      setIsAdminView(true);
      setError(null);
    } catch (loginError) {
      setError(getApiErrorMessage(loginError));
    }
  };

  const handleLogout = async () => {
    await logoutAdmin();
    if (authStatus.multiUser) return window.location.replace('/signin');
    setAuthStatus(await getAuthStatus());
    setIsAdminView(false);
    setActivePage('forecast');
  };

  const handleGenerateProjection = useCallback(async () => {
    if (!selectedAccountId || !projectionHorizon || !settings?.timezone) return;
    const requestId = ++projectionRequest.current;
    const requestedAt = new Date().toISOString();
    setLoading(true);
    setProjection(null);
    setError(null);
    const startDate = getDateInTimezone(new Date(), settings.timezone);
    const endDate = addMonths(startDate, projectionHorizon);
    const modelEndDate = [endDate, addDays(startDate, 90)].sort().at(-1);
    const queryStartDate = recurringLookback(startDate);

    try {
      const [recurringData, ledger] = await Promise.all([
        getRecurringData(queryStartDate, modelEndDate),
        getForecastLedger(selectedAccountId, startDate, modelEndDate, isAdminView ? 'admin' : 'household'),
      ]);
      const { fundProjection } = ledger;
      if (!fundProjection) throw Error('Missing fund projection. Refresh the application.');
      const received = performance.now();
      const events = [...ledger.transactions, ...recurringData.events];
      const build = throughDate => applyOperationalFunds(projectCashFlow(
        [ledger.account],
        events,
        selectedAccountId,
        projectionHorizon,
        { anchorDate: startDate, endDate: throughDate }
      ), fundProjection);
      const fullProjection = build(modelEndDate);
      if (requestId !== projectionRequest.current) return;
      const selectedProjection = modelEndDate === endDate ? fullProjection : build(endDate);
      setProjection({
        ...selectedProjection,
        fundDays: fullProjection.dailyBalances,
        ninetyDayLow: getNinetyDayLow(fullProjection.dailyBalances, startDate),
        account: ledger.account,
        forecastDetail: {
          ...selectedProjection, timezone: settings.timezone,
          integrity: isAdminView && authStatus?.isAdmin ? checkForecast(fullProjection, modelEndDate) : null,
          validation: ledger.validation, balanceUncertain: ledger.balanceUncertain, gapCents: ledger.gapCents, queryStartDate: ledger.startDate || queryStartDate, queryEndDate: modelEndDate,
          timings: ledger.timings && { ...ledger.timings, browser: performance.now() - received,
            elapsed: Date.now() - Date.parse(requestedAt) },
          requestedAt, generatedAt: new Date().toISOString(),
          recurringOccurrences: (recurringData.occurrences || []).filter(event => event.accountKey === selectedAccountId && event.date <= endDate),
        },
      });
    } catch (projectionError) {
      if (requestId === projectionRequest.current) setError(`Error generating projection. ${getApiErrorMessage(projectionError)}`);
    } finally {
      if (requestId === projectionRequest.current) setLoading(false);
    }
  }, [accounts, authStatus?.isAdmin, fundRefresh, isAdminView, projectionHorizon, selectedAccountId, settings?.timezone]);

  useEffect(() => {
    if (selectedAccountId && accounts.length > 0) handleGenerateProjection();
  }, [selectedAccountId, accounts, handleGenerateProjection]);

  const selectedAccount = projection?.account?.key === selectedAccountId ? projection.account : accounts.find(account => account.key === selectedAccountId);
  const chartData = projection ? {
    labels: projection.dailyBalances.map(day => day.date),
    datasets: [{
      label: 'Available to Spend',
      data: projection.dailyBalances.map(day => day.availableBalance),
      borderColor: 'rgb(75, 192, 192)',
      tension: 0.1,
    }],
  } : null;

  return (
    <Box bg={bg} minH="100vh">
      <Box as="header" bg={headerBg} py={2} px={{ base: 4, lg: 6 }} boxShadow="sm" borderBottomWidth="3px" borderBottomColor="magic.500">
        <Flex justify="space-between" align="center" gap={3} wrap="wrap">
          <Flex align="center" gap={3}>
            <BrandMark />
            <Heading as="h1" size="md">Forecast Magic</Heading>
          </Flex>
          <HStack spacing={2} flexWrap="wrap" maxW="100%" rowGap={2}>
            {selectedAccountId && settings?.apiKeyConfigured && (
              <ShareReportButton
                accountKey={selectedAccountId}
                view={isAdminView && authStatus?.isAdmin ? 'admin' : 'household'}
              />
            )}
            <SettingsMenu authStatus={authStatus} isAdminView={isAdminView} />
            <ViewModeControl
              authStatus={authStatus}
              isAdminView={isAdminView}
              onAdminView={() => setIsAdminView(true)}
              onHouseholdView={() => { if (authStatus.multiUser) return window.location.assign('/household'); setIsAdminView(false); setActivePage('forecast'); }}
              onLogin={handleLogin}
              onLogout={handleLogout}
            />
            <IconButton aria-label="Toggle theme" icon={colorMode === 'light' ? <FaMoon /> : <FaSun />} onClick={toggleColorMode} variant="ghost" />
            {settings?.apiKeyConfigured && authStatus?.isAdmin && !settings.apiKeyFromEnvironment && (
              <Button colorScheme="red" onClick={handleClearApiKey}>Clear API Key</Button>
            )}
          </HStack>
        </Flex>
      </Box>

      <Container maxW="1600px" px={{ base: 4, lg: 6 }} py={{ base: 4, lg: 5 }}>
        {error && <Alert status="error" mb={4}><Icon as={MdError} mr={2} />{error}</Alert>}
        {loading && <Spinner size="lg" mb={4} />}

        {settings && !settings.apiKeyConfigured ? (
          <VStack spacing={6} p={8} borderWidth="1px" borderRadius="md" boxShadow="md" bg={panelBg}>
            <Image src="/forecast-magic-logo.png" alt="Forecast Magic" width="240px" maxW="70vw" borderRadius="md" />
            <Heading size="xl" textAlign="center">Welcome to Forecast Magic</Heading>
            {authStatus?.isAdmin ? (
              <>
                <ChakraText fontSize="lg" textAlign="center">Enter your Lunch Money API key to get started.</ChakraText>
                <ApiKeyInput onApiKeySubmit={handleApiKeySubmit} />
                <ChakraText fontSize="sm" color="gray.500" textAlign="center">
                  The key is stored only by this self-hosted application and sent only to Lunch Money.
                </ChakraText>
              </>
            ) : (
              <ChakraText>Use the Admin password in the header to configure Lunch Money.</ChakraText>
            )}
          </VStack>
        ) : settings?.apiKeyConfigured ? (
          <SimpleGrid columns={{ base: 1 }} spacing={4} w="100%">
            <VStack spacing={4} w="100%" align="stretch">
              {accounts.length > 0 && (
                <Box bg={panelBg} borderRadius="md" borderWidth="1px" boxShadow="sm" px={{ base: 4, lg: 5 }} py={3}>
                  <Flex align="end" gap={{ base: 4, lg: 8 }} direction={{ base: 'column', md: 'row' }}>
                    <AccountSelector accounts={accounts} onAccountSelect={setSelectedAccountId} selectedAccountId={selectedAccountId} />
                    <ProjectionHorizonSelector onHorizonSelect={setProjectionHorizon} currentHorizon={projectionHorizon} />
                  </Flex>
                </Box>
              )}
              {accounts.length === 0 && !loading && !error && (
                <ChakraText color="gray.500" textAlign="center">No accounts found.</ChakraText>
              )}
            </VStack>

            {selectedAccountId && <HStack role="navigation" aria-label="Main views" flexWrap="wrap">
              <Button colorScheme={activePage === 'forecast' ? 'blue' : 'gray'} variant={activePage === 'forecast' ? 'solid' : 'ghost'} onClick={() => setActivePage('forecast')}>Forecast</Button>
              {isAdminView && authStatus?.isAdmin && <Button colorScheme={activePage === 'detail' ? 'blue' : 'gray'} variant={activePage === 'detail' ? 'solid' : 'ghost'} onClick={() => setActivePage('detail')}>Forecast Detail</Button>}
              <Button colorScheme={activePage === 'funds' ? 'blue' : 'gray'} variant={activePage === 'funds' ? 'solid' : 'ghost'} onClick={() => setActivePage('funds')}>Funds</Button>
              {isAdminView && authStatus?.isAdmin && <Button colorScheme={activePage === "overrides" ? "blue" : "gray"} variant={activePage === "overrides" ? "solid" : "ghost"} onClick={() => setActivePage("overrides")}>Recurring</Button>}
              {isAdminView && authStatus?.isAdmin && <Button colorScheme={activePage === 'workflow' ? 'blue' : 'gray'} variant={activePage === 'workflow' ? 'solid' : 'ghost'} onClick={() => setActivePage('workflow')}>Admin Workflow</Button>}
            </HStack>}
            {selectedAccount && ['forecast', 'detail'].includes(activePage) && !loading && <ForecastConfidence onRefresh={handleGenerateProjection} key={selectedAccountId} account={selectedAccount} projection={projection?.forecastDetail} error={error} />}
            {activePage === "overrides" && isAdminView && authStatus?.isAdmin && selectedAccount ? (
              <Overrides key={selectedAccountId} account={selectedAccount} onChanged={handleGenerateProjection} />
            ) : activePage === "workflow" && isAdminView && authStatus?.isAdmin && selectedAccount ? (
              <VStack key={selectedAccountId} spacing={4} w="100%" align="stretch">
                <AdminWorkflow
                  accountKey={selectedAccountId}
                  onRefresh={handleRefresh}
                  onRunDuplicates={() => setDuplicateScanRequest(value => value + 1)}
                />
                <DuplicateReview
                  accountKey={selectedAccountId}
                  onRefresh={handleRefresh}
                  scanRequest={duplicateScanRequest}
                />
              </VStack>
            ) : activePage === 'funds' && selectedAccountId ? (
              isAdminView && authStatus?.isAdmin ? (
                <OperationalFundsManager key={selectedAccountId} accountKey={selectedAccountId} currentStates={projection?.account?.key === selectedAccountId ? projection.operationalFunds : undefined}
                  days={projection?.account?.key === selectedAccountId ? projection.fundDays : undefined} onChanged={() => setFundRefresh(value => value + 1)} />
              ) : (
                <HouseholdFundSummaries funds={projection?.operationalFunds} />
              )
            ) : activePage === 'detail' && isAdminView && authStatus?.isAdmin && projection ? (
              <ForecastDetail projection={projection.forecastDetail} account={selectedAccount} />
            ) : projection ? (
              <VStack spacing={4} w="100%" align="stretch">
                {isAdminView && authStatus?.isAdmin && selectedAccount && (
                  <AdminMetrics openingBalance={projection.openingBalance} ninetyDayLow={projection.ninetyDayLow} />
                )}
                <Box bg={panelBg} borderRadius="md" borderWidth="1px" boxShadow="sm" overflow="hidden">
                  <Box px={{ base: 4, lg: 5 }} pt={4}>
                    <Heading size="md">Cash Flow Projection</Heading>
                  </Box>
                  <CashFlowChart
                    data={chartData}
                    keyEvents={projection.keyEvents}
                    projectionDays={projection.dailyBalances}
                    openingBalance={projection.openingBalance}
                    showOpeningDetails={isAdminView && authStatus?.isAdmin}
                  />
                  <Box px={{ base: 4, lg: 5 }}>
                    <NegativeBalanceAlerts alerts={projection.negativeBalanceAlerts} />
                  </Box>
                  <KeyEvents days={projection.dailyBalances} events={projection.keyEvents} historicalMissedEvents={projection.historicalMissedEvents} />
                </Box>
              </VStack>
            ) : (
              <VStack spacing={8} w="100%" align="center" justify="center" minH="300px" borderWidth="1px" borderRadius="md" boxShadow="md" bg={panelBg}>
                <ChakraText fontSize="xl" color="gray.500">Generate a projection to see your cash flow chart and key events.</ChakraText>
              </VStack>
            )}
          </SimpleGrid>
        ) : null}
      </Container>

      <Box as="footer" py={4} px={4} mt={4} textAlign="center"><LegalNotice /></Box>
    </Box>
  );
}

export default App;

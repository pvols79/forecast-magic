import { useEffect, useState } from 'react';
import {
  Box, Button, Checkbox, CheckboxGroup, FormControl, FormLabel, HStack, Input,
  NumberInput, NumberInputField, Select, Stack, Switch, Text as ChakraText,
} from '@chakra-ui/react';

import { createFundFormValue, toggleSinkingAutoAllocation } from './fundFormState';

const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const OperationalFundForm = ({ accountKey, categories, tags = [], funds = [], fund, onSave, onCancel, saving }) => {
  const [value, setValue] = useState(() => createFundFormValue(accountKey, fund));

  useEffect(() => setValue(createFundFormValue(accountKey, fund)), [fund, accountKey]);

  const set = (key, nextValue) => setValue(current => ({ ...current, [key]: nextValue }));
  const dollars = cents => cents == null ? '' : cents / 100;
  const cents = amount => amount === '' || !Number.isFinite(Number(amount)) ? null : Math.round(Number(amount) * 100);

  const handleSubmit = event => {
    event.preventDefault();
    onSave(value);
  };

  const setFundType = fundType => setValue(current => {
    if (fundType === 'reserved') {
      return {
        ...current,
        fundType,
        allocationMode: 'manual',
        periodType: 'all-time',
        rolloverMode: 'none',
        rolloverCapCents: null,
        initialBalanceCents: 0,
      };
    }
    if (fundType === 'sinking') {
      return {
        ...current,
        fundType,
        allocationMode: 'scheduled',
        periodType: current.periodType === 'all-time' ? 'monthly' : current.periodType,
        rolloverMode: 'full',
        rolloverCapCents: null,
      };
    }
    return {
      ...current,
      fundType,
      allocationMode: 'scheduled',
      periodType: current.periodType === 'all-time' ? 'weekly' : current.periodType,
      rolloverMode: 'full',
      rolloverCapCents: null,
      initialBalanceCents: 0,
      targetCents: null,
    };
  });

  const setSinkingAutoAllocation = enabled => setValue(current => toggleSinkingAutoAllocation(current, enabled));

  const showPeriod = value.fundType === 'operating' || (value.fundType === 'sinking' && value.allocationMode === 'scheduled');

  return (
    <Box as="form" onSubmit={handleSubmit}>
      <Stack spacing={4}>
        <FormControl isRequired>
          <FormLabel>Name</FormLabel>
          <Input value={value.name} onChange={event => set('name', event.target.value)} />
        </FormControl>
        {!funds.some(item => item.parentId === value.id) && <FormControl>
          <FormLabel>Parent fund</FormLabel>
          <Select value={value.parentId || ''} onChange={event => set('parentId', event.target.value ? Number(event.target.value) : null)}>
            <option value="">None — top-level fund</option>
            {funds.filter(item => !item.parentId && !item.archivedAt && item.id !== value.id).map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
          </Select>
        </FormControl>}
        <FormControl isRequired>
          <FormLabel>Type</FormLabel>
          <Select value={value.fundType} onChange={event => setFundType(event.target.value)}>
            <option value="operating">Operating</option>
            <option value="reserved">Reserved</option>
            <option value="sinking">Sinking</option>
          </Select>
        </FormControl>

        {value.fundType === 'operating' && (
          <FormControl isRequired>
            <FormLabel>Allocation per Period</FormLabel>
            <NumberInput min={0} precision={2} value={dollars(value.allocationCents)} onChange={amount => set('allocationCents', cents(amount) ?? 0)}>
              <NumberInputField />
            </NumberInput>
          </FormControl>
        )}

        {value.fundType === 'reserved' && (
          <HStack align="start">
            <FormControl isRequired>
              <FormLabel>Opening Reserved Amount</FormLabel>
              <NumberInput min={0} precision={2} value={dollars(value.allocationCents)} onChange={amount => set('allocationCents', cents(amount) ?? 0)}>
                <NumberInputField />
              </NumberInput>
            </FormControl>
            <FormControl>
              <FormLabel>Optional Goal</FormLabel>
              <NumberInput min={0} precision={2} value={dollars(value.targetCents)} onChange={amount => set('targetCents', cents(amount))}>
                <NumberInputField />
              </NumberInput>
            </FormControl>
          </HStack>
        )}

        {value.fundType === 'sinking' && (
          <Stack spacing={4}>
            <HStack align="start">
              <FormControl isRequired>
                <FormLabel>Opening Balance</FormLabel>
                <NumberInput min={0} precision={2} value={dollars(value.initialBalanceCents)} onChange={amount => set('initialBalanceCents', cents(amount) ?? 0)}>
                  <NumberInputField />
                </NumberInput>
              </FormControl>
              <FormControl>
                <FormLabel>Optional Goal</FormLabel>
                <NumberInput min={0} precision={2} value={dollars(value.targetCents)} onChange={amount => set('targetCents', cents(amount))}>
                  <NumberInputField />
                </NumberInput>
              </FormControl>
            </HStack>
            <FormControl display="flex" alignItems="center">
              <FormLabel mb="0">Automatic Allocation</FormLabel>
              <Switch isChecked={value.allocationMode === 'scheduled'} onChange={event => setSinkingAutoAllocation(event.target.checked)} />
            </FormControl>
            {value.allocationMode === 'scheduled' && <ChakraText fontSize="sm" color="gray.500">When enabling automatic allocation, the first contribution is on the next scheduled date after saving. Earlier periods are not funded.</ChakraText>}
            {value.allocationMode === 'scheduled' && (
              <FormControl isRequired>
                <FormLabel>Allocation per Period</FormLabel>
                <NumberInput min={0} precision={2} value={dollars(value.allocationCents)} onChange={amount => set('allocationCents', cents(amount) ?? 0)}>
                  <NumberInputField />
                </NumberInput>
              </FormControl>
            )}
          </Stack>
        )}

        {showPeriod && value.allocationMode === 'scheduled' && (
          <FormControl>
            <FormLabel>Last eligible allocation date (optional)</FormLabel>
            <Input type="date" value={value.allocationEndDate || ''} onChange={event => set('allocationEndDate', event.target.value || null)} />
            <ChakraText fontSize="sm">Leave blank to continue indefinitely. Ending contributions keeps the remaining balance.</ChakraText>
          </FormControl>
        )}

        {showPeriod && (
          <FormControl>
            <FormLabel>Allocation Period</FormLabel>
            <Select value={value.periodType} onChange={event => set('periodType', event.target.value)}>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
              <option value="quarterly">Quarterly</option>
              <option value="yearly">Yearly</option>
            </Select>
          </FormControl>
        )}
        {showPeriod && value.periodType === 'weekly' && (
          <FormControl>
            <FormLabel>Starting Weekday</FormLabel>
            <Select value={value.weeklyStartDay} onChange={event => set('weeklyStartDay', Number(event.target.value))}>
              {weekdays.map((day, index) => <option key={day} value={index}>{day}</option>)}
            </Select>
          </FormControl>
        )}
        {showPeriod && ['monthly', 'quarterly', 'yearly'].includes(value.periodType) && (
          <HStack align="start">
            {['quarterly', 'yearly'].includes(value.periodType) && (
              <FormControl>
                <FormLabel>Anchor Month</FormLabel>
                <Select value={value.anchorMonth} onChange={event => set('anchorMonth', Number(event.target.value))}>
                  {months.map((month, index) => <option key={month} value={index + 1}>{month}</option>)}
                </Select>
              </FormControl>
            )}
            <FormControl>
              <FormLabel>Anchor Day</FormLabel>
              <NumberInput min={1} max={31} value={value.anchorDay ?? 1} onChange={(_, number) => set('anchorDay', number || 1)}>
                <NumberInputField />
              </NumberInput>
            </FormControl>
          </HStack>
        )}
        {value.fundType === 'operating' && (
          <Stack spacing={2}>
            <FormControl>
              <FormLabel>Rollover</FormLabel>
              <Select value={value.rolloverMode} onChange={event => set('rolloverMode', event.target.value)}>
                <option value="none">No rollover</option>
                <option value="full">Carry balance forward</option>
                <option value="capped">Cap total carry (existing rule)</option>
              </Select>
            </FormControl>
            {value.rolloverMode === 'capped' && (
              <FormControl>
                <FormLabel>Maximum total carry before new allocation</FormLabel>
                <NumberInput min={0} precision={2} value={dollars(value.rolloverCapCents)} onChange={amount => set('rolloverCapCents', cents(amount) ?? 0)}>
                  <NumberInputField />
                </NumberInput>
              </FormControl>
            )}
            {value.rolloverMode !== 'none' && <>
              <FormControl isInvalid={value.openingCapCents != null && value.openingCapCents < value.allocationCents}>
                <FormLabel>Maximum fund balance</FormLabel>
                <NumberInput min={0} precision={2} value={dollars(value.openingCapCents)}
                  onChange={amount => set('openingCapCents', cents(amount))}>
                  <NumberInputField placeholder="Unlimited" />
                </NumberInput>
                <ChakraText fontSize="sm">Enter the most you want reserved after rollover, including the new allocation. This must be at least the allocation amount. Leave blank for no fund maximum.</ChakraText>
              </FormControl>
              <Box as="details" open={fund?.accumulationCapCents != null || undefined}>
                <Box as="summary" cursor="pointer" fontWeight="medium">
                  Advanced rollover settings{value.accumulationCapCents != null && ' (growth limit active)'}
                </Box>
                <FormControl>
                  <FormLabel>Maximum new carry per period</FormLabel>
                  <NumberInput min={0} precision={2} value={dollars(value.accumulationCapCents)}
                    onChange={amount => set('accumulationCapCents', cents(amount))}>
                    <NumberInputField placeholder="Unlimited" />
                  </NumberInput>
                  <ChakraText fontSize="sm">Optional. Leave blank to let all unspent money roll over up to the fund maximum.</ChakraText>
                </FormControl>
              </Box>
            </>}
            <ChakraText fontSize="sm">Changes apply at the next rollover. Excess returns to Available to Spend when the period closes.</ChakraText>
          </Stack>
        )}
        <FormControl>
          <FormLabel>Lunch Money Categories</FormLabel>
          <Box maxH="190px" overflowY="auto" borderWidth="1px" borderRadius="md" p={3}>
            <CheckboxGroup value={value.categoryIds.map(String)} onChange={ids => set('categoryIds', ids.map(Number))}>
              <Stack spacing={2}>
                {categories.filter(category => !category.archived).map(category => (
                  <Checkbox key={category.id} value={String(category.id)}>
                    {category.groupName ? `${category.groupName}: ` : ''}{category.name}
                  </Checkbox>
                ))}
              </Stack>
            </CheckboxGroup>
          </Box>
          <ChakraText fontSize="xs" color="gray.500" mt={1}>Select categories, tags, or both. Leave both empty for a fund you manage manually.</ChakraText>
        </FormControl>
        <FormControl>
          <FormLabel>Lunch Money Tags</FormLabel>
          <Box maxH="190px" overflowY="auto" borderWidth="1px" borderRadius="md" p={3}>
            <CheckboxGroup value={value.tagIds.map(String)} onChange={ids => set('tagIds', ids.map(Number))}>
              <Stack spacing={2}>
                {[...tags, ...value.tagIds.filter(id => !tags.some(tag => Number(tag.id) === id)).map(id => ({ id, name: `Tag #${id} (no longer available)` }))].map(tag =>
                  <Checkbox key={tag.id} value={String(tag.id)}>{tag.name}</Checkbox>)}
                {!tags.length && !value.tagIds.length && <ChakraText fontSize="sm" color="gray.500">No Lunch Money tags available.</ChakraText>}
              </Stack>
            </CheckboxGroup>
          </Box>
        </FormControl>
        {value.categoryIds.length > 0 && value.tagIds.length > 0 && <FormControl>
          <FormLabel>When categories and tags are selected</FormLabel>
          <Select value={value.matchMode} onChange={event => set('matchMode', event.target.value)}>
            <option value="any">Match a selected category OR a selected tag</option>
            <option value="all">Require a selected category AND a selected tag</option>
          </Select>
        </FormControl>}
        <ChakraText fontSize="sm" color="gray.500">Matching spending reduces the fund; matching deposits and refunds increase it. A transaction counts once per fund even if multiple categories or tags match. Within the selected tags, any one tag is enough. Categories and tags belong to one active fund per account.</ChakraText>
        <FormControl>
          <FormLabel>Transaction history included in this fund</FormLabel>
          <Select value={value.includePriorSpending ? 'all' : 'since-created'} onChange={event => set('includePriorSpending', event.target.value === 'all')}>
            <option value="since-created">Since fund creation</option>
            <option value="all">All matching category / tag history</option>
          </Select>
          <ChakraText fontSize="sm" color="gray.500" mt={2}>All matching history includes earlier purchases, deposits, and refunds from this bank account in both the register and balance. Excluded transactions stay excluded. It does not create older automatic allocations. Operating funds still follow their period and rollover rules.</ChakraText>
        </FormControl>
        <HStack spacing={8}>
          <FormControl display="flex" alignItems="center">
            <FormLabel mb="0">Visible to Household</FormLabel>
            <Switch isChecked={value.householdVisible} onChange={event => set('householdVisible', event.target.checked)} />
          </FormControl>
          <FormControl display="flex" alignItems="center">
            <FormLabel mb="0">Active</FormLabel>
            <Switch isChecked={value.active} onChange={event => set('active', event.target.checked)} />
          </FormControl>
        </HStack>
        {fund?.id && <ChakraText fontSize="sm" color="gray.500">Opening amounts describe how this fund started. Use Adjust / move money to record later deposits or withdrawals with a reason.</ChakraText>}
        <HStack justify="flex-end">
          <Button onClick={onCancel}>Cancel</Button>
          <Button type="submit" colorScheme="blue" isLoading={saving}>{fund?.id ? 'Save Changes' : 'Create Allocation'}</Button>
        </HStack>
      </Stack>
    </Box>
  );
};

export default OperationalFundForm;

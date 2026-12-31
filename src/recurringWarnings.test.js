import { expect, it } from 'vitest';
import { recurringWarnings } from './forecastDetail';

const today = '2025-01-01';
const entry = { accountKey: 'test', date: '2025-01-02', description: 'Brookstone Federal Credit Union',
  lunchMoneySource: 'manual', amount: -100, modelTreatment: 'projected' };
const bill = { ...entry, description: 'BROOKSTONE - Auto Loan', recurringId: 1, amount: -105 };
const check = (candidate, override) => recurringWarnings([{ ...entry, ...override }], [{ ...bill, ...candidate }], today);

it('shows the closest credible match including the ten percent boundary', () => {
  expect(check({ amount: -110 })).toHaveLength(1);
  expect(recurringWarnings([entry], [bill, { ...bill, amount: -101 }], today)[0].gap).toBe(100);
});

it('ignores unrelated same-day events, generic labels and large amount differences', () => {
  for (const candidate of [{ description: 'Elsewhere Federal Credit Union', amount: -100 }, { description: '' },
    { amount: -110.01 }, { amount: 100 }, { date: today }, { accountKey: 'other' }, { modelTreatment: 'recurring-satisfied' }]) {
    expect(check(candidate)).toEqual([]);
  }
  expect(check({ description: 'Auto payment' }, { description: 'Auto payment' })).toEqual([]);
  expect(check({}, { recurringId: 1 })).toEqual([]);
  expect(check({}, { modelTreatment: 'included-in-bank' })).toEqual([]);
});

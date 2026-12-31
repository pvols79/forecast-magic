import { expect, it } from 'vitest';
import { changeCarry, fundMaximum } from './fundFormState';

const legacy = { rolloverMode: 'capped', allocationCents: 20000, rolloverCapCents: 7500, accumulationCapCents: 5000 };

it('displays the effective maximum including the scheduled allocation', () => {
  expect(fundMaximum(legacy)).toBe(27500);
  expect(fundMaximum({ ...legacy, openingCapCents: 25000 })).toBe(25000);
});

it('clears older limits when selecting a new carryover rule', () => {
  const limited = changeCarry(legacy, 'maximum', 80000);
  expect(limited).toMatchObject({ rolloverMode: 'full', openingCapCents: 80000, rolloverCapCents: null, accumulationCapCents: null });
  expect(changeCarry(limited, 'unlimited')).toMatchObject({ rolloverMode: 'full', openingCapCents: null });
  expect(changeCarry(limited, 'off')).toMatchObject({ rolloverMode: 'none', openingCapCents: null });
});

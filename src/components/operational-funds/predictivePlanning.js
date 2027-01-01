import { addDays, getPeriodForDate } from '../../../server/domain/periods';

const mean = rows => Math.max(0, Math.round(rows.reduce((sum, p) => sum + p.net, 0) / rows.length));
const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor(values.length / 2)] + sorted[Math.floor((values.length - 1) / 2)]) / 2;
};

export function suggestPlan(fund, periods, history) {
  if (fund.fundType !== 'operating' || !fund.predictivePlanning || periods.length < 4 ||
      !periods.some(p => p.net > 0)) return null;
  const center = median(periods.map(p => p.net));
  const deviation = median(periods.map(p => Math.abs(p.net - center)));
  const unusual = periods.filter(p => Math.abs(p.net - center) > Math.max(3 * deviation, Math.abs(center) / 2, 100));
  const typical = periods.filter(p => !unusual.includes(p));
  const base = mean(typical.length >= 4 && typical.some(p => p.net > 0) ? typical : periods);
  if (!base) return null;
  const frequent = sign => periods.filter(p => sign * (p.net - p.hold) > 0).length >= periods.length * 0.75;
  const status = frequent(1) ? 'Usually underfunded' : frequent(-1) ? 'Usually overfunded' : 'No consistent funding gap';
  const seasonal = {};
  for (const month of new Set(history.map(p => p.start.slice(5, 7)))) {
    const sample = history.filter(p => p.start.slice(5, 7) === month);
    if (new Set(sample.map(p => p.start.slice(0, 4))).size < 2) continue;
    const value = Math.round(median(sample.map(p => p.net)));
    if (value > 0 && Math.abs(value - base) >= base * 0.15 &&
        sample.filter(p => (p.net - base) * (value - base) > 0).length >= 0.75 * sample.length) {
      seasonal[month] = value;
    }
  }
  return { base, status, unusual, seasonal, trimmed: typical.length >= 4 && typical.some(p => p.net > 0) && unusual.length > 0 };
}

export function previewHolds(fund, today, plan, useSeasonal) {
  if (!plan || !fund.active || fund.allocationMode !== 'scheduled') return [];
  const end = addDays(today, 90);
  const rows = [];
  for (let date = getPeriodForDate(fund, today).nextStart; date && date <= end;
    date = getPeriodForDate(fund, date).nextStart) {
    if (fund.allocationEndDate && date > fund.allocationEndDate) break;
    if (fund.removedAllocationPeriods?.includes(date) || (fund.scheduleStartedOn && date <= fund.scheduleStartedOn)) continue;
    const month = date.slice(5, 7);
    const override = fund.monthlyAmounts?.[month];
    const proposed = override ?? (useSeasonal ? plan.seasonal[month] ?? plan.base : plan.base);
    rows.push({ date, current: override ?? fund.allocationCents, proposed, override: override != null });
  }
  return rows;
}

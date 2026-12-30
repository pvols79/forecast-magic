import { applyOperationalFunds } from '../../src/availableToSpend.js';
import { projectCashFlow } from '../../src/projection.js';
import { addDays, getDateInTimezone } from '../domain/periods.js';
import { SettingsRepository } from '../repositories/settingsRepository.js';
import { LunchMoneyService } from '../services/lunchMoneyService.js';
import { OperationalFundService } from '../services/operationalFundService.js';
import { escape, page } from '../oauth/pages.js';

// Compute before filtering. Never serialize ledger rows, events, reserve totals or child rollups.
export async function summary(key, months, anchorDate, lm, funds) {
  const [year, month, day] = anchorDate.split('-').map(Number);
  const start = new Date(Date.UTC(year, month - 4, 1)).toISOString().slice(0, 10);
  const endDate = new Date(Date.UTC(year, month - 1 + months, day)).toISOString().slice(0, 10);
  const through = [endDate, addDays(anchorDate, 90)].sort().at(-1);
  const [ledger, recurring, projection] = await Promise.all([
    lm.getForecastLedger(key, start, through, anchorDate),
    lm.getRecurringData(start, through, { forecast: true }),
    funds.getProjection(key, anchorDate, through, { persist: false }),
  ]);
  const model = projectCashFlow([ledger.account], [...ledger.transactions, ...recurring.events],
    key, months, { anchorDate, endDate });
  const full = applyOperationalFunds(model, projection);
  return {
    days: full.dailyBalances.map(({ date, availableBalance }) => ({ date, availableBalance })),
    funds: projection.currentFunds.filter(fund => fund.householdVisible && fund.fundType !== 'reserved')
      .map(({ name, remainingCents }) => ({ name, remainingCents })),
  };
}

const money = amount => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amount);

function chart(days) {
  const values = days.map(row => row.availableBalance);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const points = values.map((v, i) => [10 + 580 * i / Math.max(1, days.length - 1),
    145 - 130 * (v - low) / (high - low || 1)].join(',')).join(' ');
  return `<article><small>Available today</small><h2>${money(values[0])}</h2>
    <svg viewBox="0 0 600 160" role="img" aria-label="Available to spend over time">
    <polyline fill="none" stroke="#147b75" stroke-width="3" points="${points}"/></svg>
    <small>${days[0].date} through ${days.at(-1).date}</small>
    <p>Projected low <strong>${money(low)}</strong> on ${days[values.indexOf(low)].date}</p></article>`;
}

export async function household(req, res) {
  const lm = new LunchMoneyService();
  const months = Number(req.query.months || 3);
  if (!Number.isInteger(months) || months < 1 || months > 36) return res.sendStatus(400);
  const lists = await Promise.all([lm.getManualAccounts(), lm.getPlaidAccounts()]);
  const accounts = lists.flat().map(({ key, name, display_name }) => ({ key, name: display_name || name }));
  const selected = req.query.account ?? accounts[0]?.key;
  const nav = '<a href="/security">Account security</a> · <a href="/">Dashboard</a>';
  if (!accounts.length) return res.send(page('Household forecast', nav + '<p>No accounts available.</p>'));
  if (!accounts.some(a => a.key === selected)) return res.sendStatus(400);
  const today = getDateInTimezone(new Date(), new SettingsRepository().get('timezone') || 'UTC');
  const data = await summary(selected, months, today, lm, new OperationalFundService());
  res.send(page('Household forecast', `${nav}
    <form method="get" action="/household"><p><label>Account
    <select name="account">${accounts.map(a => `<option value="${escape(a.key)}" ${a.key === selected ? 'selected' : ''}>${escape(a.name)}</option>`).join('')}</select></label></p>
    <label>Months ahead<input type="number" min="1" max="36" name="months" value="${months}"></label>
    <button class="primary">Update forecast</button></form>
    ${chart(data.days)}
    <h2>Shared funds</h2>${data.funds.map(f => `<p>${escape(f.name)} · <strong>${money(f.remainingCents / 100)}</strong></p>`).join('') || '<p>No shared funds.</p>'}
    <details><summary>Daily available amounts</summary>${data.days.map(d => `<p>${d.date} · ${money(d.availableBalance)}</p>`).join('')}</details>
    <form method="post" action="/signout"><button>Sign out</button></form>`));
}

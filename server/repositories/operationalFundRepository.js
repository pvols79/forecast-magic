import { getDatabase, withTransaction } from '../db/database.js';
import { allocationCycle, getDateInTimezone, getPeriodForDate } from '../domain/periods.js';
import { isOpeningFundAllocation } from '../domain/operationalFunds.js';

const toBoolean = value => Boolean(value);

const hydrateFund = (db, row) => {
  if (!row) return null;
  const categoryIds = db.prepare(
    'SELECT category_id FROM operational_fund_categories WHERE fund_id = ? ORDER BY category_id'
  ).all(row.id).map(category => Number(category.category_id));
  const excludedTransactionIds = db.prepare(
    'SELECT transaction_id FROM operational_fund_exclusions WHERE fund_id = ? ORDER BY created_at'
  ).all(row.id).map(exclusion => String(exclusion.transaction_id));

  return {
    id: Number(row.id),
    archivedAt: row.archived_at,
    archivedOn: row.archived_on,
    archivedWithParentId: row.archived_with_parent_id == null ? null : Number(row.archived_with_parent_id),
    archivedRemainingCents: row.archived_remaining_cents == null ? null : Number(row.archived_remaining_cents),
    parentId: row.parent_id == null ? null : Number(row.parent_id),
    occasionDate: row.occasion_date,
    purchasedOn: row.purchased_on,
    carryoverResets: db.prepare(`SELECT period_start AS periodStart, reset_on AS resetOn,
      carry_in_cents AS carryInCents, before_cents AS beforeCents, released_cents AS releasedCents
      FROM operational_fund_carryover_resets WHERE fund_id = ? ORDER BY period_start`).all(row.id),
    adjustments: db.prepare('SELECT id, date, amount_cents AS amountCents, note FROM operational_fund_adjustments WHERE fund_id = ? ORDER BY date, id').all(row.id),
    accountKey: row.account_key,
    name: row.name,
    fundType: row.fund_type,
    allocationMode: row.allocation_mode,
    scheduleStartedOn: row.schedule_started_on,
    scheduleDays: db.prepare(`
      SELECT until_cycle AS untilCycle, allocation_day AS allocationDay
      FROM operational_fund_schedule_days WHERE fund_id = ? ORDER BY until_cycle
    `).all(row.id),
    removedAllocationPeriods: db.prepare('SELECT period_start FROM operational_fund_allocation_removals WHERE fund_id = ?').all(row.id).map(entry => entry.period_start),
    monthlyAmounts: JSON.parse(row.monthly_amounts),
    allocationCents: Number(row.allocation_cents),
    initialBalanceCents: Number(row.initial_balance_cents),
    periodType: row.period_type,
    weeklyStartDay: row.weekly_start_day == null ? null : Number(row.weekly_start_day),
    anchorMonth: row.anchor_month == null ? null : Number(row.anchor_month),
    anchorDay: row.anchor_day == null ? null : Number(row.anchor_day),
    rolloverMode: row.rollover_mode,
    accumulationCapCents: row.accumulation_cap_cents,
    openingCapCents: row.opening_cap_cents,
    rolloverCapCents: row.rollover_cap_cents == null ? null : Number(row.rollover_cap_cents),
    allocationEndDate: row.allocation_end_date,
    targetCents: row.target_cents == null ? null : Number(row.target_cents),
    householdVisible: toBoolean(row.household_visible),
    active: toBoolean(row.active),
    createdOn: row.created_on,
    predictivePlanning: Boolean(row.predictive_planning),
    includePriorSpending: Boolean(row.include_prior_spending),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    categoryIds,
    tagIds: db.prepare('SELECT tag_id FROM operational_fund_tags WHERE fund_id = ? ORDER BY tag_id').all(row.id).map(tag => Number(tag.tag_id)),
    matchMode: row.match_mode || 'any',
    excludedTransactionIds,
  };
};

const findCategoryConflict = (db, accountKey, categoryIds, excludedFundId = null) => {
  if (categoryIds.length === 0) return null;
  const placeholders = categoryIds.map(() => '?').join(', ');
  const parameters = [accountKey, ...categoryIds];
  let excludedClause = '';
  if (excludedFundId != null) {
    excludedClause = 'AND f.id != ?';
    parameters.push(excludedFundId);
  }

  return db.prepare(`
    SELECT f.id AS fund_id, f.name AS fund_name, c.category_id
    FROM operational_fund_categories c
    JOIN operational_funds f ON f.id = c.fund_id
    WHERE f.account_key = ?
      AND f.active = 1
      AND c.category_id IN (${placeholders})
      ${excludedClause}
    LIMIT 1
  `).get(...parameters) || null;
};

const replaceCategories = (db, fundId, categoryIds) => {
  db.prepare('DELETE FROM operational_fund_categories WHERE fund_id = ?').run(fundId);
  const insert = db.prepare(
    'INSERT INTO operational_fund_categories (fund_id, category_id) VALUES (?, ?)'
  );
  for (const categoryId of categoryIds) insert.run(fundId, categoryId);
};

const replaceTags = (db, fundId, tagIds) => {
  db.prepare('DELETE FROM operational_fund_tags WHERE fund_id = ?').run(fundId);
  const insert = db.prepare('INSERT INTO operational_fund_tags (fund_id, tag_id) VALUES (?, ?)');
  for (const tagId of tagIds) insert.run(fundId, tagId);
};

const validateTagOwnership = (db, fund, excludedFundId = -1) => {
  if (!fund.active || !fund.tagIds.length) return;
  const conflict = db.prepare(`SELECT f.name, t.tag_id FROM operational_fund_tags t
    JOIN operational_funds f ON f.id = t.fund_id
    WHERE f.account_key = ? AND f.active = 1 AND f.id != ?
      AND t.tag_id IN (${fund.tagIds.map(() => '?').join(',')}) LIMIT 1`)
    .get(fund.accountKey, excludedFundId, ...fund.tagIds);
  if (conflict) {
    const error = new Error(`Tag ${conflict.tag_id} is already assigned to ${conflict.name} in this account.`);
    error.status = 409;
    throw error;
  }
};

const normalizeInput = input => {
  const fundType = input.fundType || (input.periodType === 'all-time' ? 'reserved' : 'operating');
  const optionalLimit = value => fundType === 'operating' && input.rolloverMode !== 'none'
    && value != null && value !== '' ? Number(value) : null;
  const allocationMode = fundType === 'reserved' ? 'manual' : (input.allocationMode || 'scheduled');
  const periodType = fundType === 'reserved' || (fundType === 'sinking' && allocationMode === 'manual')
    ? 'all-time'
    : input.periodType;
  const rolloverMode = fundType === 'sinking'
    ? 'full'
    : periodType === 'all-time' ? 'none' : (input.rolloverMode || 'full');

  return {
    accountKey: String(input.accountKey),
    name: String(input.name).trim(),
    fundType,
    allocationMode,
    monthlyAmounts: fundType === 'operating' ? input.monthlyAmounts ?? {} : {},
    allocationCents: Number(input.allocationCents ?? 0),
    initialBalanceCents: fundType === 'sinking' ? Number(input.initialBalanceCents ?? 0) : 0,
    periodType,
    weeklyStartDay: periodType === 'weekly' ? Number(input.weeklyStartDay ?? 1) : null,
    anchorMonth: ['quarterly', 'yearly'].includes(periodType) ? Number(input.anchorMonth ?? 1) : null,
    anchorDay: ['monthly', 'quarterly', 'yearly'].includes(periodType) ? Number(input.anchorDay ?? 1) : null,
    rolloverMode,
    accumulationCapCents: optionalLimit(input.accumulationCapCents),
    openingCapCents: optionalLimit(input.openingCapCents),
    rolloverCapCents: rolloverMode === 'capped' ? Number(input.rolloverCapCents ?? 0) : null,
    allocationEndDate: input.allocationEndDate || null,
    targetCents: input.targetCents == null || input.targetCents === '' ? null : Number(input.targetCents),
    householdVisible: input.householdVisible ? 1 : 0,
    active: input.active === false ? 0 : 1,
    createdOn: input.createdOn || input.createdAt?.slice(0, 10) || new Date().toISOString().slice(0, 10),
    predictivePlanning: fundType === "operating" && input.predictivePlanning === true,
    includePriorSpending: Boolean(input.includePriorSpending),
    categoryIds: [...new Set((input.categoryIds || []).map(Number))],
    tagIds: [...new Set((input.tagIds || []).map(Number))],
    matchMode: input.matchMode || 'any',
  };
};

const validateInput = fund => {
  if (!fund.accountKey || !fund.name) throw new Error('Account and name are required.');
  if (!['operating', 'reserved', 'sinking'].includes(fund.fundType)) throw new Error('Unsupported Fund type.');
  if (!['manual', 'scheduled'].includes(fund.allocationMode)) throw new Error('Unsupported allocation mode.');
  if (!Number.isInteger(fund.allocationCents) || fund.allocationCents < 0) throw new Error('Allocation must be a non-negative amount.');
  if (!Number.isInteger(fund.initialBalanceCents) || fund.initialBalanceCents < 0) throw new Error('Initial balance must be a non-negative amount.');
  if (!['weekly', 'monthly', 'quarterly', 'yearly', 'all-time'].includes(fund.periodType)) throw new Error('Unsupported period type.');
  if (fund.fundType === 'operating' && fund.periodType === 'all-time') throw new Error('Operating Funds require a recurring period.');
  if (fund.fundType === 'reserved' && fund.periodType !== 'all-time') throw new Error('Reserved Funds must use an all-time period.');
  if (fund.fundType === 'sinking' && fund.allocationMode === 'scheduled' && fund.periodType === 'all-time') throw new Error('Automatic Sinking allocations require a recurring period.');
  for (const limit of [fund.accumulationCapCents, fund.openingCapCents]) {
    if (limit != null && (!Number.isSafeInteger(limit) || limit < 0)) throw new Error('Rollover limits must be non-negative whole cents.');
  }
  if (typeof fund.monthlyAmounts !== 'object' || Array.isArray(fund.monthlyAmounts) ||
    Object.entries(fund.monthlyAmounts).some(([month, amount]) =>
      !/^(0[1-9]|1[0-2])$/.test(month) || !Number.isSafeInteger(amount) || amount < 0)) {
    throw new Error('Monthly amounts require a month from 01 to 12 and non-negative whole cents.');
  }
  if (fund.openingCapCents != null && fund.openingCapCents < Math.max(fund.allocationCents, ...Object.values(fund.monthlyAmounts))) {
    throw new Error('Maximum fund balance must cover the scheduled allocation.');
  }
  if (!['none', 'full', 'capped'].includes(fund.rolloverMode)) throw new Error('Unsupported rollover mode.');
  if (fund.rolloverMode === 'capped' && (!Number.isInteger(fund.rolloverCapCents) || fund.rolloverCapCents < 0)) throw new Error('A non-negative rollover cap is required.');
  if (fund.allocationEndDate && (!/^\d{4}-\d{2}-\d{2}$/.test(fund.allocationEndDate)
    || !Number.isFinite(Date.parse(fund.allocationEndDate))
    || new Date(fund.allocationEndDate).toISOString().slice(0, 10) !== fund.allocationEndDate)) {
    throw new Error('Invalid allocation end date.');
  }
  if (fund.targetCents != null && (!Number.isInteger(fund.targetCents) || fund.targetCents < 0)) throw new Error('Target must be a non-negative amount.');
  if (fund.categoryIds.some(id => !Number.isInteger(id))) throw new Error('Category IDs must be integers.');
  if (fund.tagIds.some(id => !Number.isInteger(id) || id <= 0)) throw new Error('Tag IDs must be positive integers.');
  if (!['any', 'all'].includes(fund.matchMode)) throw new Error('Choose whether category and tag groups match either or both.');
};

export class OperationalFundRepository {
  listByAccount(accountKey, { includeDisabled = true } = {}) {
    const db = getDatabase();
    const rows = db.prepare(`
      SELECT * FROM operational_funds
      WHERE account_key = ? ${includeDisabled ? '' : 'AND active = 1'}
      ORDER BY active DESC, name COLLATE NOCASE
    `).all(accountKey);
    return rows.map(row => hydrateFund(db, row));
  }

  getById(id) {
    const db = getDatabase();
    return hydrateFund(db, db.prepare('SELECT * FROM operational_funds WHERE id = ?').get(id));
  }

  validateHierarchy(id, input) {
    const parentId = input.parentId == null || input.parentId === '' ? null : Number(input.parentId);
    if (parentId != null) {
      const parent = this.getById(parentId);
      if (!parent || parent.archivedAt || parent.parentId != null || parent.id === Number(id) || parent.accountKey !== input.accountKey) {
        throw new Error('Choose a top-level parent Fund in the same account.');
      }
      if (id && this.listByAccount(input.accountKey).some(fund => fund.parentId === Number(id))) throw new Error('A Fund with sub-funds cannot become a sub-fund.');
    }
    for (const value of [input.occasionDate, input.purchasedOn]) {
      if (value && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)) throw new Error('Enter a valid occasion or purchase date.');
    }
    return parentId;
  }

  create(input) {
    const fund = normalizeInput(input);
    validateInput(fund);
    const parentId = this.validateHierarchy(null, { ...input, accountKey: fund.accountKey });
    return withTransaction(db => {
      validateTagOwnership(db, fund);
      if (fund.active) {
        const conflict = findCategoryConflict(db, fund.accountKey, fund.categoryIds);
        if (conflict) {
          const error = new Error(`Category ${conflict.category_id} is already assigned to ${conflict.fund_name}.`);
          error.code = 'CATEGORY_CONFLICT';
          error.conflict = conflict;
          throw error;
        }
      }

      const now = new Date().toISOString();
      const result = db.prepare(`
        INSERT INTO operational_funds (
          account_key, name, fund_type, allocation_mode, allocation_cents,
          initial_balance_cents, period_type, weekly_start_day,
          anchor_month, anchor_day, rollover_mode, rollover_cap_cents,
          allocation_end_date, target_cents, household_visible, active, created_on, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        fund.accountKey, fund.name, fund.fundType, fund.allocationMode,
        fund.allocationCents, fund.initialBalanceCents, fund.periodType,
        fund.weeklyStartDay, fund.anchorMonth, fund.anchorDay, fund.rolloverMode,
        fund.rolloverCapCents, fund.allocationEndDate, fund.targetCents, fund.householdVisible, fund.active, fund.createdOn,
        now, now
      );
      const id = Number(result.lastInsertRowid);
      db.prepare('UPDATE operational_funds SET parent_id = ?, occasion_date = ?, purchased_on = ? WHERE id = ?').run(parentId, input.occasionDate || null, input.purchasedOn || null, id);
      db.prepare(`UPDATE operational_funds SET predictive_planning = ?, include_prior_spending = ?, accumulation_cap_cents = ?,
        opening_cap_cents = ?, monthly_amounts = ? WHERE id = ?`).run(Number(fund.predictivePlanning), fund.includePriorSpending ? 1 : 0, fund.accumulationCapCents, fund.openingCapCents, JSON.stringify(fund.monthlyAmounts), id);
      replaceCategories(db, id, fund.categoryIds);
      replaceTags(db, id, fund.tagIds);
      db.prepare('UPDATE operational_funds SET match_mode = ? WHERE id = ?').run(fund.matchMode, id);
      return hydrateFund(db, db.prepare('SELECT * FROM operational_funds WHERE id = ?').get(id));
    });
  }

  update(id, input) {
    const existing = this.getById(id);
    if (!existing) return null;
    if (existing.archivedAt) throw new Error('Restore this Fund before editing its settings.');
    const fund = normalizeInput({ ...existing, ...input });
    validateInput(fund);
    const metadata = { ...existing, ...input, accountKey: fund.accountKey };
    const parentId = this.validateHierarchy(id, metadata);
    const children = this.listByAccount(existing.accountKey).filter(child => child.parentId === Number(id));
    if (children.length && fund.accountKey !== existing.accountKey) throw new Error('Move sub-funds before changing the parent account.');

    return withTransaction(db => {
      validateTagOwnership(db, fund, Number(id));
      if (fund.active) {
        const conflict = findCategoryConflict(db, fund.accountKey, fund.categoryIds, Number(id));
        if (conflict) {
          const error = new Error(`Category ${conflict.category_id} is already assigned to ${conflict.fund_name}.`);
          error.code = 'CATEGORY_CONFLICT';
          error.conflict = conflict;
          throw error;
        }
      }

      db.prepare(`
        UPDATE operational_funds SET
          account_key = ?, name = ?, fund_type = ?, allocation_mode = ?,
          allocation_cents = ?, initial_balance_cents = ?, period_type = ?,
          weekly_start_day = ?, anchor_month = ?, anchor_day = ?, rollover_mode = ?,
          rollover_cap_cents = ?, allocation_end_date = ?, target_cents = ?, household_visible = ?, active = ?,
          created_on = ?, updated_at = ?
        WHERE id = ?
      `).run(
        fund.accountKey, fund.name, fund.fundType, fund.allocationMode,
        fund.allocationCents, fund.initialBalanceCents, fund.periodType,
        fund.weeklyStartDay, fund.anchorMonth, fund.anchorDay, fund.rolloverMode,
        fund.rolloverCapCents, fund.allocationEndDate, fund.targetCents, fund.householdVisible, fund.active,
        fund.createdOn,
        new Date().toISOString(), id
      );
      db.prepare('UPDATE operational_funds SET parent_id = ?, occasion_date = ?, purchased_on = ? WHERE id = ?').run(parentId, metadata.occasionDate || null, metadata.purchasedOn || null, id);
      if (existing.allocationMode !== 'scheduled' && fund.allocationMode === 'scheduled') {
        const timezone = db.prepare("SELECT value FROM application_settings WHERE key = 'timezone'").get()?.value || 'UTC';
        const startedOn = getDateInTimezone(new Date(), timezone);
        db.prepare('UPDATE operational_funds SET schedule_started_on = ? WHERE id = ?').run(startedOn, id);
      }
      db.prepare(`UPDATE operational_funds SET predictive_planning = ?, include_prior_spending = ?, accumulation_cap_cents = ?,
        opening_cap_cents = ?, monthly_amounts = ? WHERE id = ?`).run(Number(fund.predictivePlanning), fund.includePriorSpending ? 1 : 0, fund.accumulationCapCents, fund.openingCapCents, JSON.stringify(fund.monthlyAmounts), id);
      replaceCategories(db, Number(id), fund.categoryIds);
      replaceTags(db, Number(id), fund.tagIds);
      db.prepare('UPDATE operational_funds SET match_mode = ? WHERE id = ?').run(fund.matchMode, id);
      const dayChanged = existing.weeklyStartDay !== fund.weeklyStartDay || existing.anchorDay !== fund.anchorDay;
      const cadenceChanged = existing.periodType !== fund.periodType || existing.anchorMonth !== fund.anchorMonth;
      if (cadenceChanged) {
        db.prepare('DELETE FROM operational_fund_schedule_days WHERE fund_id = ?').run(id);
      } else if (dayChanged && existing.allocationMode === 'scheduled' && fund.allocationMode === 'scheduled') {
        const timezone = db.prepare("SELECT value FROM application_settings WHERE key = 'timezone'").get()?.value || 'UTC';
        const today = getDateInTimezone(new Date(), timezone);
        const cycle = allocationCycle(fund, today);
        const due = getPeriodForDate(fund, cycle.end).start;
        // Removed and goal-capped contributions also settle their cycle.
        const settled = db.prepare(`SELECT 1 FROM operational_fund_allocation_history
          WHERE fund_id = ? AND period_start BETWEEN ? AND ?`).get(id, cycle.start, cycle.end);
        const until = settled || due <= (existing.scheduleStartedOn || existing.createdOn)
          ? cycle.nextStart : cycle.start;
        // Re-editing a pending change must retain the original historical day.
        const prior = existing.scheduleDays.find(row => row.untilCycle >= until);
        db.prepare('DELETE FROM operational_fund_schedule_days WHERE fund_id = ? AND until_cycle >= ?').run(id, until);
        db.prepare('INSERT INTO operational_fund_schedule_days VALUES (?, ?, ?)').run(
          id, until, prior?.allocationDay ?? existing.weeklyStartDay ?? existing.anchorDay);
      }
      const periodConfigurationChanged =
        existing.includePriorSpending !== fund.includePriorSpending ||
        existing.accountKey !== fund.accountKey ||
        existing.fundType !== fund.fundType ||
        existing.allocationMode !== fund.allocationMode ||
        existing.initialBalanceCents !== fund.initialBalanceCents ||
        cadenceChanged ||
        (dayChanged && fund.allocationMode !== 'scheduled');
      if (periodConfigurationChanged) {
        db.prepare('DELETE FROM operational_fund_current_state WHERE fund_id = ?').run(id);
      }
      return hydrateFund(db, db.prepare('SELECT * FROM operational_funds WHERE id = ?').get(id));
    });
  }

  archive(id, balances = new Map(), archiveDate = new Date().toISOString().slice(0, 10)) {
    const existing = this.getById(id);
    if (!existing || existing.archivedAt) return existing;
    return withTransaction(db => {
      const now = new Date().toISOString();
      const members = [existing, ...this.listByAccount(existing.accountKey).filter(fund => fund.parentId === existing.id && !fund.archivedAt)];
      const statement = db.prepare(`UPDATE operational_funds SET archived_at = ?, archived_on = ?, archived_was_active = active,
        active = 0, archived_with_parent_id = ?, archived_remaining_cents = ?, updated_at = ? WHERE id = ?`);
      for (const member of members) statement.run(now, archiveDate, member.id === existing.id ? null : existing.id,
        balances.get(member.id) ?? this.getCurrentState(member.id)?.remainingCents ?? 0, now, member.id);
      return this.getById(id);
    });
  }

  restore(id) {
    const existing = this.getById(id);
    if (!existing || !existing.archivedAt) return existing;
    if (existing.parentId && this.getById(existing.parentId)?.archivedAt) throw new Error('Restore the parent Fund first.');
    return withTransaction(db => {
      const rows = db.prepare('SELECT * FROM operational_funds WHERE id = ? OR archived_with_parent_id = ?').all(id, id);
      for (const row of rows) {
        if (!row.archived_was_active) continue;
        const fund = hydrateFund(db, row);
        validateTagOwnership(db, { ...fund, active: true }, fund.id);
        const conflict = findCategoryConflict(db, fund.accountKey, fund.categoryIds, fund.id);
        if (conflict) throw new Error(`Category ${conflict.category_id} is now assigned to ${conflict.fund_name}. Restore requires resolving this category conflict.`);
      }
      db.prepare(`UPDATE operational_funds SET active = COALESCE(archived_was_active, 1), archived_at = NULL, archived_on = NULL,
        archived_was_active = NULL, archived_with_parent_id = NULL, archived_remaining_cents = NULL, updated_at = ?
        WHERE id = ? OR archived_with_parent_id = ?`).run(new Date().toISOString(), id, id);
      return this.getById(id);
    });
  }

  delete(id) {
    if (getDatabase().prepare('SELECT id FROM operational_funds WHERE parent_id = ? LIMIT 1').get(id)) throw new Error('Move or delete sub-funds before deleting their parent.');
    return getDatabase().prepare('DELETE FROM operational_funds WHERE id = ?').run(id).changes > 0;
  }

  addAdjustment(fundId, input) {
    const fund = this.getById(fundId);
    if (!fund) return null;
    if (fund.archivedAt) throw new Error('Restore this Fund before adjusting its balance.');
    if (fund.fundType === 'operating') throw new Error('Balance adjustments are for Reserved and Sinking Funds.');
    const { date, amountCents, note } = input;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date || date < fund.createdOn) throw new Error('Adjustment date must be valid and on or after the Fund opening date.');
    if (!Number.isSafeInteger(amountCents) || amountCents === 0 || !String(note || '').trim()) throw new Error('A nonzero amount and a reason are required.');
    let target = null;
    if (input.transferToId != null) {
      target = this.getById(Number(input.transferToId));
      if (!target || target.id === fund.id || target.accountKey !== fund.accountKey || target.fundType === 'operating' || !target.active || (target.parentId && !this.getById(target.parentId)?.active) || !fund.active || (fund.parentId && !this.getById(fund.parentId)?.active) || date < target.createdOn || amountCents >= 0) throw new Error('Moves require a negative amount and another active Reserved or Sinking Fund on the same bank account.');
    }
    return withTransaction(db => {
      if (target) {
        db.prepare('INSERT INTO operational_fund_adjustments (fund_id, date, amount_cents, note, created_at) VALUES (?, ?, ?, ?, ?)').run(target.id, date, -amountCents, `From ${fund.name}: ${String(note).trim()}`, new Date().toISOString());
        db.prepare('DELETE FROM operational_fund_current_state WHERE fund_id = ?').run(target.id);
      }
      db.prepare('INSERT INTO operational_fund_adjustments (fund_id, date, amount_cents, note, created_at) VALUES (?, ?, ?, ?, ?)').run(fundId, date, amountCents, String(note).trim(), new Date().toISOString());
      db.prepare('DELETE FROM operational_fund_current_state WHERE fund_id = ?').run(fundId);
      return this.getById(fundId);
    });
  }

  getCurrentState(fundId) {
    const row = getDatabase().prepare(
      'SELECT * FROM operational_fund_current_state WHERE fund_id = ?'
    ).get(fundId);
    if (!row) return null;
    return {
      fundId: Number(row.fund_id),
      periodStart: row.period_start,
      periodEnd: row.period_end,
      allocationCents: Number(row.allocation_cents),
      carryInCents: Number(row.carry_in_cents),
      remainingCents: Number(row.remaining_cents),
      calculatedThrough: row.calculated_through,
    };
  }

  saveCurrentState(state) {
    getDatabase().prepare(`
      INSERT INTO operational_fund_current_state (
        fund_id, period_start, period_end, allocation_cents, carry_in_cents,
        remaining_cents, calculated_through, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(fund_id) DO UPDATE SET
        period_start = excluded.period_start,
        period_end = excluded.period_end,
        allocation_cents = excluded.allocation_cents,
        carry_in_cents = excluded.carry_in_cents,
        remaining_cents = excluded.remaining_cents,
        calculated_through = excluded.calculated_through,
        updated_at = excluded.updated_at
      WHERE period_start IS NOT excluded.period_start OR period_end IS NOT excluded.period_end
        OR allocation_cents IS NOT excluded.allocation_cents OR carry_in_cents IS NOT excluded.carry_in_cents
        OR remaining_cents IS NOT excluded.remaining_cents OR calculated_through IS NOT excluded.calculated_through
    `).run(
      state.fundId, state.periodStart, state.periodEnd, state.allocationCents,
      state.carryInCents, state.remainingCents, state.calculatedThrough,
      new Date().toISOString()
    );
  }

  clearCurrentState(fundId) {
    getDatabase().prepare('DELETE FROM operational_fund_current_state WHERE fund_id = ?').run(fundId);
  }

  saveAllocationHistory(fundId, periods) {
    const fund = this.getById(fundId);
    if (!fund || fund.allocationMode !== 'scheduled' || fund.periodType === 'all-time') return;
    withTransaction(db => {
      const policy = fund.fundType === 'operating' ? JSON.stringify({
        rolloverMode: fund.rolloverMode, rolloverCapCents: fund.rolloverCapCents,
        accumulationCapCents: fund.accumulationCapCents, openingCapCents: fund.openingCapCents,
      }) : null;
      const insert = db.prepare(`
        INSERT INTO operational_fund_allocation_history
          (fund_id, period_start, period_end, allocation_cents, carry_in_cents, rollover_policy)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(fund_id, period_start) DO UPDATE SET
          period_end = excluded.period_end,
          allocation_cents = CASE WHEN EXISTS (
            SELECT 1 FROM operational_fund_allocation_removals r
            WHERE r.fund_id = excluded.fund_id AND r.period_start = excluded.period_start
          ) THEN operational_fund_allocation_history.allocation_cents ELSE excluded.allocation_cents END,
          carry_in_cents = excluded.carry_in_cents
      `);
      for (const period of periods) insert.run(
        fundId, period.periodStart, period.periodEnd, period.allocationCents, period.carryInCents, policy
      );
    });
  }

  getAllocationHistory(fundId) {
    return getDatabase().prepare(`
      SELECT h.*, r.removed_at FROM operational_fund_allocation_history h
      LEFT JOIN operational_fund_allocation_removals r ON r.fund_id = h.fund_id AND r.period_start = h.period_start
      WHERE h.fund_id = ? ORDER BY h.period_start DESC
    `).all(fundId).map(row => ({
      periodStart: row.period_start,
      periodEnd: row.period_end,
      allocationCents: Number(row.allocation_cents),
      carryInCents: Number(row.carry_in_cents),
      rolloverPolicy: row.rollover_policy ? JSON.parse(row.rollover_policy) : null,
      removedAt: row.removed_at || null,
    }));
  }

  recordCarryoverReset({ fundId, periodStart, resetOn, carryInCents, beforeCents, releasedCents }) {
    const result = getDatabase().prepare(`INSERT INTO operational_fund_carryover_resets
      (fund_id, period_start, reset_on, recorded_at, carry_in_cents, before_cents, released_cents)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(fund_id, period_start) DO NOTHING`)
      .run(fundId, periodStart, resetOn, new Date().toISOString(), carryInCents, beforeCents, releasedCents);
    if (!result.changes) throw Object.assign(new Error('Carryover already reset this period.'), { status: 409 });
  }

  removeAllocation(fundId, periodStart) {
    const fund = this.getById(fundId);
    if (!fund) return null;
    if (fund.archivedAt) throw new Error('Restore this Fund before removing allocations.');
    const allocation = this.getAllocationHistory(fundId).find(entry => entry.periodStart === periodStart);
    if (!allocation) throw new Error('Allocation not found.');
    if (isOpeningFundAllocation(fund, allocation)) throw new Error('This entry is the opening balance, not an automatic allocation.');
    return withTransaction(db => {
      db.prepare('INSERT OR IGNORE INTO operational_fund_allocation_removals (fund_id, period_start, removed_at) VALUES (?, ?, ?)').run(fundId, periodStart, new Date().toISOString());
      db.prepare('DELETE FROM operational_fund_current_state WHERE fund_id = ?').run(fundId);
      return this.getById(fundId);
    });
  }

  addExclusion(fundId, transactionId) {
    if (this.getById(fundId)?.archivedAt) throw new Error('Restore this Fund before changing exclusions.');
    if (transactionId == null || transactionId === '') throw new Error('Transaction ID is required.');
    getDatabase().prepare(`
      INSERT OR IGNORE INTO operational_fund_exclusions (fund_id, transaction_id, created_at)
      VALUES (?, ?, ?)
    `).run(fundId, String(transactionId), new Date().toISOString());
    return this.getById(fundId);
  }

  removeExclusion(fundId, transactionId) {
    if (this.getById(fundId)?.archivedAt) throw new Error('Restore this Fund before changing exclusions.');
    getDatabase().prepare(`
      DELETE FROM operational_fund_exclusions WHERE fund_id = ? AND transaction_id = ?
    `).run(fundId, String(transactionId));
    return this.getById(fundId);
  }
}

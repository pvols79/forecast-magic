import { addDays } from '../../../server/domain/periods';

export function fundSchedule(days) {
  if (!days?.length) return null;
  const today = days[0].date;
  const end = addDays(today, 30);
  const entries = days.flatMap(day => day.date <= today ? [] :
    (day.operationalFundAnnotations || []).filter(row => row.allocationCents > 0)
      .map(row => ({ ...row, date: day.date, owner: row.sourceFundId ?? row.fundId })));
  const upcoming = entries.filter(row => row.date <= end);
  return {
    today, through: days.at(-1).date, upcoming,
    total: upcoming.reduce((sum, row) => sum + row.allocationCents, 0),
    forFund: (id, own = false) => entries.filter(row => row.owner === id || (!own && row.fundId === id)),
  };
}

export function nextAllocation(entries = []) {
  if (!entries.length) return null;
  const date = entries[0].date;
  const rows = entries.filter(row => row.date === date);
  return { date, rows, amount: rows.reduce((sum, row) => sum + row.allocationCents, 0) };
}

export function fundGroups(funds, archived) {
  return funds.filter(f => Boolean(f.archivedAt) === archived &&
    (!f.parentId || (archived && !f.archivedWithParentId)))
    .map(root => ({ root, children: funds.filter(f => archived
      ? f.archivedWithParentId === root.id && f.archivedAt
      : f.parentId === root.id && !f.archivedAt) }));
}

# Fund planning

The Funds page shows the account’s lowest forecast Available to Spend from today through day 90, including all scheduled holds. It reflects saved settings. A goal can be on schedule while the account still dips below zero.

## Operating funds

Under Funding, choose Review spending. Select a window of 4, 8, 13, 26 or 52 completed periods. The comparison uses current settings and register matches for this fund alone. It counts posted and pending spending less deposits and refunds, including zero-spend periods. It skips excluded rows, subfunds, incomplete periods, funding and adjustments. Earlier history is limited by the fund history setting and available transactions. Check missing or miscategorized purchases before using the average. Refresh after editing Lunch Money.

In Settings, expand Monthly overrides to change individual months. A weekly $100 hold with a $150 December override schedules $150 on every weekly allocation date in December, then returns to $100 in January. Overrides repeat annually. A blank uses the base amount and zero skips new funding while rollover rules still apply. The maximum fund balance must cover the largest scheduled amount. Changes preserve posted allocations. Check the next dates and the forecast low after saving.

## Sinking and reserved funds

Funding shows progress toward an optional goal using the fund’s own balance. Reserved funds are manual. Scheduled sinking funds show an estimated goal date or the amount still missing at the last eligible date. With a deadline the suggested contribution rounds up to a cent and counts remaining eligible dates, including a contribution due on the deadline. It excludes removed dates. With no remaining dates, a shortfall requires a manual contribution or a changed schedule.

Estimates assume no additional spending or adjustments and never change the plan. Automatic contributions pause at the goal and can resume if the balance falls before the schedule ends. The final contribution is limited to the gap. The deadline ends contributions and leaves the balance reserved. The planner does not schedule a purchase.

## PR8 · Optional predictive planning

Predictive planning starts off for every fund. In an operating fund's Settings, enable Predictive planning and save. Open Funding → Review spending. Changing this preference has no effect on scheduled holds, rollover, historical allocations or the main forecast. To adopt a suggestion, enter it in the fund's settings yourself. The database upgrade adds one preference column with a default of zero.

- The suggested base uses the selected completed periods, with at least four periods and positive spending. A period is unusual when its net spending differs from the median by more than the largest of $1, half the absolute median, or three median absolute deviations. The average omits flagged periods only when at least four typical periods remain with some spending. Compare with the unfiltered average and review any large expenses or refunds in Activity.
- Usually underfunded means spending exceeded the currently configured allocation in at least 75% of periods. Usually overfunded means spending was lower in at least 75%. This compares spending to new funding alone, excluding any cushion.
- Monthly suggestions use up to 156 completed periods from the same register. A month needs observations from at least two years, a positive median at least 15% away from the suggested base, and at least 75% of observations on the same side of that base. The allocation date determines the month. These thresholds are heuristics. Missing data and category changes can skew them.
- The optional 90-day preview compares new scheduled allocations only. It preserves existing overrides, skips removed dates and respects schedule end dates. It does not simulate purchases, releases, future rollover or an account balance. Review any maximum fund balance before editing settings.

## Daily balance checks

In the admin view, Forecast Detail checks every calendar day through the chart end or day 90, whichever comes later. It rebuilds cash from the opening balance and transaction decisions, sums top-level holds once, and compares cash less holds with Available to Spend. A discrepancy lowers Forecast Confidence and shows the first affected date when available. A negative balance can still be arithmetically correct. Household responses omit private fund details, so this check runs only in the admin view.

If a check fails, refresh, then compare the reported date with the daily balance table, linked recurring payments and fund register. Review the original Lunch Money categories and outstanding items before changing funding. A passing check cannot detect missing source transactions or prove that a future spending estimate is realistic.

The calculation timestamp shows the installation's saved time zone. On first setup the browser supplies an IANA zone, falling back to UTC. SQLite stores one shared setting. A later browser or device change leaves it intact. Only an admin can replace an existing zone via the settings API. Calendar dates such as monthly subtotals keep their original day across time zones.

## Goal checks and the Projection tab

When editing a scheduled sinking fund, setting both a goal and a last eligible allocation date shows a live estimate. It uses the fund's own current balance, changes to opening money and the eligible dates after today. A red shortfall includes the amount needed per allocation and, where possible, an alternative deadline at the current rate. These are independent options. You can save a shortfall and make a manual contribution later. The estimate assumes no further purchases or manual contributions.

Projection shows today's fund balance and the next 90 days using saved settings and known activity. Select a parent for the combined balance or a subfund for its own balance. The shaded line shows the balance left in that fund each day. Operating funds assume unspent money follows the saved rollover rules, so unlimited rollover can grow if future purchases are unknown. The account forecast continues budgeting for future operating spending. Predictive planning suggestions stay separate until you change the saved settings.

# Forecast refresh and history

In the admin view, open Forecast Detail → Refresh performance. Compare the first refresh after a restart with a second refresh using the same account and date range. Timings overlap. Total time ends before rendering. Compare Available to Spend, fund totals and the projected low against the prior version with the same inputs.

The chart fetches one shared transaction range for the ledger and funds. Each receives its own slice. Recurring events still load separately. Lunch Money pagination and the amount of history required by funds or reconciliation can still grow. The chart omits allocation history, which remains available in Funds. Large detail tables render in pages of 50 when opened.

Each refresh checks fresh transactions for changes. Completed periods before the earliest changed daily total can be reused. The current period is always recalculated. Changing the anchor, settings or opening history triggers a fresh calculation. The process keeps at most 128 fund entries with up to 4,096 daily totals and 4,096 periods each. Longer histories still calculate fully. Restarting clears this cache.

## Optional checkpoint maintenance

No migration, automatic deletion or compression runs on deployment. Allocation history and reconciliation records remain available. To inspect older saved validation payloads, run:

    docker compose exec forecast-magic node server/db/checkpointStorage.js report

The command skips the latest validation per account and records under 90 days old. After backing up SQLite, an administrator can replace report with compress to losslessly pack eligible payloads in a transaction or restore to unpack them. Run during quiet hours because writes can block. Byte counts cover payloads only. SQLite can reuse free pages without shrinking the database file.

## Reproduce the calculation benchmark

Run node scripts/benchmark-fund-replay.mjs with 20 weekly funds and six synthetic transactions per day. With 156 weeks of history, the median of three repeat calculations was 1,123 ms on the PR6 base and 28 ms on this branch in a local run. This excludes Lunch Money, SQLite and browser work. Results vary with load.

# Reconciled forecast baseline

Use ChatGPT for bank comparison. Keep CSVs, statements and screenshots in the
conversation. Follow the [checkpoint approval workflow](oauth.md) after a complete,
passed reconciliation. The OAuth tool expects objects with string id and signed
integer cents. Include all original LM rows, including split children, from the
padded start through the local evidence day. Read back the checkpoint after approval.

The latest baseline for each account replaces the previous starting point. Until one exists the synced-balance calculation remains available. Every refresh rebuilds changes from baseline IDs. Tags and historical clearances do not control these changes. Amount edits contribute the difference. New activity contributes its signed amount even on the same day. A unique API/manual or pending payment and Plaid import with the same normalized payee and amount within five days count once. Review flagged overlaps, ambiguous matches, late activity and disappearing records. Missing baseline amounts stay included until another reconciliation. Changed payees or amounts on replacement IDs can require a fresh reconciliation. The model cannot detect activity absent from LM.

A reconciliation does not expire or clear a scheduled occurrence. Forecast Magic asks LM for at least the current and previous three calendar months and remembers the earliest reported missing occurrence to extend subsequent schedule queries. Unmatched bills and income through today affect the opening ledger. Future occurrences apply on their due dates. A linked payment satisfies one occurrence regardless of amount. The normal nearby match window is three days. Older missed payments depend on LM continuing to report them as missing.

Forecast Detail compares the running cash balance against synced LM cash plus outstanding LM activity before applying recurring estimates or fund reservations. Linked pending-to-posted replacements use only the difference from the original amount when the bank identifiers are available. A difference between the two cash calculations needs review and does not change the forecast. Reconciliation freshness credit lasts seven days.

# Evidence-backed reconciliation

In **Admin Workflow → Reconciliation**, select the account and choose **Upload and reconcile**. Select CSVs and screenshots together. The first pass starts after the batch finishes. Use **Inspect or edit** for optional corrections and **Run again** to refresh results. Start a new reconciliation for a different snapshot so older pending images are not pooled with current ones. Reconciliation never writes to Lunch Money.

## Evidence

- Capital One CSVs supply posted transactions. Coverage defaults to the first and last transaction dates. Check the file belongs to the selected account. Each export with running balances is checked in source order or reverse order. Opening is inferred from the earliest row. A difference between the closing balance and current LM balance can reflect different sync times.
- Venmo CSVs supply completed external payment candidates. Only unambiguous nearby Venmo bank amounts can provide automatic recipient support. Card funding is provisional. Venmo activity never adds to posted totals.
- Pending PNG and JPEG screenshots use local Tesseract in Docker. Undated rows use the capture date in the filename or the run date for proximity matching. OCR is provisional. Check missing or uncertain entries against the original.
- A pass without usable posted bank rows is incomplete. Failed uploads are reported separately. Check the saved evidence list for files included in the report.

Limits are 10 MB per file, 25 files/100 MB per session, and 10,000 extracted rows per CSV. This initial workflow reconciles USD activity for one selected account. PDFs and spreadsheet workbooks are not accepted; use CSV exports or PNG/JPEG screenshots.

## Matching and results

Each run fetches fresh Lunch Money transactions across all pages, including pending records and five days of date padding around the evidence dates. Split parents represent the original bank amount once; group parents are omitted while underlying transactions are reconciled individually. Existing verified clearance decisions are honored and shown in the report.

Matching requires the same signed amount, a nearby date, and merchant evidence (or supporting Venmo counterparty evidence). Cleared imports are matched before pending placeholders. Equal amounts alone do not establish a match. Ambiguous candidates stay unresolved. You may explicitly confirm a same-amount match with a reason and rerun; this only changes the reconciliation decision.

Repeated identical purchases within a file remain distinct. Overlapping exports retain the greatest observed multiplicity rather than collapsing legitimate purchases. Each bank row and LM accounting record receives a disposition. Debit and credit counts and cent totals are checked separately in both directions, so missing income cannot cancel an extra expense.

The result distinguishes:

- Bank-posted activity missing in LM.
- Additional cleared LM activity within bank coverage.
- Ambiguous matches and incomplete evidence.
- Potential duplicate placeholders alongside imported transactions.
- Aging pending placeholders and possible authorization/settlement amount differences.
- Pending screenshot charges missing from LM, possibly settled, or ambiguous.
- Unmatched records near coverage boundaries and recurring projections, which are not automatically treated as extra posted transactions.

Every concern includes its relevant file/row and LM transaction identifiers, source, and effective status. Pending concerns can remain even when the **posted transaction register** reconciles in both directions. That verdict does not prove that every pending authorization is resolved, nor is it a same-date bank-balance bridge. The current LM synced balance is context only.

## Saved evidence and runs

Original files, extracted text, reviewed rows, document hashes, exclusions, and immutable run results persist in the installation's SQLite database on the Docker data volume. Treat backups of that volume as containing financial documents. Originals are available only through admin-authenticated routes and are retained unchanged.

The latest session for each account loads automatically. **New reconciliation** starts another session; previous evidence and reports remain stored. **Download report** exports the current run as JSON. Changing evidence or match decisions marks the previous result stale. Changes in LM require another run to fetch a fresh snapshot; saved runs are historical observations.

## Verification

Automated domain/service tests cover directional totals, overlapping exports, repeated identical purchases, ambiguous/manual matches, Venmo supporting evidence, pending holds, screenshot review fallback, admin authorization, split/group handling, clearance records, immutable results, and concurrent evidence edits. The full test suite and production build pass. Browser verification used fictional data and confirmed evidence review, execution, totals, and findings. Browser file-picker upload was blocked by the local Chrome extension's file access permission; the upload service was tested separately. Native Tesseract execution and a Docker image build were not available in the development environment.

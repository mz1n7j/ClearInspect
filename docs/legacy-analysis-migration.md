# Legacy analysis migration (scripts/migrate-legacy-analysis.js)

## Why
Five legacy approved reports pre-date the review pipeline. Their `analysis_data` is the RAW model output (unredacted summary text,
staff keys, party-email drafts) and their `report_text_excerpt` is raw report text. `analysis_enc` is empty because review_approve
sets it to null (that part is by design). `scripts/null-legacy-plaintext.js` never touched either column and must not null
`analysis_data`: public report views, `api/inspector.js` (update_scores) and `api/yearly.js` read it.

## What the script does (per row, fail closed)
Dry run is the default. `--confirm` (and `--env-file`, same as the other scripts) is required to write. Output is counts only.

1. Skip: legal_hold != false, review_status != approved, unreadable vault (pii_enc), no identity values, a non-archive
   `analysis_enc` (pending-review analysis), or an archive whose source no longer matches the live row.
2. Build the publishable form in memory: `toPublicAnalysis(raw, {staff:true})` redacted against the vault identity (plus any
   legacy plaintext columns), plus the party-email drafts redacted the same way. This is the shape review_approve stores.
   It must pass `assertPublishable`, otherwise the row is skipped (`failed_gate`).
3. Archive: encrypt `{kind:"legacy_analysis_archive", analysis_data: <raw>, report_text_excerpt: <raw>}` with PII_KEK_B64
   (AAD `inspection_reports:<id>:analysis`), verify the round trip in memory, write it to `analysis_enc`, RE-READ the row and check
   it decrypts and equals the payload and that `analysis_data`/excerpt were not changed under us. Any failure stops the row
   with analysis_data untouched.
4. Only then replace `analysis_data` with the publishable form and null `report_text_excerpt` (guarded by
   `analysis_enc=not.is.null`), re-read, and check the result (and gate it again).
5. A row that archived but failed to publish is resumed on the next run. Finished rows count as `already_migrated`.

No local backup file is written anywhere. `analysis_enc` is the encrypted archive. Rollback for a row = decrypt `analysis_enc`
and PATCH `analysis_data` / `report_text_excerpt` back from it.

## Staff-view decision: the staff keys and email drafts STAY in the stored form
The request was to strip fraudRisk, inspectorGrade, the sub-scores and the email drafts from the stored public form only if the
app reads them for staff from `analysis_enc`. It does not. Today these are read from `analysis_data`:

| Reader | Needs from analysis_data |
|---|---|
| `api/analyze.js` `send_party_emails` | `emailBuyer/emailSeller/emailRealtor` |
| `api/inspector.js` `update_scores` | `trustScore`, `balanceScore`, `completenessScore`, `objectivityScore`, `inspectorGrade` |
| Staff views (`toLegacyReportView` with staff, `src/staffViews.jsx`, `DisputeComponents`) | `inspectorGrade`, `fraudRisk`, `redFlags` via `toPublicAnalysis(..., {staff:true})` |

`analysis_enc` is only read for reports pending review. Stripping would break party emails and the inspector aggregates for
migrated rows, so the migrated form matches what review_approve stores for every newly approved report. Non-staff and public
serializers already drop these keys on read (`toPublicAnalysis` without staff; tests assert it on migrated rows).
Follow-up (separate change, needs code in the three readers above): read these from `analysis_enc` or the score/grade columns and
then drop the keys at rest for all approved rows.

## Disputes: filed_by_name
`backfill-disputes-pii.js` now moves `filed_by_name` into the vault (`filedByName`) with the other fields, with the round-trip check
and encrypted backup, and nulls the plaintext. For that not to regress anything, in the same change:
- `api/disputes.js` writes `filedByName` into pii_enc and leaves the column null; `hydrateDisputePii` restores `filed_by_name` for
  staff (legacy plaintext rows still work).
- `scripts/process-deletion-request.js` removes `filedByName` from the vault for the filer.
Run the backfill only after this code is deployed. Then `null-legacy-plaintext.js` can null any remaining plaintext name whose value
the vault holds.

## Real-run order
1. Merge this branch (QA first). Deploy and verify (disputes hydrate).
2. `node scripts/backfill-disputes-pii.js` (dry run), then `--confirm`.
3. `node scripts/migrate-legacy-analysis.js --env-file /workspace/secure-keys/vercel-prod-keys.env` (dry run). Expect
   `failures: 0` and `would_migrate` = number of legacy rows.
4. Same command with `--confirm`. Expect `migrated` = `would_migrate`, `failures: 0`.
5. `node scripts/null-legacy-plaintext.js` (dry run) then `--execute` for any remaining identity plaintext.
6. Re-check read-only: no approved report with a non-null `report_text_excerpt`; `analysis_enc` decrypts; public report lists render;
   the yearly job and update_scores still work.

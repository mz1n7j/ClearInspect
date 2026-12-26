# Legacy analysis migration (scripts/migrate-legacy-analysis.js)

## Why
Five legacy reports pre-date the review pipeline. Their `analysis_data` is the RAW model output (unredacted summary text, staff
keys, party-email drafts) and their `report_text_excerpt` is raw report text. They are intentionally `review_status = 'pending'`
(set by the owner) and stay pending until staff have read the redacted text. `scripts/null-legacy-plaintext.js` never touched either
column and must not null `analysis_data`: public report views, `api/inspector.js` (update_scores) and `api/yearly.js` read it.

## Two separate steps
### 1. Migrate (default; dry run unless `--confirm`)
Any `review_status` (pending, approved, rejected) is migrated. The step NEVER writes `review_status`, `reviewed_by`, `reviewed_at` or
`published_at`, and never reads or writes `analysis_enc` (that column belongs to the review queue). Per row, fail closed:

1. Skip: `legal_hold != false`; no readable vault (`pii_enc`) or no identity values; an unreadable/foreign `analysis_archive_enc`; an
   archive whose source no longer matches the live row. A non-object `analysis_data` (string, array, number) is a gate failure
   before any write. A row whose `analysis_data` is already the clean publishable form is left alone.
2. Build the publishable form in memory: `toPublicAnalysis(raw, {staff:true})` redacted against the vault identity (plus legacy
   plaintext columns) plus the redacted party-email drafts (the shape `review_approve` stores). It must pass `assertPublishable`.
3. Archive into the NEW column `analysis_archive_enc` (migration `0013_analysis_archive_enc.sql`, additive, NOT applied by this
   change): `{kind:"legacy_analysis_archive", analysis_data:<raw>, report_text_excerpt:<raw>}`, PII_KEK_B64 envelope, AAD
   `inspection_reports:<id>:analysis_archive` (distinct from `...:analysis`). Re-read the row and verify it decrypts and matches.
4. Only then replace `analysis_data` with the publishable form and null `report_text_excerpt` (guarded by
   `analysis_archive_enc=not.is.null`), re-read and re-check.
5. A row archived but not yet published resumes on the next run. Any error on a row (including a network error) is counted
   (`failed_*` / `failed_unexpected`) and the run continues with the next row. Exit code 4 if anything failed.

No local backup file is written. `analysis_archive_enc` is the encrypted archive (rollback = decrypt it and PATCH it back).
`--ids a,b` (uuid or `rpt_` public id) limits a run.

### 2. Approve (`--approve`; dry run unless `--confirm`)
`node scripts/migrate-legacy-analysis.js --approve --reviewed-by <staff uuid | usr_ ref> --operator <label> [--ids ...] [--allow-edited] [--confirm --env-file ...]`

- OPERATOR: --operator <label> is required and is recorded in the audit meta (meta.operator). I chose an explicit flag over the OS user:
  the box is shared by several agents that all run as the same OS user, so the OS user does not say who ran the command. Use a short
  code-like label (letters, digits, . _ @ -, at most 64 chars), e.g. the operator's staff handle. Never a name or email.
- UNEDITED: analysis_data must equal the redacted form of the decrypted archive (the exact result of the migrate step). A row edited
  afterwards is refused (failed_edited) unless --allow-edited is given; that flag is recorded in the audit meta (meta.allow_edited).
  The PII gate still applies with --allow-edited.
- IDS: --approve --confirm requires --ids (approve only the reports staff have read). The dry run may omit --ids.
- WHERE STAFF READ: staff read migrated rows in the staff view, not the review queue. The review queue lists only pending rows that
  have an analysis_enc; migrated legacy rows have an empty analysis_enc and never appear there. The staff view shows analysis_data
  (the redacted form) to staff.

Run it ONLY after staff have READ the redacted text of each report. The gate removes the identity values held in the vault and
anything the regexes recognise (emails, phones, addresses, licence patterns); **bare names that are not in the vault (a homeowner,
agent or client name typed in the narrative, for example) cannot be caught automatically**, so a human read is the control.

Per pending, migrated row (archive present, excerpt gone, `analysis_data` an object, vault readable, gate passes, not legal hold):
audit row first (`review_approve`, actor = reviewer, `target_id` = public id, no PII); if the audit write fails nothing is published.
Then `review_status='approved'`, `reviewed_by`, `reviewed_at`, `published_at` (guarded by `review_status=eq.pending`). A failed write
is audited as `review_approve_failed`. The reviewer must be a staff profile (`admin` or `dispute_analyst`); a `usr_` ref is resolved by
recomputing the HMAC id of each staff profile. Rows with `reviewed_at` set also pass the identity gate in
`server/privacy/views.js` (below).

## Protecting the archive
- Only this script writes `analysis_archive_enc`. `api/analyze.js` `sbPatch` refuses any body containing it; `review_approve` and
  `review_reject` leave it alone (tests). The column is in the forbidden-key lists and removed from every view.
- `review_approve` now returns 409 `NO_ANALYSIS` for a pending row whose `analysis_enc` is empty, even if the reviewer supplies a
  body (it used to publish the supplied text). Migrated legacy rows are approved with `--approve` instead.
- `scripts/process-deletion-request.js` re-redacts `analysis_archive_enc` with the removed values like `analysis_enc`; an unreadable
  archive makes the report be skipped untouched; legal-hold reports are skipped as before. If 0013 is not applied the script still runs.
- Retention (`server/retention.js`, `api/retention.js`) never touches analysis columns; legal hold is enforced by this script
  (skips held rows) and the deletion script, so the archive follows the row.

## Identity gate (server/privacy/views.js, on top of a593bec)
`gateApprovedAnalysis` now withholds model output from non-staff views and party emails (reason `identity`) when the vault decrypts to
`{}` or no identity value is known AND the report has no `reviewed_at`. `reviewed_at` is added to the selects of `get_reports`,
`send_party_emails` and share open. Staff views are unaffected.

## Staff-view decision: the staff keys and email drafts STAY in the stored form
They are read from `analysis_data` by `send_party_emails`, `api/inspector.js` update_scores and the staff views (via
`toPublicAnalysis(..., {staff:true})`); `analysis_enc` is only read for reports pending review. Non-staff and public serializers already
drop them on read (tests). Stripping them at rest is a separate change that must first move those readers.

## Disputes: filed_by_name
`backfill-disputes-pii.js` moves `filed_by_name` into the vault (`filedByName`) with the other fields. A row whose existing `pii_enc`
cannot be decrypted is skipped (counted as `skipped_unreadable_vault`), never overwritten with plaintext-only. The encrypted backup
keeps the previous ciphertext (`old_pii_enc`) and other vault keys survive the rewrite. `api/disputes.js` writes/hydrates
`filedByName`; the deletion script removes it. Run the backfill only after this code is deployed.

## Real-run order
1. Merge (QA first) and deploy.
2. Apply db/migrations/0013_analysis_archive_enc.sql BEFORE any migrate run, including the dry run (the migrate step reads
   analysis_archive_enc). 0012 belongs to the outreach branch and is independent.
3. node scripts/backfill-disputes-pii.js (dry run), then --confirm.
4. node scripts/migrate-legacy-analysis.js --operator <label> --reason <code> --env-file /workspace/secure-keys/vercel-prod-keys.env (dry run). Expect failures: 0,
   would_migrate = number of legacy rows.
5. Same with --confirm. Expect migrated = would_migrate, migrated_pending = 5, failures: 0. All 5 stay pending.
6. QA re-verifies (read-only).
7. A staff member reads the redacted text of each report in the staff view (not the review queue). Fix anything found (bare names)
   in analysis_data by hand; an edited row then needs --allow-edited at approval.
8. node scripts/migrate-legacy-analysis.js --approve --reviewed-by <staff> --operator <label> --ids <ids> --env-file ... (dry run),
   then the same with --confirm.
9. QA checks the owner and share views.
10. node scripts/null-legacy-plaintext.js (dry run) then --execute for any remaining identity plaintext.
11. Re-check read-only: no report with a non-null report_text_excerpt; archives decrypt; public lists render; yearly and
    update_scores still work.

scripts/process-deletion-request.js exits with code 5 when a report was skipped because its analysis_archive_enc is unreadable
(counted as reports_skipped_unreadable_archive), so the skip cannot go unnoticed.


## Archive retention (Legal items 3 and 4)
Migration 0013 (NOT applied) adds `analysis_archive_enc`, `analysis_archived_at` (set by the migrate step in the same PATCH that
writes the archive) and `analysis_archive_handled_at` (set by the deletion script when it re-redacts the archive). All three are
removed from every view and listed in the forbidden-key lists.

**Deletion requests (Legal item 3).** `scripts/process-deletion-request.js` handles the archive in the same run and the same PATCH as
`analysis_enc`: decrypt (audited), redact with the removed values, re-encrypt, and set `analysis_archive_handled_at`. A legal-hold
report is skipped, and an unreadable vault, analysis or archive leaves the report untouched. On `--execute` each of those skips of a
report that has an archive writes a `deletion_request_archive_deferred` audit row. Every run checks those rows: if an archive is
still unhandled more than 45 days after its first deferral, it is counted as `archives_overdue` and the run exits 6 (or -1 / exit 6
if the check itself fails).

Exit codes of the deletion script: 5 = a report was skipped because its archive is unreadable (takes precedence over 4 and 3); the
skipped pseudonymous `rpt_` ids are listed in `skipped_unreadable_archive_report_ids`. 4 = failures, 3 = audit failures, 6 = overdue
archives. An unreadable archive is counted only in `reports_skipped_unreadable_archive`, not in `reports_skipped_undecryptable`.

**Decrypt access (Legal item 4).** Every decrypt of a stored `analysis_archive_enc` goes through
`server/privacy/archiveAccess.js` `decryptArchiveAudited()`. It requires a reason, and writes one `analysis_archive_decrypt`
audit row per report BEFORE decrypting (target = report, `meta.operator`, `meta.reason_code`, `meta.kind = analysis_archive`).
If the audit row cannot be written, nothing is decrypted (fail closed; counted as `failed_archive_audit` / `archive_audit_failures`).
Paths:
- migrate: reading an existing archive (resume check) and the verify read-back after writing it;
- approve: the check that analysis_data equals the redacted archive;
- deletion: decrypting the archive to re-redact it (reason = ticket code, or `dry_run`).
All three are staff-run scripts and require `--operator <label>`; migrate and approve also require `--reason <code>`. Labels are
`[A-Za-z0-9._-]{1,64}`: no `@`, so email addresses are rejected. Dry runs are audited too, because a dry run decrypts.
There is no HTTP/API path that decrypts the archive. The helper also supports an API caller, which must have role `admin` or
`dispute_analyst` and give a reason, so any future endpoint can use it.
**Who can read the archive today:** access is limited only by who holds the KEK (`PII_KEK_B64`) and the Supabase service key. Anyone
with both can decrypt `analysis_archive_enc` outside these scripts without an audit row. The audit trail covers the scripts only;
restricting and rotating those secrets is the real access control.

**Planned follow-up (Legal items 1 and 2, out of scope here):** a purge job that deletes `analysis_archive_enc` (and its timestamps)
2 years after `analysis_archived_at`; an open dispute, takedown, correction or legal hold pauses the purge until 90 days after it
closes.

**Audit rows from dry runs; required flags.** Dry runs write audit rows: every decrypt of a stored archive in a dry run of migrate,
approve or the deletion script writes an analysis_archive_decrypt row (a decrypt is an access). Every migrate run, including dry
runs, requires --operator <label> and --reason <code>; the same applies to --approve. scripts/process-deletion-request.js
requires --operator <label> on every run (dry run and --execute); without it the CLI stops with OPERATOR_REQUIRED.
The deletion script writes a deletion_request_archive_deferred row once per report (later runs that skip the same report add
nothing). api/analyze.js sbPatch refuses any body containing analysis_archive_enc, analysis_archived_at or
analysis_archive_handled_at.

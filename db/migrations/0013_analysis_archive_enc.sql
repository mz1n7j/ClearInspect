-- 0013: encrypted archive of legacy raw model output (scripts/migrate-legacy-analysis.js).
-- Additive and idempotent. Contains no data. NOT applied anywhere: apply deliberately, BEFORE running the migration script
-- (the script refuses to run without this column). Written only by that script; no API path writes or nulls it
-- (review_approve / review_reject leave it alone).
alter table public.inspection_reports
  add column if not exists analysis_archive_enc jsonb,   -- envelope-encrypted {raw analysis_data, raw report_text_excerpt}; AAD inspection_reports:<id>:analysis_archive
  add column if not exists analysis_archived_at timestamptz,           -- when the archive was written (migration timestamp; the future purge job keys on it)
  add column if not exists analysis_archive_handled_at timestamptz;    -- when a deletion request last redacted the archive (Legal item 3)
comment on column public.inspection_reports.analysis_archive_enc is 'PII_KEK_B64 envelope of the raw legacy analysis_data + report_text_excerpt, kept for rollback. Never served to any client; re-redacted by scripts/process-deletion-request.js; never touched by review_approve/review_reject.';
comment on column public.inspection_reports.analysis_archived_at is 'Set by scripts/migrate-legacy-analysis.js when analysis_archive_enc is written. Never served to clients.';
comment on column public.inspection_reports.analysis_archive_handled_at is 'Set by scripts/process-deletion-request.js when the archive was decrypted, redacted and re-encrypted for a deletion request.';

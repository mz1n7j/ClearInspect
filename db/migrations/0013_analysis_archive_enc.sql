-- 0013: encrypted archive of legacy raw model output (scripts/migrate-legacy-analysis.js).
-- Additive and idempotent. Contains no data. NOT applied anywhere: apply deliberately, BEFORE running the migration script
-- (the script refuses to run without this column). Written only by that script; no API path writes or nulls it
-- (review_approve / review_reject leave it alone). 0012 is taken by feature/outreach-unsubscribe (0012_outreach_sends).
alter table public.inspection_reports
  add column if not exists analysis_archive_enc jsonb;   -- envelope-encrypted {raw analysis_data, raw report_text_excerpt}; AAD inspection_reports:<id>:analysis_archive
comment on column public.inspection_reports.analysis_archive_enc is 'PII_KEK_B64 envelope of the raw legacy analysis_data + report_text_excerpt, kept for rollback. Never served to any client; re-redacted by scripts/process-deletion-request.js; never touched by review_approve/review_reject.';

-- LOW performance cleanup (InspectSecurity): drop duplicate submitted_by index
-- and cover email_sends.report_id FK. Idempotent. No data changes.
drop index if exists public.idx_reports_submitted;            -- duplicate of idx_reports_submitted_by
create index if not exists email_sends_report_id_idx on public.email_sends (report_id);

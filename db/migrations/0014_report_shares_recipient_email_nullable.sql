-- 0014: allow report_shares.recipient_email to be NULL.
-- Applied to production (uvgroujcitnpcnvqrnwe) on 2026-12-28 as 0014_report_shares_recipient_email_nullable.
-- New shares (api/share.js, api/analyze.js) store recipient_email: null and keep the address only in
-- recipient_email_enc / recipient_email_hash, so the legacy plaintext column must accept NULL.
-- Idempotent. Contains no data.
alter table public.report_shares alter column recipient_email drop not null;

-- At-rest ciphertext for analysis_data / report_text_excerpt, hashed share tokens, encrypted
-- recipient emails, and the rate-limit / AI spend ledgers. Additive and idempotent.
-- MUST be applied to production BEFORE deploying this branch: otherwise signin/signup/analyze return 429
-- (rate-limit / AI-spend tables missing, limiter fails closed) and share/approve writes fail (new columns missing).
alter table public.inspection_reports
  add column if not exists analysis_data_enc jsonb,
  add column if not exists report_text_excerpt_enc jsonb;

alter table public.report_shares
  add column if not exists token_hash text,
  add column if not exists recipient_email_enc jsonb,
  add column if not exists recipient_email_hash text;

-- New shares store only the token hash (token: null), so the legacy token column must accept NULL.
alter table public.report_shares alter column token drop not null;

alter table public.email_sends
  add column if not exists recipient_email_enc jsonb;

create unique index if not exists report_shares_token_hash_uidx
  on public.report_shares (token_hash) where token_hash is not null;

create index if not exists report_shares_recipient_email_hash_idx
  on public.report_shares (recipient_email_hash) where recipient_email_hash is not null;

create table if not exists public.api_rate_limits (
  bucket text not null,
  key text not null,
  window_start timestamptz not null,
  count integer not null default 0,
  primary key (bucket, key, window_start)
);

create table if not exists public.ai_spend_daily (
  day date primary key,
  spent_usd numeric not null default 0
);

alter table public.api_rate_limits enable row level security;
alter table public.ai_spend_daily enable row level security;
revoke all on public.api_rate_limits from anon, authenticated, public;
revoke all on public.ai_spend_daily from anon, authenticated, public;

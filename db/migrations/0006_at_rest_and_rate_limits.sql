-- At-rest ciphertext for analysis_data / report_text_excerpt, hashed share tokens, encrypted
-- recipient emails, and the rate-limit / AI spend ledgers. Additive and idempotent.
-- Do not apply to production until this branch is merged and deployed.
alter table public.inspection_reports
  add column if not exists analysis_data_enc jsonb,
  add column if not exists report_text_excerpt_enc jsonb;

alter table public.report_shares
  add column if not exists token_hash text,
  add column if not exists recipient_email_enc jsonb;

alter table public.email_sends
  add column if not exists recipient_email_enc jsonb;

create unique index if not exists report_shares_token_hash_uidx
  on public.report_shares (token_hash) where token_hash is not null;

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

revoke all on public.api_rate_limits from anon, authenticated, public;
revoke all on public.ai_spend_daily from anon, authenticated, public;

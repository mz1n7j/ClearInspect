-- 0011: outreach email suppression list (CAN-SPAM opt-outs). Additive; idempotent; contains no data. NOT applied anywhere yet.
-- Stores ONLY a blind index (HMAC-SHA256 keyed with BLIND_INDEX_KEY_B64, see server/privacy/crypto.js blindIndex) of the
-- lower-cased, trimmed email address, with any "+tag" removed from the local part (see normalizeEmail in server/unsubscribe.js).
-- Do NOT rotate BLIND_INDEX_KEY_B64 without re-indexing this table (and invalidating outstanding unsubscribe tokens). No plaintext email is ever stored. Service-role only: RLS on, no policies, no anon/authenticated grants.
create table if not exists public.email_suppressions (
  email_bidx text primary key,
  reason     text not null default 'unsubscribe',
  source     text not null,
  created_at timestamptz not null default now()
);

do $$ begin
  alter table public.email_suppressions add constraint email_suppressions_source_chk
    check (source in ('one_click','link','admin','bounce','complaint'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.email_suppressions add constraint email_suppressions_reason_chk
    check (reason in ('unsubscribe','admin_request','bounce','complaint'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.email_suppressions add constraint email_suppressions_bidx_chk
    check (email_bidx ~ '^[0-9a-f]{64}$');
exception when duplicate_object then null; end $$;

alter table public.email_suppressions enable row level security;
revoke all on public.email_suppressions from anon, authenticated;
-- Deliberately no policies: only the service role (which bypasses RLS) reads or writes this table.

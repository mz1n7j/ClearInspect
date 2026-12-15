-- 0012: per-send outreach record. Additive; idempotent; contains no data. NOT applied anywhere yet.
-- One row per outreach email attempt. The recipient is stored ONLY as its blind index (emailBidx: HMAC-SHA256 keyed with
-- BLIND_INDEX_KEY_B64 of the normalized address, see server/unsubscribe.js). No plaintext email, subject or body is stored.
-- Service-role only: RLS on, no policies, no anon/authenticated grants.
-- Do NOT rotate BLIND_INDEX_KEY_B64 without re-indexing this table (same warning as 0011 / docs/outreach-unsubscribe.md).
create table if not exists public.outreach_sends (
  id                  uuid primary key default gen_random_uuid(),
  batch_id            uuid not null,
  recipient_bidx      text not null,
  campaign_id         text,
  sender_ref          text,
  sent_at             timestamptz not null default now(),
  provider_message_id text,
  status              text not null
);

do $$ begin
  alter table public.outreach_sends add constraint outreach_sends_bidx_chk
    check (recipient_bidx ~ '^[0-9a-f]{64}$');
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.outreach_sends add constraint outreach_sends_status_chk
    check (status in ('sent','failed'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.outreach_sends add constraint outreach_sends_campaign_chk
    check (campaign_id is null or campaign_id ~ '^[A-Za-z0-9._:-]{1,64}$');
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.outreach_sends add constraint outreach_sends_sender_chk
    check (sender_ref is null or sender_ref ~ '^usr_[A-Za-z0-9_-]{22}$');
exception when duplicate_object then null; end $$;

create index if not exists outreach_sends_batch_idx on public.outreach_sends (batch_id);
create index if not exists outreach_sends_recipient_idx on public.outreach_sends (recipient_bidx);

alter table public.outreach_sends enable row level security;
revoke all on public.outreach_sends from anon, authenticated;
-- Deliberately no policies: only the service role (which bypasses RLS) reads or writes this table.

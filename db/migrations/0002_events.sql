-- Privacy-safe product analytics for Inspector Trust KPIs.
-- Pseudonymous refs (usr_..., and rpt_... report public ids in props), roles, and allowlisted non-PII props only.
-- Never emails, names, IPs, addresses, license numbers, or raw auth uuids.
-- Number 0002 is free on main (0001, 0003, 0004, 0005, 0007 exist); 0003 notes "0002 if present".
-- Rerunnable: table and indexes use IF NOT EXISTS, so re-running on a database that already has them is a no-op.
-- Written by the service role via server/events.js. anon/authenticated have no access.

create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  event_type text not null check (event_type in (
    'signup_completed',
    'terms_accepted',
    'report_analyzed',
    -- Reserved billing events. server/events.js no-ops these while BILLING_ENABLED is off.
    'checkout_started',
    'checkout_completed',
    'subscription_started',
    'subscription_canceled'
  )),
  user_ref text check (user_ref is null or user_ref ~ '^usr_[A-Za-z0-9_-]{22}$'),
                                      -- HMAC pseudonym of the auth user id (server/privacy/crypto.js publicId("usr", ...)).
                                      -- Never the raw auth uuid, and no FK, so this table cannot be joined to emails/names.
  role text,
  props jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists events_type_created_at_idx on public.events (event_type, created_at);
create index if not exists events_signup_role_created_at_idx on public.events (role, created_at)
  where event_type = 'signup_completed';

alter table public.events enable row level security;
revoke all on public.events from anon, authenticated, public;

comment on table public.events is
  'Product KPI events. No emails, names, IPs, addresses, licenses, or raw auth uuids. user_ref is an HMAC pseudonym; props is allowlist-validated in server/events.js.';

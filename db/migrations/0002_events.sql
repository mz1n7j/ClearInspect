-- Privacy-safe product analytics for Inspector Trust KPIs.
-- IDs, roles, and allowlisted non-PII props only. Never emails, names, IPs, or addresses.
-- Written by the service role via server/events.js. anon/authenticated have no access.

create table public.events (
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
  user_id uuid,                       -- opaque id only; no FK so this table cannot be joined to emails/names
  role text,
  props jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index events_type_created_at_idx on public.events (event_type, created_at);
create index events_signup_role_created_at_idx on public.events (role, created_at)
  where event_type = 'signup_completed';

alter table public.events enable row level security;
revoke all on public.events from anon, authenticated, public;

comment on table public.events is
  'Product KPI events. No emails, names, IPs, or addresses. props is allowlist-validated in server/events.js.';

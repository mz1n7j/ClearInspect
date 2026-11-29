-- Privacy-by-default foundation (Supabase/Postgres). DRAFT for review; not applied anywhere.
-- Raw/PII lives only in schema `quarantine` (not exposed by PostgREST, service role only, TTL purge).
-- Personal fields are envelope-encrypted JSON (see server/privacy/crypto.js); lookups use HMAC blind indexes.
-- Everything the public API reads is in public.* tables with redacted/pseudonymous data only, via allowlist serializers.

create schema if not exists quarantine;
revoke all on schema quarantine from anon, authenticated;

create table quarantine.report_ingest (
  id uuid primary key default gen_random_uuid(),
  uploaded_by uuid not null references auth.users(id),
  storage_path text not null,                         -- PRIVATE bucket `quarantine-raw`; never public
  status text not null default 'received' check (status in ('received','redacting','needs_review','approved','rejected','failed')),
  pii_findings jsonb not null default '[]',           -- finding types + JSON paths only; never matched text
  reviewed_by uuid references auth.users(id), reviewed_at timestamptz,
  purge_after timestamptz not null default now() + interval '14 days',
  created_at timestamptz not null default now()
);

create table public.inspectors (
  id uuid primary key default gen_random_uuid(),
  public_id text not null unique,                     -- HMAC pseudonym, e.g. insp_Ab3..., safe to expose
  license_hash text not null unique,                  -- blind index of (state|license_no); no plaintext license stored
  identity_enc jsonb not null,                        -- envelope-encrypted {name, company, license_no, city, contact}
  state char(2),
  verified boolean not null default false,
  avg_trust_score int, avg_balance_score int, avg_completeness_score int, avg_objectivity_score int,
  avg_grade char(1), report_count int not null default 0
);

create table public.published_reports (
  id uuid primary key default gen_random_uuid(),
  public_id text not null unique,                     -- HMAC pseudonym; never the PK, never sequential
  inspector_id uuid references inspectors(id),
  inspector_public_id text,
  state char(2), county text, zip3 char(3),           -- coarse geography only: no street, no city by default
  inspection_year int, year_built int, property_type text, sqft_band text,
  trust_score int, balance_score int, completeness_score int, technical_score int, objectivity_score int,
  inspector_grade char(1), fraud_risk text,
  summary text, findings jsonb not null default '[]', -- redacted + PII-gated text only
  methodology_version text not null, pii_gate_version text not null,
  published_at timestamptz not null default now(),
  search tsvector generated always as (to_tsvector('english', coalesce(summary,''))) stored
);
create index on public.published_reports using gin (search);
create index on public.published_reports (state, county, inspection_year);

create table public.entitlements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('subscription','report_unlock','api_license')),
  report_id uuid references public.published_reports(id),
  stripe_customer_id text, stripe_subscription_id text,
  status text not null, current_period_end timestamptz, created_at timestamptz not null default now()
);
create index on public.entitlements (user_id, kind, status);
create table public.stripe_events (event_id text primary key, type text, received_at timestamptz default now()); -- idempotency

create table public.audit_log (                        -- append-only; ids/actions only, no PII values
  id bigserial primary key, at timestamptz not null default now(),
  actor uuid, action text not null, target_type text, target_id text, request_id text, meta jsonb not null default '{}'
);
revoke update, delete on public.audit_log from public;

alter table public.inspectors enable row level security;
alter table public.published_reports enable row level security;
alter table public.entitlements enable row level security;
alter table public.stripe_events enable row level security;
alter table public.audit_log enable row level security;
revoke all on public.inspectors, public.published_reports, public.stripe_events, public.audit_log from anon, authenticated;
create policy "own entitlements" on public.entitlements for select to authenticated using (user_id = auth.uid());

-- Legacy tables to migrate then drop PII columns: inspection_reports (buyer_email, seller_email, realtor_email, property_address,
-- report_text_excerpt, report_photos, inspector_name, company_name, license_no), inspector_profiles (email, phone, bio, name),
-- report_shares.recipient_email, email_sends.recipient_email, correction_requests.submitter_email, disputes (property_address, inspector_name).
-- Ensure RLS is ENABLED with no anon/authenticated policies on all legacy tables (verify in Supabase dashboard; not visible in repo).

-- Billing is OFF (free beta). entitlements/stripe_events stay empty until BILLING_ENABLED=true; access control for authenticated users
-- is granted in code (server/billing.js hasAccess) while the flag is off.

-- 0010: VAL realtor one-click confirmations + sharing-consent version + frontend kind/linkPath names.
-- Additive and idempotent. NOT applied to production. Apply after 0009.
-- Brings a database that already ran the original 0009 up to the contract in src/valData.mjs.

-- ── 1. Sharing consent version (object form {shareWithVerified, consentVersion:'v1', consentedAt}) ──
alter table public.inspection_reports
  add column if not exists val_sharing_consent_version text,
  add column if not exists val_sharing_client_consented_at timestamptz;
do $$ begin
  alter table public.inspection_reports add constraint inspection_reports_val_consent_version_chk
    check (val_sharing_consent_version is null or val_sharing_consent_version in ('v1'));
exception when duplicate_object then null; end $$;

-- ── 2. Realtor request fields ────────────────────────────────────────────────────────────────────
alter table public.val_access_requests
  add column if not exists listing_ref text,
  add column if not exists client_account_id uuid;
-- Recreate the link_path check to the frontend names (listing | contract | client).
alter table public.val_access_requests drop constraint if exists val_access_requests_link_path_check;
alter table public.val_access_requests
  add constraint val_access_requests_link_path_check
  check (link_path is null or link_path in ('listing','contract','client'));

-- ── 3. Evidence kinds used by src/valData.mjs (proof | authority | contract | listing_evidence)
alter table public.val_proof_documents drop constraint if exists val_proof_documents_kind_check;
alter table public.val_proof_documents
  add constraint val_proof_documents_kind_check
  check (kind in ('proof','authority','contract','listing_evidence','other'));

-- ── 4. Realtor client confirmations: hashed single-use token, 7-day expiry; revoke may happen later.
create table if not exists public.val_realtor_confirmations (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,                       -- sha256 of the raw token; never store the token
  realtor_request_id uuid not null references public.val_access_requests(id),
  client_account_id uuid not null,
  address_hash text not null,
  address_key text,
  expires_at timestamptz not null,
  confirmed_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists val_realtor_confirmations_request_idx on public.val_realtor_confirmations (realtor_request_id);
create index if not exists val_realtor_confirmations_client_idx on public.val_realtor_confirmations (client_account_id);
alter table public.val_realtor_confirmations enable row level security;
revoke all on public.val_realtor_confirmations from anon, authenticated, public;

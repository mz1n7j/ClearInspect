-- 0009: Verified Address Lookup (VAL). Additive and idempotent (re-runnable). Contains NO data.
-- NOT applied anywhere. Apply deliberately, before setting VAL_ENABLED or UPLOAD_SHARING_CONSENT_ENABLED to "true"
-- on the server (api/analyze.js writes the consent / address-hash columns only when one of those is on).
-- All new tables: RLS on, no grants to anon/authenticated; the API uses the service role only.

-- ── 1. Report-side columns (no free-text address column: the vault address stays inside pii_enc) ─────────────
alter table public.inspection_reports
  add column if not exists address_hash text,                                   -- blindIndex(canonical address)
  add column if not exists address_match_status text not null default 'unconfirmed',
  add column if not exists address_match_checked_by uuid,
  add column if not exists address_match_checked_at timestamptz,
  add column if not exists val_sharing_consent boolean not null default false,  -- explicit opt-in; existing rows stay false
  add column if not exists val_sharing_consent_source text,
  add column if not exists val_sharing_consented_at timestamptz,
  add column if not exists val_sharing_consent_version text,
  add column if not exists val_sharing_client_consented_at timestamptz,
  add column if not exists val_sharing_withdrawn_at timestamptz,
  add column if not exists val_display_hold boolean not null default false,
  add column if not exists inspector_identity_ok boolean not null default false;
do $$ begin
  alter table public.inspection_reports add constraint inspection_reports_address_match_status_chk
    check (address_match_status in ('unconfirmed','confident','unmatched'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.inspection_reports add constraint inspection_reports_val_consent_source_chk
    check (val_sharing_consent_source is null or val_sharing_consent_source in ('upload_checkbox','uploader_opt_in','exhibit_b_v2'));
exception when duplicate_object then null; end $$;
create index if not exists inspection_reports_address_hash_idx on public.inspection_reports (address_hash) where address_hash is not null;

-- ── 2. Profile-side VAL controls ─────────────────────────────────────────────────────────────────────────
alter table public.profiles
  add column if not exists val_grant_cap integer not null default 3,
  add column if not exists val_banned_at timestamptz;

-- ── 3. Access requests ───────────────────────────────────────────────────────────────────────────────────
create table if not exists public.val_access_requests (
  id uuid primary key default gen_random_uuid(),
  public_id text not null unique,                        -- vrq_
  account_id uuid not null,
  role text not null check (role in ('owner','buyer','realtor')),
  address_hash text not null,
  address_key text not null,                             -- addr_
  address_enc jsonb not null,                            -- AAD val_access_requests:{id}:address
  legal_name_enc jsonb,                                  -- AAD val_access_requests:{id}:legal_name
  entity_name_enc jsonb,                                 -- AAD val_access_requests:{id}:entity_name
  trec_license_enc jsonb,                                -- AAD val_access_requests:{id}:trec  (realtor only)
  trec_license_hash text,                                -- blindIndex('trec|'+digits); never plaintext
  trec_check_result text check (trec_check_result is null or trec_check_result in ('active','inactive','unconfirmed')),
  trec_check_at timestamptz,
  link_path text check (link_path is null or link_path in ('listing','contract','client')),
  listing_ref text,
  client_account_id uuid,
  closing_date date,
  attested_at timestamptz not null,
  status text not null default 'received'
    check (status in ('received','needs_more_evidence','approved','denied','expired','closed')),
  checklist jsonb not null default '{}'::jsonb,          -- codes only, never names or document text
  staff_message text,                                    -- generic "what is missing" only
  reviewer_id uuid,
  reviewed_at timestamptz,
  decision_at timestamptz,                               -- starts the 90-day proof clock
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists val_access_requests_account_idx on public.val_access_requests (account_id, status);
create index if not exists val_access_requests_status_idx on public.val_access_requests (status, created_at);

-- ── 4. Grants (cap enforced by trigger + app check) ─────────────────────────────────────────────────────
create table if not exists public.val_access_grants (
  id uuid primary key default gen_random_uuid(),
  public_id text not null unique,                        -- grt_
  account_id uuid not null,
  request_id uuid not null references public.val_access_requests(id),
  role text not null check (role in ('owner','buyer','realtor')),
  address_hash text not null,
  address_key text not null,
  address_enc jsonb not null,                            -- AAD val_access_grants:{id}:address
  scope text not null default 'eligible_reports' check (scope in ('eligible_reports')),
  status text not null default 'active' check (status in ('active','expired','revoked','closed')),
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  reviewer_id uuid,
  revoked_at timestamptz,
  revoke_reason_code text check (revoke_reason_code is null or revoke_reason_code in
    ('contract_ended','listing_inactive','license_inactive','client_revoked','false_evidence','ban','user_close','withhold','expired','other')),
  created_at timestamptz not null default now()
);
create unique index if not exists val_access_grants_one_active_uidx
  on public.val_access_grants (account_id, address_hash) where status = 'active';
create index if not exists val_access_grants_address_idx on public.val_access_grants (address_hash) where status = 'active';

create or replace function public.val_enforce_grant_cap() returns trigger
language plpgsql security definer set search_path = public as $$
declare cap integer; n integer;
begin
  if new.status <> 'active' then return new; end if;
  if tg_op = 'UPDATE' and old.status = 'active' then return new; end if;
  select coalesce(p.val_grant_cap, 3) into cap from public.profiles p where p.id = new.account_id;
  select count(*) into n from public.val_access_grants g
   where g.account_id = new.account_id and g.status = 'active' and g.id <> new.id;
  if n >= coalesce(cap, 3) then raise exception 'VAL_GRANT_CAP' using errcode = 'check_violation'; end if;
  return new;
end $$;
drop trigger if exists val_access_grants_cap on public.val_access_grants;
create trigger val_access_grants_cap before insert or update of status on public.val_access_grants
  for each row execute function public.val_enforce_grant_cap();

-- ── 5. Proof documents (evidence). Quarantine upload -> finalize -> encrypted restricted copy -> 90-day deletion.
create table if not exists public.val_proof_documents (
  id uuid primary key default gen_random_uuid(),
  public_id text not null unique,                        -- evd_
  request_id uuid not null references public.val_access_requests(id),
  kind text not null check (kind in ('proof','authority','contract','listing_evidence','other')),
  content_type text not null check (content_type in ('application/pdf','image/jpeg','image/png','image/webp')),
  declared_size_bytes integer not null,
  size_bytes integer,
  status text not null default 'awaiting_upload' check (status in ('awaiting_upload','stored','rejected','expired','deleted')),
  quarantine_path text,                                  -- {vrq}/{evd}; no names in paths
  storage_path text,                                     -- restricted bucket path, set by finalize
  upload_expires_at timestamptz not null,                -- signed upload accepted only until this time (10 min)
  finalized_at timestamptz,
  delete_after timestamptz,                              -- decision_at + 90 days
  deleted_at timestamptz,
  legal_hold boolean not null default false,
  suspected_fraud boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists val_proof_documents_request_idx on public.val_proof_documents (request_id);
create index if not exists val_proof_documents_delete_idx on public.val_proof_documents (delete_after) where deleted_at is null;

-- ── 6. Treated, QA-approved report photos (envelope-encrypted objects in the private inspection-photos bucket).
create table if not exists public.val_treated_photos (
  id uuid primary key default gen_random_uuid(),
  public_id text not null unique,                        -- img_
  report_id uuid not null,
  storage_path text not null,                            -- val-treated/{img}.jpg in inspection-photos (encrypted)
  width integer not null,
  height integer not null,
  caption text,                                          -- non-PII, staff-written, optional
  status text not null default 'pending_qa' check (status in ('pending_qa','approved','rejected')),
  treatments text[] not null default '{}',               -- codes: exif_stripped, reencoded, faces_checked, ...
  created_by uuid not null,
  qa_approved_by uuid,
  qa_approved_at timestamptz,
  created_at timestamptz not null default now(),
  constraint val_treated_photos_second_person check (qa_approved_by is null or qa_approved_by <> created_by)
);
create index if not exists val_treated_photos_report_idx on public.val_treated_photos (report_id) where status = 'approved';

-- ── 7. Owner withholds (free; take effect only after staff verify ownership) ──────────────────────────
create table if not exists public.val_address_withholds (
  id uuid primary key default gen_random_uuid(),
  public_id text not null unique,                        -- whd_
  address_hash text not null,
  address_key text not null,
  requested_by uuid not null,
  grant_id uuid references public.val_access_grants(id),
  status text not null default 'pending_review' check (status in ('pending_review','active','rejected','cleared')),
  reviewer_id uuid,
  reviewed_at timestamptz,
  applied_at timestamptz,
  cleared_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists val_address_withholds_active_idx on public.val_address_withholds (address_hash) where status = 'active';

-- ── 8. VAL access log: append-only for every role; retained at least 2 years (no auto-delete) ─────────────
create table if not exists public.val_access_log (
  id bigserial primary key,
  at_utc timestamptz not null default now(),
  at_chicago text not null,
  account_id uuid,
  account_ref text,                                      -- acct_
  grant_public_id text,
  grant_role text,
  address_key text,                                      -- addr_ only; never the address or address_hash
  report_public_id text,
  photo_public_id text,
  request_public_id text,
  action text not null,
  reviewer_id uuid,
  ip text,
  user_agent_coarse text,
  retain_until timestamptz not null default (now() + interval '2 years')
);
create index if not exists val_access_log_account_idx on public.val_access_log (account_id, at_utc);
create index if not exists val_access_log_address_idx on public.val_access_log (address_key, at_utc);
create or replace function public.val_access_log_block_mutation() returns trigger
language plpgsql as $$ begin raise exception 'val_access_log is append-only'; end $$;
drop trigger if exists val_access_log_no_update on public.val_access_log;
create trigger val_access_log_no_update before update or delete on public.val_access_log
  for each row execute function public.val_access_log_block_mutation();
drop trigger if exists val_access_log_no_truncate on public.val_access_log;
create trigger val_access_log_no_truncate before truncate on public.val_access_log
  for each statement execute function public.val_access_log_block_mutation();

-- ── 9. Rate-limit ledger (same shape as 0006 on hotfix/at-rest-limits-and-email-confirm; no-op if present) ──
create table if not exists public.api_rate_limits (
  bucket text not null,
  key text not null,
  window_start timestamptz not null,
  count integer not null default 0,
  primary key (bucket, key, window_start)
);

-- ── 9b. Realtor client confirmations (hashed token, 7-day expiry)
create table if not exists public.val_realtor_confirmations (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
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

-- ── 10. Lock down ────────────────────────────────────────────────────────────────────────────────────────
alter table public.val_access_requests enable row level security;
alter table public.val_access_grants enable row level security;
alter table public.val_proof_documents enable row level security;
alter table public.val_treated_photos enable row level security;
alter table public.val_address_withholds enable row level security;
alter table public.val_access_log enable row level security;
alter table public.val_realtor_confirmations enable row level security;
alter table public.api_rate_limits enable row level security;
revoke all on public.val_access_requests, public.val_access_grants, public.val_proof_documents, public.val_treated_photos,
  public.val_address_withholds, public.val_access_log, public.val_realtor_confirmations, public.api_rate_limits from anon, authenticated, public;
revoke all on sequence public.val_access_log_id_seq from anon, authenticated, public;
revoke all on function public.val_enforce_grant_cap() from public, anon, authenticated;

-- ── 11. Storage: private quarantine bucket for signed evidence uploads, private restricted bucket for proofs.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('val-quarantine', 'val-quarantine', false, 10485760, array['application/pdf','image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('val-proofs', 'val-proofs', false, 10485760 + 65536, array['application/octet-stream'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

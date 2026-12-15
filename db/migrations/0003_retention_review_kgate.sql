-- 0003: quarantine timestamps + 90-day originals retention, encrypted ingest columns, human review of model
-- output, pseudonymous public_id, and a truly append-only audit log. DRAFT for review; not applied anywhere.
-- Apply AFTER 0001 (and 0002 if present). Idempotent (IF NOT EXISTS / OR REPLACE) so it can be re-run.
-- Contains no data.

-- ── inspection_reports: encrypted identity, coarse location, review state, retention ──────────────
alter table public.inspection_reports
  add column if not exists public_id text,
  add column if not exists pii_enc jsonb,                 -- envelope-encrypted {inspectorName, companyName, licenseNo, propertyAddress, party emails, inspectionDate}
  add column if not exists license_hash text,             -- blind index of state|license digits (no plaintext license)
  add column if not exists analysis_enc jsonb,            -- envelope-encrypted, redacted model output awaiting review
  add column if not exists review_status text not null default 'pending',
  add column if not exists reviewed_by uuid,
  add column if not exists reviewed_at timestamptz,
  add column if not exists published_at timestamptz,
  add column if not exists state char(2),
  add column if not exists city text,
  add column if not exists zip3 char(3),
  add column if not exists county text,
  add column if not exists metro text,
  add column if not exists year_built int,                -- written at ingest, k-gate class dimension (only the decade is ever shown)
  add column if not exists property_type text,            -- written at ingest, k-gate class dimension
  add column if not exists quarantined_at timestamptz not null default now(),
  add column if not exists purge_originals_after timestamptz not null default now() + interval '90 days',
  add column if not exists originals_purged_at timestamptz;

do $$ begin
  alter table public.inspection_reports add constraint inspection_reports_review_status_chk
    check (review_status in ('pending','approved','rejected'));
exception when duplicate_object then null; end $$;
create unique index if not exists inspection_reports_public_id_key on public.inspection_reports (public_id) where public_id is not null;
create index if not exists inspection_reports_review_idx on public.inspection_reports (review_status, state, report_year);
create index if not exists inspection_reports_purge_idx on public.inspection_reports (purge_originals_after) where originals_purged_at is null;
create index if not exists inspection_reports_license_hash_idx on public.inspection_reports (license_hash);

-- Legacy plaintext identity columns are written as NULL from now on (values live only in pii_enc).
do $$
declare c text;
begin
  foreach c in array array['inspector_name','company_name','license_no','property_address','buyer_email','seller_email',
                           'realtor_email','report_text_excerpt','inspection_date']
  loop
    if exists (select 1 from information_schema.columns where table_schema='public' and table_name='inspection_reports' and column_name=c) then
      execute format('alter table public.inspection_reports alter column %I drop not null', c);
    end if;
  end loop;
end $$;

-- Existing rows: never auto-approved. Unreviewed legacy model output is hidden from non-staff until reviewed.
-- 90-day clock for existing rows starts from their created_at (so already-old originals are purged on the first run).
update public.inspection_reports
   set quarantined_at = coalesce(created_at, now()),
       purge_originals_after = coalesce(created_at, now()) + interval '90 days'
 where originals_purged_at is null and created_at is not null and quarantined_at > created_at;

-- ── quarantine.report_ingest: enforce 90-day maximum (0001 default was 14 days; keep the stricter one) ──
alter table quarantine.report_ingest
  add column if not exists purged_at timestamptz;
alter table quarantine.report_ingest
  drop constraint if exists report_ingest_purge_max_90d;
alter table quarantine.report_ingest
  add constraint report_ingest_purge_max_90d check (purge_after <= created_at + interval '90 days');

-- Service-role-only RPCs so the quarantine schema never has to be exposed through PostgREST.
create or replace function public.retention_list_quarantine(cutoff timestamptz, max_rows int default 500)
returns table (id uuid, storage_path text)
language sql security definer set search_path = quarantine, public as $$
  select r.id, r.storage_path from quarantine.report_ingest r
   where r.purged_at is null and (r.purge_after <= now() or r.created_at <= cutoff)
   order by r.created_at limit greatest(1, least(max_rows, 1000));
$$;
create or replace function public.retention_delete_quarantine(ids uuid[])
returns integer
language plpgsql security definer set search_path = quarantine, public as $$
declare n integer;
begin
  delete from quarantine.report_ingest where id = any(ids);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.retention_list_quarantine(timestamptz, int) from public, anon, authenticated;
revoke all on function public.retention_delete_quarantine(uuid[]) from public, anon, authenticated;
grant execute on function public.retention_list_quarantine(timestamptz, int) to service_role;
grant execute on function public.retention_delete_quarantine(uuid[]) to service_role;

-- ── audit_log: append-only for EVERY role (service_role bypasses grants, so use a trigger) ──────────
alter table public.audit_log add column if not exists item_count integer;
create or replace function public.audit_log_block_mutation() returns trigger
language plpgsql as $$ begin raise exception 'audit_log is append-only'; end $$;
drop trigger if exists audit_log_no_update on public.audit_log;
create trigger audit_log_no_update before update or delete on public.audit_log
  for each row execute function public.audit_log_block_mutation();
drop trigger if exists audit_log_no_truncate on public.audit_log;
create trigger audit_log_no_truncate before truncate on public.audit_log
  for each statement execute function public.audit_log_block_mutation();
comment on table public.audit_log is 'Append-only. who (actor uuid) / what (action, target pseudonymous id) / when (at) / count (item_count). No PII values.';

-- ── RLS stays on; no anon/authenticated policies on report data ─────────────────────────────────────
alter table public.inspection_reports enable row level security;
revoke all on public.inspection_reports from anon, authenticated;

-- Storage: bucket "inspection-photos" must be PRIVATE (signed URLs only). Objects older than 90 days are
-- deleted by /api/retention via the Storage API (deleting storage.objects rows directly would orphan files).

-- ── Inspector listing confirm: bind to caller + idempotency (InspectQA low #3) ──────────────────────
do $$
begin
  if to_regclass('public.inspector_profiles') is not null then
    alter table public.inspector_profiles add column if not exists user_id uuid;
    alter table public.inspector_profiles add column if not exists stripe_customer_id text;
    alter table public.inspector_profiles add column if not exists stripe_session_id text;
    create unique index if not exists inspector_profiles_stripe_session_uidx
      on public.inspector_profiles (stripe_session_id) where stripe_session_id is not null;
  end if;
end $$;

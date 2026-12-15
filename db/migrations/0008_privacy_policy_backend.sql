-- 0008: privacy-policy backend (reports are retained; deletion only by staff-run request; encrypted uploads).
-- Idempotent and additive (re-runnable). Contains no data. NOT applied anywhere: apply deliberately, and apply it
-- BEFORE the code that reads legal_hold (scripts/process-deletion-request.js refuses to run without it).

-- ── 1. Legal hold flags (reports and disputes). A held record is never de-identified by the deletion-request script.
alter table public.inspection_reports
  add column if not exists legal_hold boolean not null default false,
  add column if not exists legal_hold_ref text,            -- matter / case reference code ONLY (no names, no PII)
  add column if not exists legal_hold_set_at timestamptz;
alter table public.disputes
  add column if not exists legal_hold boolean not null default false,
  add column if not exists legal_hold_ref text,
  add column if not exists legal_hold_set_at timestamptz;
create index if not exists inspection_reports_legal_hold_idx on public.inspection_reports (legal_hold) where legal_hold;
create index if not exists disputes_legal_hold_idx on public.disputes (legal_hold) where legal_hold;
comment on column public.inspection_reports.legal_hold is 'When true, scripts/process-deletion-request.js skips this report and admin delete_report (archive) is refused. Set/cleared by counsel-approved staff via SQL only.';

-- ── 1b. Archive / unpublish (admin delete_report). Reports are never hard-deleted.
alter table public.inspection_reports
  add column if not exists archived_at timestamptz,
  add column if not exists archived_by uuid;
create index if not exists inspection_reports_archived_idx
  on public.inspection_reports (archived_at) where archived_at is not null;
comment on column public.inspection_reports.archived_at is 'Set by admin delete_report (archive/unpublish). The row, photos and identity vault are kept. Hidden from non-staff views and from rankings.';

-- ── 2. Reports are no longer auto-purged: the 90-day clock is retired. Nothing reads these columns any more.
alter table public.inspection_reports alter column purge_originals_after drop not null;
alter table public.inspection_reports alter column purge_originals_after drop default;
update public.inspection_reports set purge_originals_after = null where originals_purged_at is null and purge_originals_after is not null;

-- ── 2b. Quarantine legal hold: held ingests are never cleaned up. Set/cleared by counsel-approved staff via SQL only.
alter table quarantine.report_ingest
  add column if not exists legal_hold boolean not null default false,
  add column if not exists legal_hold_ref text,
  add column if not exists legal_hold_set_at timestamptz;
comment on column quarantine.report_ingest.legal_hold is 'When true, /api/retention skips this ingest and its raw file.';

-- ── 3. Quarantine cleanup only for ingests that never became a report, older than 90 days by created_at ONLY.
-- purge_after (historically defaulted to created_at + 14 days) is ignored; the 14-day default is removed so a
-- stale client cannot rely on it. Eligibility is created_at <= cutoff (the job passes now() - 90 days).
-- purge_after is NOT NULL in 0001: dropping only the default would make every ingest insert that omits it fail,
-- so the NOT NULL is dropped first (NULL = "no schedule"). The 0003 check (purge_after <= created_at + 90 days)
-- still passes for NULL, and existing values are left untouched (nothing reads them).
alter table quarantine.report_ingest alter column purge_after drop not null;
alter table quarantine.report_ingest alter column purge_after drop default;
drop function if exists public.retention_list_quarantine(timestamptz, int);  -- return type changes (adds status, legal_hold)
create function public.retention_list_quarantine(cutoff timestamptz, max_rows int default 500)
returns table (id uuid, storage_path text, status text, legal_hold boolean)
language sql security definer set search_path = quarantine, public as $$
  select r.id, r.storage_path, r.status, r.legal_hold from quarantine.report_ingest r
   where r.purged_at is null
     and r.legal_hold = false
     and r.status in ('received','redacting','needs_review','rejected','failed')
     and r.created_at <= cutoff
   order by r.created_at limit greatest(1, least(max_rows, 1000));
$$;
create or replace function public.retention_delete_quarantine(ids uuid[])
returns integer
language plpgsql security definer set search_path = quarantine, public as $$
declare n integer;
begin
  delete from quarantine.report_ingest
   where id = any(ids)
     and legal_hold = false
     and status in ('received','redacting','needs_review','rejected','failed')
     and created_at <= now() - interval '90 days';
  get diagnostics n = row_count;
  return n;
end $$;
-- Return type changed (added status): the old signature is replaced above; re-assert grants.
revoke all on function public.retention_list_quarantine(timestamptz, int) from public, anon, authenticated;
revoke all on function public.retention_delete_quarantine(uuid[]) from public, anon, authenticated;
grant execute on function public.retention_list_quarantine(timestamptz, int) to service_role;
grant execute on function public.retention_delete_quarantine(uuid[]) to service_role;

-- ── 4. Photo bucket holds application-encrypted objects (application/octet-stream) as well as legacy images.
-- Ciphertext adds ~0.4 KB (magic + header + tag) to the 10 MB image cap enforced by api/template.js.
update storage.buckets
   set file_size_limit = 10485760 + 65536,
       allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'application/octet-stream']
 where id = 'inspection-photos';

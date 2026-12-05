-- Additive: sale-impact flag on inspection_reports (owner-writable via flag_impact).
-- Apply only after hotfix/metrics-and-indexes is merged and deployed.
alter table public.inspection_reports
  add column if not exists impacted_sale boolean,
  add column if not exists impacted_sale_at timestamptz,
  add column if not exists impacted_sale_by uuid;

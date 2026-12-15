-- Restrict the inspection-photos storage bucket to 10 MB and raster image types only (no SVG).
-- Idempotent. Matches api/template.js ALLOWED_PHOTO_TYPES. Applied to production as
-- inspection_photos_size_and_mime; safe to re-run.
update storage.buckets
set file_size_limit = 10485760,
    allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
where id = 'inspection-photos';

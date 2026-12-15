# Privacy-policy backend (retention, deletion requests, encrypted uploads)

Policy: inspection reports are **never deleted automatically**. Originals, photos and the identity vault stay in
restricted, encrypted storage. Personal data leaves a report only through a staff-run deletion request.

## Daily cron `/api/retention` (server/retention.js) — cleanup of abandoned uploads only
Runs as a dry run unless `RETENTION_ENABLED` is exactly `"true"` (leave it off until a dry run is reviewed and the owner confirms).
When enabled it deletes ONLY:
1. **Orphan photo objects** in the `inspection-photos` bucket that are older than 90 days AND not referenced by any
   `inspection_reports.report_photos` entry or `inspector_templates` row (uploaded but never attached to a report).
   If the reference lookup fails, nothing is deleted.
2. **Failed / abandoned quarantine ingests**: `quarantine.report_ingest` rows with status `received`, `redacting`,
   `needs_review`, `rejected` or `failed` that are older than 90 days by `created_at` (the `purge_after` column is ignored) and not under legal hold, plus their raw file in the
   `quarantine-raw` bucket. Status `approved` is never deleted (enforced in SQL by migration 0008 and again in code).
It never touches `inspection_reports`, `disputes`, `pii_enc`, `analysis_*`, or photos attached to a report. Each deletion
is written to `audit_log` (action, bucket or internal id, count; never paths or PII).

## Consumer deletion request: `scripts/process-deletion-request.js`
Staff-run, not an endpoint. Dry-run by default; `--execute` requires `--request-ref <ticket code>`. De-identifies the
requester's data in reports, disputes, shares, email log and correction requests, keeps de-identified findings, skips any
record with `legal_hold = true` (migration 0008; the script refuses to run if the column is missing), writes PII-free
`audit_log` rows, prints counts only, and keeps no backup of removed values. See the header of the script for flags.
Setting a hold (counsel-approved, SQL only): `update inspection_reports set legal_hold = true, legal_hold_ref = '<matter code>', legal_hold_set_at = now() where id = '<id>';`

## Encrypted uploads
New photo uploads are envelope-encrypted (AES-256-GCM, per-object DEK wrapped by `PII_KEK_B64`; `encryptBytes` in
server/privacy/crypto.js) before they are written to storage, under the same object key, as `application/octet-stream`.
`get_photos` decrypts server-side. `scripts/encrypt-stored-uploads.js` (dry-run default) encrypts existing plaintext objects in
place. Apply migration 0008 BEFORE deploying this code (the bucket must accept `application/octet-stream`).

## Admin `delete_report` is an archive, not a delete
The action name is unchanged so the frontend keeps working. An admin call sets `status = 'archived'`, `archived_at`,
`archived_by`, and clears `published_at`. The row, photos, children and identity vault stay. It is refused when
`legal_hold` is set, writes a PII-free `audit_log` entry (`report_archive`), and is hidden from every non-staff view
(get_reports, share open, photos, k-gate) and from rankings (staff `isRankable`, yearly cron). `dispute_analyst` still
gets 403. Idempotent if already archived.

## Leftover plaintext columns
`scripts/null-legacy-plaintext.js` (dry-run default; do not run until reviewed) nulls legacy identity columns on
`inspection_reports` and `disputes` only when the same value is already present in `pii_enc`. It never prints values.
`report_text_excerpt` is not stored in `pii_enc` and is left alone.

## Photo handling (QA hardening)

- `upload_photo` rebuilds each JPEG/PNG/WebP from an allow-list of structural segments before encryption (no EXIF/GPS/XMP/ICC/comments, nothing after EOI/IEND/the RIFF size; WebP VP8X flags keep only alpha and animation). An image that cannot be parsed is refused and nothing is stored.
- `get_photos` re-strips every photo it serves, so legacy objects (plaintext, or encrypted before stripping existed) never leak metadata; undecryptable or unstrippable objects are not served.
- `scripts/encrypt-stored-uploads.js` (not run) strips images before encrypting them and re-strips already-encrypted images; `has_metadata` in its output counts images that would change.
- Attaching a photo (analyze) accepts only a path under the caller's own prefix or the new report's id: no `./`, `../`, backslashes, `?`, `#`, empty segments, control or non-ASCII characters, over-encoding, more than 256 characters, or more than 100 photos. The canonical key is what is stored. `get_photos` only reads paths under the report owner's / report's prefix.
- Retention compares references leniently (slashes, bucket prefix, URL encoding, `./`, `../`, backslashes, `?query`, `#fragment`, signed URLs) and deletes by the real object key.
- 0008 drops both the default and the NOT NULL on `quarantine.report_ingest.purge_after`, so ingest inserts that omit it keep working; the column is otherwise ignored.

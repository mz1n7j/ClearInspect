# Verified Address Lookup (VAL): backend (dormant)

Status: built on `val-backend` (from `privacy-policy-backend` @ bd3ed61, the branch head at push time; it includes 742ba8b). **Everything is off.** `VAL_ENABLED` is off
unless exactly `"true"`, and it does not go on without Ryan. Migration `0009_verified_address_lookup.sql` is **not applied**.

Spec: Legal's VAL spec v0.2 (approved). Plan: InspectDevBackend VAL plan. Contract: InspectDevFrontend VAL plan §4.
Ryan's decisions applied: owner withhold is **free** (takes effect after staff verify ownership; revokes every active
grant at the address and blocks new ones); photos are in v1 (encrypted in the private `inspection-photos` bucket,
served only through `/api/val`); merging dormant code is approved.

## Flags (server env, exact `"true"`)

| Flag | Effect |
|---|---|
| `VAL_ENABLED` | Every `/api/val` action. Off => uniform `404 {error:"VAL_UNAVAILABLE",code:"VAL_UNAVAILABLE"}` with no DB/auth call. Also turns on consent capture. |
| `UPLOAD_SHARING_CONSENT_ENABLED` | Consent capture at upload (`api/analyze.js` writes the 0009 columns) and `consent_grant` / `consent_withdraw`, even while VAL is off. Set only after 0009 is applied. |
| `VAL_PROOF_DELETION_EXECUTE` | Maintenance cron actually deletes proofs due for deletion. Otherwise it is a dry run (counts only). |
| `VAL_IMAGE_PURE_JS` | Force the pure-JS image path (testing). Default uses sharp. |

Turn-on order: apply 0009 -> deploy -> QA canaries -> consent flag -> `VAL_ENABLED` (Ryan) -> after a dry-run report, `VAL_PROOF_DELETION_EXECUTE`.

## API: `POST /api/val` `{action, ...}`, `Authorization: Bearer <session>`

All responses: `Cache-Control: no-store, private`, `Pragma: no-cache`. Errors: `{error: CODE, code: CODE}`.
Generic authorization failure (missing / foreign / expired / revoked grant, ineligible report or photo, banned,
unknown id): **`403 VAL_UNAVAILABLE`**, identical in every case. `401 AUTH_REQUIRED|SESSION_EXPIRED`,
`403 EMAIL_UNCONFIRMED` (consumer actions need a confirmed auth email), `429 RATE_LIMITED`.

### Consumer

| Action | Request | Response |
|---|---|---|
| `request_create` | `role` (`owner`\|`buyer`\|`realtor`), `address{line1,unit?,city,state,zip5}`, `legalName`, `entityName?`, `attested:true`, `closingDate?` (YYYY-MM-DD, buyer / realtor contract path), realtor: `trecLicense` + `linkPath` (`listing_agreement`\|`buyer_representation`\|`contract`\|`client_authorization`) | `{requestId:"vrq_…", status:"received"}` for every address. Never reads reports. `409 VAL_CAP_REACHED` when active grants + in-flight requests >= cap (3). `400` codes: `INVALID_ROLE`, `ATTESTATION_REQUIRED`, `ADDRESS_INVALID`, `LEGAL_NAME_REQUIRED`, `TREC_LICENSE_REQUIRED`, `AUTHORIZATION_PATH_REQUIRED`, `CLOSING_DATE_INVALID`. |
| `evidence_upload_url` | `requestId`, `kind`, `contentType` (`application/pdf`\|`image/jpeg`\|`image/png`\|`image/webp`), `sizeBytes` (<= 10 MB) | `{evidenceId:"evd_…", uploadUrl, method:"PUT", headers:{"Content-Type","x-upsert":"false"}, expiresAt, maxBytes}`. Browser PUTs the file to `uploadUrl` (Supabase storage host: CSP `connect-src` now allows `https://*.supabase.co`, report-only). Kinds: owner `ownership_proof`\|`authority_doc`\|`other`; buyer `executed_contract`\|`other`; realtor `realtor_authorization`\|`other`. Max 10 per request. `415`/`413`/`400 EVIDENCE_KIND_INVALID`/`409 EVIDENCE_LIMIT_REACHED`. |
| `evidence_finalize` | `evidenceId` | `{evidenceId, status:"stored"}`. Must be called within 10 minutes of `evidence_upload_url` (`410 UPLOAD_EXPIRED`). Verifies size and magic bytes vs `contentType` (`422 EVIDENCE_REJECTED`), encrypts into `val-proofs`, deletes the quarantine copy. `409 UPLOAD_NOT_FOUND` if the PUT has not landed. |
| `request_list` | — | `{requests:[{requestId, role, status, updatedAt, message, evidence:[{evidenceId, kind, status}]}]}`. Status `received\|needs_more_evidence\|approved\|denied\|expired\|closed`. No address on requests. `message` only for needs_more_evidence / denied (staff-written, generic). |
| `grants_list` | — | `{max, used, grants:[{grantId:"grt_…", role, addressDisplay, address:{display,line1,unit,city,state,zip5}, startsAt, endsAt, status:"active"}]}` |
| `val_view` | `grantId` | `{address:{display,line1,unit,city,state,zip5}, reports:[{id:"rpt_…", inspectionYear, findings:[{component, category, severity, description}], photos:[{id:"img_…", width, height, caption}]}], watermark:{accountRef:"acct_…", issuedAt (America/Chicago, offset), issuedAtUtc, notice}}`. `reports: []` is a valid 200. Max 20 reports. `category`: `significant_defect`\|`notable_issue`\|`minor_observation`; `severity`: `critical`\|`major`\|`moderate`\|`minor`. |
| `val_photo` | `grantId`, `photoId` | **Binary `image/jpeg`** (fetch as blob). Decrypted server-side, watermark (`acct_… \| issuedAt \| CONFIDENTIAL`) burned in, re-encoded with no EXIF/GPS. Headers `X-Val-Watermark-Account`, `X-Val-Watermark-Issued-At`. Never a storage URL. Limits: 12/min per grant, 60/h per account. |
| `grant_close` | `grantId` | `{ok:true}` (slot frees). |
| `withhold_request` | `grantId` (an active **owner** grant) | `{withholdId:"whd_…", status:"pending_review"}`. Free. Idempotent. No effect until staff verify ownership; then status `active`, all grants at the address (including the requester's) are revoked, and new grants at that address are refused. |
| `withhold_list` | — | `{withholds:[{withholdId, status (pending_review\|active\|rejected\|cleared), requestedAt, appliedAt}]}` |
| `consent_grant` | `reportId` (`rpt_`, caller uploaded it), `attested:true` | `{ok:true, sharingConsent:true}`. Opt-in for an existing report (source `uploader_opt_in`). |
| `consent_withdraw` | `reportId` | `{ok:true, sharingConsent:false}`. Hidden from VAL on the next load. |

Upload: `api/analyze.js` (`mode:"analyze"`) accepts `sharingConsent: boolean`; only boolean `true` opts in (default false).

### Staff (`admin` and `dispute_analyst`)

`ops_queue`, `ops_request_get` (decrypted address / legal name / TREC number for the reviewer; logged), `ops_evidence_get`
(binary, decrypted; logged), `ops_decide` (`approve`\|`deny`\|`needs_more_evidence`, `checklist` codes, generic `message`,
optional `endsAt`), `ops_revoke`, `ops_withhold_queue`, `ops_withhold_decide` (`approve` requires `ownershipVerified:true`),
`ops_confirm_address`, `ops_display_hold`, `ops_photo_candidates`, `ops_photo_import` (from a report photo), `ops_photo_upload`
(staff-blurred replacement, base64 <= ~3 MB), `ops_photo_queue`, `ops_photo_preview`, `ops_photo_decide` (approve needs a
**different** staff member and `checks:{faces,plates,houseNumbers,documents,personalItems}` all true).

Approve rules: owner needs a stored `ownership_proof` + `proof_consistent:"Y"`; buyer `executed_contract` +
`buyer_contract_executed:"Y"`; realtor `realtor_authorization` + `realtor_license_active:"active"` (staff-verified TREC)
+ `realtor_authorization_matches_address:"Y"`. Refused when the address is withheld, the account is banned, at cap, or a
grant already exists. Grant ends: owner open-ended; buyer closing + 30 days (else approval + 90); realtor listing 30 days,
contract like buyer, other paths 90 days, or a staff `endsAt` within a year.

### Admin only

`ops_ban` / `ops_unban` (by `requestId` or `grantId`; ban revokes grants, closes pending requests), `ops_set_cap` (0–10),
`ops_proof_flag` (`legalHold`, `suspectedFraud`), `ops_access_log` (requires a filter: `accountRef`, `grantId`,
`addressKey`, or `reportId`; paged by `beforeId`, max 200), `ops_withhold_clear`.

## Storage and data

- Proofs: browser -> signed upload into private `val-quarantine` (10 MB, pdf/jpeg/png/webp) -> `evidence_finalize`
  -> envelope-encrypted (`encryptBytes`, AAD `val-proofs:{path}`) into private `val-proofs` -> quarantine copy deleted.
  Paths are `{vrq_}/{evd_}`. Deleted 90 days after the decision unless `legal_hold` or `suspected_fraud`.
- Treated photos: `inspection-photos/val-treated/{img_}.jpg`, envelope-encrypted (AAD `inspection-photos:{path}`),
  orientation baked in, metadata stripped, <= 2400 px. Served only via `val_photo`.
- Names, address, TREC number: `encryptField` with AAD `val_access_requests:{id}:{field}` / `val_access_grants:{id}:address`.
  TREC blind index `blindIndex("trec|"+digits)`; address blind index `blindIndex("val-address|"+canonical)`.
- Access log `val_access_log`: append-only (trigger), `retain_until = at + 2 years`, never auto-deleted.

## Cron

`/api/val-maintenance` daily 09:30 UTC (CRON_SECRET). No-op while VAL is off. Expires grants, expires 30-day-stale
needs-more-evidence requests, sweeps unfinalized quarantine uploads, and (dry run unless `VAL_PROOF_DELETION_EXECUTE`)
deletes proofs due for deletion.

## Known limits / not done

- Supabase signed upload tokens live 2 hours on Supabase's side; the 10-minute window is enforced at finalize, and the
  cron sweeps any late object.
- `val_pdf`, the realtor one-click client confirmation email, and an address backfill script for existing reports are
  not built (existing reports stay out until the uploader opts in; `consent_grant` derives the address hash then).
- Face / plate / house-number blurring is a staff step (upload a blurred replacement), confirmed by a second reviewer.

# Verified Address Lookup (VAL): backend (dormant)

Status: built on `val-backend` (from `privacy-policy-backend` @ bd3ed61, the branch head at push time; it includes 742ba8b). **Everything is off.** `VAL_ENABLED` is off
unless exactly `"true"`, and it does not go on without Ryan. Migrations `0009_verified_address_lookup.sql` and `0010_val_confirmations_and_consent.sql` are **not applied**.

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

Turn-on order: apply 0009+0010 -> deploy -> QA canaries -> consent flag -> `VAL_ENABLED` (Ryan) -> after a dry-run report, `VAL_PROOF_DELETION_EXECUTE`.

## API: `POST /api/val` `{action, ...}`, `Authorization: Bearer <session>`

All responses: `Cache-Control: no-store, private`, `Pragma: no-cache`. Errors: `{error: CODE, code: CODE}`.
Generic authorization failure (missing / foreign / expired / revoked grant, ineligible report or photo, banned,
unknown id): **`403 VAL_UNAVAILABLE`**, identical in every case. `401 AUTH_REQUIRED|SESSION_EXPIRED`,
`403 EMAIL_UNCONFIRMED` (consumer actions need a confirmed auth email), `429 RATE_LIMITED`.

### Consumer

| Action | Request | Response |
|---|---|---|
| `request_create` | `role` (`owner`\|`buyer`\|`realtor`), `address{line1,unit?,city,state,zip5}`, `legalName`, `entityName?`, `attested:true`, `closingDate?` (YYYY-MM-DD, buyer / realtor contract path), realtor: `trecLicense` + `linkPath` (`listing`\|`contract`\|`client`), plus `listingRef` (listing) or `clientEmail` (client) | `{requestId:"vrq_…", status:"received"}` for every address. Never reads reports. Client-path emails are sent only when the email already has an active grant at the address; the response is the same either way. `409 VAL_CAP_REACHED` when active grants + in-flight requests >= cap (3). |
| `evidence_upload` (alias `evidence_upload_url`) | `requestId`, `kind` (`proof`\|`authority`\|`contract`\|`listing_evidence`), `contentType`, `sizeBytes` (size in bytes, <= 10 MB; `bytes` accepted as an alias). No filename. | `{evidenceId:"evd_…", uploadUrl}` plus `method:"PUT"`, `headers:{"Content-Type", "x-upsert"}`, `expiresAt`, `maxBytes`. The signed `uploadUrl` already includes the token in the query string, so the browser PUT sends only those two headers (never Authorization). Frontend adds the exact Supabase storage host to `connect-src` at launch (this branch does not change the CSP). Max 5 per kind, 10 per request. |
| `evidence_finalize` | `requestId`, `evidenceId` | `{evidenceId, status:"stored"}`. `requestId` must match the evidence's request, otherwise `403 VAL_UNAVAILABLE`. 10-minute window (`410 UPLOAD_EXPIRED`). Verifies size and magic bytes (`422 EVIDENCE_REJECTED`), encrypts into `val-proofs`, deletes the quarantine copy. |
| `request_list` | — | `{requests:[{requestId, role, status, updatedAt, message, evidence:[{evidenceId, kind, status}]}]}`. Status `received\|needs_more_evidence\|approved\|denied\|expired\|closed`. No address on requests. `message` only for needs_more_evidence / denied (staff-written, generic). |
| `grants_list` | — | `{max, used, grants:[{grantId:"grt_…", role, addressDisplay, address:{display,line1,unit,city,state,zip5}, startsAt, endsAt, status:"active"}]}` |
| `val_view` | `grantId` | `{address:{display,line1,unit,city,state,zip5}, reports:[{id:"rpt_…", inspectionYear, findings:[{component, category, severity, description}], photos:[{id:"img_…", width, height, caption}]}], watermark:{accountRef:"acct_…", issuedAt (America/Chicago, offset), issuedAtUtc, notice}}`. `reports: []` is a valid 200. Max 20 reports. `category`: `significant_defect`\|`notable_issue`\|`minor_observation`; `severity`: `critical`\|`major`\|`moderate`\|`minor`. |
| `val_photo` | `grantId`, `photoId` | **Binary `image/jpeg`** (fetch as blob). Decrypted server-side, watermark (`acct_… \| issuedAt \| CONFIDENTIAL`) burned in, re-encoded with no EXIF/GPS. Headers `X-Val-Watermark-Account`, `X-Val-Watermark-Issued-At`. Never a storage URL. Limits: 12/min per grant, 60/h per account. |
| `grant_close` | `grantId` | `{ok:true}` (slot frees). |
| `withhold_request` | `grantId` (an active **owner** grant) | `{withholdId:"whd_…", status:"pending_review"}`. Free. Idempotent. No effect until staff verify ownership; then status `active`, all grants at the address (including the requester's) are revoked, and new grants at that address are refused. |
| `withhold_list` | — | `{withholds:[{withholdId, status (pending_review\|active\|rejected\|cleared), requestedAt, appliedAt}]}` |
| `consent_grant` | `reportId` (`rpt_`, caller uploaded it), `sharingConsent` (see below) | `{ok:true, sharingConsent:true}`. Opt-in for an existing report (source `uploader_opt_in`). |
| `consent_withdraw` | `reportId` | `{ok:true, sharingConsent:false}`. Hidden from VAL on the next load. |
| `realtor_confirm_info` (alias `realtor_confirm_lookup`) | `token` | `{addressDisplay:"Austin, TX", city, state, realtorDisplayName, status}`. No street, ZIP, license or email. The client must be signed in as the account the token was issued to. |
| `realtor_confirm` (alias `realtor_confirm_accept`) | `token` | `{ok:true, status:"confirmed"}`. |
| `realtor_confirm_revoke` | `token` | `{ok:true, status:"revoked"}`. Used for Decline, and for revoking later (revokes any grant issued from that request). |

Upload / consent: `api/analyze.js` and `consent_grant` accept `sharingConsent: {shareWithVerified:true, consentVersion:"v1", consentedAt}` or boolean `true` (back-compat). Anything else is no consent. The stored timestamp is server time; the client's `consentedAt` is kept only as a reference.

### Staff (`admin` and `dispute_analyst`)

`ops_queue`, `ops_request_get` (decrypted address / legal name / TREC number for the reviewer; logged; queue metadata only, no file bytes), `ops_decide` (`approve`\|`deny`\|`needs_more_evidence`, `checklist` codes, generic `message`,
optional `endsAt`), `ops_revoke`, `ops_withhold_queue`, `ops_withhold_decide` (`approve` requires `ownershipVerified:true`),
`ops_confirm_address`, `ops_display_hold`, `ops_photo_candidates`, `ops_photo_import` (from a report photo), `ops_photo_upload`
(staff-blurred replacement, base64 <= ~3 MB), `ops_photo_queue`, `ops_photo_preview`, `ops_photo_decide` (approve needs a
**different** staff member and `checks:{faces,plates,houseNumbers,documents,personalItems}` all true).

Approve rules: owner needs a stored `proof` + `proof_consistent:"Y"` (and `authority` if an entity name was given); buyer `contract` +
`buyer_contract_executed:"Y"`; realtor always `realtor_license_active:"active"` (staff-verified TREC), plus for `listing`/`contract` paths `realtor_authorization_matches_address:"Y"` (and a stored `contract` on the contract path), and for the `client` path a confirmed one-click authorization. Refused when the address is withheld, the account is banned, at cap, or a grant already exists. Grant ends: owner open-ended; buyer closing + 30 days (else approval + 90); realtor listing 30 days, contract like buyer, client path follows the client's grant (or stays open-ended).

### Admin only

`ops_evidence_get` (view or download a proof file; dispute_analyst cannot), `ops_ban` / `ops_unban` (by `requestId` or `grantId`; ban revokes grants, closes pending requests), `ops_set_cap` (0–10),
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
- `val_pdf` and an address backfill script for existing reports are not built (existing reports stay out until the uploader opts in; `consent_grant` derives the address hash then). The realtor one-click confirmation email is in this branch.
- Face / plate / house-number blurring is a staff step (upload a blurred replacement), confirmed by a second reviewer.

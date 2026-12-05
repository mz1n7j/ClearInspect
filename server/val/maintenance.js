// VAL daily maintenance (api/val-maintenance cron). Separate from runRetention / RETENTION_ENABLED.
//  1. Grant expiry: active grants past ends_at -> expired (logged).
//  2. Stale "needs more evidence" requests (30 days) -> expired; this is a decision, so the 90-day proof clock starts.
//  3. Quarantine sweep: evidence never finalized within its 10-minute window -> quarantine object deleted, row expired.
//  4. Proof deletion: stored proofs with delete_after <= now, not on legal hold / suspected fraud. DRY RUN (counts only)
//     unless VAL_PROOF_DELETION_EXECUTE === "true". The Verification Record (request row: role, decision, dates,
//     reviewer, checklist codes) is kept; only the file and its path are removed.
//  The access log is never deleted here (2-year minimum; no auto-delete until Legal confirms holds).
const { client, q } = require("./sb");
const { logAccess } = require("./accessLog");
const { proofDeletionExecute } = require("./flags");

const DAY = 86400000;
const NEEDS_EVIDENCE_TTL_DAYS = 30;
const QUARANTINE_GRACE_MS = 5 * 60 * 1000;
const BATCH = 200;

async function runValMaintenance({ SB, SK, now = new Date(), execute = proofDeletionExecute() }) {
  const db = client({ SB, SK });
  const iso = (d) => d.toISOString();
  const out = { dryRun: !execute, grantsExpired: 0, requestsExpired: 0, quarantineSwept: 0, proofsDue: 0, proofsDeleted: 0, proofsSkippedHold: 0, errors: 0 };
  const fakeReq = { headers: {} };

  const grants = (await db.get(`val_access_grants?status=eq.active&ends_at=lte.${q(iso(now))}&select=id,public_id,account_id,role,address_key&limit=${BATCH}`)) || [];
  for (const g of grants) {
    const upd = await db.patch(`val_access_grants?id=eq.${q(g.id)}&status=eq.active`, { status: "expired", revoked_at: iso(now), revoke_reason_code: "expired" });
    if (upd && upd.length) { out.grantsExpired++; await logAccess(db, fakeReq, { action: "expired", accountId: g.account_id, grant: g, now }); }
  }

  const staleCut = new Date(now.getTime() - NEEDS_EVIDENCE_TTL_DAYS * DAY);
  const stale = (await db.get(`val_access_requests?status=eq.needs_more_evidence&updated_at=lte.${q(iso(staleCut))}&select=id,public_id,account_id,address_key&limit=${BATCH}`)) || [];
  for (const r of stale) {
    const upd = await db.patch(`val_access_requests?id=eq.${q(r.id)}&status=eq.needs_more_evidence`, { status: "expired", decision_at: iso(now), updated_at: iso(now) });
    if (upd && upd.length) {
      out.requestsExpired++;
      await db.patch(`val_proof_documents?request_id=eq.${q(r.id)}&deleted_at=is.null`, { delete_after: iso(new Date(now.getTime() + 90 * DAY)) });
      await logAccess(db, fakeReq, { action: "expired", accountId: r.account_id, addressKey: r.address_key, request: r.public_id, now });
    }
  }

  const qb = process.env.VAL_QUARANTINE_BUCKET || "val-quarantine";
  const cut = new Date(now.getTime() - QUARANTINE_GRACE_MS);
  const strays = (await db.get(`val_proof_documents?quarantine_path=not.is.null&upload_expires_at=lte.${q(iso(cut))}&select=id,status,quarantine_path&limit=${BATCH}`)) || [];
  for (const d of strays) {
    const removed = await db.storage.remove(qb, [d.quarantine_path]);
    if (!removed) { out.errors++; continue; }
    await db.patch(`val_proof_documents?id=eq.${q(d.id)}`, { quarantine_path: null, ...(d.status === "awaiting_upload" ? { status: "expired" } : {}) });
    out.quarantineSwept++;
  }

  const pb = process.env.VAL_PROOF_BUCKET || "val-proofs";
  const due = (await db.get(`val_proof_documents?status=eq.stored&deleted_at=is.null&delete_after=lte.${q(iso(now))}&select=id,public_id,storage_path,legal_hold,suspected_fraud&limit=${BATCH}`)) || [];
  for (const d of due) {
    if (d.legal_hold === true || d.suspected_fraud === true) { out.proofsSkippedHold++; continue; }
    out.proofsDue++;
    if (!execute) continue;
    const removed = d.storage_path ? await db.storage.remove(pb, [d.storage_path]) : true;
    if (!removed) { out.errors++; continue; }
    const upd = await db.patch(`val_proof_documents?id=eq.${q(d.id)}&legal_hold=is.false&suspected_fraud=is.false`, { status: "deleted", deleted_at: iso(now), storage_path: null });
    if (upd && upd.length) { out.proofsDeleted++; await logAccess(db, fakeReq, { action: "proof_deleted", now }); }
  }
  return out;
}

module.exports = { runValMaintenance };

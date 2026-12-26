// Staff-only, audited access to the legacy raw-data archive (inspection_reports.analysis_archive_enc).
// Legal item 4: EVERY decrypt of analysis_archive_enc goes through decryptArchiveAudited(): it checks the caller is staff
// (admin or dispute_analyst) or, for the staff-run scripts (no HTTP caller), that an operator label is given, requires a
// reason, and writes an audit_log row (actor, time, reason, operator) BEFORE decrypting. If the audit row cannot be
// written, nothing is decrypted (fail closed). There is no HTTP endpoint that decrypts the archive.
const { decryptField } = require("./crypto");

const STAFF_ROLES = ["admin", "dispute_analyst"];
const LABEL_RX = /^[A-Za-z0-9._:-]{1,64}$/; // no "@": email-shaped labels are rejected
const archiveAad = (id) => "inspection_reports:" + id + ":analysis_archive";

class ArchiveAccessError extends Error { constructor(code) { super(code); this.code = code; } }

// caller: { kind: "api", role, actor } | { kind: "script", operator }
// audit: async (entry) => boolean   (server/audit writeAudit bound to the DB)
async function decryptArchiveAudited({ enc, id, caller, reason, audit, target }) {
  if (!enc) throw new ArchiveAccessError("ARCHIVE_EMPTY");
  if (!caller || typeof caller !== "object") throw new ArchiveAccessError("ARCHIVE_CALLER_REQUIRED");
  if (caller.kind === "api") {
    if (!STAFF_ROLES.includes(caller.role)) throw new ArchiveAccessError("ARCHIVE_STAFF_ONLY");
  } else if (caller.kind === "script") {
    if (!LABEL_RX.test(String(caller.operator || ""))) throw new ArchiveAccessError("ARCHIVE_OPERATOR_REQUIRED");
  } else throw new ArchiveAccessError("ARCHIVE_CALLER_REQUIRED");
  if (!LABEL_RX.test(String(reason || ""))) throw new ArchiveAccessError("ARCHIVE_REASON_REQUIRED");
  if (typeof audit !== "function") throw new ArchiveAccessError("ARCHIVE_AUDIT_REQUIRED");
  let ok = false;
  try {
    ok = await audit({
      actor: caller.kind === "api" ? caller.actor || null : null,
      action: "analysis_archive_decrypt", target_type: "report", target_id: target || id, item_count: 1,
      meta: { kind: "analysis_archive", reason_code: String(reason), operator: caller.kind === "script" ? String(caller.operator) : "api", level: caller.kind },
    });
  } catch (_) { ok = false; }
  if (!ok) throw new ArchiveAccessError("ARCHIVE_AUDIT_FAILED");
  const e = typeof enc === "string" ? JSON.parse(enc) : enc;
  return JSON.parse(decryptField(e, archiveAad(id)));
}

module.exports = { decryptArchiveAudited, ArchiveAccessError, archiveAad, STAFF_ROLES, LABEL_RX };

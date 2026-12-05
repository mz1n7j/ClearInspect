// Verified address lookup (VAL) screens. LAZY CHUNK: imported only through
// `VAL_ENABLED ? lazy(() => import("./valViews")) : null` in App.jsx, which is
// a build-time constant, so this file is absent from dist/ when the flag is off.
//
// Rules this file keeps (a test lints the source):
//  - No open address search, suggestions, autocomplete or counts. The only
//    address input is the request form, and nothing is looked up from it.
//  - The per-address view opens from an opaque grt_ id held in React state.
//    The address is never in the URL or the page title, and nothing here
//    writes to browser storage or the console.
//  - Shows findings, treated defect photos and the year only. No original
//    files, no inspector scores.
//  - Diagonal watermark (account ref, Chicago time, notice) on screen and in print.
import { useState, useEffect, useRef, useId } from "react";
import { PRIVACY_PAGES_ENABLED, VAL_PDF_ENABLED } from "./config";
import { VAL_COPY as T, VAL_PDF_COPY, VAL_CONTACT_EMAIL } from "./valCopy.mjs";
import {
  ROLES, LINK_PATHS, EVIDENCE_ACCEPT, EVIDENCE_MAX_PER_REQUEST,
  emptyRequestForm, validateRequestForm, buildRequestBody, evidenceSlots, evidenceRejection,
  callVal, fetchValBlob, uploadEvidence,
  normalizeGrants, normalizeRequests, normalizeValView, normalizeConfirmInfo, normalizeWithholds,
  isVrqId, isGrtId,
} from "./valData.mjs";
import { watermarkLines, watermarkText, WATERMARK_TILE } from "./valWatermark.mjs";

const IDLE_MS = 15 * 60 * 1000;

const C = { base: "#050505", surface: "#111111", border: "#1e1e1e", text: "#e8e8e8", dim: "#888888", faint: "#555555", gold: "#C8A84B", red: "#ef4444" };
const card = { background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "20px 22px" };
const inp = { width: "100%", background: "#0a0a0a", border: "1px solid #222", borderRadius: 6, padding: "10px 12px", color: C.text, fontSize: 14, outline: "none", boxSizing: "border-box", fontFamily: "inherit" };
const lbl = { display: "block", color: C.dim, fontSize: 12, marginBottom: 5, letterSpacing: "0.04em" };
const bGold = { display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8, background: C.gold, color: C.base, border: "none", borderRadius: 8, padding: "11px 20px", fontSize: 14, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" };
const bOut = { ...bGold, background: "transparent", color: C.gold, border: `1px solid ${C.gold}`, fontWeight: 600 };
const err = { color: C.red, fontSize: 12, marginTop: 4 };

const ERROR_TEXT = {
  unavailable: T.unavailable,
  rate: T.rateLimited,
  email: T.emailUnconfirmed,
  cap: T.capReachedError,
  expired: T.uploadExpired,
  rejected: T.evidenceRejected,
  error: T.genericError,
};
const errorText = (kind) => ERROR_TEXT[kind] || T.genericError;

const PRINT_CSS = `
@media print {
  .val-root { background: #fff !important; color: #111 !important; }
  .val-root * { color: #111 !important; border-color: #bbb !important; background: transparent !important; }
  .val-noprint { display: none !important; }
  .val-wm { display: block !important; visibility: visible !important; opacity: 1 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .val-wm text { fill: rgba(60,60,60,0.30) !important; }
}`;

// ── Watermark ─────────────────────────────────────────────────────────
export function ValWatermarkOverlay({ lines }) {
  const raw = useId();
  const pid = "wm" + raw.replace(/[^A-Za-z0-9]/g, "");
  const { width, height, angle, fontSize } = WATERMARK_TILE;
  return (
    <svg className="val-wm" data-val-watermark="true" aria-hidden="true" focusable="false"
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none", zIndex: 5, userSelect: "none" }}>
      <defs>
        <pattern id={pid} width={width} height={height} patternUnits="userSpaceOnUse" patternTransform={`rotate(${angle})`}>
          <text x="8" y={height / 2 - 8} fontSize={fontSize} fontFamily="'DM Mono',monospace" fill="rgba(170,170,170,0.20)">{lines[0]}</text>
          <text x="8" y={height / 2 + 12} fontSize={fontSize} fontFamily="'DM Mono',monospace" fill="rgba(170,170,170,0.20)">{lines[1]}</text>
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${pid})`} />
    </svg>
  );
}

// Deterrent only: puts the overlay back if it is removed or hidden, and after
// repeated attempts asks the screen to clear itself. Restores the SAME nodes,
// so React's own bookkeeping stays valid.
function useWatermarkGuard(containerRef, onTamper) {
  useEffect(() => {
    const c = containerRef.current;
    if (!c || typeof MutationObserver === "undefined") return undefined;
    const host = c.querySelector("[data-val-watermark]");
    if (!host) return undefined;
    const hostParent = host.parentNode;
    const pairs = [];
    host.querySelectorAll("*").forEach((n) => pairs.push([n, n.parentNode]));
    const css = host.getAttribute("style") || "";
    let hits = 0;
    let busy = false;
    const check = () => {
      if (busy) return;
      busy = true;
      let bad = false;
      if (host.parentNode !== hostParent) { hostParent.appendChild(host); bad = true; }
      for (const [n, p] of pairs) if (n.parentNode !== p) { p.appendChild(n); bad = true; }
      if ((host.getAttribute("style") || "") !== css) { host.setAttribute("style", css); bad = true; }
      const cs = window.getComputedStyle(host);
      if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) < 0.5) {
        host.setAttribute("style", css); host.removeAttribute("class"); host.setAttribute("class", "val-wm"); bad = true;
      }
      if (bad) { hits += 1; if (hits >= 3) onTamper(); }
      busy = false;
    };
    const mo = new MutationObserver(() => check());
    mo.observe(c, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class", "hidden"] });
    const id = setInterval(check, 2000);
    return () => { mo.disconnect(); clearInterval(id); };
  }, [containerRef, onTamper]);
}

// ── Footer links (Terms, Privacy, Contact and takedown) ───────────────
export function ValLegalLinks({ reportId }) {
  const a = { color: C.gold, textDecoration: "underline" };
  const subject = encodeURIComponent("Report a problem with a report");
  const body = reportId ? encodeURIComponent(`Report ID: ${reportId}`) : "";
  return (
    <p style={{ color: C.faint, fontSize: 12, lineHeight: 1.8 }}>
      <a href="?view=terms" target="_blank" rel="noopener noreferrer" style={a}>{T.agreeLinks.terms}</a>
      {PRIVACY_PAGES_ENABLED && <> · <a href="/privacy" target="_blank" rel="noopener noreferrer" style={a}>{T.agreeLinks.privacy}</a></>}
      {" · "}
      <a href={`mailto:${VAL_CONTACT_EMAIL}?subject=${subject}${body ? `&body=${body}` : ""}`} style={a}>{reportId ? T.reportProblem : T.agreeLinks.contact}</a>
    </p>
  );
}

// ── Treated photo, drawn to a canvas so "save image" carries the mark ──
function ValPhoto({ token, grantId, photo, lines }) {
  const ref = useRef(null);
  const [state, setState] = useState("loading");
  useEffect(() => {
    let dead = false;
    (async () => {
      const got = await fetchValBlob(token, { action: "val_photo", grantId, photoId: photo.id }, "image/jpeg");
      if (dead) return;
      if (!got.ok) { setState("fail"); return; }
      const url = URL.createObjectURL(got.blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        if (dead || !ref.current) return;
        const scale = Math.min(1, 1200 / img.naturalWidth);
        const cv = ref.current;
        cv.width = Math.max(1, Math.round(img.naturalWidth * scale));
        cv.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const ctx = cv.getContext("2d");
        ctx.drawImage(img, 0, 0, cv.width, cv.height);
        ctx.save();
        ctx.rotate((WATERMARK_TILE.angle * Math.PI) / 180);
        ctx.font = "14px monospace";
        ctx.fillStyle = "rgba(255,255,255,0.45)";
        ctx.strokeStyle = "rgba(0,0,0,0.35)";
        ctx.lineWidth = 3;
        const span = Math.hypot(cv.width, cv.height);
        for (let y = -span; y < span; y += 90) {
          for (let x = -span; x < span; x += 420) {
            ctx.strokeText(lines[0], x, y); ctx.fillText(lines[0], x, y);
            ctx.strokeText(lines[1], x, y + 18); ctx.fillText(lines[1], x, y + 18);
          }
        }
        ctx.restore();
        setState("ok");
      };
      img.onerror = () => { URL.revokeObjectURL(url); if (!dead) setState("fail"); };
      img.src = url;
    })();
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, grantId, photo.id, lines[0], lines[1]]);
  return (
    <figure style={{ margin: 0 }}>
      <canvas ref={ref} role="img" aria-label={photo.caption || "Treated defect photo"} style={{ display: state === "ok" ? "block" : "none", maxWidth: "100%", height: "auto", borderRadius: 8 }} />
      {state === "loading" && <p style={{ color: C.faint, fontSize: 12 }}>{T.loading}</p>}
      {state === "fail" && <p style={{ color: C.faint, fontSize: 12 }}>{T.photoUnavailable}</p>}
      {photo.caption && state === "ok" && <figcaption style={{ color: C.dim, fontSize: 12, marginTop: 4 }}>{photo.caption}</figcaption>}
    </figure>
  );
}

const SEV_COLOR = { critical: C.red, major: C.red, moderate: "#f59e0b", minor: C.dim };

// ── Per-address view ──────────────────────────────────────────────────
export function ValPropertyView({ view, grantId, role, token, onBack, onCloseGrant, onWithhold, onTamper, now: nowProp }) {
  const rootRef = useRef(null);
  const [now, setNow] = useState(nowProp);
  const [pdfBusy, setPdfBusy] = useState(null);
  const [note, setNote] = useState("");
  useWatermarkGuard(rootRef, onTamper || (() => {}));
  useEffect(() => {
    const tick = () => { if (document.visibilityState === "visible") setNow(new Date()); };
    const id = setInterval(tick, 60000);
    const before = () => setNow(new Date());
    window.addEventListener("beforeprint", before);
    return () => { clearInterval(id); window.removeEventListener("beforeprint", before); };
  }, []);
  const lines = watermarkLines(view.watermark, now);

  const downloadPdf = async (reportId) => {
    setPdfBusy(reportId); setNote("");
    const got = await fetchValBlob(token, { action: "val_pdf", grantId, reportId }, "application/pdf");
    setPdfBusy(null);
    if (!got.ok) { setNote(errorText(got.kind)); return; }
    const url = URL.createObjectURL(got.blob);
    const a = document.createElement("a");
    a.href = url; a.download = "inspector-trust-report.pdf";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

  return (
    <div ref={rootRef} className="val-root" data-val-view="true" style={{ position: "relative", ...card, overflow: "hidden", minHeight: 240 }}>
      <style>{PRINT_CSS}</style>
      <div className="val-noprint" style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 16 }}>
        <button style={bOut} onClick={onBack}>{T.back}</button>
        <button style={bOut} onClick={onCloseGrant}>{T.close}</button>
        {role === "owner" && onWithhold && <button style={bOut} onClick={onWithhold}>{T.withholdAction}</button>}
        <button style={bOut} onClick={() => window.print()}>Print</button>
      </div>
      <h2 style={{ color: C.text, fontSize: 22, fontWeight: 800, margin: "0 0 4px" }}>{view.address.display}</h2>
      <p style={{ color: C.dim, fontSize: 13, margin: "0 0 18px" }}>{T.reportsHeading}</p>
      {note && <p style={err}>{note}</p>}
      {view.reports.length === 0 && <p style={{ color: C.dim, fontSize: 15 }}>{T.emptyView}</p>}
      {view.reports.map((r) => (
        <section key={r.id} style={{ borderTop: `1px solid ${C.border}`, padding: "16px 0" }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
            {r.inspectionYear && <h3 style={{ color: C.gold, fontSize: 16, margin: 0 }}>{T.inspectedIn(r.inspectionYear)}</h3>}
            {VAL_PDF_ENABLED && (
              <button className="val-noprint" style={bOut} disabled={pdfBusy === r.id} onClick={() => downloadPdf(r.id)}>{pdfBusy === r.id ? VAL_PDF_COPY.busy : VAL_PDF_COPY.button}</button>
            )}
          </div>
          <ul style={{ listStyle: "none", padding: 0, margin: "12px 0 0" }}>
            {r.findings.map((f, i) => (
              <li key={i} style={{ padding: "8px 0", borderBottom: `1px solid ${C.border}` }}>
                <span style={{ color: SEV_COLOR[f.severity] || C.dim, fontSize: 11, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase" }}>{f.severity}</span>
                {(f.component || f.category) && <span style={{ color: C.dim, fontSize: 12 }}> · {[f.component, f.category].filter(Boolean).join(" · ")}</span>}
                <div style={{ color: C.text, fontSize: 14, lineHeight: 1.6, marginTop: 2 }}>{f.description}</div>
              </li>
            ))}
          </ul>
          {r.photos.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <div style={{ color: C.dim, fontSize: 12, marginBottom: 8 }}>{T.photosHeading}</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(240px,1fr))", gap: 12 }}>
                {r.photos.map((p) => <ValPhoto key={p.id} token={token} grantId={grantId} photo={p} lines={lines} />)}
              </div>
            </div>
          )}
          <div style={{ marginTop: 10 }}><ValLegalLinks reportId={r.id} /></div>
        </section>
      ))}
      <div className="val-noprint" style={{ marginTop: 8 }}><ValLegalLinks /></div>
      <p style={{ color: C.faint, fontSize: 11, margin: "6px 0 0" }}>{watermarkText(view.watermark, now)}</p>
      <ValWatermarkOverlay lines={lines} />
    </div>
  );
}

// ── Evidence file picker ──────────────────────────────────────────────
const fmtSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const fmtType = (t) => (t === "application/pdf" ? "PDF" : t === "image/png" ? "PNG" : t === "image/webp" ? "WebP" : "JPG");

export function ValFilePicker({ kind, files, onChange, otherCount = 0 }) {
  const [problem, setProblem] = useState("");
  const meta = T.evidenceKinds[kind];
  const add = (list) => {
    const next = [...files];
    let bad = "";
    for (const f of Array.from(list || [])) {
      const r = evidenceRejection(f, otherCount + next.length);
      if (r) { bad = T.fileErrors[r]; continue; }
      next.push(f);
    }
    setProblem(bad);
    onChange(next);
  };
  return (
    <div style={{ marginBottom: 16 }}>
      <label style={lbl}>{meta.label}</label>
      <p style={{ color: C.faint, fontSize: 12, margin: "0 0 8px" }}>{meta.hint} {T.evidenceRules}</p>
      {files.map((f, i) => (
        <div key={i} style={{ display: "flex", gap: 10, alignItems: "center", color: C.text, fontSize: 13, marginBottom: 4 }}>
          <span>File {i + 1} · {fmtType(f.type)} · {fmtSize(f.size)}</span>
          <button type="button" style={{ ...bOut, padding: "4px 10px", fontSize: 12 }} onClick={() => onChange(files.filter((_, j) => j !== i))}>{T.removeFile}</button>
        </div>
      ))}
      {otherCount + files.length < EVIDENCE_MAX_PER_REQUEST && (
        <label style={{ ...bOut, display: "inline-flex", cursor: "pointer" }}>
          {T.addFile}
          <input type="file" accept={EVIDENCE_ACCEPT} multiple style={{ display: "none" }} onChange={(e) => { add(e.target.files); e.target.value = ""; }} />
        </label>
      )}
      {problem && <p style={err}>{problem}</p>}
    </div>
  );
}

const Field = ({ label, error, children }) => (
  <div style={{ marginBottom: 12 }}>
    <label style={lbl}>{label}</label>
    {children}
    {error && <div style={err}>{error}</div>}
  </div>
);

// ── Request wizard ────────────────────────────────────────────────────
const STEPS = 4;

export function ValRequestWizard({ token, onDone, onCancel, onGoMyReports, onError }) {
  const [step, setStep] = useState(0);
  const [form, setForm] = useState(emptyRequestForm);
  const [files, setFiles] = useState({});
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [uploaderInfo, setUploaderInfo] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const slots = evidenceSlots(form.role, { entity: !!form.entityName.trim(), linkPath: form.linkPath });
  const setKindFiles = (kind) => (list) => setFiles((m) => ({ ...m, [kind]: list }));

  const KEYS = [["role"], ["line1", "city", "state", "zip5", "legalName"], ["trecLicense", "linkPath", "closingDate", "evidence"], ["attest"]];
  const check = (s) => {
    const all = validateRequestForm(form, files);
    const mine = {};
    for (const k of KEYS[s]) if (all[k]) mine[k] = T.invalid[k];
    setErrors(mine);
    return Object.keys(mine).length === 0;
  };
  const next = () => { if (check(step)) setStep(step + 1); };

  const submit = async () => {
    if (!check(3) || busy) return;
    const all = validateRequestForm(form, files);
    if (Object.keys(all).length) { setErrors({ attest: T.invalid.evidence }); return; }
    setBusy(true);
    const created = await callVal(token, buildRequestBody(form));
    if (!created.ok) { setBusy(false); onError(created.kind); return; }
    const requestId = created.data && created.data.requestId;
    if (!isVrqId(requestId)) { setBusy(false); onError("error"); return; }
    let partial = false;
    for (const s of slots) {
      for (const f of files[s.kind] || []) {
        const r = await uploadEvidence(token, requestId, s.kind, f);
        if (!r.ok) { partial = true; if (r.kind === "auth") { setBusy(false); onError("auth"); return; } }
      }
    }
    setBusy(false);
    onDone(partial ? T.partialUpload : T.received);
  };

  return (
    <div style={card}>
      <h2 style={{ color: C.text, fontSize: 20, fontWeight: 800, margin: "0 0 4px" }}>{T.wizardTitle}</h2>
      <p style={{ color: C.faint, fontSize: 12, margin: "0 0 18px" }}>{T.stepLabel(step + 1, STEPS)}</p>

      {step === 0 && (
        <div>
          <p style={{ color: C.dim, fontSize: 14, marginBottom: 12 }}>{T.roleHeading}</p>
          {ROLES.map((r) => (
            <label key={r} style={{ display: "block", border: `1px solid ${form.role === r ? C.gold : C.border}`, borderRadius: 10, padding: "12px 14px", marginBottom: 10, cursor: "pointer" }}>
              <input type="radio" name="val-role" checked={form.role === r} onChange={() => { setUploaderInfo(false); setForm((f) => ({ ...f, role: r })); }} />{" "}
              <span style={{ color: C.text, fontWeight: 600 }}>{T.roles[r].label}</span>
              <div style={{ color: C.dim, fontSize: 12, marginLeft: 22 }}>{T.roles[r].hint}</div>
            </label>
          ))}
          <label style={{ display: "block", border: `1px solid ${uploaderInfo ? C.gold : C.border}`, borderRadius: 10, padding: "12px 14px", marginBottom: 10, cursor: "pointer" }}>
            <input type="radio" name="val-role" checked={uploaderInfo} onChange={() => { setUploaderInfo(true); setForm((f) => ({ ...f, role: "" })); }} />{" "}
            <span style={{ color: C.text, fontWeight: 600 }}>{T.uploaderRole.label}</span>
            <div style={{ color: C.dim, fontSize: 12, marginLeft: 22 }}>{T.uploaderRole.hint}</div>
          </label>
          {uploaderInfo && <button style={bGold} onClick={onGoMyReports}>{T.uploaderRole.go}</button>}
          {errors.role && <div style={err}>{errors.role}</div>}
        </div>
      )}

      {step === 1 && (
        <div>
          <p style={{ color: C.dim, fontSize: 13, marginBottom: 12 }}>{T.addressNote}</p>
          <Field label={T.fields.line1} error={errors.line1}><input style={inp} autoComplete="off" value={form.line1} onChange={set("line1")} maxLength={200} /></Field>
          <Field label={T.fields.unit}><input style={inp} autoComplete="off" value={form.unit} onChange={set("unit")} maxLength={40} /></Field>
          <Field label={T.fields.city} error={errors.city}><input style={inp} autoComplete="off" value={form.city} onChange={set("city")} maxLength={80} /></Field>
          <div style={{ display: "flex", gap: 12 }}>
            <div style={{ flex: 1 }}><Field label={T.fields.state} error={errors.state}><input style={inp} autoComplete="off" value={form.state} onChange={set("state")} maxLength={2} /></Field></div>
            <div style={{ flex: 2 }}><Field label={T.fields.zip5} error={errors.zip5}><input style={inp} autoComplete="off" inputMode="numeric" value={form.zip5} onChange={set("zip5")} maxLength={5} /></Field></div>
          </div>
          <Field label={T.fields.legalName} error={errors.legalName}><input style={inp} autoComplete="off" value={form.legalName} onChange={set("legalName")} maxLength={200} /></Field>
          {form.role === "owner" && <Field label={T.fields.entityName}><input style={inp} autoComplete="off" value={form.entityName} onChange={set("entityName")} maxLength={200} /></Field>}
        </div>
      )}

      {step === 2 && (
        <div>
          {form.role === "realtor" && (
            <>
              <Field label={T.fields.trecLicense} error={errors.trecLicense}><input style={inp} autoComplete="off" value={form.trecLicense} onChange={set("trecLicense")} maxLength={16} /></Field>
              <Field label={T.fields.linkPath} error={errors.linkPath}>
                <select style={{ ...inp, cursor: "pointer" }} value={form.linkPath} onChange={set("linkPath")}>
                  <option value="">—</option>
                  {LINK_PATHS.map((p) => <option key={p} value={p}>{T.linkPaths[p]}</option>)}
                </select>
              </Field>
            </>
          )}
          {(form.role === "buyer" || (form.role === "realtor" && form.linkPath === "contract")) && (
            <Field label={T.fields.closingDate} error={errors.closingDate}><input style={inp} autoComplete="off" placeholder="YYYY-MM-DD" value={form.closingDate} onChange={set("closingDate")} maxLength={10} /></Field>
          )}
          {slots.length > 0 && <h3 style={{ color: C.text, fontSize: 15, margin: "8px 0 10px" }}>{T.evidenceHeading}</h3>}
          {slots.map((s) => <ValFilePicker key={s.kind} kind={s.kind} files={files[s.kind] || []} otherCount={Object.entries(files).reduce((n, [k, arr]) => n + (k === s.kind ? 0 : (arr || []).length), 0)} onChange={setKindFiles(s.kind)} />)}
          {errors.evidence && <div style={err}>{errors.evidence}</div>}
        </div>
      )}

      {step === 3 && (
        <div>
          <h3 style={{ color: C.text, fontSize: 15, margin: "0 0 10px" }}>{T.attestHeading}</h3>
          <label style={{ display: "flex", gap: 10, alignItems: "flex-start", color: C.text, fontSize: 14, lineHeight: 1.5, cursor: "pointer" }}>
            <input type="checkbox" checked={form.attested} onChange={(e) => setForm((f) => ({ ...f, attested: e.target.checked === true }))} style={{ marginTop: 3 }} />
            <span>{T.attestation}</span>
          </label>
          {errors.attest && <div style={err}>{errors.attest}</div>}
          <div style={{ marginTop: 12 }}><ValLegalLinks /></div>
        </div>
      )}

      <div style={{ display: "flex", gap: 12, marginTop: 20, flexWrap: "wrap" }}>
        <button style={bOut} disabled={busy} onClick={() => (step === 0 ? onCancel() : setStep(step - 1))}>{T.back}</button>
        {step < STEPS - 1 && !(step === 0 && uploaderInfo) && <button style={bGold} onClick={next}>{T.next}</button>}
        {step === STEPS - 1 && <button style={{ ...bGold, opacity: busy ? 0.7 : 1 }} disabled={busy} onClick={submit}>{busy ? T.submitting : T.submit}</button>}
      </div>
    </div>
  );
}

// ── Add evidence to a request that needs more ─────────────────────────
const KINDS_BY_ROLE = { owner: ["ownership_proof", "authority_doc", "other"], buyer: ["executed_contract", "other"], realtor: ["realtor_authorization", "other"] };

export function ValAddEvidence({ token, request, onDone, onBack, onError }) {
  const [files, setFiles] = useState({});
  const [busy, setBusy] = useState(false);
  const kinds = KINDS_BY_ROLE[request.role] || ["proof"];
  const total = kinds.reduce((n, k) => n + (files[k] || []).length, 0);
  const send = async () => {
    if (!total || busy) return;
    setBusy(true);
    let partial = false;
    for (const k of kinds) {
      for (const f of files[k] || []) {
        const r = await uploadEvidence(token, request.requestId, k, f);
        if (!r.ok) { partial = true; if (r.kind === "auth") { setBusy(false); onError("auth"); return; } }
      }
    }
    setBusy(false);
    onDone(partial ? T.partialUpload : T.received);
  };
  return (
    <div style={card}>
      <h2 style={{ color: C.text, fontSize: 20, fontWeight: 800, margin: "0 0 14px" }}>{T.addEvidence}</h2>
      {request.message && <p style={{ color: C.dim, fontSize: 13, marginBottom: 14 }}>{request.message}</p>}
      {kinds.map((k) => <ValFilePicker key={k} kind={k} files={files[k] || []} otherCount={kinds.reduce((n, x) => n + (x === k ? 0 : (files[x] || []).length), 0)} onChange={(l) => setFiles((m) => ({ ...m, [k]: l }))} />)}
      <div style={{ display: "flex", gap: 12, marginTop: 14 }}>
        <button style={bOut} disabled={busy} onClick={onBack}>{T.back}</button>
        <button style={{ ...bGold, opacity: total && !busy ? 1 : 0.6 }} disabled={!total || busy} onClick={send}>{busy ? T.submitting : T.submit}</button>
      </div>
    </div>
  );
}

// ── Home: list of this account's verified properties and requests ─────
export function ValHome({ grants, requests, withholds, onOpen, onRequest, onAddEvidence, onWithhold, notice, error }) {
  const capReached = grants.used >= grants.max;
  const shown = requests.filter((r) => r.status !== "approved").slice(0, 10);
  return (
    <div>
      <h1 style={{ color: C.text, fontSize: 24, fontWeight: 800, margin: "0 0 6px" }}>{T.title}</h1>
      <p style={{ color: C.dim, fontSize: 14, lineHeight: 1.6, margin: "0 0 16px" }}>{T.explainer}</p>
      {notice && <p style={{ color: C.gold, fontSize: 13, marginBottom: 12 }}>{notice}</p>}
      {error && <p style={err}>{error}</p>}
      <div style={{ ...card, marginBottom: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <span style={{ color: C.text, fontWeight: 700 }}>{T.capOf(grants.used, grants.max)}</span>
          <button style={{ ...bGold, opacity: capReached ? 0.5 : 1 }} disabled={capReached} onClick={onRequest}>{T.requestAccess}</button>
        </div>
        {capReached && <p style={{ color: C.dim, fontSize: 12, margin: "8px 0 0" }}>{T.capReached}</p>}
      </div>
      <h3 style={{ color: C.dim, fontSize: 13, letterSpacing: "0.06em", textTransform: "uppercase" }}>{T.yourProperties}</h3>
      {grants.grants.length === 0 && <p style={{ color: C.faint, fontSize: 14 }}>{T.noGrants}</p>}
      {grants.grants.map((g) => (
        <div key={g.grantId} style={{ ...card, marginBottom: 10, display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <div>
            <div style={{ color: C.text, fontWeight: 700 }}>{g.addressDisplay}</div>
            <div style={{ color: C.dim, fontSize: 12 }}>{T.roles[g.role].label}</div>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button style={bGold} onClick={() => onOpen(g.grantId)}>{T.open}</button>
            {g.role === "owner" && onWithhold && <button style={bOut} onClick={() => onWithhold(g.grantId)}>{T.withholdAction}</button>}
          </div>
        </div>
      ))}
      {shown.length > 0 && <h3 style={{ color: C.dim, fontSize: 13, letterSpacing: "0.06em", textTransform: "uppercase", marginTop: 22 }}>{T.yourRequests}</h3>}
      {shown.map((r) => (
        <div key={r.requestId} style={{ ...card, marginBottom: 10 }}>
          <div style={{ color: C.text, fontWeight: 600 }}>{T.roles[r.role].label} · {T.statusLabels[r.status]}</div>
          {r.status === "denied" && <p style={{ color: C.dim, fontSize: 13, margin: "6px 0 0" }}>{T.deniedGeneric} {T.deniedAgain}</p>}
          {(r.status === "revoked" || r.status === "expired" || r.status === "closed") && <p style={{ color: C.dim, fontSize: 13, margin: "6px 0 0" }}>{T.endedGeneric}</p>}
          {r.status === "needs_more_evidence" && r.message && <p style={{ color: C.dim, fontSize: 13, margin: "6px 0 0" }}>{r.message}</p>}
          {r.status === "needs_more_evidence" && <button style={{ ...bOut, marginTop: 10 }} onClick={() => onAddEvidence(r)}>{T.addEvidence}</button>}
          {r.status === "denied" && <button style={{ ...bOut, marginTop: 10 }} onClick={onRequest}>{T.startNew}</button>}
        </div>
      ))}
      {withholds && withholds.length > 0 && (
        <>
          <h3 style={{ color: C.dim, fontSize: 13, letterSpacing: "0.06em", textTransform: "uppercase", marginTop: 22 }}>{T.withholdHeading}</h3>
          {withholds.map((w) => (
            <div key={w.withholdId} style={{ ...card, marginBottom: 10 }}>
              <div style={{ color: C.text, fontSize: 14 }}>{T.withholdStatuses[w.status]}</div>
            </div>
          ))}
        </>
      )}
      <div style={{ marginTop: 18 }}><ValLegalLinks /></div>
    </div>
  );
}

// ── Realtor confirmation landing (the client opens the emailed link) ──
export function ValConfirm({ token, confirmToken, onDone, onError }) {
  const [info, setInfo] = useState(null);
  const [state, setState] = useState("loading");
  useEffect(() => {
    let dead = false;
    (async () => {
      const r = await callVal(token, { action: "realtor_confirm_lookup", token: confirmToken });
      if (dead) return;
      if (!r.ok) { if (r.kind === "auth") onError("auth"); setState("fail"); return; }
      const i = normalizeConfirmInfo(r.data);
      if (!i) { setState("fail"); return; }
      setInfo(i); setState("ready");
    })();
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, confirmToken]);
  const decide = async (action) => {
    setState("busy");
    const r = await callVal(token, { action, token: confirmToken });
    if (!r.ok) { setState("fail"); return; }
    setState("done");
  };
  return (
    <div style={card}>
      <h2 style={{ color: C.text, fontSize: 20, fontWeight: 800, margin: "0 0 10px" }}>{T.confirmTitle}</h2>
      {state === "loading" && <p style={{ color: C.dim }}>{T.loading}</p>}
      {state === "fail" && <p style={{ color: C.dim }}>{T.unavailable}</p>}
      {state === "done" && <p style={{ color: C.gold }}>{T.confirmDone}</p>}
      {(state === "ready" || state === "busy") && info && (
        <>
          <p style={{ color: C.text, fontWeight: 700, margin: "0 0 6px" }}>{info.addressDisplay}</p>
          <p style={{ color: C.dim, fontSize: 14, margin: "0 0 16px" }}>{T.confirmBody}</p>
          <div style={{ display: "flex", gap: 12 }}>
            <button style={bGold} disabled={state === "busy"} onClick={() => decide("realtor_confirm_accept")}>{T.confirmYes}</button>
            <button style={bOut} disabled={state === "busy"} onClick={() => decide("realtor_confirm_revoke")}>{T.confirmNo}</button>
          </div>
        </>
      )}
      {(state === "done" || state === "fail") && <div style={{ marginTop: 16 }}><button style={bOut} onClick={onDone}>{T.back}</button></div>}
    </div>
  );
}

// ── Container ─────────────────────────────────────────────────────────
// All VAL data lives in this component's state. It is dropped when the view
// closes, when the user signs out (App unmounts it), on 401, on a tamper
// reset, and after the tab has been hidden for 15 minutes.
export default function ValViews({ token, confirmToken, onConfirmDone, onSessionExpired, onGoMyReports }) {
  const [screen, setScreen] = useState(confirmToken ? "confirm" : "home");
  const [grants, setGrants] = useState({ max: 3, used: 0, grants: [] });
  const [requests, setRequests] = useState([]);
  const [view, setView] = useState(null); // { grantId, data }
  const [addFor, setAddFor] = useState(null);
  const [withholds, setWithholds] = useState([]);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const hiddenAt = useRef(0);

  const fail = (kind) => {
    if (kind === "auth") { onSessionExpired(); return; }
    if (kind === "email") { setScreen("email"); setError(""); setNotice(""); return; }
    setError(errorText(kind));
    if (screen !== "home" && screen !== "confirm" && screen !== "email") setScreen("home");
  };

  const reload = async () => {
    setLoading(true);
    const [g, r, w] = await Promise.all([
      callVal(token, { action: "grants_list" }),
      callVal(token, { action: "request_list" }),
      callVal(token, { action: "withhold_list" }),
    ]);
    setLoading(false);
    if (!g.ok) { fail(g.kind); return; }
    setGrants(normalizeGrants(g.data));
    setRequests(r.ok ? normalizeRequests(r.data) : []);
    if (!w.ok) {
      if (w.kind === "auth" || w.kind === "email") { fail(w.kind); return; }
      setWithholds([]);
    } else setWithholds(normalizeWithholds(w.data));
  };

  const resetAll = (msg) => {
    setView(null); setAddFor(null); setGrants({ max: 3, used: 0, grants: [] }); setRequests([]); setWithholds([]);
    setScreen("home"); setNotice(msg || ""); setError("");
  };

  useEffect(() => { if (screen === "home") reload(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [screen, token]);

  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === "hidden") { hiddenAt.current = Date.now(); return; }
      if (hiddenAt.current && Date.now() - hiddenAt.current > IDLE_MS) { hiddenAt.current = 0; resetAll(T.idleReset); }
      hiddenAt.current = 0;
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  const openGrant = async (grantId) => {
    if (!isGrtId(grantId)) return;
    setError(""); setNotice("");
    const r = await callVal(token, { action: "val_view", grantId });
    if (!r.ok) { fail(r.kind); return; }
    const data = normalizeValView(r.data);
    if (!data) { setError(T.unavailable); return; }
    const role = (grants.grants.find((g) => g.grantId === grantId) || {}).role || "";
    setView({ grantId, role, data });
    setScreen("view");
  };

  const requestWithhold = async (grantId) => {
    if (!isGrtId(grantId) || !window.confirm(T.withholdConfirm)) return;
    setError("");
    const r = await callVal(token, { action: "withhold_request", grantId });
    if (!r.ok) { fail(r.kind); return; }
    setNotice(T.withholdSubmitted);
    setView(null);
    setScreen("home");
    await reload();
  };

  const closeGrant = async () => {
    if (!view || !window.confirm(T.closeConfirm)) return;
    const r = await callVal(token, { action: "grant_close", grantId: view.grantId });
    if (!r.ok) { fail(r.kind); return; }
    setView(null); setScreen("home");
  };

  return (
    <div>
      {screen === "confirm" && confirmToken && (
        <ValConfirm token={token} confirmToken={confirmToken} onError={fail}
          onDone={() => { onConfirmDone(); setScreen("home"); }} />
      )}
      {screen === "email" && (
        <div style={card}>
          <h2 style={{ color: C.text, fontSize: 20, fontWeight: 800, margin: "0 0 8px" }}>{T.emailUnconfirmed}</h2>
          <p style={{ color: C.dim, fontSize: 14, lineHeight: 1.6, margin: "0 0 16px" }}>{T.emailUnconfirmedBody}</p>
          <button style={bOut} onClick={() => { setScreen("home"); }}>{T.back}</button>
        </div>
      )}
      {screen === "home" && (loading && !grants.grants.length && !requests.length && !error
        ? <p style={{ color: C.dim }}>{T.loading}</p>
        : <ValHome grants={grants} requests={requests} withholds={withholds} notice={notice} error={error}
            onOpen={openGrant} onRequest={() => { setNotice(""); setError(""); setScreen("wizard"); }}
            onAddEvidence={(r) => { setAddFor(r); setScreen("evidence"); }}
            onWithhold={requestWithhold} />)}
      {screen === "wizard" && (
        <ValRequestWizard token={token} onError={(k) => { fail(k); }} onGoMyReports={onGoMyReports}
          onCancel={() => setScreen("home")} onDone={(msg) => { setNotice(msg); setScreen("home"); }} />
      )}
      {screen === "evidence" && addFor && (
        <ValAddEvidence token={token} request={addFor} onError={fail} onBack={() => setScreen("home")}
          onDone={(msg) => { setNotice(msg); setAddFor(null); setScreen("home"); }} />
      )}
      {screen === "view" && view && (
        <ValPropertyView view={view.data} grantId={view.grantId} role={view.role} token={token}
          onBack={() => { setView(null); setScreen("home"); }} onCloseGrant={closeGrant}
          onWithhold={() => requestWithhold(view.grantId)}
          onTamper={() => resetAll(T.tamperReset)} />
      )}
    </div>
  );
}

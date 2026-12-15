import { CONSENT_LABEL, CONSENT_HELPER } from "./sharingConsent.mjs";

// Optional checkbox on the report upload forms. Unchecked by default; the
// upload never depends on it. Only rendered when
// UPLOAD_SHARING_CONSENT_ENABLED is on (the call sites are build-time gated).
export default function SharingConsentField({ checked, onChange, idPrefix = "sc" }) {
  const id = `${idPrefix}-sharing-consent`;
  return (
    <div style={{ background: "#111111", border: "1px solid #1e1e1e", borderRadius: 10, padding: "14px 16px", marginTop: 14 }}>
      <label htmlFor={id} style={{ display: "flex", alignItems: "flex-start", gap: 10, cursor: "pointer", color: "#e8e8e8", fontSize: 14, lineHeight: 1.5 }}>
        <input
          id={id}
          type="checkbox"
          checked={checked === true}
          onChange={(e) => onChange(e.target.checked === true)}
          aria-describedby={`${id}-help`}
          style={{ marginTop: 3, flexShrink: 0 }}
        />
        <span>{CONSENT_LABEL}</span>
      </label>
      <p id={`${id}-help`} style={{ color: "#888888", fontSize: 12, lineHeight: 1.6, margin: "8px 0 0 24px" }}>{CONSENT_HELPER}</p>
    </div>
  );
}

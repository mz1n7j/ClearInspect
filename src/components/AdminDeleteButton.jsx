// src/components/AdminDeleteButton.jsx
// Delete button for an inspector card. Render it only when the server-verified
// role (POST /api/auth {action:"me"}) is admin, and pass that result in as
// `isAdmin`. The role is never read from localStorage. The request carries the
// Bearer token; the server re-checks the admin role from it.
// Usage: <AdminDeleteButton isAdmin={isAdmin} token={session.token} licenseNo={inspector.license_no} onDeleted={() => refetchList()} />
// Not rendered anywhere today (the inspector directory is off).

import { useState } from "react";
import { deleteInspector } from "../inspectorApi.mjs";

export default function AdminDeleteButton({ isAdmin, token, licenseNo, inspectorName, onDeleted }) {
  const [confirming, setConfirming] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  if (isAdmin !== true || !token) return null; // Hidden unless the server said admin

  async function handleDelete() {
    setLoading(true);
    setError(null);
    try {
      const { ok, data } = await deleteInspector(token, licenseNo);
      if (!ok) throw new Error(data.error || "Delete failed.");
      setConfirming(false);
      if (onDeleted) onDeleted(licenseNo);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ marginTop: "8px" }}>
      {!confirming ? (
        <button
          onClick={() => setConfirming(true)}
          style={{
            backgroundColor: "#dc2626",
            color: "white",
            border: "none",
            borderRadius: "6px",
            padding: "6px 14px",
            fontSize: "13px",
            cursor: "pointer",
            fontWeight: "600",
          }}
        >
          🗑 Delete Registry
        </button>
      ) : (
        <div style={{
          background: "#fef2f2",
          border: "1px solid #fca5a5",
          borderRadius: "8px",
          padding: "12px",
          maxWidth: "320px",
        }}>
          <p style={{ margin: "0 0 10px", fontSize: "14px", color: "#991b1b", fontWeight: "600" }}>
            Delete {inspectorName || licenseNo}?
          </p>
          <p style={{ margin: "0 0 12px", fontSize: "13px", color: "#7f1d1d" }}>
            This will permanently remove this inspector from the registry. This cannot be undone.
          </p>
          {error && (
            <p style={{ color: "#dc2626", fontSize: "13px", marginBottom: "8px" }}>{error}</p>
          )}
          <div style={{ display: "flex", gap: "8px" }}>
            <button
              onClick={handleDelete}
              disabled={loading}
              style={{
                backgroundColor: "#dc2626",
                color: "white",
                border: "none",
                borderRadius: "6px",
                padding: "6px 14px",
                fontSize: "13px",
                cursor: loading ? "not-allowed" : "pointer",
                fontWeight: "600",
                opacity: loading ? 0.7 : 1,
              }}
            >
              {loading ? "Deleting..." : "Yes, Delete"}
            </button>
            <button
              onClick={() => { setConfirming(false); setError(null); }}
              disabled={loading}
              style={{
                backgroundColor: "#e5e7eb",
                color: "#374151",
                border: "none",
                borderRadius: "6px",
                padding: "6px 14px",
                fontSize: "13px",
                cursor: "pointer",
                fontWeight: "600",
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

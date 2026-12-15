# Outreach unsubscribe (CAN-SPAM)

- Every outreach email carries a per-recipient unsubscribe link (`{{UNSUBSCRIBE_URL}}` merge tag, or an automatic footer) and
  `List-Unsubscribe` / `List-Unsubscribe-Post: List-Unsubscribe=One-Click` headers.
- `GET /api/unsubscribe?t=...` shows a confirmation page and never suppresses; `POST` records the opt-out.
- Opt-outs are stored in `email_suppressions` (migration 0011) as a blind index only. `/api/outreach` fails closed
  (503 `SUPPRESSION_CHECK_FAILED`) if the suppression list cannot be checked.
- Sends are refused with 503 `POSTAL_ADDRESS_MISSING` unless `OUTREACH_POSTAL_ADDRESS` is set to a non-blank value.
- Suppression matching normalizes the address: trimmed, lower-cased, and any `+tag` removed from the local part, so
  `person+promo@example.com` matches the opt-out for `person@example.com`. Mail is still delivered to the address as entered.
- Admin `suppress_remove` removes a plain admin-added entry freely. Recipient opt-outs, bounces, complaints and unknown
  sources require `confirmResubscribe: true`. A later recipient opt-out, bounce or complaint upgrades an existing admin entry.
- Link base URL: `PUBLIC_BASE_URL`, else the deploy's `VERCEL_URL` on preview/development deploys, else
  `https://www.inspectortrust.com`.

## Key rotation warning

Do not rotate `BLIND_INDEX_KEY_B64` without re-indexing every row of `email_suppressions`. Each `email_bidx` is an HMAC
under that key, so after a rotation old opt-outs stop matching and those recipients would be emailed again. Rotating it also
invalidates every previously issued unsubscribe token, because tokens are signed with a key derived from it (and they embed
the old blind index). If rotation is ever required, re-index the table and keep an opt-out path working before switching keys.

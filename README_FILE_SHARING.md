# SmartStock User-to-User File Sharing

Transaction-linked document sharing (Invoice PDFs, Receipt PDFs, LPO PDFs, and supporting PDF/JPG/PNG documents) between SmartStock users or with external buyers who do not have SmartStock installed.

---

## 1. Supported Files & Limits

- **Allowed MIME types**: `application/pdf`, `image/jpeg`, `image/png` (all other types are rejected with HTTP `400 INVALID_FILE_TYPE`).
- **Max size**: `10 MB` per file (images picked on mobile are compressed to ≤ `2 MB` before upload via `expo-image-manipulator`).
- **Deduplication**: Every share request sends a `clientId` so double-taps or network retries do not upload duplicates or send duplicate messages.
- **No fake sent statuses**: If Firebase Storage upload fails, or if an external buyer delivery provider (WhatsApp / SMS / Email) fails or is unconfigured, the backend deletes any uploaded Storage object and returns a visible error without creating a `file_shares` record.

---

## 2. Vercel Environment Variables

Set these in your **Vercel Backend Project** (`smartstock-simple-backend`) → **Settings → Environment Variables**:

| Variable | Purpose |
|---|---|
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Firebase Admin credentials (must have Storage Admin / SignBlob permission for signed URLs) |
| `FIREBASE_STORAGE_BUCKET` | Bucket name, e.g. `smartstock-424c3.firebasestorage.app` |
| `SMARTSTOCK_APP_DOWNLOAD_URL` | Optional app download link shown on `/share/[token]` (defaults to `https://smartstock.app/download`) |
| `FILE_SHARE_EXPIRY_DAYS` | Days before public share tokens expire (defaults to `30`) |
| `FILE_SHARE_BASE_URL` | Public web base URL used in external share links (defaults to `https://smartstock.app`) |
| `RESEND_API_KEY`, `RESEND_FROM_EMAIL` | Email delivery to external buyers and verified SmartStock users |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER` | SMS delivery to external buyers |
| `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` | Official WhatsApp Business Cloud API delivery (`smartstock_file_shared` template) & status webhook |

---

## 3. Firebase Storage Rules (`storage.rules`)

Deploy [`storage.rules`](./storage.rules) to your Firebase project so files under `shared_files/{orgId}/{shareId}/{fileName}` are **never** publicly readable and can only be read via 15-minute backend-signed URLs:

```bash
firebase deploy --only storage
```

> Make sure the Service Account in `FIREBASE_SERVICE_ACCOUNT_JSON` has the **Service Account Token Creator** (`roles/iam.serviceAccountTokenCreator`) or Firebase Admin SDK signing capability so `bucket.file(...).getSignedUrl(...)` succeeds in production.

---

## 4. WhatsApp Business Template (`smartstock_file_shared`)

External buyer WhatsApp messages use the official Cloud API ONLY (never `wa.me` links). Create and get approval for this Utility template in Meta Business Suite (language: `en`):

- **Template Name**: `smartstock_file_shared`
- **Body**: `SmartStock: {{1}} sent you {{2}}. View or download securely: {{3}}`
- **Parameters**:
  1. `sender_name` (Supplier Org Name)
  2. `file_name` (e.g. `Invoice INV-101 (₦50,000)`)
  3. `link` (`https://smartstock.app/share/{shareToken}`)

If `smartstock_file_shared` is not `APPROVED`, the backend blocks sending and records `BLOCKED_MISSING_TEMPLATE`.

---

## 5. Security & Public Link Behaviour (`/share/[token]`)

- **32-char crypto random `shareToken`**: Stored inside `file_shares`, separate from the Firestore document ID.
- **Expiration**: Enforced server-side via `expires_at` (`FILE_SHARE_EXPIRY_DAYS`, default `30`). Expired links return HTTP `410` (`Link expired - ask sender to resend.`).
- **Revocation**: Senders can revoke any sent share via `POST /api/share/revoke` (or the **Revoke Link** button in `app/shared-files.tsx`). Revoked links immediately return HTTP `410`.
- **Rate Limiting & Audit**: `GET /api/share/:token` allows at most **20 views per token per hour** and logs `VIEWED` / `DOWNLOADED` / `REVOKED` / `SENT` events in `file_share_events` (without logging recipient phone/email in plaintext console logs).
- **Signed Downloads**: `GET /api/share/:token` returns a short-lived **15-minute** Firebase Storage signed URL — the raw Storage path is never exposed.

---

## 6. Testing

Run the automated file-sharing test suite:

```bash
node --test tests/file-sharing.test.js
```

Run all tests + TypeScript typecheck:

```bash
npm test
```

### What Remains Blocked Without Credentials
- **External Email Shares**: Blocked (`PROVIDER_NOT_CONFIGURED`) until `RESEND_API_KEY` + verified `RESEND_FROM_EMAIL` are configured.
- **External SMS Shares**: Blocked (`PROVIDER_NOT_CONFIGURED`) until `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_PHONE_NUMBER` are configured.
- **External WhatsApp Shares**: Blocked until Meta Cloud API env vars are set and template `smartstock_file_shared` is `APPROVED`.
- **Signed URLs in Production**: Requires valid `FIREBASE_SERVICE_ACCOUNT_JSON` and deployed `storage.rules` on `FIREBASE_STORAGE_BUCKET`.

# SmartStock Automated Notifications

Automated, multi-channel stock and expiry notifications for SmartStock (`backend/server.js` + `backend/notifications.js` + Expo frontend).

> **Important Data Model Limitation (Per-Product Expiry Only):**
> Each product in Firestore `products` has a single `expiry_date` string (`string | null`) and a single `batch_no` string. There is no `batches` array or per-batch expiry tracking in the current schema. All expiry alerts (`EXPIRED`, `EXPIRING_90D`, `EXPIRING_30D`, `EXPIRING_7D`, `EXPIRING_1D`) are evaluated per product. Supporting per-batch expiry in the future requires migrating batch quantities and expiry dates into a `batches` subcollection (`products/{id}/batches/{batchId}`).

---

## 1. Alert Rules & Lifecycle

- **LOW_STOCK**: `total_stock <= safety_stock` (default `safety_stock = 10`).
- **EXPIRED**: `expiry_date < today` (using local `startOfDay`, matching `app/(tabs)/inventory.tsx`).
- **EXPIRING_90D / EXPIRING_30D / EXPIRING_7D / EXPIRING_1D**: `expiry_date == today + 90 / 30 / 7 / 1` days.
- **Deduplication**: Dedupe key is `${org_id}_${sku}_${type}_${stage}_${expiry_date}`. Before creating or sending, a Firestore transaction checks `notifications` for an existing unresolved doc with the same `dedupeKey`.
- **Auto-Resolution**: When stock is replenished above `safety_stock` (via `/api/inventory/update`, `/api/inventory/intake`, `/api/supply/receive`, or cron), when a product is deleted (`/api/inventory/delete`), or when expired/expiring stock is disposed (`/api/history/disposal`) or reaches 0, the open notification is marked `status = RESOLVED` with `resolved_at`.

### Recipient Rules
- Eligible org users: `Owner`, `Admin`, `Manager` in the product's `org_id`, plus `Staff` **only** when their `assigned_branch` (or `branch`) matches one of the product's inventory branches. Never sends cross-org.
- **Email**: Requires `user.email`, Firebase Auth `emailVerified === true`, and `notification_preferences.email === true`.
- **SMS / WhatsApp**: Requires a valid E.164 phone number (`080...` normalized to `+23480...`), `sms === true` / `whatsapp === true`, **and** explicit opt-in (`sms_opt_in === true` / `whatsapp_opt_in === true`, defaulted to `false` because phone numbers are unverified).
- **Push**: Sends to all `push_tokens` registered for eligible users when `push !== false`. Deletes tokens if Expo returns `DeviceNotRegistered`.

---

## 2. Vercel Environment Variables Setup

In your **Vercel Backend Project** (`smartstock-simple-backend`) → **Settings → Environment Variables**, add all server-only secrets (never put them in `app.json`, `EXPO_PUBLIC_*`, or Firestore):

| Variable | Required For | Notes |
|---|---|---|
| `FIREBASE_SERVICE_ACCOUNT_JSON` | All backend routes | Existing Firebase Admin JSON |
| `CRON_SECRET` | Cron & manual check | Long random secret; Vercel Cron sends `Authorization: Bearer <CRON_SECRET>` |
| `RESEND_API_KEY` | Email alerts | From Resend dashboard |
| `RESEND_FROM_EMAIL` | Email alerts | e.g. `SmartStock <noreply@yourdomain.com>` (must match verified domain in Resend) |
| `TWILIO_ACCOUNT_SID` | SMS alerts | From Twilio Console |
| `TWILIO_AUTH_TOKEN` | SMS alerts | From Twilio Console |
| `TWILIO_PHONE_NUMBER` | SMS alerts | E.164 sender number, e.g. `+12345678900` |
| `WHATSAPP_TOKEN` | WhatsApp Cloud API | Meta System User permanent token |
| `WHATSAPP_PHONE_NUMBER_ID` | WhatsApp Cloud API | Meta WhatsApp Business Phone Number ID |
| `WHATSAPP_BUSINESS_ACCOUNT_ID` | WhatsApp Cloud API | WABA ID (used to verify template approval) |
| `WHATSAPP_APP_SECRET` | WhatsApp Webhook | Meta App Secret for `X-Hub-Signature-256` verification |
| `WHATSAPP_VERIFY_TOKEN` | WhatsApp Webhook | Token used during Meta webhook `GET` verification |
| `EXPO_ACCESS_TOKEN` | Expo Push (optional) | Only needed if Enhanced Push Security is enabled in Expo |
| `APP_BASE_URL` | Email links | Optional web fallback URL (defaults to `https://smartstock-main.vercel.app`) |

Redeploy the backend after adding environment variables.

---

## 3. Provider Setup Guides

### A. Resend (Email)
1. Create an account at [resend.com](https://resend.com).
2. Add and verify your sending domain (DNS SPF/DKIM records).
3. Create an API key and set `RESEND_API_KEY` and `RESEND_FROM_EMAIL=SmartStock <noreply@yourdomain.com>` in Vercel.

### B. Twilio (SMS)
1. Create a Twilio account and purchase/verify an SMS-capable phone number.
2. Copy **Account SID**, **Auth Token**, and **Phone Number** into `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_PHONE_NUMBER` in Vercel.
3. For Nigerian/international delivery, enable the target country permissions in Twilio Geographic Permissions.

### C. Meta WhatsApp Business Cloud API
Only the official Cloud API is supported. No `wa.me` automation or unofficial libraries are used.

1. In [Meta Business Suite](https://business.facebook.com/) & [Meta for Developers](https://developers.facebook.com/), create a Business App and attach the **WhatsApp** product.
2. Add and verify your business phone number, then note:
   - `WHATSAPP_PHONE_NUMBER_ID`
   - `WHATSAPP_BUSINESS_ACCOUNT_ID`
   - `WHATSAPP_APP_SECRET` (App Settings → Basic)
3. Create a **System User** in Business Settings with `whatsapp_business_messaging` and `whatsapp_business_management` permissions, and generate a permanent token → `WHATSAPP_TOKEN`.
4. **Create and get approval for these exact Utility Templates** (language: `en`):
   - **`smartstock_low_stock`** (4 parameters):
     `SmartStock Alert: {{1}} is LOW STOCK ({{2}} left, threshold {{3}}) at {{4}}. Open SmartStock to reorder.`
     Params: `1=product_name`, `2=qty`, `3=threshold`, `4=org_branch`
   - **`smartstock_expired`** (4 parameters):
     `SmartStock Alert: {{1}} EXPIRED on {{2}} ({{3}} units at {{4}}). Remove from shelf and record disposal.`
     Params: `1=product_name`, `2=expiry_date`, `3=qty`, `4=org_branch`
   - **`smartstock_expiring`** (4 parameters):
     `SmartStock Alert: {{1}} expires in {{2}} ({{3}}) at {{4}}. Prioritize sales or check stock.`
     Params: `1=product_name`, `2=stage`, `3=expiry_date`, `4=org_branch`
   - **`smartstock_file_shared`** (3 parameters):
     `SmartStock: {{1}} sent you {{2}}. View or download securely: {{3}}`
     Params: `1=sender_name`, `2=file_name`, `3=link`
   > Before sending, the backend queries Meta's `message_templates` endpoint. If a template is not `APPROVED`, it refuses to send and records `BLOCKED_MISSING_TEMPLATE` in `notification_deliveries`.
5. **Configure the Delivery Status Webhook**:
   - Callback URL: `https://smartstock-simple-backend.vercel.app/api/webhooks/whatsapp`
   - Verify Token: value of `WHATSAPP_VERIFY_TOKEN`
   - Subscribe to the `messages` field. Incoming webhook POSTs are validated with `X-Hub-Signature-256` using `WHATSAPP_APP_SECRET` and update `notification_deliveries` (`SENT`, `DELIVERED`, `READ`, `FAILED`).

### D. Expo Push Notifications
1. `expo-notifications` is registered on login/app startup (`registerPushToken()`), posting to `POST /api/notifications/register-token` and saving to Firestore `push_tokens`.
2. Ensure Android/iOS push credentials (FCM v1 service account in EAS for Android; APNs key for iOS) are configured in your EAS project (`9eec5173-cd3d-40f7-8d72-c5b7d988b649`).
3. If Expo returns `DeviceNotRegistered`, the backend automatically deletes the stale token.

---

## 4. Enabling Vercel Cron

`backend/vercel.json` is already configured with:

```json
"crons": [
  {
    "path": "/api/cron/check-notifications",
    "schedule": "0 8 * * *"
  }
]
```

1. Ensure `CRON_SECRET` is set in Vercel Environment Variables (Vercel automatically attaches `Authorization: Bearer $CRON_SECRET` when invoking scheduled crons).
2. Deploy from the `backend/` root directory to Vercel.
3. Verify in Vercel Project → **Settings → Cron Jobs** that `/api/cron/check-notifications` appears as active (`0 8 * * *` UTC).

To trigger a manual check from CLI or CI:

```bash
curl -X POST https://smartstock-simple-backend.vercel.app/api/notifications/run-check \
  -H "Content-Type: application/json" \
  -H "X-Cron-Secret: YOUR_CRON_SECRET" \
  -d '{}'
```

---

## 5. Testing

### Automated Unit & Integration Suite
Run the full check (TypeScript + backend + notification suite):

```bash
npm test
```

Or run only the notification test suite:

```bash
node --test tests/automated-notifications.test.js
```

### Live Test Endpoint
Signed-in users can tap **"Send Real Test Notification"** in the app (`Notification Settings`) or call:

```bash
curl -X POST https://smartstock-simple-backend.vercel.app/api/notifications/test \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <FIREBASE_ID_TOKEN>" \
  -d '{"org_id":"ORG-XXXXXX"}'
```

- If providers are missing in Vercel env vars, the API returns HTTP `503` with `{ configured: false, missing: [...] }`. It **never** fakes a `SENT` status.

---

## 6. What Remains Blocked Without Credentials

- **Email**: Blocked (`PROVIDER_NOT_CONFIGURED`) until `RESEND_API_KEY` (and verified `RESEND_FROM_EMAIL` domain) are added.
- **SMS**: Blocked (`PROVIDER_NOT_CONFIGURED`) until `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_PHONE_NUMBER` are added, and the user opts in via Notification Settings.
- **WhatsApp**: Blocked (`PROVIDER_NOT_CONFIGURED` or `BLOCKED_MISSING_TEMPLATE`) until Meta Cloud API env vars (`WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`) are configured, templates are approved by Meta, and the user opts in.
- **Cron**: Blocked (`CRON_SECRET_NOT_CONFIGURED`) until `CRON_SECRET` is configured in Vercel.

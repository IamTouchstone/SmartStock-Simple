# 4. Offline Mode & Outbox Audit Report

## Implemented Architecture (`C:\SmartStock-Simple-main`)
- **Local Storage:** `services/localDb.ts` using `expo-sqlite` (`smartstock.db`) with tables: `products`, `inventory`, `outbox` (`clientId UNIQUE`, `attempts`, `last_error`), `supplies`, `receipts`, `expiry_history`, `sync_meta`, `market_checklist`.
- **Sync Engine:** `services/syncService.ts` (`syncAll`, `syncOutboxOnly`, `pushOutbox`, `pullDelta`, `startAutoSync`, `stopAutoSync`) and `services/outboxSync.ts` (`processOutbox` -> `syncOutboxOnly`).
- **Triggering (`app/_layout.tsx` lines 68–77):** Automatic on login/startup, `NetInfo.addEventListener` reconnect, `AppState` foreground transition, and 60s foreground interval, plus manual Sync button in `app/(tabs)/dashboard.tsx`.
- **Idempotency & Error Handling:**
  - Every queued item carries a `clientId`.
  - Transient network / `5xx` errors increment `attempts` (up to `MAX_RETRY_ATTEMPTS = 10`) and stop the current loop until next trigger.
  - `401` stops the loop until re-authentication.
  - Permanent `4xx` errors (`400`, `404`, `409`, `422`, `403 WRONG_ORG`/`WRONG_BRANCH`) are logged and removed so they do not block later queued operations.

## Verification Status (Honest Separation of Mocked vs Live)
1. **What WAS verified (Mocked Unit/Integration Tests — `tests/outbox-sync.test.js` & `tests/backend-security-idempotency.test.js`):**
   - Duplicate `clientId` insertion into `outbox` is ignored (`getOutboxCount() === 1`).
   - Offline `syncAll()` defers without dropping queued items.
   - Reconnect retries `500` failure (`attempts=1`), then succeeds on next sync with `Authorization: Bearer <token>` and `clientId`.
   - Backend Express routes enforce `401`/`403` org & branch isolation and `clientId` deduplication against mocked in-memory Firestore.
2. **What is NOT working end-to-end yet (Live Production Gap):**
   - Because live `https://smartstock-simple-backend.vercel.app` returns **404** for `/api/inventory/add`, `/api/inventory/sale`, `/api/market/checklist/toggle`, and `/api/inventory/list`, **offline mutations queued on the physical phone CANNOT sync to Firestore on the live server until the updated `backend/server.js` is deployed to Vercel**.
   - Additionally, `syncService.ts` classifies `404` as a permanent client error (`isPermanentClientError`), meaning if the app attempts to sync while Vercel returns `404`, queued outbox items are **deleted after failing with 404**! (`404` on `/api/*` should only be treated as permanent for `PRODUCT_NOT_FOUND` / `SUPPLY_NOT_FOUND`, NOT for missing server route HTML `404`!).
   - Physical-device offline/restart/reconnect testing on Android remains **outstanding** (`adb devices` empty).

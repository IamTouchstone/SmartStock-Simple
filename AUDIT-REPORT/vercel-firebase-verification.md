# 6. Vercel & Firebase Verification Report

## Vercel Deployment Status (`https://smartstock-simple-backend.vercel.app`)
- **Live Health (`GET /api/health`):** `200 OK` -> `{"ok":true,"hasFirestore":true,"hasGroq":true,"hasGemini":true,"hasTavily":true}`
- **Live Root (`GET /`):** `200 OK` -> `{"ok":true,"service":"smartstock-phase2","time":"2026-12-01T21:51:09.844Z"}`
- **Live Route Availability:**
  - `POST /api/agent` -> `401 NO_TOKEN` (mounted, but underlying Groq/Gemini chat models return 404).
  - `POST /api/auth/me`, `/api/inventory/*`, `/api/market/*`, `/api/history/*`, `/api/supply/*`, `/api/voice/transcribe` -> **ALL 404 Not Found**.
- **Deployment Blocker:** No `vercel` CLI binary, `.vercel` project link, or `VERCEL_TOKEN` exists inside `C:\SmartStock-Simple-main`. Re-deploying `backend/server.js` requires Vercel authentication (`vercel login` / `VERCEL_TOKEN`) or pushing to `https://github.com/IamTouchstone/SmartStock-Simple.git` if Vercel auto-deploys from GitHub.

## Firebase Configuration & Security Rules
- **Project:** `smartstock-424c3` (`firebaseConfig.js`, `firebase.json`, `smartstock-424c3-firebase-adminsdk-*.json` local key files).
- **Firebase Hosting (`firebase.json`):** Configured only for `public/` static rewrites (`/privacy`, `/terms`).
- **Firestore & Storage Security Rules:** No `firestore.rules` or `storage.rules` files exist in `C:\SmartStock-Simple-main`, so rules could not be audited or deployed locally from the repo.
- **Firestore Reads/Writes & Org/Branch Isolation:** Verified in `backend/server.js` against mocked Firestore (`tests/backend-security-idempotency.test.js`); live Firestore mutation testing was not executed to avoid modifying production data.
- **Storage Uploads:** `inventory.tsx` uses `firebase/storage` (`uploadBytes`/`getDownloadURL`); `add-item.tsx` and `agent.tsx` do not upload to Storage.

## Live AI Provider & Tavily Connectivity (2026-12-01)
- **Tavily (`api.tavily.com/search`):** **200 OK** (returned live answer & 3 source URLs).
- **Groq (`api.groq.com/openai/v1`):**
  - `llama-3.3-70b-versatile`: **404 `model_not_found`**
  - `meta-llama/llama-4-scout-17b-16e-instruct`: Not in active `/openai/v1/models` list
  - Active chat models available: `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`
  - Active audio model: `whisper-large-v3`
- **Gemini (`generativelanguage.googleapis.com/v1beta`):**
  - `gemini-2.0-flash`: **404 `NOT_FOUND`** (retired)
  - Active multimodal chat/vision models available: `gemini-2.5-flash`, `gemini-2.5-pro`, `gemini-flash-latest`

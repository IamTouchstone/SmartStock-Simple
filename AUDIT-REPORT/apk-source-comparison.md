# 7. APK vs Source vs Live Vercel Comparison

| Layer | Version / State Observed | Key Findings |
| --- | --- | --- |
| **1. Local Source (`C:\SmartStock-Simple-main`)** | `1.1.5` (`versionCode 9`) | Contains updated `app/(tabs)/agent.tsx`, `add-item.tsx`, `market.tsx`, `pos.tsx`, `services/syncService.ts`, `services/localDb.ts`, `backend/server.js`. **However**, `backend/server.js` still calls retired `llama-3.3-70b-versatile` & `gemini-2.0-flash`; `add-item.tsx`/`agent.tsx` skip Firebase Storage upload; `market.tsx` checklist lacks actual qty/price + inventory restock confirmation; `agent.tsx` hides web-search status/citations. |
| **2. Installed / Delivered APK (`DELIVERY/smartstock-release.apk`)** | Built 2026-12-01 (`171,340,777` bytes, production-signed) | Inspected `assets/index.android.bundle`: contains the latest JS changes (`smartstock-simple-backend.vercel.app`, `Market Shopping Checklist`, `Snap Back/Expiry Side`, `startAutoSync`, `/api/market/checklist/toggle`, `/api/inventory/sale`, `/api/agent`). No Groq/Gemini/Tavily keys leaked in bundle. |
| **3. Live Vercel Backend (`smartstock-simple-backend.vercel.app`)** | Older deployment (only `/`, `/api/health`, `/api/agent`) | **OUTDATED:** Returns **404** for `/api/auth/me`, `/api/inventory/*`, `/api/market/*`, `/api/history/*`, `/api/supply/*`, `/api/voice/transcribe`. Only `/api/agent` is mounted, and its configured AI models (`llama-3.3-70b-versatile` & `gemini-2.0-flash`) return **404** from Groq/Google. |

## Exact Answer: Why Does the Installed APK Not Show / Work as Expected?
1. **Both AI chat models (`llama-3.3-70b-versatile` on Groq and `gemini-2.0-flash` on Gemini) return HTTP 404**, so general conversational AI and Tavily internet research in `/api/agent` fail on every request.
2. **Live Vercel (`smartstock-simple-backend.vercel.app`) is serving an older deployment** that returns **404** for all `/api/inventory/*`, `/api/market/checklist/*`, `/api/history/*`, `/api/supply/*`, `/api/auth/me`, and `/api/voice/transcribe` endpoints.
3. **Agent UI (`app/(tabs)/agent.tsx`)** discards `usedWebSearch`/`webStatus` and lacks web-research badges, source citations, and general-assistant prompt helpers.
4. **Add-Item / Agent image registration** saves local `file://` URIs instead of uploading to Firebase Storage for permanent URLs.
5. **Market Shopping Checklist** only toggles a boolean checkbox rather than capturing actual purchased quantity/price and confirming before updating inventory.

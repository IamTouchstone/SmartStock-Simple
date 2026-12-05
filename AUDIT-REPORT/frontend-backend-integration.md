# 3. Frontend & Backend Integration Audit

## Configured Backend URL in Installed APK
- Verified in `DELIVERY/smartstock-release.apk` (`assets/index.android.bundle`): `https://smartstock-simple-backend.vercel.app` (`True`).
- Matches all frontend services:
  - `services/inventoryService.ts`, `services/syncService.ts`, `services/expiryHistoryService.ts`, `services/historyService.ts`, `services/receiptService.ts`, `services/supplyService.ts`, `services/visionExpiryService.ts`, `services/voiceService.ts`, `app/(tabs)/agent.tsx`.

## Service-to-Endpoint Mapping & Live Probe Results (2026-12-01)

| Frontend Service / Screen | Endpoint Called | Live Vercel Status (`smartstock-simple-backend.vercel.app`) | Local `backend/server.js` Status | Integration Result |
| --- | --- | --- | --- | --- |
| Health Check | `GET /api/health` | `200` (`hasFirestore:true, hasGroq:true, hasGemini:true, hasTavily:true`) | `200` | Connected |
| `agent.tsx`, `visionExpiryService.ts` | `POST /api/agent` | `401 NO_TOKEN` (route exists; models 404 when invoked) | `401` / `500` (404 models) | **Broken (AI models 404)** |
| Auth profile check | `POST /api/auth/me` | **404 Not Found** | Implemented (`verifyUser`) | **Disconnected on Live** |
| `inventoryService.getInventory` | `POST /api/inventory/list` | **404 Not Found** | Implemented | **Disconnected on Live** |
| `inventoryService.addProduct` | `POST /api/inventory/add` | **404 Not Found** | Implemented | **Disconnected on Live** |
| `inventoryService.updateProduct` | `POST /api/inventory/update` | **404 Not Found** | Implemented | **Disconnected on Live** |
| `inventoryService.deleteProduct` | `POST /api/inventory/delete` | **404 Not Found** | Implemented | **Disconnected on Live** |
| `inventoryService.recordSale`, `pos.tsx` | `POST /api/inventory/sale` | **404 Not Found** | Implemented (transactional) | **Disconnected on Live** |
| `inventoryService.scanIntake` | `POST /api/inventory/intake` | **404 Not Found** | Implemented (transactional) | **Disconnected on Live** |
| `inventoryService.getDashboardSummary` | `POST /api/inventory/dashboard` | **404 Not Found** | Implemented | **Disconnected on Live** |
| `inventoryService.updateMarketDates` | `POST /api/inventory/market-dates` | **404 Not Found** | Implemented | **Disconnected on Live** |
| `inventoryService.getMarketChecklist` / `toggleMarketChecklist` | `POST /api/market/checklist/list`, `/toggle` | **404 Not Found** | Implemented | **Disconnected on Live** |
| `historyService`, `expiryHistoryService` | `POST /api/history/list`, `/log`, `/disposal` | **404 Not Found** | Implemented | **Disconnected on Live** |
| `supplyService`, `receiptService` | `POST /api/supply/create`, `/receive`, `/list`, `/api/receipt/get` | **404 Not Found** | Implemented | **Disconnected on Live** |
| `voiceService.transcribeRecording` | `POST /api/voice/transcribe` | **404 Not Found** | Implemented (`whisper-large-v3`) | **Disconnected on Live** |

## Root Finding
The installed APK sends Firebase `Bearer` tokens to `https://smartstock-simple-backend.vercel.app`, **but the live Vercel deployment is an older Phase-2 stub that only mounts `/`, `/api/health`, and `/api/agent`**. Every other API route in `backend/server.js` returns **404** on Vercel.

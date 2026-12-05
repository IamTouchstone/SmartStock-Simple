# 8. Critical Defects & Repair Plan

## Critical Defects Identified
1. **Broken AI Provider Models (`backend/server.js`):** `llama-3.3-70b-versatile`, `meta-llama/llama-4-scout-17b-16e-instruct`, and `gemini-2.0-flash` all fail with 404.
   - **Repair:** Update `callGroq` chat model to `openai/gpt-oss-120b` (with fallback to `openai/gpt-oss-20b`), update `callGemini` to `gemini-2.5-flash` (supporting both chat & multimodal label vision), and route vision (`imageBase64`) directly to `gemini-2.5-flash` first since Groq's active list has no vision model.
2. **Agent Firestore Query Crash & Strict Web-Search Gating (`backend/server.js`):**
   - `/api/agent` `sales` query lacks `.catch(() => ({ docs: [] }))`, risking `500 AGENT_FAILED` if Firestore index is missing.
   - `needsWebSearch` misses natural-language external queries and `/api/agent` does not return `sources: [{ title, url }]`.
   - **Repair:** Add `.catch(() => ({ docs: [] }))` on `prodSnap`/`invSnap`/`salesSnap`, broaden `needsWebSearch` (plus support explicit `forceWebSearch` flag from UI), return `sources` from Tavily, and clearly instruct the model to cite sources and distinguish web research from general knowledge.
3. **Agent UI Missing Conversational & Web-Research Controls (`app/(tabs)/agent.tsx`):**
   - **Repair:** Parse `{ reply, provider, usedWebSearch, webStatus, sources }` from `/api/agent`, add a `Web` search toggle button + quick-action prompt chips (Web Price/Rate, General Business, Expiry Check), display `"Web Researched"` badge + clickable source URLs on agent replies, and show clear error messages if search fails.
4. **Permanent Firebase Storage Image Upload (`app/(tabs)/add-item.tsx`, `app/(tabs)/agent.tsx`):**
   - **Repair:** Add a shared `uploadProductImagesToStorage(orgId, sku, uris)` helper using `firebase/storage` (`uploadBytes` + `getDownloadURL`) when online (gracefully falling back to local URI if offline so offline Outbox registration never blocks).
5. **Add-Item Turn-Product Prompt & Continue Without Expiry (`app/(tabs)/add-item.tsx`):**
   - **Repair:** When `scanExpiryDate` returns no readable date, prompt the user to turn the product (back/bottom/crimp seal), retake, type manually, or **Continue Without Expiry**.
6. **Market Shopping Checklist Purchase Flow (`app/(tabs)/market.tsx`, `backend/server.js`):**
   - **Repair:** When ticking an item as purchased, open a purchase confirmation modal to record **actual purchased quantity** and **actual unit/total price**, with an explicit **"Confirm & Add to Inventory"** action (and an option to mark bought without restocking yet) backed by Outbox/Firestore.
7. **Outbox `404` Poison-Pill Bug (`services/syncService.ts`):**
   - **Repair:** Stop treating generic HTTP `404` (such as un-deployed backend route HTML 404) as a permanent error that deletes queued outbox items; only treat domain `404` (`PRODUCT_NOT_FOUND`, `SUPPLY_NOT_FOUND`, `RECEIPT_NOT_FOUND`) as permanent.
8. **External Blocker — Live Vercel Deployment:**
   - **Status:** Cannot be completed autonomously because no Vercel CLI/token or GitHub push credentials exist inside `C:\SmartStock-Simple-main`. After repairing all local code & rebuilding the APK, provide the exact `vercel --prod` / GitHub push instructions required from the user.

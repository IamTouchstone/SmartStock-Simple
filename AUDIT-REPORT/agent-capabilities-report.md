# 2. SmartStock Agent — Full AI Capabilities Audit

## A. Conversational Intelligence
- **Code inspection (`backend/server.js` lines 183–251, `app/(tabs)/agent.tsx` lines 55–70, 272–325):**
  - `app/(tabs)/agent.tsx` sends `{ type: 'chat', message, history: mappedHistory.slice(-10) }` to `POST /api/agent`.
  - `backend/server.js` instructs the LLM as SmartStock Agent, passes up to 10 history turns, and allows both internal inventory answers (using `products`, `inventory`, `recentSales`) and general/external answers.
- **Actual live status: BROKEN.**
  - Live probe against configured `.env` models returned:
    - Groq (`llama-3.3-70b-versatile`): **HTTP 404** `The model llama-3.3-70b-versatile does not exist or you do not have access to it.`
    - Gemini fallback (`gemini-2.0-flash`): **HTTP 404** `This model models/gemini-2.0-flash is no longer available.`
  - Secondary bug in `backend/server.js` line 197: `db.collection('sales').where('org_id', '==', user.org_id).orderBy('created_at', 'desc').limit(10).get()` has no `.catch()`, so if the composite Firestore index is absent, `/api/agent` throws `500 AGENT_FAILED` even before calling any AI provider.

## B. Internet Research (Tavily)
- **Integration check:** Tavily (`https://api.tavily.com/search`) IS implemented in `backend/server.js` (`webSearch()` lines 101–118) and `GET /api/health` on live Vercel reports `"hasTavily": true`.
- **Real live Tavily test (2026-12-01):**
  - Query: `"current USD to NGN exchange rate today"`
  - Tavily response: **HTTP 200**
  - Returned answer snippet: `"The sources provide conflicting information on the current USD to NGN exchange rate today. According to marketshost.com, the rate is 1 USD = 1,331.5138 NGN..."`
  - Source URLs returned:
    1. `https://marketshost.com/currency-converter/usd-to-ngn`
    2. `https://currencylive.com/exchange-rate/1-usd-to-ngn-exchange-rate-today`
    3. `https://thecurrencycalculator.com/USD/NGN`
- **Why the user cannot see or use it in the app:**
  1. Groq `llama-3.3-70b-versatile` and Gemini `gemini-2.0-flash` both return **404** when `/api/agent` tries to synthesize the Tavily results into a reply.
  2. `needsWebSearch()` (`backend/server.js` lines 120–126) is keyword-gated and misses many general questions (e.g. `"who won..."`, `"weather in..."`, `"compare..."`, `"calculate..."` unless specific words like `what is` or `nigeria` appear).
  3. `backend/server.js` does not return `sources: [{ title, url }]` in the JSON payload, and `app/(tabs)/agent.tsx` ignores `usedWebSearch` / `webStatus` / `provider`, so the UI never shows a web-research badge, citations, or a manual web-search toggle.

## C. AI Provider Integration & Active Models
- Queried live model lists (`GET https://api.groq.com/openai/v1/models` and `GET https://generativelanguage.googleapis.com/v1beta/models`):
  - **Active Groq models:** `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`, `whisper-large-v3`, `whisper-large-v3-turbo`. (`llama-3.3-70b-versatile` and `meta-llama/llama-4-scout-17b-16e-instruct` are NOT present.)
  - **Active Gemini models:** `gemini-2.5-flash`, `gemini-2.5-pro`, `gemini-flash-latest`, `gemini-2.5-flash-lite`, `gemini-3-flash-preview`. (`gemini-2.0-flash` is retired / 404.)
- **Secret exposure check on `DELIVERY/smartstock-release.apk`:**
  - `EXPO_PUBLIC_GROQ_API_KEY` leaked in `assets/index.android.bundle`: **False**
  - `EXPO_PUBLIC_GEMINI_API_KEY` leaked in `assets/index.android.bundle`: **False**
  - `TAVILY_API_KEY` leaked in `assets/index.android.bundle`: **False**

## D. Agent UI Audit (`app/(tabs)/agent.tsx`)
- Present in UI: Chat bubbles, camera/gallery label scan, barcode/QR scanner, mic voice button, mute/speak toggle, Review & Approve modal (`+ Snap Back/Expiry Side`).
- Missing in UI: Web-search toggle or indicator (`Web Researched`), clickable source citations, quick-prompt chips for general business & web research, provider/error status clarity.

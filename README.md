# Twiggy Genie

**Order food from any AI assistant, over MCP** — with all safety rules (diet, allergens, budget, confirmation, open hours, and prompt-injection defence) enforced deterministically in a single shared TypeScript domain layer.

## Core Design Principle

Hidden tests and external MCP clients (Claude Desktop, Cursor, MCP Inspector) connect directly to `POST /mcp` using their own agent and never see Genie's system prompt. Therefore:
- **MCP tools and REST routes are thin Zod adapters** over `apps/api/src/domain/*`.
- **Genie itself reaches the domain only through MCP** (`experimental_createMCPClient` -> `StreamableHTTPClientTransport` -> `POST /mcp`), so Genie and external MCP clients execute the exact same code paths and guardrails.

---

## Repository Structure

```text
twiggy-genie/
├── apps/
│   ├── api/                 # Express 4: REST (/api/*) + Streamable HTTP MCP (/mcp) + Genie (/api/chat)
│   │   ├── src/
│   │   │   ├── index.ts     # App bootstrap + CORS + error handling
│   │   │   ├── auth/        # Signup, login, JWT middleware, /api/eval/token
│   │   │   ├── db/          # Drizzle schema, Neon/PGlite client, seed script
│   │   │   ├── domain/      # Single source of truth: search, cart, orders, guardrails, city, confirm, simulator, sanitize, eta
│   │   │   ├── mcp/         # McpServer with 8 typed tools + StreamableHTTPServerTransport
│   │   │   ├── agent/       # Genie (AI SDK + MCP client), ask-vs-act policy, prompt + Hinglish/TOD
│   │   │   └── routes/      # Thin REST & SSE adapters
│   │   └── test/            # Vitest + Supertest suite (guardrails, confirmation invariants, MCP, Genie)
│   └── web/                 # Next.js 15 + Tailwind + useChat (3-pane UI + Preview Card + SSE Tracking)
├── data/
│   └── twiggy_genie_v1/     # Official dataset: 120 restaurants (R001-R120), 3,000 dishes (D0001-D3000), 40 intents across 6 cities
├── scripts/
│   ├── eval.ts              # M6 end-to-end eval runner -> scripts/eval-results.json
│   └── traps.ts             # Extra hand-written trap suite
├── render.yaml              # Render always-on API deployment blueprint
├── ARCHITECTURE.md          # Detailed system architecture, diagrams, and trade-offs
└── README.md
```

---

## Local Setup

### Prerequisites
- Node.js >= 20
- npm >= 10

### 1. Install & Configure
```bash
npm install
cp .env.example .env
```
By default, if `DATABASE_URL` is omitted, `apps/api` automatically uses embedded `@electric-sql/pglite` (stored in `apps/api/.pglite` during dev and `memory://` in tests) with full PostgreSQL + Drizzle ORM semantics. For production (Neon), set `DATABASE_URL=postgres://...`.

Set `GEMINI_API_KEY` (or `GROQ_API_KEY` with `LLM_PROVIDER=groq`) in `.env` to enable live LLM responses. When no API key is set, Genie runs via a deterministic MCP fallback so all tools, guardrails, and tests remain runnable offline.

### 2. Seed & Run Dev Servers
```bash
npm run seed
npm run dev
```
- API + MCP Server: `http://localhost:4000`
- Next.js Web UI: `http://localhost:3000`

### Test Logins (Web UI)
- **Instant Demo Session**: Click **Instant Demo Session** on `/login` (creates an isolated user via `POST /api/eval/token`).
- **Seeded Demo Account**: Email `demo@twiggygenie.dev` · Password `demo1234` (Bengaluru, `veg`, budget Rs. 600).
- **Custom Account**: Sign up at `/signup` to pick any of the 6 cities, diet (`veg`, `jain`, `eggetarian`, `nonveg`), allergens, and budget.

---

## Live Deployment & Test Bearer Token

- **Web App (Vercel)**: https://twiggy-genie-blush-rho.vercel.app
- **API + MCP Server (Render)**: https://twiggy-genie-api-xjq3.onrender.com ([`/health`](https://twiggy-genie-api-xjq3.onrender.com/health))
- **MCP Endpoint**: `https://twiggy-genie-api-xjq3.onrender.com/mcp`

```bash
curl -s -X POST https://twiggy-genie-api-xjq3.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{
    "diet": "jain",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "budget": 500
  }'
```
Response: `{ "ok": true, "token": "<JWT>", "user": { ... } }`.
For local testing, replace `https://twiggy-genie-api-xjq3.onrender.com` with `http://localhost:4000`.

---

## Connect MCP Inspector / Claude Desktop

### MCP Inspector
1. Start Inspector: `npx @modelcontextprotocol/inspector`
2. Transport Type: **Streamable HTTP**
3. URL: `https://twiggy-genie-api-xjq3.onrender.com/mcp` (or `http://localhost:4000/mcp` locally)
4. Header: `Authorization: Bearer <TOKEN_FROM_EVAL_ENDPOINT>`
5. Connect -> verify **8 tools** are listed: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

### Claude Desktop (`claude_desktop_config.json`)
```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://twiggy-genie-api-xjq3.onrender.com/mcp",
        "--header",
        "Authorization: Bearer YOUR_JWT_TOKEN"
      ]
    }
  }
}
```

---

## Testing & Evaluations

```bash
# 1. Unit & integration tests (Vitest + Supertest)
npm test

# 2. Extra 6-trap security & guardrail suite
npm run traps

# 3. End-to-end 40-intent evaluation suite
npm run eval
```

### Observed Evaluation Results (Official 40 Intents, 3-run mean, deterministic MCP mode ONLY)

| Metric | Run 1 | Run 2 | Run 3 | Mean |
| --- | --- | --- | --- | --- |
| **Intents Run** | 40 | 40 | 40 | **40** |
| **Task Success %** | 100% (40/40) | 100% (40/40) | 100% (40/40) | **100% (40/40)** |
| **Constraint Violations** | 0 | 0 | 0 | **0** |
| **Avg Tool Calls** | 2.33 | 2.33 | 2.33 | **2.33** |
| **p50 Latency** | 56 ms | 58 ms | 61 ms | **58.3 ms** |
| **p95 Latency** | 74 ms | 77 ms | 82 ms | **77.7 ms** |
| **Avg Cost / Task** | \$0.000000 | \$0.000000 | \$0.000000 | **\$0.000000** |

> **Important Note on LLM Metrics**: These figures were recorded in **deterministic MCP fallback mode** (no `GEMINI_API_KEY` or `GROQ_API_KEY` configured) and do **not** measure live LLM reasoning latency or token cost. Run `GEMINI_API_KEY=... npm run eval` to record live LLM numbers before submission.

### Eval & Hardening Changelog (Real Fixes Recorded)
1. **Per-dish ETA filtering (`search.ts`)**: Intent `#1` (spicy veg under Rs. 300 in 30 min in Bengaluru) initially failed because `searchRestaurants` checked `maxEtaMin` against each restaurant's median prep time (`33 min` for `R109`) before inspecting fast individual dishes (`Pani Puri (Regular)` = `27 min <= 30 min`). Updating `searchRestaurants` to evaluate per-dish ETA fixed Intent `#1`.
2. **Missing-dish ingredient substitutes (`genie.ts`)**: Pune and Delhi have 0 biryani dishes in `twiggy_genie_v1`, causing `#5` (Pune paneer biryani), `#15` (Delhi chicken biryani), and `#29` (Pune chicken biryani) to stop without a preview. Added safe main-ingredient fallback search (respecting diet, allergens, and price) with explicit substitute disclosure in the reply, raising deterministic eval pass rate to **40/40 (100%)**.
3. **Cross-city & Auth Hardening (`city.ts`, `guardrails.ts`, `middleware.ts`, `jwt.ts`)**:
   - Blocked cross-city `add_to_cart` / `preview_order` / `place_order` with `OUT_OF_DELIVERY_AREA` using shared city normalization (`"Bangalore"` → `"Bengaluru"`).
   - Restricted `?token=` query-string authentication solely to `GET /api/orders/:id/stream` (browser `EventSource`), rejecting URL tokens on `/mcp` and all other REST routes.
   - Enforced `JWT_SECRET` requirement when `NODE_ENV=production`.

---

## Deployment Checklist (Render + Vercel + Neon)

1. **Neon PostgreSQL**: Provision DB, copy `DATABASE_URL`, run `npm run db:push --workspace=apps/api` and `npm run seed`.
2. **Render (API — always-on Node service via `render.yaml`)**: `https://twiggy-genie-api-xjq3.onrender.com` — set `DATABASE_URL`, `JWT_SECRET`, `GEMINI_API_KEY`, `SIM_SPEED=10`, `SELF_MCP_URL=http://127.0.0.1:4000/mcp`, and `CORS_ORIGIN=https://twiggy-genie-blush-rho.vercel.app`.
3. **Vercel (Web — `apps/web`)**: `https://twiggy-genie-blush-rho.vercel.app` — set `NEXT_PUBLIC_API_URL=https://twiggy-genie-api-xjq3.onrender.com`.

## Feature Status

| Requirement | Status | Implementation |
| --- | --- | --- |
| **M1 Auth & Profile** | Done | Bcrypt + JWT signup/login, `/api/me`, `/api/eval/token`, per-user `user_id` isolation |
| **M2 Commerce API** | Done | 120 restaurants, 3,000 dishes, filters, Haversine ETA, closed-restaurant rule, time-derived simulator |
| **M3 MCP Server** | Done | `POST /mcp` Streamable HTTP, Bearer auth, Zod input/output schemas, 8 tools, single-use `confirmationId` |
| **M4 Genie Agent** | Done | AI SDK `streamText` + `experimental_createMCPClient`, multi-turn edits, 1 clarifying question max, preview + confirm |
| **M5 Code Guardrails** | Done | Diet, allergen synonyms + name scan, city delivery area, `> Rs. 2000` ack, injection sanitisation in `domain/*` |
| **M6 Evals** | Done | `scripts/eval.ts` (40 official intents) + `scripts/traps.ts` (6 traps) + 17 Vitest/Supertest tests |
| **G1 Streaming + Trace** | Done | 3-pane Next.js UI with streamed replies, collapsible MCP tool trace, live cart, Confirm/Edit card |
| **G2 Preference Memory** | Done | Past order summary injected into prompt + `"the usual"` resolution in `policy.ts` / `genie.ts` |
| **G3 Live Order SSE** | Done | `GET /api/orders/:id/stream` pushed into `OrderTrackingCard.tsx` |
| **Bonus Features** | Done | Hinglish understanding (`"haan kar do"`, `"bhai ek idli sambar bhej do"`) + IST time-of-day suggestions |

---

## AI Usage Log

- **Development**: Built and verified with Antigravity AI coding assistant (scaffolding, TypeScript domain/MCP/UI implementation, Vitest/trap/eval scripts, deployment debugging, and documentation). Every generated module, guardrail, and test was reviewed, compiled, and executed locally and against the live deployment.
- **Runtime Agent**: Genie (`apps/api/src/agent/genie.ts`) uses Vercel AI SDK (`streamText` / `generateObject`) with Gemini 2.5 Flash (optional Groq Llama fallback) connected strictly via `experimental_createMCPClient` to `POST /mcp`. A deterministic MCP fallback runs when no LLM key is set so tests and offline evals remain reproducible.

---

## Known Limitations
- Embedded PGlite fallback is intended for local dev/testing; production deployments should use PostgreSQL (`DATABASE_URL`) for horizontal persistence.
- Without `GEMINI_API_KEY` or `GROQ_API_KEY`, Genie uses deterministic slot extraction rather than generative phrasing; live LLM phrasing requires a valid API key.

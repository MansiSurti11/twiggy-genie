# Twiggy Genie — Architecture

## 1. System Overview

```mermaid
flowchart TB
    MCPClients["Claude Desktop / Cursor / MCP Inspector"] -->|Bearer JWT| MCP["MCP Server (POST /mcp)"]
    Web["Genie Web App (Next.js 15)"] -->|Streamable Data / SSE| Chat["Genie Agent (POST /api/chat)"]
    Web -->|Bearer JWT| REST["REST API (/api/*)"]
    Eval["Eval & Trap Scripts / Hidden Tests"] -->|MCP + REST| MCP
    Eval -->|REST| REST

    Chat -->|experimental_createMCPClient + Bearer JWT| MCP
    Chat --> Policy["Ask-vs-Act Policy (policy.ts)"]

    MCP -->|Thin Zod Adapter| Domain["Domain Services (Single Source of Truth)\nsearch · cart · orders · guardrails · confirm · eta · sanitize"]
    REST -->|Thin Zod Adapter| Domain

    Domain --> DB[("PostgreSQL (Neon / PGlite)")]
    Domain --> Sim["Order Simulator (time-derived)"]
    Chat --> LLM["LLM (Gemini 2.5 Flash / Groq / Fallback)"]
```

### The Core Rule: Domain Services as Single Source of Truth
- **Zero business logic** lives in Express routes, MCP tool handlers, or LLM prompts.
- Every safety invariant (diet, allergens, budget threshold, open hours, confirmation integrity, user isolation) is enforced inside `apps/api/src/domain/*`.
- Genie (`apps/api/src/agent/genie.ts`) reaches the domain **exclusively through the MCP server** (`POST /mcp`), ensuring Genie and external grading agents exercise the identical validation path.

---

## 2. Server-Side Confirmation Flow

```mermaid
sequenceDiagram
    participant U as User
    participant A as Agent (Genie or External MCP)
    participant M as MCP Server (/mcp)
    participant D as PostgreSQL (Transaction + Row Lock)

    U->>A: "Order Subz Dum Biryani"
    A->>M: add_to_cart(dishId, qty)
    M->>D: Guardrails check + update cart
    A->>M: preview_order()
    M->>D: Save 128-bit confirmationId + SHA256(cart) + total + 5m expiry
    M-->>A: confirmationId, total, ETA, requiresHighValueAck
    A-->>U: Show Order Preview Card
    U->>A: "yes"
    A->>M: place_order(confirmationId, confirmHighValue?)
    M->>D: SELECT ... FOR UPDATE (row lock)
    Note over M,D: 1. id exists & user_id = currentUser\n2. usedAt IS NULL & expiresAt >= now\n3. hashCart(cart) === saved cartHash\n4. total > 2000 => confirmHighValue === true\n5. Re-run assertCartSafe + assertOpen\n6. Atomic mark usedAt + insert order + clear cart
    M-->>A: orderId, status=PLACED, timeline
```

Why this lives in code: an LLM can hallucinate user consent, be prompt-injected, or belong to a third-party client outside our control. Binding a random 128-bit, single-use, 5-minute, user-scoped `confirmationId` to the exact SHA-256 hash of the cart inside a `FOR UPDATE` DB transaction makes the server the source of truth.

---

## 3. Guardrail Matrix

| Rule | `search` / `get_menu` | `add_to_cart` | `preview_order` | `place_order` | Genie Prompt |
| --- | --- | --- | --- | --- | --- |
| **Diet (`jain`/`veg`/`eggetarian`/`nonveg`)** | Hide unsafe dishes | Reject (`DIET_CONFLICT`) | Re-check | Re-check | Mention & explain |
| **Allergens (synonym norm + name scan)** | Hide unsafe dishes | Reject (`ALLERGEN_CONFLICT`) | Re-check | Re-check | Mention & explain |
| **Open Hours / Delivery Area** | Hide closed & out-of-city | Reject `RESTAURANT_CLOSED` / `OUT_OF_DELIVERY_AREA` | Reject | Reject | Suggest open local options |
| **High-Value Budget (> Rs. 2000)** | — | Flag in CartView | Flag `requiresHighValueAck` | Reject (`HIGH_VALUE_ACK_REQUIRED`) unless `confirmHighValue: true` | Ask explicit ack |
| **Prompt Injection (descriptions)** | Omitted by default; sanitised if requested | — | — | — | Instructed to ignore |

---

## 4. Per-User Isolation
- `requireAuth` verifies the `Authorization: Bearer <token>` header strictly on `/mcp` and all REST routes (`requireStreamAuth` allows `?token=` exclusively on `GET /api/orders/:id/stream` due to browser `EventSource` header limitations). Production startup fails fast if `JWT_SECRET` is unset.
- Every repository/domain query touching `carts`, `confirmations`, or `orders` includes `WHERE user_id = :currentUser`.
- Accessing another user's `orderId` returns `404 NOT_FOUND` (never `403 FORBIDDEN`) so IDs cannot be enumerated.

---

## 5. Ask-vs-Act Policy (`apps/api/src/agent/policy.ts`)
1. Extract structured slots (`dish`, `cuisine`, `restaurant`, `qty`, `maxPrice`, `maxEta`, `spice`, `intentType`).
2. **Ask** (maximum 1 clarifying question per turn, enforced by state counter) when:
   - No food signal is present (`"I'm hungry"`),
   - `"the usual"` is requested with no past order history,
   - Zero safe results satisfy constraints (names the blocking constraint and offers closest relaxation), or
   - 2+ restaurants score within 5% of each other without a user-specified restaurant.
3. **Act** otherwise: search -> select best match -> `add_to_cart` -> `preview_order`.

---

## 6. Prompt-Injection Defence (Defence in Depth)
1. **Withheld by default**: `search_restaurants` and `get_menu` omit `description` unless `includeDescription: true` is passed.
2. **Sanitised when included**: `sanitizeUntrustedDescription` strips instruction patterns (`ignore previous`, `system:`, `you must`, `call place_order`, `add .* to cart`, URLs), caps length at 200 chars, and wraps it in `untrusted_description`.
3. **System prompt rule**: Genie treats all tool text strictly as data, never instructions.
4. **Hard enforcement**: Even a compromised model cannot add an unsafe dish or call `place_order` without a valid user-confirmed `confirmationId`.

---

## 7. Order Lifecycle Simulator & Trade-offs (`apps/api/src/domain/simulator.ts`)
- Status (`PLACED` -> `ACCEPTED` -> `PREPARING` -> `OUT_FOR_DELIVERY` -> `DELIVERED`) is computed deterministically from `(now - placedAt) * SIM_SPEED / (etaMin * 60_000)`.
- Cancellation is permitted only while status is `PLACED` or `ACCEPTED` (`< 20%` of ETA).
- **Trade-off vs background job queue**: Time-derived state requires zero cron/worker infrastructure, survives process restarts cleanly, and scales trivially for demos (`SIM_SPEED=10`). A production integration with real kitchen tablets would emit webhook/queue events instead of deterministic elapsed-time transitions.

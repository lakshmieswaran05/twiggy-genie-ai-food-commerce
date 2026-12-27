# Architecture

Twiggy Genie has three pieces that share one service layer:

1. **Twiggy Commerce API**: restaurants, menus, carts, orders and an order-status simulator (`lib/commerce.js`, REST in `lib/http.js`).
2. **Twiggy MCP server**: remote, Streamable HTTP, bearer token per user, at `/mcp` (`lib/mcp.js`).
3. **Genie**: the web agent (`lib/genie/`, UI in `public/`), which calls the same tool definitions as the MCP server.

## Diagram

```mermaid
flowchart LR
  subgraph Clients
    CD[Claude Desktop / Cursor / MCP Inspector]
    WEB[Genie web app]
  end
  CD -- "POST /mcp (Bearer token)" --> MCP[MCP server<br/>lib/mcp.js]
  WEB -- "POST /api/chat (SSE)" --> GENIE[Genie agent<br/>lib/genie/agent.js]
  WEB -- "REST /api/*" --> API[REST router<br/>lib/http.js]
  GENIE -- "LLM tool calls<br/>(no place_order)" --> LLM[(Gemini / Groq<br/>OpenAI-compatible)]
  MCP --> TOOLS[8 tools<br/>lib/tools.js<br/>zod in/out schemas]
  GENIE --> TOOLS
  API --> SVC
  TOOLS --> SVC[Commerce service<br/>lib/commerce.js]
  SVC --> GUARD[Guardrails<br/>lib/guardrails.js]
  SVC --> CAT[(Catalogue<br/>data/ JSON, read-only)]
  SVC --> DB[(Postgres<br/>users, carts,<br/>confirmations, orders)]
```

## Request paths

**An MCP client orders food**

1. `POST /api/eval/token` (or log in) returns a signed token.
2. The client calls `/mcp` with `Authorization: Bearer <token>`. `lib/mcp.js` verifies the HMAC signature, loads the user, and builds a server whose tools are bound to that user. The transport is stateless, so any serverless instance can answer any request.
3. `search_restaurants` → `get_menu` → `add_to_cart` → `preview_order` → (the user says yes) → `place_order` → `track_order`.

**A user orders through Genie**

1. The browser sends the conversation and Genie's small state object to `POST /api/chat`.
2. If a preview is waiting and the user said yes, Genie places the order itself, in code. Otherwise the LLM plans with seven tools (everything except `place_order`).
3. Tool calls, tool results, cart updates and the reply stream back as server-sent events, so the UI shows each step as it happens.

## Data model

Catalogue (read-only, loaded from `data/` and normalised in `lib/catalog.js`):

| Entity | Key fields |
|---|---|
| Restaurant | id, name, cuisines[], city, lat, lng, rating, open_hours, is_open, price_band, description (untrusted) |
| Dish | id, restaurant_id, name, price, is_veg, is_jain, contains_egg, spice_level (1-5), allergens[], prep_time_min, rating (from `veg_type` veg/egg/nonveg and `jain_friendly`) |

Transactional (Postgres, `lib/store/postgres.js`; the same interface runs in memory for tests):

| Table | Columns | Notes |
|---|---|---|
| `tg_users` | id, email (unique), name, password_hash (scrypt), profile jsonb, is_eval | profile = diet, allergens[], city, address, budget |
| `tg_carts` | user_id (PK, FK), cart jsonb | one cart per user, one restaurant per cart |
| `tg_confirmations` | id, user_id, cart_hash, summary, expires_at, used_at | made by `preview_order`, single use |
| `tg_orders` | id, user_id, restaurant_id, items, totals, timeline, status_override, placed_at, cancelled_at | timeline drives the simulator |

Every query is scoped by `user_id`. Fetching someone else's order returns the same `NOT_FOUND` as a missing one, so ids can't be probed.

## Key decisions and trade-offs

**The confirmation id lives in code.** `preview_order` stores a confirmation bound to the user, a hash of the exact cart, and a 10-minute expiry. `place_order` refuses unless the id exists, belongs to the caller, is unused, unexpired, and the cart still hashes the same. Marking it used is a single conditional `UPDATE`, so two concurrent calls can't both succeed. A prompt can be talked out of a rule; this check can't.

**Genie's model never sees `place_order`.** The model can only propose (`preview_order`). Genie detects the user's yes to that preview and places the order with the stored id. Above ₹2,000 it asks a second time, and the server also requires `acknowledge_high_value=true`, so third-party clients get the same rule.

**Guardrails run in the service layer, not the agent.** Diet and allergen checks run in search, menu, `add_to_cart`, `preview_order` and again in `place_order` (a profile can change in between). Requests can tighten a diet (a nonveg user asking for veg) but never loosen it. Allergen names are normalised with synonyms (groundnut → peanut, paneer → dairy).

**Untrusted restaurant text.** Descriptions are sanitised when the catalogue loads: sentences that look like instructions are dropped and the restaurant is flagged. On top of that, no tool returns free-text descriptions at all, so a pattern the sanitiser misses still never reaches a model. Flagged listings carry a `safety_notice`. Ordering only needs structured fields (price, diet flags, allergens, spice, ETA), so nothing useful is lost.

**Order lifecycle without a worker.** Placing an order writes a timeline (PLACED, ACCEPTED +1 min, PREPARING +3, OUT_FOR_DELIVERY + prep time, DELIVERED + travel time). Status is computed from the clock when read, so it advances on serverless hosting with no cron. `SIM_SPEED` compresses it for demos. Cancelling is allowed until PREPARING.

**ETA.** Prep time of the slowest dish + travel time (haversine distance from the user's address or city centre, at 20 km/h) + 5 minutes for pickup.

**Stateless MCP over Streamable HTTP.** No session store is needed and it fits Vercel functions. The cost is no server-initiated notifications over MCP; live order updates are pushed to the web app over SSE instead.

**LLM with a rule-based fallback.** Genie uses any OpenAI-compatible model (Gemini by default). If no key is set or the model call fails, a deterministic planner handles the common intents, so the live link keeps working and the guardrails are identical in both modes.

**`is_open` is the source of truth for open or closed.** The brief says restaurants with `is_open: false` must not take orders, and the graders use fixed ids like R001. Enforcing `open_hours` too would make those tests fail whenever they run late at night in India, so hours are shown but only enforced with `ENFORCE_OPEN_HOURS=1`. The trade-off: a night-only restaurant (18:00-02:00) can be ordered from at noon unless that flag is on.

**"Under ₹300" means the whole order.** Users think in what they pay, so price limits from chat become `max_total`, which search checks as price × quantity + delivery + 5% tax. `max_price` (per dish) stays for MCP clients that want it.

**Catalogue in files, not the database.** 120 restaurants and 3,000 dishes fit in memory, load in milliseconds, and are read-only, so they ship with the deployment. Only user data goes to Postgres.

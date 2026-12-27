// REST API router, shared by the local server and the Vercel function.
import * as commerce from "./commerce.js";
import { authenticate } from "./mcp.js";
import { getStore } from "./store/index.js";
import { runGenieTurn } from "./genie/agent.js";
import { loadCatalog } from "./catalog.js";
import { llmInfo } from "./genie/llm.js";

const json = (res, status, data) => { res.statusCode = status; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(data)); };
const num = (v) => (v == null || v === "" ? undefined : Number(v));
const bool = (v) => (v == null || v === "" ? undefined : v === "true" || v === "1");

export async function readBody(req) {
  if (req.body !== undefined) return typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
  let raw = "";
  for await (const c of req) { raw += c; if (raw.length > 1e6) throw new commerce.AppError("TOO_LARGE", "Body too large", 413); }
  return raw ? JSON.parse(raw) : {};
}

export async function handleApi(req, res, path) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  if (req.method === "OPTIONS") { res.statusCode = 204; return res.end(); }
  const url = new URL(req.url, "http://x");
  path = (path ?? url.pathname.replace(/^\/api\/?/, "")).replace(/^\/+|\/+$/g, "");
  const m = req.method;
  try {
    if (path === "health") { const c = loadCatalog(); return json(res, 200, { ok: true, store: getStore().kind, catalogue: c.source, restaurants: c.restaurants.length, dishes: c.dishes.length, llm: llmInfo() }); }
    if (path === "eval/token" && m === "POST") return json(res, 200, { token: (await commerce.createEvalUser(await readBody(req))).token });
    if (path === "auth/signup" && m === "POST") return json(res, 201, await commerce.signup(await readBody(req)));
    if (path === "auth/login" && m === "POST") return json(res, 200, await commerce.login(await readBody(req)));

    const user = await authenticate(req);
    if (!user) return json(res, 401, { error: { code: "UNAUTHORIZED", message: "Send Authorization: Bearer <token>." } });

    if (path === "me" && m === "GET") return json(res, 200, commerce.publicUser(user));
    if (path === "me" && m === "PUT") return json(res, 200, await commerce.updateProfile(user, await readBody(req)));
    if (path === "restaurants" && m === "GET") {
      const q = url.searchParams;
      return json(res, 200, commerce.searchRestaurants(user, { query: q.get("query") || q.get("q") || undefined, cuisine: q.get("cuisine") || undefined, veg_only: bool(q.get("veg_only")), max_price: num(q.get("max_price")), min_rating: num(q.get("min_rating")), max_eta_minutes: num(q.get("max_eta_minutes")), min_spice: num(q.get("min_spice")), max_spice: num(q.get("max_spice")), open_now: bool(q.get("open_now")), sort: q.get("sort") || undefined, limit: num(q.get("limit")) }));
    }
    let mm;
    if ((mm = path.match(/^restaurants\/([^/]+)\/menu$/)) && m === "GET") return json(res, 200, commerce.getMenu(user, decodeURIComponent(mm[1])));
    if (path === "cart" && m === "GET") return json(res, 200, await commerce.viewCart(user));
    if (path === "cart" && m === "DELETE") return json(res, 200, await commerce.clearCart(user));
    if (path === "cart/items" && m === "POST") return json(res, 200, await commerce.addToCart(user, await readBody(req)));
    if (path === "orders/preview" && m === "POST") return json(res, 200, await commerce.previewOrder(user));
    if (path === "orders" && m === "POST") return json(res, 201, await commerce.placeOrder(user, await readBody(req)));
    if (path === "orders" && m === "GET") return json(res, 200, { orders: await commerce.listOrders(user) });
    if ((mm = path.match(/^orders\/([^/]+)$/)) && m === "GET") return json(res, 200, await commerce.trackOrder(user, { order_id: mm[1] }));
    if ((mm = path.match(/^orders\/([^/]+)\/cancel$/)) && m === "POST") return json(res, 200, await commerce.cancelOrder(user, { order_id: mm[1] }));
    if ((mm = path.match(/^orders\/([^/]+)\/stream$/)) && m === "GET") return streamOrder(req, res, user, mm[1]);
    if (path === "chat" && m === "POST") return streamChat(req, res, user, await readBody(req));
    return json(res, 404, { error: { code: "NOT_FOUND", message: `No route ${m} /api/${path}` } });
  } catch (e) {
    if (e instanceof commerce.AppError) return json(res, e.status, { error: { code: e.code, message: e.message, ...e.extra } });
    if (e instanceof SyntaxError) return json(res, 400, { error: { code: "BAD_JSON", message: "Body must be JSON." } });
    console.error(e);
    return json(res, 500, { error: { code: "INTERNAL", message: "Something went wrong." } });
  }
}

function sseStart(res) {
  res.statusCode = 200;
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();
  return (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

// Live order tracking pushed over SSE (polls the simulator every few seconds).
async function streamOrder(req, res, user, orderId) {
  const send = sseStart(res);
  let last = null, closed = false;
  req.on?.("close", () => { closed = true; });
  const deadline = Date.now() + 55000; // serverless functions have a time limit; the client reconnects
  while (!closed && Date.now() < deadline) {
    const o = await commerce.trackOrder(user, { order_id: orderId }).catch((e) => ({ error: e.message }));
    if (o.error) { send("error", o); break; }
    if (o.status !== last) { send("status", o); last = o.status; }
    if (["DELIVERED", "CANCELLED"].includes(o.status)) break;
    await new Promise((r) => setTimeout(r, 3000));
  }
  send("end", {});
  res.end();
}

async function streamChat(req, res, user, body) {
  const send = sseStart(res);
  try {
    const out = await runGenieTurn({ user, messages: body.messages || [], state: body.state || {}, emit: send });
    send("done", out);
  } catch (e) {
    console.error(e);
    send("error", { message: "Genie hit a problem. Please try again." });
  }
  res.end();
}

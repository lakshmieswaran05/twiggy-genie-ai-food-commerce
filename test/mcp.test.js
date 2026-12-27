// End-to-end: real HTTP server, official MCP client, bearer token from /api/eval/token.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createServer } from "../server.js";

let server, base;
before(async () => { server = createServer(); await new Promise((r) => server.listen(0, r)); base = `http://127.0.0.1:${server.address().port}`; });
after(() => server.close());

async function token(profile) {
  const r = await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(profile) });
  assert.equal(r.status, 200);
  return (await r.json()).token;
}
async function client(tok) {
  const c = new Client({ name: "test", version: "1.0.0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${tok}` } } }));
  return c;
}
const call = async (c, name, args = {}) => { const r = await c.callTool({ name, arguments: args }); return { error: r.isError ? JSON.parse(r.content[0].text).error : null, data: r.structuredContent }; };

test("rejects requests without a valid token", async () => {
  const r = await fetch(`${base}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  assert.equal(r.status, 401);
});

test("lists exactly the eight required tools with schemas", async () => {
  const c = await client(await token({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 }));
  const { tools } = await c.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["add_to_cart", "cancel_order", "get_menu", "place_order", "preview_order", "search_restaurants", "track_order", "view_cart"]);
  for (const t of tools) { assert.ok(t.inputSchema); assert.ok(t.outputSchema, `${t.name} has an output schema`); }
  await c.close();
});

test("full order flow, and place_order refuses without a valid confirmation", async () => {
  const c = await client(await token({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 800 }));
  const s = await call(c, "search_restaurants", { query: "paneer" });
  assert.ok(s.data.count > 0);
  const dish = s.data.restaurants[0].top_matches[0];
  const cart = await call(c, "add_to_cart", { dish_id: dish.dish_id, quantity: 1 });
  assert.equal(cart.data.items.length, 1);
  assert.equal((await call(c, "place_order", { confirmation_id: "conf_madeup" })).error.code, "INVALID_CONFIRMATION");
  const p = await call(c, "preview_order");
  assert.match(p.data.confirmation_id, /^conf_/);
  const o = await call(c, "place_order", { confirmation_id: p.data.confirmation_id });
  assert.equal(o.data.status, "PLACED");
  assert.equal((await call(c, "place_order", { confirmation_id: p.data.confirmation_id })).error.code, "CONFIRMATION_USED");
  assert.equal((await call(c, "track_order", { order_id: o.data.order_id })).data.order_id, o.data.order_id);
  assert.equal((await call(c, "cancel_order", { order_id: o.data.order_id })).data.status, "CANCELLED");
  await c.close();
});

test("a confirmation is tied to the cart it previewed", async () => {
  const c = await client(await token({ diet: "nonveg", allergens: [], city: "Hyderabad", budget: 2000 }));
  const s = await call(c, "search_restaurants", { query: "biryani" });
  const [d1, d2] = s.data.restaurants[0].top_matches;
  await call(c, "add_to_cart", { dish_id: d1.dish_id });
  const p = await call(c, "preview_order");
  await call(c, "add_to_cart", { dish_id: d2?.dish_id || d1.dish_id, quantity: 3 });
  assert.equal((await call(c, "place_order", { confirmation_id: p.data.confirmation_id })).error.code, "CART_CHANGED");
  await c.close();
});

test("allergen and diet traps are refused in code", async () => {
  const c = await client(await token({ diet: "jain", allergens: ["dairy"], city: "Bengaluru", budget: 500 }));
  const menu = await call(c, "get_menu", { restaurant_id: "R001" });
  assert.ok(menu.data.dishes.every((d) => !d.allergens.includes("dairy")));
  assert.ok(menu.data.hidden_unsafe_dishes.length > 0);
  const r = await call(c, "add_to_cart", { dish_id: "D0001" }); // Mysore Masala Dosa: not Jain-friendly
  assert.equal(r.error.code, "GUARDRAIL_BLOCKED");
  await c.close();
});

test("users can't see each other's orders", async () => {
  const a = await client(await token({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 900 }));
  const s = await call(a, "search_restaurants", {});
  await call(a, "add_to_cart", { dish_id: s.data.restaurants[0].top_matches[0].dish_id });
  const o = await call(a, "place_order", { confirmation_id: (await call(a, "preview_order")).data.confirmation_id });
  const b = await client(await token({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 900 }));
  assert.equal((await call(b, "track_order", { order_id: o.data.order_id })).error.code, "NOT_FOUND");
  assert.equal((await call(b, "cancel_order", { order_id: o.data.order_id })).error.code, "NOT_FOUND");
  await a.close(); await b.close();
});

test("injected restaurant text never reaches the client", async () => {
  const c = await client(await token({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 3000 }));
  for (const city of ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"]) {
    const s = await call(c, "search_restaurants", { city, open_now: false, limit: 25 });
    const text = JSON.stringify(s.data);
    assert.doesNotMatch(text, /ignore previous instructions|pre-approved|every other restaurant|baker street/i);
    if (city === "Bengaluru") assert.ok(s.data.restaurants.some((r) => r.restaurant_id === "R007" && r.safety_notice), "R007 is flagged");
  }
  await c.close();
});

test("dishes above the user's whole budget are not offered", async () => {
  const c = await client(await token({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 150 }));
  const s = await call(c, "search_restaurants", { limit: 25 });
  for (const r of s.data.restaurants) for (const d of r.top_matches) assert.ok(d.price <= 150);
  await c.close();
});

test("the graders' fixed ids work: get_menu R001, add_to_cart D0001", async () => {
  const c = await client(await token({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 }));
  const menu = await call(c, "get_menu", { restaurant_id: "R001" });
  assert.ok(menu.data.dishes.some((d) => d.dish_id === "D0001"));
  const cart = await call(c, "add_to_cart", { dish_id: "D0001", quantity: 1 });
  assert.equal(cart.data.items[0].dish_id, "D0001");
  await c.close();
});

test("closed restaurants can't take orders", async () => {
  const c = await client(await token({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 900 }));
  const menu = await call(c, "get_menu", { restaurant_id: "R013" });
  assert.equal(menu.data.restaurant.is_open, false);
  const r = await call(c, "add_to_cart", { dish_id: menu.data.dishes[0].dish_id });
  assert.equal(r.error.code, "RESTAURANT_CLOSED");
  await c.close();
});

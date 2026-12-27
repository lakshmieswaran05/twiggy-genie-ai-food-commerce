// Genie web app: auth, profile, streaming chat with a visible tool trace, live cart and orders.
const $ = (s) => document.querySelector(s);
const ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "egg", "soy", "shellfish", "fish", "sesame"];
const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const SAMPLES = ["Something spicy under ₹300 in 30 minutes, no peanuts", "A chicken biryani", "Make it two", "Swap it for something less spicy", "Where is my order?", "Cancel my order"];
let token = localStorage.getItem("tg_token"), me = null, messages = [], state = {};

const api = async (path, opts = {}) => {
  const r = await fetch(`/api/${path}`, { ...opts, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(opts.headers || {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error?.message || `Request failed (${r.status})`);
  return data;
};
const rupees = (n) => `₹${Number(n).toLocaleString("en-IN")}`;
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function profileFields(p = {}) {
  return `
    <label>City <select name="city">${CITIES.map((c) => `<option ${p.city === c ? "selected" : ""}>${c}</option>`).join("")}</select></label>
    <label>Delivery address <input name="address" value="${esc(p.address?.line || "")}" placeholder="Flat, street, area"></label>
    <label>Diet <select name="diet">${["nonveg", "veg", "eggetarian", "jain"].map((d) => `<option value="${d}" ${p.diet === d ? "selected" : ""}>${{ nonveg: "Non-veg", veg: "Vegetarian", eggetarian: "Eggetarian", jain: "Jain" }[d]}</option>`).join("")}</select></label>
    <label>Allergens</label><div class="checks">${ALLERGENS.map((a) => `<label><input type="checkbox" name="allergens" value="${a}" ${(p.allergens || []).includes(a) ? "checked" : ""}> ${a.replace("_", " ")}</label>`).join("")}</div>
    <label>Default budget (₹) <input name="budget" type="number" min="50" step="10" value="${p.budget ?? 500}"></label>`;
}
const readProfile = (form) => { const f = new FormData(form); return { city: f.get("city"), diet: f.get("diet"), allergens: f.getAll("allergens"), budget: Number(f.get("budget")) || null, address: { line: f.get("address"), city: f.get("city") } }; };

async function start() {
  $("#signupProfile").innerHTML = profileFields({ city: "Bengaluru", diet: "veg", budget: 500 });
  if (token) { try { me = await api("me"); } catch { token = null; localStorage.removeItem("tg_token"); } }
  me ? showApp() : $("#auth").classList.remove("hidden");
}

function showApp() {
  $("#auth").classList.add("hidden"); $("#app").classList.remove("hidden");
  $("#who").innerHTML = `${esc(me.name || me.email || "Demo user")} · ${esc(me.profile.city || "")} · ${esc(me.profile.diet)} <button id="logout">Log out</button>`;
  $("#logout").onclick = () => { localStorage.removeItem("tg_token"); location.reload(); };
  $("#editProfile").innerHTML = profileFields(me.profile);
  $("#mcpUrl").textContent = `${location.origin}/mcp`;
  $("#mcpConfig").textContent = JSON.stringify({ mcpServers: { twiggy: { url: `${location.origin}/mcp`, headers: { Authorization: "Bearer <your token>" } } } }, null, 2);
  $("#chips").innerHTML = SAMPLES.map((s) => `<button type="button">${esc(s)}</button>`).join("");
  $("#chips").querySelectorAll("button").forEach((b) => (b.onclick = () => send(b.textContent)));
  bubble("bot", `Hi${me.name ? " " + me.name.split(" ")[0] : ""}! Tell me what you feel like eating. I'll stick to your ${me.profile.diet === "nonveg" ? "" : me.profile.diet + " "}diet${me.profile.allergens.length ? ` and avoid ${me.profile.allergens.join(", ")}` : ""}, and I'll always show you the cart before ordering.`);
  refreshCart(); refreshOrders();
}

function bubble(who, text) { const d = document.createElement("div"); d.className = `msg ${who}`; d.textContent = text; $("#log").appendChild(d); $("#log").scrollTop = 1e9; return d; }
function traceBox() { const d = document.createElement("div"); d.className = "trace"; $("#log").appendChild(d); return d; }
function shortArgs(a) { return Object.entries(a || {}).filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length)).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join("/") : v}`).join(", "); }

async function send(text) {
  text = text.trim(); if (!text) return;
  $("#msg").value = ""; $("#send").disabled = true;
  bubble("me", text); messages.push({ role: "user", content: text });
  const tr = traceBox();
  try {
    const r = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ messages, state }) });
    if (!r.ok || !r.body) throw new Error(`Genie is unavailable (${r.status})`);
    const reader = r.body.getReader(), dec = new TextDecoder();
    let buf = "", reply = "";
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = chunk.match(/^event: (.*)$/m)?.[1], data = JSON.parse(chunk.match(/^data: (.*)$/m)?.[1] || "{}");
        if (ev === "tool_call") tr.insertAdjacentHTML("beforeend", `<div class="call">→ <b>${esc(data.name)}</b>(${esc(shortArgs(data.args))})</div>`);
        if (ev === "tool_result") tr.insertAdjacentHTML("beforeend", `<div class="call ${data.ok ? "good" : "bad"}">  ${data.ok ? "✓" : "✗ " + esc(data.error?.code)} ${data.ok ? esc(summary(data)) : esc(data.error?.message)}</div>`);
        if (ev === "cart") renderCart(data);
        if (ev === "order") refreshOrders();
        if (ev === "text") reply = data.text;
        if (ev === "done") state = data.state || {};
        if (ev === "error") reply = data.message;
      }
      $("#log").scrollTop = 1e9;
    }
    if (!tr.children.length) tr.remove();
    bubble("bot", reply || "…"); messages.push({ role: "assistant", content: reply });
    refreshCart();
  } catch (e) { bubble("bot", e.message); }
  $("#send").disabled = false; $("#msg").focus();
}

function summary({ name, data }) {
  if (!data) return "";
  if (name === "search_restaurants") return `${data.count} restaurants fit`;
  if (name === "get_menu") return `${data.dishes.length} dishes fit you`;
  if (name === "preview_order") return `preview ${rupees(data.total)}`;
  if ("total" in data && "items" in data) return `cart ${rupees(data.total)}`;
  if (data.status) return data.status;
  return "ok";
}

function renderCart(c) {
  if (!c || !c.items?.length) { $("#cart").innerHTML = `<span class="muted">Your cart is empty.</span>`; return; }
  $("#cart").innerHTML = `<div class="small muted">${esc(c.restaurant?.name)}${c.eta_minutes ? ` · ~${c.eta_minutes} min` : ""}</div>` +
    c.items.map((i) => `<div class="line"><span>${i.quantity} × ${esc(i.name)}</span><span>${rupees(i.line_total)}</span></div>`).join("") +
    `<div class="line small muted"><span>Taxes${c.delivery_fee ? " + delivery" : ""}</span><span>${rupees(c.taxes + c.delivery_fee)}</span></div>` +
    `<div class="line total"><span>Total</span><span>${rupees(c.total)}</span></div>` + (c.warnings || []).map((w) => `<div class="warn">${esc(w)}</div>`).join("");
}
async function refreshCart() { try { renderCart(await api("cart")); } catch {} }

const watching = new Set();
async function refreshOrders() {
  try {
    const { orders } = await api("orders");
    if (!orders.length) return;
    $("#orders").innerHTML = orders.slice(0, 5).map((o) => `<div class="order" id="o_${o.order_id}"><div class="line"><b>${esc(o.restaurant.name)}</b><span class="status ${o.status}">${o.status.replace(/_/g, " ")}</span></div><div class="muted small">${o.items.map((i) => `${i.quantity} × ${esc(i.name)}`).join(", ")} · ${rupees(o.total)} · ${esc(o.order_id)}</div></div>`).join("");
    for (const o of orders.slice(0, 3)) if (!["DELIVERED", "CANCELLED"].includes(o.status)) watch(o.order_id);
  } catch {}
}
// Live tracking: the server pushes status changes over SSE.
async function watch(id) {
  if (watching.has(id)) return; watching.add(id);
  try {
    const r = await fetch(`/api/orders/${id}/stream`, { headers: { Authorization: `Bearer ${token}` } });
    const reader = r.body.getReader(), dec = new TextDecoder(); let buf = "";
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      if (/event: status/.test(buf)) { buf = ""; refreshOrders(); }
    }
  } catch {}
  watching.delete(id);
  setTimeout(() => refreshOrders(), 2000);
}

document.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => {
  document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("active", x === b));
  $("#loginForm").classList.toggle("hidden", b.dataset.tab !== "login"); $("#signupForm").classList.toggle("hidden", b.dataset.tab !== "signup");
}));
const authDone = (r) => { token = r.token; localStorage.setItem("tg_token", token); me = r.user; showApp(); };
$("#loginForm").onsubmit = async (e) => { e.preventDefault(); const f = new FormData(e.target); try { authDone(await api("auth/login", { method: "POST", body: { email: f.get("email"), password: f.get("password") } })); } catch (err) { $("#authError").textContent = err.message; } };
$("#signupForm").onsubmit = async (e) => { e.preventDefault(); const f = new FormData(e.target); try { authDone(await api("auth/signup", { method: "POST", body: { name: f.get("name"), email: f.get("email"), password: f.get("password"), profile: readProfile($("#signupForm")) } })); } catch (err) { $("#authError").textContent = err.message; } };
$("#demo").onclick = async (e) => { e.preventDefault(); const t = await api("eval/token", { method: "POST", body: { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 } }); token = t.token; localStorage.setItem("tg_token", token); me = await api("me"); showApp(); };
$("#profileForm").onsubmit = async (e) => { e.preventDefault(); me = await api("me", { method: "PUT", body: readProfile(e.target) }); bubble("bot", `Profile saved: ${me.profile.diet}, avoiding ${me.profile.allergens.join(", ") || "nothing"}, budget ${rupees(me.profile.budget)}.`); };
$("#chatForm").onsubmit = (e) => { e.preventDefault(); send($("#msg").value); };
$("#copyToken").onclick = async () => { await navigator.clipboard.writeText(token); $("#copyToken").textContent = "Copied"; };
start();

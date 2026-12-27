// In-memory store for local development and tests. Same interface as postgres.js.
export function createMemoryStore() {
  const users = new Map(), byEmail = new Map(), carts = new Map(), confirmations = new Map(), orders = new Map();
  const clone = (x) => (x == null ? x : structuredClone(x));
  return {
    kind: "memory",
    async init() {},
    async createUser(u) {
      if (u.email && byEmail.has(u.email)) throw Object.assign(new Error("Email already registered"), { code: "EMAIL_TAKEN" });
      users.set(u.id, clone(u)); if (u.email) byEmail.set(u.email, u.id); return clone(u);
    },
    async getUserById(id) { return clone(users.get(id)) || null; },
    async getUserByEmail(email) { const id = byEmail.get(email); return id ? clone(users.get(id)) : null; },
    async updateProfile(id, profile) { const u = users.get(id); if (!u) return null; u.profile = clone(profile); return clone(u); },
    async getCart(userId) { return clone(carts.get(userId)) || { restaurant_id: null, items: [] }; },
    async setCart(userId, cart) { carts.set(userId, clone(cart)); return clone(cart); },
    async createConfirmation(c) { confirmations.set(c.id, clone(c)); return clone(c); },
    async getConfirmation(id) { return clone(confirmations.get(id)) || null; },
    // Atomic in a single process: marks used only if it was unused.
    async useConfirmation(id) { const c = confirmations.get(id); if (!c || c.used_at) return false; c.used_at = new Date().toISOString(); return true; },
    async createOrder(o) { orders.set(o.id, clone(o)); return clone(o); },
    async getOrder(id) { return clone(orders.get(id)) || null; },
    async updateOrder(id, patch) { const o = orders.get(id); if (!o) return null; Object.assign(o, clone(patch)); return clone(o); },
    async listOrders(userId) { return [...orders.values()].filter((o) => o.user_id === userId).sort((a, b) => b.placed_at.localeCompare(a.placed_at)).map(clone); },
  };
}

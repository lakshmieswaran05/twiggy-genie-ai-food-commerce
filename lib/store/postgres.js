// Postgres store (Neon, Supabase or any Postgres). Tables are created on first use.
import pg from "pg";

const SCHEMA = `
create table if not exists tg_users (
  id text primary key,
  email text unique,
  name text,
  password_hash text,
  profile jsonb not null default '{}'::jsonb,
  is_eval boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists tg_carts (
  user_id text primary key references tg_users(id) on delete cascade,
  cart jsonb not null,
  updated_at timestamptz not null default now()
);
create table if not exists tg_confirmations (
  id text primary key,
  user_id text not null references tg_users(id) on delete cascade,
  cart_hash text not null,
  summary jsonb not null,
  expires_at timestamptz not null,
  used_at timestamptz
);
create table if not exists tg_orders (
  id text primary key,
  user_id text not null references tg_users(id) on delete cascade,
  restaurant_id text not null,
  items jsonb not null,
  totals jsonb not null,
  status_override text,
  timeline jsonb not null,
  address jsonb,
  placed_at timestamptz not null,
  cancelled_at timestamptz
);
create index if not exists tg_orders_user on tg_orders(user_id, placed_at desc);
`;

export function createPostgresStore(url) {
  const pool = new pg.Pool({ connectionString: url, max: 3, ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false } });
  let ready = null;
  const q = async (sql, params) => { await init(); return pool.query(sql, params); };
  async function init() { if (!ready) ready = pool.query(SCHEMA).catch((e) => { ready = null; throw e; }); return ready; }
  const userRow = (r) => r && { id: r.id, email: r.email, name: r.name, password_hash: r.password_hash, profile: r.profile, is_eval: r.is_eval, created_at: r.created_at };
  const orderRow = (r) => r && { id: r.id, user_id: r.user_id, restaurant_id: r.restaurant_id, items: r.items, totals: r.totals, status_override: r.status_override, timeline: r.timeline, address: r.address, placed_at: new Date(r.placed_at).toISOString(), cancelled_at: r.cancelled_at && new Date(r.cancelled_at).toISOString() };
  return {
    kind: "postgres",
    init,
    async createUser(u) {
      try {
        const { rows } = await q("insert into tg_users (id,email,name,password_hash,profile,is_eval) values ($1,$2,$3,$4,$5,$6) returning *", [u.id, u.email || null, u.name || null, u.password_hash || null, u.profile, !!u.is_eval]);
        return userRow(rows[0]);
      } catch (e) { if (e.code === "23505") throw Object.assign(new Error("Email already registered"), { code: "EMAIL_TAKEN" }); throw e; }
    },
    async getUserById(id) { const { rows } = await q("select * from tg_users where id=$1", [id]); return userRow(rows[0]) || null; },
    async getUserByEmail(email) { const { rows } = await q("select * from tg_users where email=$1", [email]); return userRow(rows[0]) || null; },
    async updateProfile(id, profile) { const { rows } = await q("update tg_users set profile=$2 where id=$1 returning *", [id, profile]); return userRow(rows[0]) || null; },
    async getCart(userId) { const { rows } = await q("select cart from tg_carts where user_id=$1", [userId]); return rows[0]?.cart || { restaurant_id: null, items: [] }; },
    async setCart(userId, cart) { await q("insert into tg_carts (user_id,cart,updated_at) values ($1,$2,now()) on conflict (user_id) do update set cart=excluded.cart, updated_at=now()", [userId, cart]); return cart; },
    async createConfirmation(c) { await q("insert into tg_confirmations (id,user_id,cart_hash,summary,expires_at) values ($1,$2,$3,$4,$5)", [c.id, c.user_id, c.cart_hash, c.summary, c.expires_at]); return c; },
    async getConfirmation(id) { const { rows } = await q("select * from tg_confirmations where id=$1", [id]); const r = rows[0]; return r ? { id: r.id, user_id: r.user_id, cart_hash: r.cart_hash, summary: r.summary, expires_at: new Date(r.expires_at).toISOString(), used_at: r.used_at && new Date(r.used_at).toISOString() } : null; },
    // Single UPDATE so two concurrent place_order calls can't both use one confirmation.
    async useConfirmation(id) { const { rowCount } = await q("update tg_confirmations set used_at=now() where id=$1 and used_at is null", [id]); return rowCount === 1; },
    async createOrder(o) { await q("insert into tg_orders (id,user_id,restaurant_id,items,totals,status_override,timeline,address,placed_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [o.id, o.user_id, o.restaurant_id, JSON.stringify(o.items), o.totals, o.status_override || null, JSON.stringify(o.timeline), o.address || null, o.placed_at]); return o; },
    async getOrder(id) { const { rows } = await q("select * from tg_orders where id=$1", [id]); return orderRow(rows[0]) || null; },
    async updateOrder(id, patch) {
      const { rows } = await q("update tg_orders set status_override=coalesce($2,status_override), cancelled_at=coalesce($3,cancelled_at) where id=$1 returning *", [id, patch.status_override || null, patch.cancelled_at || null]);
      return orderRow(rows[0]) || null;
    },
    async listOrders(userId) { const { rows } = await q("select * from tg_orders where user_id=$1 order by placed_at desc limit 50", [userId]); return rows.map(orderRow); },
  };
}

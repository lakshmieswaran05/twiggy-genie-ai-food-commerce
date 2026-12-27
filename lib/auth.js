// Passwords are hashed with scrypt. Tokens are HMAC-signed and carry only the user id;
// every request re-reads the user, so a token can never act for another user.
import { scryptSync, randomBytes, timingSafeEqual, createHmac, randomUUID, createHash } from "node:crypto";

const DEV_SECRET = "dev-only-secret-change-me";
// AUTH_SECRET signs tokens. If it isn't set, a secret is derived from the private
// database URL, so a deployment is never left on the public development secret.
function secret() {
  if (process.env.AUTH_SECRET) return process.env.AUTH_SECRET;
  const db = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (db) return createHash("sha256").update(`twiggy-token-secret:${db}`).digest("hex");
  return DEV_SECRET;
}

export function hashPassword(pw) {
  const salt = randomBytes(16).toString("hex");
  return `scrypt:${salt}:${scryptSync(String(pw), salt, 32).toString("hex")}`;
}
export function verifyPassword(pw, stored) {
  const [, salt, hex] = String(stored || "").split(":");
  if (!salt || !hex) return false;
  const a = scryptSync(String(pw), salt, 32), b = Buffer.from(hex, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

const b64 = (s) => Buffer.from(s).toString("base64url");
export function issueToken(userId, ttlDays = 30) {
  const payload = b64(JSON.stringify({ uid: userId, exp: Date.now() + ttlDays * 86400000, n: randomUUID().slice(0, 8) }));
  const sig = createHmac("sha256", secret()).update(payload).digest("base64url");
  return `tg_${payload}.${sig}`;
}
export function verifyToken(token) {
  const m = String(token || "").match(/^tg_([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/);
  if (!m) return null;
  const expect = createHmac("sha256", secret()).update(m[1]).digest("base64url");
  if (expect.length !== m[2].length || !timingSafeEqual(Buffer.from(expect), Buffer.from(m[2]))) return null;
  try { const p = JSON.parse(Buffer.from(m[1], "base64url").toString()); return p.exp > Date.now() ? p.uid : null; } catch { return null; }
}
export function bearer(req) {
  const h = req.headers?.authorization || req.headers?.Authorization || "";
  const m = String(h).match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}
export const newId = (prefix) => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 12)}`;

import { createMemoryStore } from "./memory.js";
import { createPostgresStore } from "./postgres.js";

let store = null;
export function getStore(env = process.env) {
  if (store) return store;
  const url = env.DATABASE_URL || env.POSTGRES_URL;
  store = url ? createPostgresStore(url) : createMemoryStore();
  if (!url && env.VERCEL) console.warn("DATABASE_URL is not set: using in-memory storage, which does not persist between serverless calls.");
  return store;
}
export function setStore(s) { store = s; }

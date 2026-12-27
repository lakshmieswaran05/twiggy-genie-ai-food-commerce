// Vercel function for every /api/* route except /api/mcp (see vercel.json rewrites).
import { handleApi } from "../lib/http.js";

export default async function handler(req, res) {
  const url = new URL(req.url, "http://x");
  const path = url.searchParams.get("__path") ?? url.pathname.replace(/^\/api\/?/, "");
  url.searchParams.delete("__path");
  req.url = `/api/${path}${url.search}`;
  return handleApi(req, res, path);
}

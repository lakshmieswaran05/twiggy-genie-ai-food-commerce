// Vercel function for the remote MCP endpoint (/mcp is rewritten here).
import { handleMcp } from "../lib/mcp.js";

export default async function handler(req, res) {
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = undefined; } }
  return handleMcp(req, res, body);
}

export const config = { maxDuration: 30 };

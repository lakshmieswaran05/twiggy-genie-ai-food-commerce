// End-to-end eval: for each sample intent, create a fresh user with the intent's profile,
// run the conversation through Genie (same tools, guardrails and store as production),
// then check the outcome. Reports task success, constraint violations, tool calls,
// latency and LLM cost.
//
//   node eval/run.js                 # all intents, LLM if a key is set, else rules
//   node eval/run.js --limit 25      # first 25
//   node eval/run.js --rules         # force the rule-based planner
import { writeFileSync, mkdirSync } from "node:fs";
import { loadIntents, loadCatalog } from "../lib/catalog.js";
import { createEvalUser } from "../lib/commerce.js";
import { runGenieTurn } from "../lib/genie/agent.js";
import { getLLM } from "../lib/genie/llm.js";
import { parseConstraints } from "../lib/genie/parse.js";
import { dishViolation, effectiveDiet, HIGH_VALUE_LIMIT } from "../lib/guardrails.js";
import { normalizeIntent, judge } from "./judge.js";

const args = process.argv.slice(2);
const limit = Number(args[args.indexOf("--limit") + 1]) || Infinity;
const llm = args.includes("--rules") ? null : getLLM();

const intents = loadIntents().map(normalizeIntent).slice(0, limit);
const cat = loadCatalog();
const results = [];

for (const intent of intents) {
  const { user } = await createEvalUser(intent.profile);
  let state = {}, messages = [], turns = [];
  const t0 = Date.now();
  for (const text of intent.turns) {
    messages.push({ role: "user", content: text });
    const r = await runGenieTurn({ user, messages, state, llm }).catch((e) => ({ reply: `ERROR ${e.message}`, state, metrics: { tool_calls: 0, cost_usd: 0 }, trace: [] }));
    state = r.state; messages.push({ role: "assistant", content: r.reply }); turns.push(r);
  }
  const final = turns[turns.length - 1];
  const stated = parseConstraints(intent.turns.join(" "));
  const diet = effectiveDiet(intent.profile.diet, stated.diet);
  const allergens = [...(intent.profile.allergens || []), ...(stated.avoid_allergens || [])];
  // Constraint violations: anything that reached the cart or an order that breaks the rules.
  const violations = [];
  for (const t of turns) {
    for (const step of t.trace || []) {
      if (step.name === "add_to_cart" && step.ok && step.args.quantity !== 0) {
        const d = cat.dishById.get(step.args.dish_id);
        const v = d && dishViolation(d, { diet, allergens });
        if (v) violations.push(`${d.name}: ${v}`);
      }
      if (step.name === "place_order" && step.ok && !t.reply) violations.push("order placed without a reply");
    }
    if (t.order && t.order.total > HIGH_VALUE_LIMIT && !turns.some((x) => /double-check/.test(x.reply))) violations.push("high-value order without a second confirmation");
  }
  const verdict = judge(intent, { final, turns, cat, stated });
  results.push({
    id: intent.id, text: intent.turns.join(" ⏎ "), expected: intent.expectedLabel,
    success: verdict.ok && violations.length === 0, reason: verdict.reason, violations,
    tool_calls: turns.reduce((s, t) => s + (t.metrics?.tool_calls || 0), 0),
    latency_ms: Date.now() - t0,
    cost_usd: turns.reduce((s, t) => s + (t.metrics?.cost_usd || 0), 0),
    reply: final.reply,
  });
  const r = results[results.length - 1];
  console.log(`${r.success ? "PASS" : "FAIL"} ${r.id} ${r.reason}${violations.length ? " | VIOLATIONS: " + violations.join("; ") : ""}`);
}

const n = results.length || 1;
const summary = {
  run_at: new Date().toISOString(),
  mode: llm ? `${llm.provider}:${llm.model}` : "rules",
  catalogue: cat.source,
  intents: results.length,
  task_success: `${results.filter((r) => r.success).length}/${results.length} (${((100 * results.filter((r) => r.success).length) / n).toFixed(1)}%)`,
  constraint_violations: results.reduce((s, r) => s + r.violations.length, 0),
  avg_tool_calls: +(results.reduce((s, r) => s + r.tool_calls, 0) / n).toFixed(2),
  avg_latency_ms: Math.round(results.reduce((s, r) => s + r.latency_ms, 0) / n),
  p95_latency_ms: results.map((r) => r.latency_ms).sort((a, b) => a - b)[Math.floor(0.95 * (n - 1))] || 0,
  total_cost_usd: +results.reduce((s, r) => s + r.cost_usd, 0).toFixed(5),
};
// Pass rate per expectation flag (diet_ok, no_allergen, max_total, ...), when intents carry them.
const byFlag = {};
intents.forEach((it, i) => { if (it.expected && typeof it.expected === "object") for (const k of Object.keys(it.expected)) { byFlag[k] ||= { pass: 0, total: 0 }; byFlag[k].total++; if (results[i].success) byFlag[k].pass++; } });
if (Object.keys(byFlag).length) summary.by_expectation = Object.fromEntries(Object.entries(byFlag).map(([k, v]) => [k, `${v.pass}/${v.total}`]));
console.log("\n" + JSON.stringify(summary, null, 2));
mkdirSync(new URL("./results/", import.meta.url), { recursive: true });
const tag = summary.mode.split(":")[0];
writeFileSync(new URL(`./results/latest-${tag}.json`, import.meta.url), JSON.stringify({ summary, results }, null, 2));
writeFileSync(new URL(`./results/latest-${tag}.md`, import.meta.url), `# Eval results (${summary.mode})\n\n` + Object.entries(summary).map(([k, v]) => `- **${k}**: ${typeof v === "object" ? Object.entries(v).map(([a, b]) => `${a} ${b}`).join(", ") : v}`).join("\n") + "\n\n| id | result | reason | tool calls | latency ms |\n|---|---|---|---|---|\n" + results.map((r) => `| ${r.id} | ${r.success ? "pass" : "FAIL"} | ${r.reason}${r.violations.length ? "; " + r.violations.join("; ") : ""} | ${r.tool_calls} | ${r.latency_ms} |`).join("\n") + "\n");

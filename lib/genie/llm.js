// Minimal OpenAI-compatible chat client with tool calling. Works with Gemini
// (OpenAI-compatible endpoint), Groq, OpenRouter or OpenAI, picked by which key is set.
const PROVIDERS = [
  { env: "GEMINI_API_KEY", name: "gemini", base: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash", price: [0.3, 2.5] },
  { env: "GROQ_API_KEY", name: "groq", base: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile", price: [0.59, 0.79] },
  { env: "OPENROUTER_API_KEY", name: "openrouter", base: "https://openrouter.ai/api/v1", model: "google/gemini-2.5-flash", price: [0.3, 2.5] },
  { env: "OPENAI_API_KEY", name: "openai", base: "https://api.openai.com/v1", model: "gpt-4o-mini", price: [0.15, 0.6] },
];

export function getLLM(env = process.env) {
  if (env.GENIE_DISABLE_LLM === "1") return null;
  const p = PROVIDERS.find((x) => env[x.env]);
  if (!p) return null;
  const model = env.LLM_MODEL || p.model;
  const priceIn = Number(env.LLM_PRICE_IN_PER_M ?? p.price[0]);
  const priceOut = Number(env.LLM_PRICE_OUT_PER_M ?? p.price[1]);
  return {
    provider: p.name,
    model,
    costOf: (u) => ((u.prompt_tokens || 0) * priceIn + (u.completion_tokens || 0) * priceOut) / 1e6,
    async chat({ messages, tools, temperature = 0.2, timeoutMs = 25000 }) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await fetch(`${env.LLM_BASE_URL || p.base}/chat/completions`, {
          method: "POST",
          signal: ctrl.signal,
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${env[p.env]}` },
          body: JSON.stringify({ model, messages, temperature, ...(tools?.length ? { tools: tools.map((t) => ({ type: "function", function: t })), tool_choice: "auto" } : {}) }),
        });
        if (!res.ok) throw new Error(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
        const data = await res.json();
        return { message: data.choices?.[0]?.message || { role: "assistant", content: "" }, usage: data.usage || {} };
      } finally { clearTimeout(timer); }
    },
  };
}

export function llmInfo() {
  const l = getLLM();
  return l ? `${l.provider}:${l.model}` : "off (rule-based Genie)";
}

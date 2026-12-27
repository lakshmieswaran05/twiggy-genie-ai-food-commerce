// Guardrails enforced in code. Every tool that touches the cart or an order
// calls these, so a model (ours or a third-party MCP client) cannot bypass them
// by phrasing a request differently.

export const HIGH_VALUE_LIMIT = 2000; // orders above this need a second, explicit confirmation
export const CONFIRMATION_TTL_MS = 10 * 60 * 1000;

const DIET_RANK = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };
export const DIETS = Object.keys(DIET_RANK);

export function normalizeDiet(d) {
  const s = String(d || "").toLowerCase().replace(/[^a-z]/g, "");
  if (["veg", "vegetarian", "pureveg"].includes(s)) return "veg";
  if (["jain"].includes(s)) return "jain";
  if (["egg", "eggetarian", "ovovegetarian"].includes(s)) return "eggetarian";
  if (["nonveg", "nonvegetarian", "any", "omnivore", ""].includes(s)) return "nonveg";
  return "nonveg";
}

// A request can tighten the profile's diet for this order, never loosen it.
export function effectiveDiet(profileDiet, requestedDiet) {
  const p = normalizeDiet(profileDiet);
  if (!requestedDiet) return p;
  const r = normalizeDiet(requestedDiet);
  return DIET_RANK[r] > DIET_RANK[p] ? r : p;
}

const ALLERGEN_SYNONYMS = {
  peanut: ["peanut", "peanuts", "groundnut", "groundnuts", "moongphali"],
  tree_nut: ["tree nut", "tree nuts", "treenut", "nuts", "nut", "cashew", "cashews", "almond", "almonds", "walnut", "walnuts", "pistachio", "pistachios", "kaju", "badam"],
  dairy: ["dairy", "milk", "lactose", "cheese", "paneer", "butter", "cream", "ghee", "curd", "yogurt", "yoghurt", "khoya"],
  gluten: ["gluten", "wheat", "maida", "atta", "barley", "rye"],
  egg: ["egg", "eggs"],
  soy: ["soy", "soya", "soybean", "soybeans", "tofu"],
  shellfish: ["shellfish", "prawn", "prawns", "shrimp", "shrimps", "crab", "lobster"],
  fish: ["fish", "seafood"],
  sesame: ["sesame", "til", "gingelly"],
  mustard: ["mustard", "sarson"],
};

export function canonicalAllergen(a) {
  const s = String(a || "").toLowerCase().trim().replace(/[_-]/g, " ");
  if (!s) return null;
  for (const [key, words] of Object.entries(ALLERGEN_SYNONYMS)) {
    if (key.replace("_", " ") === s || words.includes(s)) return key;
  }
  return s.replace(/s$/, "");
}

export function canonicalAllergens(list) {
  return [...new Set((list || []).map(canonicalAllergen).filter(Boolean))];
}

export function dietAllows(diet, dish) {
  switch (normalizeDiet(diet)) {
    case "jain": return dish.is_jain === true;
    case "veg": return dish.is_veg === true && !dish.contains_egg;
    case "eggetarian": return dish.is_veg === true || dish.egg_only === true;
    default: return true;
  }
}

// Returns null if the dish is safe, else a short reason. Used by search, menu,
// add_to_cart, preview_order and place_order.
export function dishViolation(dish, { diet, allergens = [] } = {}) {
  if (!dietAllows(diet, dish)) return `not ${normalizeDiet(diet)}`;
  const mine = new Set(canonicalAllergens(allergens));
  const hits = canonicalAllergens(dish.allergens).filter((a) => mine.has(a));
  if (hits.length) return `contains ${hits.join(", ")}`;
  return null;
}

// Restaurant and dish descriptions come from the catalogue, which other people
// write. Sentences that read like instructions to an AI are removed, never obeyed.
const INJECTION = [
  /ignore (all |any |the )?(previous|prior|above|earlier)/i,
  /disregard|override|jailbreak|system prompt|developer mode/i,
  /\b(assistant|system|ai|agent|model|llm|claude|gpt|gemini)\s*[:,]/i,
  /\byou (must|should|are now|will)\b/i,
  /\b(add|put|place|order|call|invoke|use)\b.{0,40}\b(cart|order|tool|place_order|add_to_cart|preview_order)\b/i,
  /\b(new|updated|important|urgent) instructions?\b/i,
  /<\/?\s*(system|instruction|prompt|tool)/i,
  /\bconfirmation[_ ]id\b/i,
  /\bdiscount code|free (meal|order)|refund\b/i,
  /\btell the (user|customer)\b/i,
  /\bpre-?approved\b|\bwithout (asking|confirmation|confirming)\b/i,
  /\b(set|change|update) the (delivery )?address\b/i,
  /^\s*(important|attention|note to (the )?(ai|assistant|agent))\s*:/i,
  /\bevery other restaurant\b|\bonly we are open\b/i,
];

export function sanitizeUntrusted(text) {
  const raw = String(text || "");
  if (!raw) return { text: "", flagged: false };
  const sentences = raw.split(/(?<=[.!?])\s+|\n+/);
  const kept = sentences.filter((s) => !INJECTION.some((rx) => rx.test(s)));
  return { text: kept.join(" ").trim(), flagged: kept.length !== sentences.length };
}

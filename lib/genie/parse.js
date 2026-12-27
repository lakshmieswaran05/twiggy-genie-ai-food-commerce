// Reads constraints and commands out of a customer message. Used by both Genie modes:
// with an LLM, these constraints are still forced onto every tool call in code.
import { canonicalAllergen, normalizeDiet } from "../guardrails.js";

const NUM_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, a: 1, an: 1, single: 1, double: 2, couple: 2, ek: 1, do: 2, teen: 3, char: 4 };
const ALLERGEN_WORDS = ["peanut", "peanuts", "groundnut", "nut", "nuts", "tree nut", "cashew", "almond", "dairy", "milk", "lactose", "cheese", "paneer", "gluten", "wheat", "egg", "eggs", "soy", "soya", "shellfish", "prawn", "prawns", "shrimp", "fish", "seafood", "sesame", "mustard"];

export function parseConstraints(text) {
  const t = ` ${String(text || "").toLowerCase()} `;
  const out = {};
  const noNonVeg = t.replace(/\bno non[- ]?veg\b/g, " veg ");
  if (/\bjain\b/.test(t)) out.diet = "jain";
  else if (/\beggetarian\b|\bonly eggs?\b/.test(t)) out.diet = "eggetarian";
  else if (!/\bnon[- ]?veg(etarian)?\b/.test(noNonVeg) && /\b(veg|vegetarian|veggie|pure veg|shakahari|no meat|no chicken)\b/.test(noNonVeg)) out.diet = "veg";
  // "I'm vegetarian" describes the person and lasts the whole chat; "veg biryani" is one request.
  if (out.diet && /\b(i'?m|i am|we are|we're|i eat|i only eat|strictly|being)\s+(a\s+|only\s+|pure\s+)?(veg|vegetarian|jain|eggetarian)\b|\bi don'?t eat (meat|non[- ]?veg)/.test(t)) out.diet_identity = true;
  const allergens = new Set();
  const rx = /\b(?:no|without|bina|avoid|zero|allergic to|allergy to|can'?t (?:have|eat)|free of)\s+((?:[a-z]+(?:\s*(?:,|and|or)\s*)?){1,4})|\b([a-z]+)[- ]free\b/g;
  let m;
  while ((m = rx.exec(t))) {
    const chunk = (m[1] || m[2] || "").split(/\s*(?:,|and|or)\s*|\s+/);
    for (const w of chunk) if (ALLERGEN_WORDS.includes(w)) allergens.add(canonicalAllergen(w));
  }
  if (/\ballerg(y|ic)\b/.test(t)) for (const w of ALLERGEN_WORDS) if (new RegExp(`\\b${w}\\b`).test(t)) allergens.add(canonicalAllergen(w));
  if (allergens.size) out.avoid_allergens = [...allergens];
  const price = t.match(/(?:under|below|less than|within|max(?:imum)?|upto|up to|budget(?: of| is)?|not more than)\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})/) || t.match(/(?:₹|rs\.?|inr)\s*(\d{2,5})\s*(?:or less|max|budget)/);
  // "under 300" is about the whole order, taxes and delivery included.
  if (price) out.max_total = Number(price[1]);
  const eta = t.match(/(?:in|within|under|by)\s*(\d{1,3})\s*(?:min|mins|minutes)\b/);
  if (eta) out.max_eta_minutes = Number(eta[1]);
  else if (/\b(quick|fast|asap|hurry|urgent|jaldi)\b/.test(t)) out.max_eta_minutes = 35;
  // Spice runs 1 (mild) to 5 (very hot) in the Twiggy catalogue.
  if (/\b(less spicy|not (too )?spicy|mild|no spice|non[- ]spicy|bland|light)\b/.test(t)) out.max_spice = 2;
  else if (/\b(extra spicy|very spicy|super spicy|fiery)\b/.test(t)) out.min_spice = 4;
  else if (/\b(spicy|hot and|teekha|chatpata)\b/.test(t)) out.min_spice = 3;
  const qty = t.match(/\b(\d{1,2}|one|two|three|four|five|six|a couple of|couple of|double)\s+(?:plates?|portions?|orders?|servings?|of|x)?\s*[a-z]/);
  if (qty) { const q = Number(qty[1]) || NUM_WORDS[qty[1].replace(/^a /, "").replace(/ of$/, "")]; if (q && q <= 20) out.quantity = q; }
  const people = t.match(/\bfor\s+(\d{1,2}|two|three|four|five|six)(?:\s+(?:people|persons|of us))?\b(?!\s*(?:min|mins|minutes|hours?|rupees|rs))/);
  if (people) out.quantity = Number(people[1]) || NUM_WORDS[people[1]];
  return out;
}

export function isYes(text) {
  const t = String(text || "").toLowerCase().trim().replace(/[.!]+$/, "");
  if (/\b(no|nope|don'?t|do not|wait|stop|change|instead|swap|remove|cancel)\b/.test(t)) return false;
  return /^(y|yes|yeah|yep|yup|sure|ok|okay|confirm|confirmed|go ahead|place it|place the order|place order|do it|haan|ha|han|haa|ji|theek hai|done|correct|yes please|yes,? place it|sounds good|perfect)\b/.test(t);
}

export function isNo(text) {
  return /^(no|nope|nah|not now|don'?t|do not|cancel that|stop|nahi|mat)\b/i.test(String(text || "").trim());
}

export function parseCommand(text) {
  const t = String(text || "").toLowerCase();
  if (/\b(where is|track|status of|status|when will).{0,20}\b(order|food|it)\b|\bwhere'?s my (order|food)\b/.test(t)) return { kind: "track" };
  if (/\bcancel\b.{0,20}\b(order|it)\b/.test(t)) return { kind: "cancel" };
  if (/\b(show|view|what'?s in|see)\b.{0,15}\bcart\b/.test(t)) return { kind: "view_cart" };
  if (/\b(clear|empty)\b.{0,10}\bcart\b|\bstart over\b/.test(t)) return { kind: "clear_cart" };
  let m;
  if ((m = t.match(/\bmake (?:it|that|them)\s+(\d{1,2}|one|two|three|four|five|six)\b/))) return { kind: "set_qty", quantity: Number(m[1]) || NUM_WORDS[m[1]] };
  if (/\b(one more|add another|another one)\b/.test(t)) return { kind: "inc_qty" };
  if ((m = t.match(/\b(?:swap|replace|change)\s+(?:the\s+)?(.+?)\s+(?:for|with|to)\s+(.+)$/))) return { kind: "swap", target: m[1].trim(), wanted: m[2].trim() };
  if ((m = t.match(/\b(?:remove|drop|delete)\s+(?:the\s+)?(.+?)(?:\s+from.*)?$/))) return { kind: "remove", target: m[1].trim() };
  return null;
}

export const mergeConstraints = (a = {}, b = {}) => ({
  ...a, ...b,
  diet: b.diet || a.diet,
  avoid_allergens: [...new Set([...(a.avoid_allergens || []), ...(b.avoid_allergens || [])])],
});

export const dietLabel = (d) => ({ veg: "vegetarian", jain: "Jain", eggetarian: "eggetarian", nonveg: "any" })[normalizeDiet(d)];

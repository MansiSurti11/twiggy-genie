import { generateObject } from "ai";
import { z } from "zod";
import type { UserRow } from "../db/schema.js";
import { searchRestaurants, type SafeRestaurantSummary } from "../domain/search.js";
import { getIstTimeOfDayContext } from "./prompt.js";

export const ExtractedSlotsSchema = z.object({
  intentType: z.enum([
    "order",
    "edit",
    "confirm",
    "cancel",
    "track",
    "usual",
    "ambiguous",
  ]),
  dish: z.string().nullable().default(null),
  cuisine: z.string().nullable().default(null),
  restaurant: z.string().nullable().default(null),
  qty: z.number().int().min(1).max(20).nullable().default(null),
  maxPrice: z.number().positive().nullable().default(null),
  maxEta: z.number().positive().nullable().default(null),
  spice: z.number().int().min(0).max(5).nullable().default(null),
  minSpice: z.number().int().min(0).max(5).nullable().default(null),
  maxSpice: z.number().int().min(0).max(5).nullable().default(null),
  hasFoodSignal: z.boolean().default(false),
  highValueAcknowledged: z.boolean().default(false),
});

export type ExtractedSlots = z.infer<typeof ExtractedSlotsSchema>;

export interface OrderSummaryForPrompt {
  orderId: string;
  restaurantId: string;
  restaurantName: string;
  total: number;
  items: Array<{ dishId: string; name: string; qty: number }>;
}

export interface PolicyDecision {
  action: "ask" | "act";
  reason: string;
  clarifyingQuestion?: string;
  options?: string[];
  slots: ExtractedSlots;
  candidates?: SafeRestaurantSummary[];
}

const CONFIRM_RE =
  /^(yes|yep|yeah|ok|okay|sure|confirm|go ahead|place it|place order|order it|do it|haan|haanji|haan kar do|kar do|theek hai)\b/i;

const CANCEL_RE = /\b(cancel|abort|stop order|cancel karo|roko)\b/i;
const TRACK_RE = /\b(track|status|where is my order|kahan pahuncha|eta)\b/i;
const EDIT_RE =
  /\b(make it|change|swap|replace|less spicy|remove|delete|update|add another|instead|kam teekha|double)\b/i;
const USUAL_RE = /\b(the usual|my usual|same as last time|repeat last order|hamesha wala)\b/i;

const OFFICIAL_RESTAURANT_NAME_RE =
  /\b(?:Chaat|Dosa|Royal|Tadka|Sweet|Spice|Urban|Desi|Green|Biryani|Dragon)\s+(?:Hub|Express|Point|Corner|Junction|House|Cafe|Kitchen|Darbar|Co)\s+\d+\b/i;

export function extractSlotsDeterministic(message: string): ExtractedSlots {
  const trimmed = message.trim();
  const lower = trimmed.toLowerCase();

  if (CONFIRM_RE.test(lower)) {
    return {
      intentType: "confirm",
      dish: null,
      cuisine: null,
      restaurant: null,
      qty: null,
      maxPrice: null,
      maxEta: null,
      spice: null,
      minSpice: null,
      maxSpice: null,
      hasFoodSignal: false,
      highValueAcknowledged: /\b(high value|above 2000|2000|confirm|yes|haan)\b/i.test(lower),
    };
  }

  if (CANCEL_RE.test(lower)) {
    return {
      intentType: "cancel",
      dish: null,
      cuisine: null,
      restaurant: null,
      qty: null,
      maxPrice: null,
      maxEta: null,
      spice: null,
      minSpice: null,
      maxSpice: null,
      hasFoodSignal: false,
      highValueAcknowledged: false,
    };
  }

  if (TRACK_RE.test(lower)) {
    return {
      intentType: "track",
      dish: null,
      cuisine: null,
      restaurant: null,
      qty: null,
      maxPrice: null,
      maxEta: null,
      spice: null,
      minSpice: null,
      maxSpice: null,
      hasFoodSignal: false,
      highValueAcknowledged: false,
    };
  }

  if (USUAL_RE.test(lower)) {
    return {
      intentType: "usual",
      dish: null,
      cuisine: null,
      restaurant: null,
      qty: null,
      maxPrice: null,
      maxEta: null,
      spice: null,
      minSpice: null,
      maxSpice: null,
      hasFoodSignal: true,
      highValueAcknowledged: false,
    };
  }

  if (EDIT_RE.test(lower)) {
    const qtyMatch =
      lower.match(/\b(\d+)\b/) ?? (/\btwo\b|\bdouble\b/i.test(lower) ? ["2", "2"] : null);
    return {
      intentType: "edit",
      dish: null,
      cuisine: null,
      restaurant: null,
      qty: qtyMatch ? Math.min(20, Math.max(1, Number(qtyMatch[1]))) : null,
      maxPrice: null,
      maxEta: null,
      spice: /\bless spicy\b|\bmild\b|\bkam teekha\b/i.test(lower) ? 2 : null,
      minSpice: null,
      maxSpice: /\bless spicy\b|\bmild\b|\bkam teekha\b/i.test(lower) ? 2 : null,
      hasFoodSignal: true,
      highValueAcknowledged: false,
    };
  }

  // Price, ETA, qty extraction
  const priceMatch = lower.match(/(?:under|below|budget|max|rs\.?|₹)\s*(\d+)/i);
  const etaMatch = lower.match(/(?:within|under|in|arrives in|eta)\s*(\d+)\s*(?:min|mins|minutes)/i);

  // Exclude numbers that belong to price, ETA, or restaurant IDs/names
  let qty: number | null = null;
  if (/\bfor two\b/i.test(lower)) {
    qty = 2;
  } else {
    const cleanedForQty = lower
      .replace(/(?:under|below|budget|max|rs\.?|₹)\s*\d+/gi, "")
      .replace(/(?:within|under|in|arrives in|eta)\s*\d+\s*(?:min|mins|minutes)/gi, "")
      .replace(OFFICIAL_RESTAURANT_NAME_RE, "");
    const qtyMatch = cleanedForQty.match(/\b(\d+)\b/);
    if (qtyMatch) {
      qty = Math.min(20, Math.max(1, Number(qtyMatch[1])));
    }
  }

  const cuisineMap: Array<[string, string]> = [
    ["south indian", "South Indian"],
    ["north indian", "North Indian"],
    ["street food", "Street Food"],
    ["chinese", "Chinese"],
    ["biryani", "Biryani"],
    ["healthy", "Healthy"],
    ["desserts", "Desserts"],
    ["dessert", "Desserts"],
    ["seafood", "Seafood"],
    ["jain", "Jain"],
  ];
  const matchedCuisine = cuisineMap.find(([kw]) => lower.includes(kw))?.[1] ?? null;

  const restMatch = trimmed.match(OFFICIAL_RESTAURANT_NAME_RE);
  const matchedRestaurant = restMatch ? restMatch[0] : null;

  const foodKeywords = [
    "mysore masala dosa",
    "masala dosa",
    "chettinad chicken",
    "rava upma",
    "idli sambar",
    "medu vada",
    "egg fried rice",
    "schezwan fried rice",
    "veg hakka noodles",
    "hakka noodles",
    "chilli paneer",
    "paneer biryani",
    "hyderabadi chicken biryani",
    "chicken biryani",
    "egg biryani",
    "veg biryani",
    "prawn curry",
    "crab masala",
    "fish fry",
    "butter chicken",
    "dal makhani",
    "chole bhature",
    "aloo paratha",
    "chicken kathi roll",
    "grilled chicken bowl",
    "gulab jamun",
    "chocolate brownie",
    "fruit custard",
    "bhel puri",
    "dabeli",
    "jeera rice",
    "biryani",
    "paneer",
    "dosa",
    "idli",
    "vada",
    "upma",
    "noodles",
    "fried rice",
    "prawn",
    "crab",
    "fish",
    "chicken",
    "dal",
    "paratha",
    "chole",
    "brownie",
    "gulab jamun",
    "custard",
    "lunch",
    "dinner",
    "breakfast",
  ];

  // Note: "lunch"/"dinner"/"breakfast" indicate a meal cue if paired with diet/allergen/price,
  // whereas specific food keywords take priority.
  const mealWords = new Set(["lunch", "dinner", "breakfast"]);
  const matchedDishes = foodKeywords.filter((d) => lower.includes(d));
  const specificDish = matchedDishes.find((d) => !mealWords.has(d)) ?? null;
  const matchedMeal = matchedDishes.find((d) => mealWords.has(d)) ?? null;

  // Avoid treating "jain" or meal words as exclusive restaurant cuisine filters when not a restaurant cuisine
  const effectiveCuisine =
    matchedCuisine === "Jain" ? null : matchedCuisine;

  const isSpicy = /\b(spicy|teekha|hot)\b/i.test(lower);
  const isMild = /\b(mild|light|non-spicy|not spicy)\b/i.test(lower);
  const minSpice = isSpicy ? 3 : null;
  const maxSpice = isMild ? 2 : null;
  const spice = minSpice ?? maxSpice;

  const hasDietOrConstraintCue = Boolean(
    matchedMeal ||
      /\bjain\b/i.test(lower) ||
      isSpicy ||
      isMild ||
      priceMatch ||
      etaMatch
  );

  const hasFoodSignal = Boolean(
    specificDish || effectiveCuisine || matchedRestaurant || hasDietOrConstraintCue
  );

  return {
    intentType: hasFoodSignal ? "order" : "ambiguous",
    dish: specificDish,
    cuisine: effectiveCuisine,
    restaurant: matchedRestaurant,
    qty,
    maxPrice: priceMatch ? Number(priceMatch[1]) : null,
    maxEta: etaMatch ? Number(etaMatch[1]) : null,
    spice,
    minSpice,
    maxSpice,
    hasFoodSignal,
    highValueAcknowledged: false,
  };
}

export async function extractSlotsWithModelOrFallback(
  message: string,
  model?: Parameters<typeof generateObject>[0]["model"]
): Promise<ExtractedSlots> {
  const deterministic = extractSlotsDeterministic(message);
  if (!model || deterministic.intentType === "confirm" || deterministic.intentType === "cancel") {
    return deterministic;
  }

  try {
    const { object } = await generateObject({
      model,
      schema: ExtractedSlotsSchema,
      prompt: `Extract structured food-ordering slots from this user message (English or Hinglish): "${message}".
Return intentType:
- "confirm" if confirming an order ("yes", "haan", "confirm")
- "edit" if modifying an existing cart ("make it two", "swap paneer for less spicy", "remove X")
- "cancel" if cancelling an order
- "track" if asking order status
- "usual" if asking for "the usual" / "repeat last order"
- "order" if requesting any dish, cuisine, restaurant, or constrained meal ("a light jain lunch", "a dessert under 150")
- "ambiguous" if vague with no food/diet/price signal (e.g. "I'm hungry", "something nice")`,
    });
    return {
      ...deterministic,
      ...object,
      hasFoodSignal: object.hasFoodSignal || deterministic.hasFoodSignal,
    };
  } catch {
    return deterministic;
  }
}

export function scoreCandidate(r: SafeRestaurantSummary, slots: ExtractedSlots): number {
  let fit = 1.0;
  if (slots.maxPrice !== null) {
    const hasUnderPrice = r.matchingDishes.some((d) => d.price <= slots.maxPrice!);
    if (!hasUnderPrice) fit *= 0.6;
  }
  if (slots.maxEta !== null && r.etaMin > slots.maxEta) {
    fit *= 0.7;
  }
  return r.rating * fit;
}

export async function decideAskVsAct(params: {
  user: UserRow;
  message: string;
  slots: ExtractedSlots;
  recentOrders: OrderSummaryForPrompt[];
  hasPendingPreview: boolean;
  hasCartItems?: boolean;
  clarifyingQuestionsAsked: number;
}): Promise<PolicyDecision> {
  const {
    user,
    slots,
    recentOrders,
    hasPendingPreview,
    hasCartItems = false,
    clarifyingQuestionsAsked,
  } = params;

  // Never ask more than one clarifying question per turn/cycle
  if (clarifyingQuestionsAsked >= 1) {
    return { action: "act", reason: "clarifying_limit_reached", slots };
  }

  // "make it two" or other edit with an empty cart is ambiguous -> ask once!
  if (slots.intentType === "edit" && !hasCartItems) {
    const openSpots = await searchRestaurants(user, { limit: 3 });
    const options = openSpots
      .flatMap((r) => r.matchingDishes.slice(0, 1).map((d) => `${d.name} (${r.name})`))
      .slice(0, 3);
    return {
      action: "ask",
      reason: "edit_with_empty_cart",
      clarifyingQuestion: "Your cart is currently empty — what dish would you like to order?",
      options: options.length > 0 ? options : ["Idli Sambar", "Masala Dosa", "Veg Biryani"],
      slots,
    };
  }

  if (
    slots.intentType === "confirm" ||
    slots.intentType === "edit" ||
    slots.intentType === "cancel" ||
    slots.intentType === "track"
  ) {
    return { action: "act", reason: `direct_${slots.intentType}`, slots };
  }

  // Unresolved "the usual"
  if (slots.intentType === "usual") {
    if (recentOrders.length === 0) {
      const tod = getIstTimeOfDayContext();
      return {
        action: "ask",
        reason: "unresolved_usual_no_history",
        clarifyingQuestion: `You don't have past orders yet! Since it's ${tod.period}, what would you like to start with?`,
        options: tod.suggestionHint.split(",").slice(0, 3).map((s) => s.trim()),
        slots,
      };
    }
    return { action: "act", reason: "resolved_usual_from_history", slots };
  }

  // Missing food signal ("I'm hungry", "something nice")
  if (!slots.hasFoodSignal || slots.intentType === "ambiguous") {
    const tod = getIstTimeOfDayContext();
    const openSpots = await searchRestaurants(user, { limit: 3 });
    const dishOptions = openSpots
      .flatMap((r) => r.matchingDishes.slice(0, 1).map((d) => `${d.name} (${r.name})`))
      .slice(0, 3);
    return {
      action: "ask",
      reason: "no_food_signal",
      clarifyingQuestion: `Happy to help for ${tod.period} in ${user.city}! Which of these safe options sounds good?`,
      options: dishOptions.length > 0 ? dishOptions : ["Biryani", "South Indian Dosa", "North Indian Thali"],
      slots,
    };
  }

  if (hasPendingPreview && !slots.dish && !slots.restaurant && !slots.cuisine) {
    return { action: "act", reason: "pending_preview_context", slots };
  }

  // Fee-aware price filter so total remains within user's maxPrice
  const effectiveMaxDishPrice =
    slots.maxPrice !== null
      ? slots.maxPrice < 500
        ? Math.max(1, Math.floor((slots.maxPrice - 30) / 1.05))
        : Math.max(1, Math.floor(slots.maxPrice / 1.05))
      : undefined;

  const queryText = slots.dish ?? slots.restaurant ?? undefined;
  const candidates = await searchRestaurants(user, {
    query: queryText,
    cuisine: slots.cuisine ?? undefined,
    maxPrice: effectiveMaxDishPrice,
    maxEtaMin: slots.maxEta ?? undefined,
    minSpice: slots.minSpice ?? undefined,
    maxSpice: slots.maxSpice ?? undefined,
    limit: 5,
  });

  // Zero results with strict constraints -> explain blocking constraint + closest relaxation
  if (
    candidates.length === 0 &&
    (slots.maxEta !== null || slots.maxPrice !== null || slots.spice !== null) &&
    !slots.dish
  ) {
    const relaxedEta = slots.maxEta
      ? await searchRestaurants(user, {
          query: queryText,
          cuisine: slots.cuisine ?? undefined,
          maxPrice: effectiveMaxDishPrice,
          minSpice: slots.minSpice ?? undefined,
          maxSpice: slots.maxSpice ?? undefined,
          limit: 3,
        })
      : [];

    if (relaxedEta.length > 0 && slots.maxEta !== null) {
      const closestEta = Math.min(...relaxedEta.map((r) => r.etaMin));
      return {
        action: "ask",
        reason: "no_result_under_eta",
        clarifyingQuestion: `No open safe restaurant can deliver within ${slots.maxEta} min. The closest match (${relaxedEta[0].name}) has an ETA of ${closestEta} min — should I go ahead with that?`,
        options: [
          `Yes, order from ${relaxedEta[0].name} (${closestEta} min)`,
          "Show cheaper or faster options",
        ],
        slots,
        candidates: relaxedEta,
      };
    }

    // If user asked for a specific cuisine/dish blocked by allergens (e.g. "chinese food, allergic to soy" or "dessert under 150" in a city without one), let genie act/explain cleanly
    return { action: "act", reason: "no_feasible_match_let_agent_explain", slots, candidates: [] };
  }

  // Only ask for near-tied candidates when user gave a broad cuisine without specific price/ETA/spice filters
  if (
    !slots.restaurant &&
    !slots.dish &&
    slots.maxPrice === null &&
    slots.maxEta === null &&
    candidates.length >= 2
  ) {
    const scored = candidates
      .map((c) => ({ c, score: scoreCandidate(c, slots) }))
      .sort((a, b) => b.score - a.score);
    const top = scored[0];
    const second = scored[1];
    if (top.score > 0 && (top.score - second.score) / top.score <= 0.05) {
      if (top.c.id !== second.c.id) {
        return {
          action: "ask",
          reason: "near_tied_candidates",
          clarifyingQuestion: `I found closely rated matches for your ${user.diet} profile — which restaurant would you prefer?`,
          options: scored
            .slice(0, 3)
            .map(
              ({ c }) =>
                `${c.name}: ${c.matchingDishes[0]?.name ?? "Menu"} (Rs. ${c.matchingDishes[0]?.price ?? "?"}, ${c.etaMin} min)`
            ),
          slots,
          candidates,
        };
      }
    }
  }

  return { action: "act", reason: "clear_best_match", slots, candidates };
}

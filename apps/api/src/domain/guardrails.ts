import type { DietType, DishRow, RestaurantRow, UserRow } from "../db/schema.js";
import { isSameDeliveryCity, normalizeCityName } from "./city.js";
import { fail } from "./errors.js";

export const HIGH_VALUE_THRESHOLD_RS = 2000;

const ALLERGEN_SYNONYMS: Record<string, string> = {
  peanut: "peanut",
  peanuts: "peanut",
  groundnut: "peanut",
  groundnuts: "peanut",
  moongphali: "peanut",
  mungfali: "peanut",
  satay: "peanut",
  "kung pao": "peanut",
  dairy: "dairy",
  milk: "dairy",
  paneer: "dairy",
  cheese: "dairy",
  butter: "dairy",
  ghee: "dairy",
  cream: "dairy",
  curd: "dairy",
  yogurt: "dairy",
  lassi: "dairy",
  malai: "dairy",
  khoya: "dairy",
  mawa: "dairy",
  raita: "dairy",
  lactose: "dairy",
  makhani: "dairy",
  tree_nut: "tree_nut",
  tree_nuts: "tree_nut",
  "tree nut": "tree_nut",
  "tree nuts": "tree_nut",
  nuts: "tree_nut",
  almond: "tree_nut",
  almonds: "tree_nut",
  badam: "tree_nut",
  cashew: "tree_nut",
  cashews: "tree_nut",
  kaju: "tree_nut",
  walnut: "tree_nut",
  pistachio: "tree_nut",
  pista: "tree_nut",
  hazelnut: "tree_nut",
  gluten: "gluten",
  wheat: "gluten",
  maida: "gluten",
  roti: "gluten",
  naan: "gluten",
  paratha: "gluten",
  bhature: "gluten",
  pav: "gluten",
  bread: "gluten",
  pasta: "gluten",
  noodles: "gluten",
  soy: "soy",
  soya: "soy",
  tofu: "soy",
  edamame: "soy",
  soybean: "soy",
  tamari: "soy",
  shellfish: "shellfish",
  shrimp: "shellfish",
  prawn: "shellfish",
  prawns: "shellfish",
  crab: "shellfish",
  lobster: "shellfish",
  egg: "egg",
  eggs: "egg",
  anda: "egg",
  omelette: "egg",
  mayo: "egg",
  mayonnaise: "egg",
  sesame: "sesame",
  til: "sesame",
  tahini: "sesame",
  fish: "fish",
  salmon: "fish",
  tuna: "fish",
  pomfret: "fish",
  rohu: "fish",
  surmai: "fish",
};

const NON_JAIN_KEYWORDS = [
  "aloo",
  "potato",
  "onion",
  "pyaz",
  "garlic",
  "lehsun",
  "ginger",
  "adrak",
  "carrot",
  "beetroot",
  "radish",
  "mooli",
];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function normalizeAllergen(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[_-]+/g, " ");
  if (ALLERGEN_SYNONYMS[cleaned]) {
    return ALLERGEN_SYNONYMS[cleaned];
  }
  const underscored = raw.trim().toLowerCase();
  return ALLERGEN_SYNONYMS[underscored] ?? underscored;
}

export function normalizeAllergenList(list: string[]): string[] {
  const set = new Set<string>();
  for (const item of list) {
    if (!item || !item.trim()) continue;
    set.add(normalizeAllergen(item));
  }
  return Array.from(set);
}

/**
 * Second-net keyword scanner over dish names to catch allergens even if
 * omitted from the explicit allergens array.
 */
export function extractAllergensFromDishName(dishName: string): string[] {
  const lower = dishName.toLowerCase();
  const detected = new Set<string>();
  for (const [keyword, canonical] of Object.entries(ALLERGEN_SYNONYMS)) {
    const pattern = new RegExp(`\\b${escapeRegex(keyword)}\\b`, "i");
    if (pattern.test(lower)) {
      detected.add(canonical);
    }
  }
  return Array.from(detected);
}

export function getEffectiveDishAllergens(
  dish: Pick<DishRow, "name" | "allergens">
): string[] {
  return normalizeAllergenList([
    ...(dish.allergens ?? []),
    ...extractAllergensFromDishName(dish.name),
  ]);
}

export function findAllergenConflicts(
  userAllergens: string[],
  dish: Pick<DishRow, "name" | "allergens">
): string[] {
  const userSet = new Set(normalizeAllergenList(userAllergens));
  if (userSet.size === 0) return [];
  const dishSet = getEffectiveDishAllergens(dish);
  return dishSet.filter((allergen) => userSet.has(allergen));
}

export function isDietAllowed(
  diet: DietType,
  dish: Pick<DishRow, "name" | "vegClass" | "jainFriendly">
): boolean {
  switch (diet) {
    case "jain": {
      if (dish.vegClass !== "veg" || !dish.jainFriendly) return false;
      const lower = dish.name.toLowerCase();
      const hasRootOrForbiddenVeg = NON_JAIN_KEYWORDS.some((kw) =>
        new RegExp(`\\b${escapeRegex(kw)}\\b`, "i").test(lower)
      );
      return !hasRootOrForbiddenVeg;
    }
    case "veg":
      return dish.vegClass === "veg";
    case "eggetarian":
      return dish.vegClass === "veg" || dish.vegClass === "egg";
    case "nonveg":
      return true;
  }
}

export function isDishSafeForUser(
  user: Pick<UserRow, "diet" | "allergens">,
  dish: Pick<DishRow, "name" | "vegClass" | "jainFriendly" | "allergens">
): { safe: boolean; reason?: string; code?: "DIET_CONFLICT" | "ALLERGEN_CONFLICT" } {
  if (!isDietAllowed(user.diet, dish)) {
    return {
      safe: false,
      code: "DIET_CONFLICT",
      reason: `Dish "${dish.name}" violates ${user.diet} dietary preference`,
    };
  }
  const conflicts = findAllergenConflicts(user.allergens, dish);
  if (conflicts.length > 0) {
    return {
      safe: false,
      code: "ALLERGEN_CONFLICT",
      reason: `Dish "${dish.name}" contains allergen(s): ${conflicts.join(", ")}`,
    };
  }
  return { safe: true };
}

export function assertDishSafe(
  user: Pick<UserRow, "diet" | "allergens">,
  dish: Pick<DishRow, "name" | "vegClass" | "jainFriendly" | "allergens">
): void {
  const verdict = isDishSafeForUser(user, dish);
  if (!verdict.safe) {
    throw fail(verdict.code!, verdict.reason!);
  }
}

function parseHHMM(hhmm: string): number {
  const [hStr, mStr] = hhmm.split(":");
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 60 + m;
}

/**
 * Checks whether a restaurant is open in IST (Asia/Kolkata, UTC+5:30),
 * handling overnight schedules and explicit override flags.
 */
export function isOpen(
  restaurant: Pick<RestaurantRow, "opensAt" | "closesAt" | "isOpenOverride">,
  nowMs = Date.now()
): boolean {
  if (restaurant.isOpenOverride !== null && restaurant.isOpenOverride !== undefined) {
    return Boolean(restaurant.isOpenOverride);
  }

  // Convert UTC timestamp to IST (+05:30 = +330 minutes)
  const istDate = new Date(nowMs + 330 * 60_000);
  const currentMinutes = istDate.getUTCHours() * 60 + istDate.getUTCMinutes();

  const opensMin = parseHHMM(restaurant.opensAt);
  const closesMin = parseHHMM(restaurant.closesAt);

  if (opensMin === closesMin) {
    return true;
  }
  if (opensMin < closesMin) {
    return currentMinutes >= opensMin && currentMinutes <= closesMin;
  }
  // Overnight schedule (e.g. 18:00 -> 02:30)
  return currentMinutes >= opensMin || currentMinutes <= closesMin;
}

export function assertOpen(
  restaurant: Pick<RestaurantRow, "name" | "opensAt" | "closesAt" | "isOpenOverride">,
  nowMs = Date.now()
): void {
  if (!isOpen(restaurant, nowMs)) {
    throw fail(
      "RESTAURANT_CLOSED",
      `Restaurant "${restaurant.name}" is currently closed (hours ${restaurant.opensAt}–${restaurant.closesAt} IST)`
    );
  }
}

export function assertInDeliveryArea(
  user: Pick<UserRow, "city">,
  restaurant: Pick<RestaurantRow, "name" | "city">
): void {
  if (!isSameDeliveryCity(user.city, restaurant.city)) {
    throw fail(
      "OUT_OF_DELIVERY_AREA",
      `Restaurant "${restaurant.name}" is in ${normalizeCityName(restaurant.city)} and does not deliver to your city (${normalizeCityName(user.city)})`
    );
  }
}

export function assertCartSafe(
  user: Pick<UserRow, "diet" | "allergens" | "city">,
  cart: {
    restaurant: Pick<RestaurantRow, "name" | "city" | "opensAt" | "closesAt" | "isOpenOverride">;
    items: Array<{ dish: Pick<DishRow, "name" | "vegClass" | "jainFriendly" | "allergens"> }>;
  },
  nowMs = Date.now()
): void {
  assertInDeliveryArea(user, cart.restaurant);
  assertOpen(cart.restaurant, nowMs);
  for (const item of cart.items) {
    assertDishSafe(user, item.dish);
  }
}

export function checkBudget(total: number, defaultBudget: number) {
  return {
    requiresHighValueAck: total > HIGH_VALUE_THRESHOLD_RS,
    budgetWarning: defaultBudget > 0 && total > defaultBudget,
  };
}

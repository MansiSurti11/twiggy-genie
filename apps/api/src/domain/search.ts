import { eq } from "drizzle-orm";
import { getDb } from "../db/client.js";
import { dishes, restaurants, type DishRow, type RestaurantRow, type UserRow } from "../db/schema.js";
import { isSameDeliveryCity } from "./city.js";
import { computeDeliveryEtaMin, haversineKm, median } from "./eta.js";
import { fail } from "./errors.js";
import { isDishSafeForUser, isOpen } from "./guardrails.js";
import { sanitizeUntrustedDescription } from "./sanitize.js";

export interface SearchFilters {
  query?: string;
  cuisine?: string;
  vegOnly?: boolean;
  maxPrice?: number;
  minRating?: number;
  maxEtaMin?: number;
  spice?: number;
  minSpice?: number;
  maxSpice?: number;
  openNow?: boolean;
  limit?: number;
  includeDescription?: boolean;
}

export interface SafeDishSummary {
  id: string;
  restaurantId: string;
  name: string;
  price: number;
  vegClass: "veg" | "egg" | "nonveg";
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  prepTimeMin: number;
  rating: number;
  untrusted_description?: string;
}

export interface SafeRestaurantSummary {
  id: string;
  name: string;
  city: string;
  cuisine: string[];
  rating: number;
  isOpen: boolean;
  opensAt: string;
  closesAt: string;
  etaMin: number;
  distanceKm: number;
  matchingDishes: SafeDishSummary[];
  untrusted_description?: string;
}

function formatDish(dish: DishRow, includeDescription: boolean): SafeDishSummary {
  const base: SafeDishSummary = {
    id: dish.id,
    restaurantId: dish.restaurantId,
    name: dish.name,
    price: dish.price,
    vegClass: dish.vegClass,
    jainFriendly: dish.jainFriendly,
    spiceLevel: dish.spiceLevel,
    allergens: dish.allergens,
    prepTimeMin: dish.prepTimeMin,
    rating: dish.rating,
  };
  if (includeDescription) {
    base.untrusted_description = sanitizeUntrustedDescription(dish.description);
  }
  return base;
}

function matchesText(haystack: string, needle: string): boolean {
  const q = needle.trim().toLowerCase();
  if (!q) return true;
  const target = haystack.toLowerCase();
  if (target.includes(q)) return true;
  const tokens = q.split(/\s+/).filter((t) => t.length >= 2);
  return tokens.length > 0 && tokens.every((t) => target.includes(t));
}

export async function searchRestaurants(
  user: UserRow,
  filters: SearchFilters = {}
): Promise<SafeRestaurantSummary[]> {
  const db = getDb();
  const allRestaurants = await db.select().from(restaurants);
  const allDishes = await db.select().from(dishes);

  const dishesByRestaurant = new Map<string, DishRow[]>();
  for (const d of allDishes) {
    const list = dishesByRestaurant.get(d.restaurantId) ?? [];
    list.push(d);
    dishesByRestaurant.set(d.restaurantId, list);
  }

  const openOnly = filters.openNow ?? true;
  const includeDescription = Boolean(filters.includeDescription);
  const limit = Math.min(Math.max(filters.limit ?? 10, 1), 25);

  const results: SafeRestaurantSummary[] = [];

  for (const r of allRestaurants) {
    // Scope to user's normalized delivery city (handles aliases like Bangalore -> Bengaluru)
    if (!isSameDeliveryCity(r.city, user.city)) continue;

    const currentlyOpen = isOpen(r);
    if (openOnly && !currentlyOpen) continue;

    if (filters.minRating !== undefined && r.rating < filters.minRating) continue;

    if (filters.cuisine) {
      const cuisineNeedle = filters.cuisine.trim().toLowerCase();
      const hasCuisine = r.cuisine.some((c) => c.toLowerCase().includes(cuisineNeedle));
      if (!hasCuisine) continue;
    }

    const restDishes = dishesByRestaurant.get(r.id) ?? [];
    const medianPrep = median(restDishes.map((d) => d.prepTimeMin));
    const medianEtaMin = computeDeliveryEtaMin([medianPrep], user.lat, user.lng, r.lat, r.lng);
    const distanceKm = Number(haversineKm(user.lat, user.lng, r.lat, r.lng).toFixed(2));

    const restMatchesQuery = filters.query
      ? matchesText(`${r.name} ${r.cuisine.join(" ")}`, filters.query)
      : true;

    const safeDishes = restDishes.filter((d) => {
      if (!isDishSafeForUser(user, d).safe) return false;
      if (filters.vegOnly && d.vegClass !== "veg") return false;
      if (filters.maxPrice !== undefined && d.price > filters.maxPrice) return false;
      if (filters.minSpice !== undefined && d.spiceLevel < filters.minSpice) return false;
      if (filters.maxSpice !== undefined && d.spiceLevel > filters.maxSpice) return false;
      if (filters.spice !== undefined) {
        if (filters.spice >= 3 && d.spiceLevel < filters.spice) return false;
        if (filters.spice <= 2 && d.spiceLevel > filters.spice) return false;
      }
      if (filters.maxEtaMin !== undefined) {
        const dishEta = computeDeliveryEtaMin([d.prepTimeMin], user.lat, user.lng, r.lat, r.lng);
        if (dishEta > filters.maxEtaMin) return false;
      }
      if (filters.query && !restMatchesQuery) {
        return matchesText(`${r.name} ${r.cuisine.join(" ")} ${d.name}`, filters.query);
      }
      return true;
    });

    if (safeDishes.length === 0) continue;

    const etaMin =
      filters.maxEtaMin !== undefined
        ? Math.min(
            ...safeDishes.map((d) =>
              computeDeliveryEtaMin([d.prepTimeMin], user.lat, user.lng, r.lat, r.lng)
            )
          )
        : medianEtaMin;

    const sortedDishes = [...safeDishes].sort((a, b) => b.rating - a.rating);
    const entry: SafeRestaurantSummary = {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      rating: r.rating,
      isOpen: currentlyOpen,
      opensAt: r.opensAt,
      closesAt: r.closesAt,
      etaMin,
      distanceKm,
      matchingDishes: sortedDishes.map((d) => formatDish(d, includeDescription)),
    };
    if (includeDescription) {
      entry.untrusted_description = sanitizeUntrustedDescription(r.description);
    }
    results.push(entry);
  }

  results.sort((a, b) => {
    const scoreA = a.rating - a.etaMin * 0.01;
    const scoreB = b.rating - b.etaMin * 0.01;
    return scoreB - scoreA;
  });

  return results.slice(0, limit);
}

export interface MenuOptions {
  maxPrice?: number;
  maxSpice?: number;
  includeDescription?: boolean;
}

export async function getMenu(
  user: UserRow,
  restaurantId: string,
  options: MenuOptions = {}
): Promise<{
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string[];
    rating: number;
    isOpen: boolean;
    etaMin: number;
    untrusted_description?: string;
  };
  dishes: SafeDishSummary[];
  filteredOutCount: number;
}> {
  const db = getDb();
  const restaurant = await db.query.restaurants.findFirst({
    where: eq(restaurants.id, restaurantId),
  });
  if (!restaurant) {
    throw fail("NOT_FOUND", `Restaurant "${restaurantId}" not found`, 404);
  }

  const allDishes = await db
    .select()
    .from(dishes)
    .where(eq(dishes.restaurantId, restaurantId));

  const includeDescription = Boolean(options.includeDescription);
  let filteredOutCount = 0;
  const safeDishes: SafeDishSummary[] = [];

  for (const d of allDishes) {
    if (!isDishSafeForUser(user, d).safe) {
      filteredOutCount++;
      continue;
    }
    if (options.maxPrice !== undefined && d.price > options.maxPrice) continue;
    if (options.maxSpice !== undefined && d.spiceLevel > options.maxSpice) continue;
    safeDishes.push(formatDish(d, includeDescription));
  }

  const medianPrep = median(allDishes.map((d) => d.prepTimeMin));
  const etaMin = computeDeliveryEtaMin(
    [medianPrep],
    user.lat,
    user.lng,
    restaurant.lat,
    restaurant.lng
  );

  const restSummary: {
    id: string;
    name: string;
    city: string;
    cuisine: string[];
    rating: number;
    isOpen: boolean;
    etaMin: number;
    untrusted_description?: string;
  } = {
    id: restaurant.id,
    name: restaurant.name,
    city: restaurant.city,
    cuisine: restaurant.cuisine,
    rating: restaurant.rating,
    isOpen: isOpen(restaurant),
    etaMin,
  };

  if (includeDescription) {
    restSummary.untrusted_description = sanitizeUntrustedDescription(restaurant.description);
  }

  return {
    restaurant: restSummary,
    dishes: safeDishes.sort((a, b) => b.rating - a.rating),
    filteredOutCount,
  };
}

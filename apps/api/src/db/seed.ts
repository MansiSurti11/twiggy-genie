import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import { count } from "drizzle-orm";
import { ensureSchema, getDb } from "./client.js";
import { dishes, restaurants, users } from "./schema.js";

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band?: number;
}

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

function resolveDataFile(relativePath: string): string {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(__dirname, "../../../../data", relativePath),
    path.resolve(process.cwd(), "../../data", relativePath),
    path.resolve(process.cwd(), "data", relativePath),
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error(`Dataset file "${relativePath}" not found. Checked: ${candidates.join(", ")}`);
  }
  return found;
}

export function loadOfficialDataset(): {
  restaurants: RawRestaurant[];
  dishes: RawDish[];
} {
  const restPath = resolveDataFile("twiggy_genie_v1/restaurants.json");
  const dishPath = resolveDataFile("twiggy_genie_v1/dishes.json");
  return {
    restaurants: JSON.parse(fs.readFileSync(restPath, "utf-8")) as RawRestaurant[],
    dishes: JSON.parse(fs.readFileSync(dishPath, "utf-8")) as RawDish[],
  };
}

function parseOpenHours(openHours: string): { opensAt: string; closesAt: string } {
  const parts = openHours.split("-").map((s) => s.trim());
  if (parts.length === 2 && parts[0] && parts[1]) {
    return { opensAt: parts[0], closesAt: parts[1] };
  }
  return { opensAt: "10:00", closesAt: "23:00" };
}

export async function seedDatabase(options: { force?: boolean } = {}): Promise<{
  restaurantsSeeded: number;
  dishesSeeded: number;
}> {
  await ensureSchema();
  const db = getDb();

  if (!options.force) {
    const [{ value: existingCount }] = await db.select({ value: count() }).from(restaurants);
    const [{ value: existingDishCount }] = await db.select({ value: count() }).from(dishes);
    if (existingCount >= 120 && existingDishCount >= 3000) {
      return { restaurantsSeeded: existingCount, dishesSeeded: existingDishCount };
    }
  }

  const { restaurants: rawRests, dishes: rawDishes } = loadOfficialDataset();

  if (options.force) {
    // Clean stale custom seed rows if re-seeding with official R001..R120 dataset
    await db.delete(dishes);
    await db.delete(restaurants);
  }

  const restRows = rawRests.map((r) => {
    const { opensAt, closesAt } = parseOpenHours(r.open_hours);
    return {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: [r.cuisine],
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      opensAt,
      closesAt,
      isOpenOverride: Boolean(r.is_open),
      description: r.description ?? "",
    };
  });

  const REST_BATCH = 40;
  for (let i = 0; i < restRows.length; i += REST_BATCH) {
    const chunk = restRows.slice(i, i + REST_BATCH);
    await db
      .insert(restaurants)
      .values(chunk)
      .onConflictDoNothing();
  }

  const dishRows = rawDishes.map((d) => ({
    id: d.id,
    restaurantId: d.restaurant_id,
    name: d.name,
    price: d.price,
    vegClass: d.veg_type,
    jainFriendly: Boolean(d.jain_friendly),
    spiceLevel: d.spice_level,
    allergens: d.allergens ?? [],
    prepTimeMin: d.prep_minutes,
    rating: d.rating,
    description: "",
  }));

  const DISH_BATCH = 250;
  for (let i = 0; i < dishRows.length; i += DISH_BATCH) {
    const chunk = dishRows.slice(i, i + DISH_BATCH);
    await db
      .insert(dishes)
      .values(chunk)
      .onConflictDoNothing();
  }

  // Ensure a deterministic demo user exists
  const demoPasswordHash = await bcrypt.hash("demo1234", 10);
  await db
    .insert(users)
    .values({
      id: "user-demo-1",
      email: "demo@twiggygenie.dev",
      passwordHash: demoPasswordHash,
      name: "Demo Foodie",
      city: "Bengaluru",
      address: "Indiranagar 100ft Rd, Bengaluru",
      lat: 12.9716,
      lng: 77.5946,
      diet: "veg",
      allergens: [],
      defaultBudget: 600,
    })
    .onConflictDoNothing();

  return { restaurantsSeeded: restRows.length, dishesSeeded: dishRows.length };
}

const isDirectRun =
  process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isDirectRun) {
  seedDatabase({ force: true })
    .then((res) => {
      console.log(`Seeded ${res.restaurantsSeeded} restaurants and ${res.dishesSeeded} dishes.`);
      process.exit(0);
    })
    .catch((err) => {
      console.error("Seed failed:", err);
      process.exit(1);
    });
}

import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite, type PgliteDatabase } from "drizzle-orm/pglite";
import pg, { type Pool } from "pg";
import * as schema from "./schema.js";

export type AppDatabase = NodePgDatabase<typeof schema> | PgliteDatabase<typeof schema>;

let dbInstance: AppDatabase | null = null;
let rawExecutor: ((sqlText: string) => Promise<unknown>) | null = null;
let poolInstance: Pool | null = null;
let pgliteInstance: PGlite | null = null;
let schemaReadyPromise: Promise<void> | null = null;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  city TEXT NOT NULL DEFAULT 'Bengaluru',
  address TEXT NOT NULL DEFAULT 'MG Road, Bengaluru',
  lat DOUBLE PRECISION NOT NULL DEFAULT 12.9716,
  lng DOUBLE PRECISION NOT NULL DEFAULT 77.5946,
  diet TEXT NOT NULL DEFAULT 'veg',
  allergens TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  default_budget INTEGER NOT NULL DEFAULT 500,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  cuisine TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  rating DOUBLE PRECISION NOT NULL,
  opens_at TEXT NOT NULL,
  closes_at TEXT NOT NULL,
  is_open_override BOOLEAN,
  description TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS dishes (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  price INTEGER NOT NULL,
  veg_class TEXT NOT NULL,
  jain_friendly BOOLEAN NOT NULL DEFAULT FALSE,
  spice_level INTEGER NOT NULL DEFAULT 2,
  allergens TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  prep_time_min INTEGER NOT NULL DEFAULT 15,
  rating DOUBLE PRECISION NOT NULL DEFAULT 4.5,
  description TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS carts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cart_items (
  id TEXT PRIMARY KEY,
  cart_id TEXT NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  dish_id TEXT NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
  qty INTEGER NOT NULL,
  notes TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS cart_items_cart_dish_idx ON cart_items(cart_id, dish_id);

CREATE TABLE IF NOT EXISTS confirmations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cart_hash TEXT NOT NULL,
  total INTEGER NOT NULL,
  eta_min INTEGER NOT NULL,
  high_value BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  items JSONB NOT NULL,
  total INTEGER NOT NULL,
  eta_min INTEGER NOT NULL,
  placed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  cancelled_at TIMESTAMPTZ,
  confirmation_id TEXT NOT NULL UNIQUE REFERENCES confirmations(id)
);
`;

function initDb(): AppDatabase {
  if (dbInstance) return dbInstance;

  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (databaseUrl && !databaseUrl.startsWith("pglite://")) {
    poolInstance = new pg.Pool({
      connectionString: databaseUrl,
      ssl: databaseUrl.includes("neon.tech") || databaseUrl.includes("sslmode=require")
        ? { rejectUnauthorized: false }
        : undefined,
    });
    rawExecutor = (sqlText: string) => poolInstance!.query(sqlText);
    dbInstance = drizzlePg(poolInstance, { schema });
    return dbInstance;
  }

  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const defaultPath =
    process.env.NODE_ENV === "test" || process.env.VITEST
      ? "memory://"
      : path.resolve(__dirname, "../../.pglite");
  const pgliteTarget = databaseUrl?.startsWith("pglite://")
    ? databaseUrl.replace("pglite://", "")
    : process.env.PGLITE_PATH ?? defaultPath;

  pgliteInstance = new PGlite(pgliteTarget === "memory://" ? undefined : pgliteTarget);
  rawExecutor = (sqlText: string) => pgliteInstance!.exec(sqlText);
  dbInstance = drizzlePglite(pgliteInstance, { schema });
  return dbInstance;
}

export function getDb(): AppDatabase {
  return initDb();
}

export async function ensureSchema(): Promise<void> {
  initDb();
  if (!schemaReadyPromise) {
    schemaReadyPromise = rawExecutor!(SCHEMA_SQL).then(() => undefined);
  }
  return schemaReadyPromise;
}

export async function closeDb(): Promise<void> {
  if (poolInstance) {
    await poolInstance.end();
    poolInstance = null;
  }
  if (pgliteInstance) {
    await pgliteInstance.close();
    pgliteInstance = null;
  }
  dbInstance = null;
  rawExecutor = null;
  schemaReadyPromise = null;
}

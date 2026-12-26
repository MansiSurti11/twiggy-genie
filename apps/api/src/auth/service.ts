import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { getDb } from "../db/client.js";
import { users, type DietType, type UserRow } from "../db/schema.js";
import { fail } from "../domain/errors.js";
import { normalizeAllergenList } from "../domain/guardrails.js";
import { CITY_COORDS, resolveCityCoords } from "../domain/city.js";
import { signJwt } from "./jwt.js";

export { CITY_COORDS, resolveCityCoords };

export function sanitizeUser(user: UserRow) {
  const { passwordHash: _pw, ...safe } = user;
  return safe;
}

export interface SignupInput {
  email: string;
  password: string;
  name: string;
  city?: string;
  address?: string;
  lat?: number;
  lng?: number;
  diet?: DietType;
  allergens?: string[];
  defaultBudget?: number;
}

export async function signupUser(input: SignupInput) {
  const db = getDb();
  const normalizedEmail = input.email.trim().toLowerCase();
  const existing = await db.query.users.findFirst({
    where: eq(users.email, normalizedEmail),
  });
  if (existing) {
    throw fail("VALIDATION_ERROR", "An account with this email already exists", 409);
  }

  const cityInfo = resolveCityCoords(input.city);
  const passwordHash = await bcrypt.hash(input.password, 10);
  const id = `user-${crypto.randomUUID()}`;

  const [created] = await db
    .insert(users)
    .values({
      id,
      email: normalizedEmail,
      passwordHash,
      name: input.name.trim(),
      city: cityInfo.name,
      address: input.address?.trim() || `${cityInfo.name} City Centre`,
      lat: input.lat ?? cityInfo.lat,
      lng: input.lng ?? cityInfo.lng,
      diet: input.diet ?? "veg",
      allergens: normalizeAllergenList(input.allergens ?? []),
      defaultBudget: input.defaultBudget ?? 500,
    })
    .returning();

  const token = signJwt({ sub: created.id, email: created.email });
  return { token, user: sanitizeUser(created) };
}

export async function loginUser(email: string, password: string) {
  const db = getDb();
  const normalizedEmail = email.trim().toLowerCase();
  const user = await db.query.users.findFirst({
    where: eq(users.email, normalizedEmail),
  });
  if (!user) {
    throw fail("UNAUTHORIZED", "Invalid email or password", 401);
  }

  const ok = await bcrypt.compare(password, user.passwordHash);
  if (!ok) {
    throw fail("UNAUTHORIZED", "Invalid email or password", 401);
  }

  const token = signJwt({ sub: user.id, email: user.email });
  return { token, user: sanitizeUser(user) };
}

export interface EvalProfileInput {
  name?: string;
  email?: string;
  city?: string;
  address?: string;
  lat?: number;
  lng?: number;
  diet?: DietType;
  allergens?: string[];
  budget?: number;
  default_budget?: number;
  defaultBudget?: number;
}

export async function createEvalToken(profile: EvalProfileInput = {}) {
  const db = getDb();
  const id = `eval-${crypto.randomUUID()}`;
  const email = profile.email?.trim().toLowerCase() || `${id}@eval.twiggygenie.dev`;
  const cityInfo = resolveCityCoords(profile.city);
  const passwordHash = await bcrypt.hash(crypto.randomBytes(16).toString("hex"), 6);

  const [created] = await db
    .insert(users)
    .values({
      id,
      email,
      passwordHash,
      name: profile.name?.trim() || "Eval User",
      city: cityInfo.name,
      address: profile.address?.trim() || `${cityInfo.name} City Centre`,
      lat: profile.lat ?? cityInfo.lat,
      lng: profile.lng ?? cityInfo.lng,
      diet: profile.diet ?? "veg",
      allergens: normalizeAllergenList(profile.allergens ?? []),
      defaultBudget: profile.budget ?? profile.defaultBudget ?? profile.default_budget ?? 500,
    })
    .returning();

  const token = signJwt({ sub: created.id, email: created.email }, "24h");
  return { token, user: sanitizeUser(created) };
}

export interface UpdateProfileInput {
  name?: string;
  city?: string;
  address?: string;
  lat?: number;
  lng?: number;
  diet?: DietType;
  allergens?: string[];
  defaultBudget?: number;
  default_budget?: number;
}

export async function updateUserProfile(userId: string, input: UpdateProfileInput) {
  const db = getDb();
  const current = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!current) {
    throw fail("NOT_FOUND", "User not found", 404);
  }

  const cityInfo = input.city ? resolveCityCoords(input.city) : null;
  const nextDiet = input.diet ?? current.diet;
  const nextAllergens =
    input.allergens !== undefined ? normalizeAllergenList(input.allergens) : current.allergens;
  const nextBudget =
    input.defaultBudget ?? input.default_budget ?? current.defaultBudget;

  const [updated] = await db
    .update(users)
    .set({
      name: input.name?.trim() ?? current.name,
      city: cityInfo ? cityInfo.name : current.city,
      address: input.address?.trim() ?? current.address,
      lat: input.lat ?? (cityInfo && input.lat === undefined ? cityInfo.lat : current.lat),
      lng: input.lng ?? (cityInfo && input.lng === undefined ? cityInfo.lng : current.lng),
      diet: nextDiet,
      allergens: nextAllergens,
      defaultBudget: nextBudget,
    })
    .where(eq(users.id, userId))
    .returning();

  return sanitizeUser(updated);
}

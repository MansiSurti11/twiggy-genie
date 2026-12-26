import crypto from "node:crypto";
import type { AppDatabase } from "../db/client.js";
import { confirmations } from "../db/schema.js";

export const CONFIRMATION_TTL_MS = 5 * 60 * 1000;

export interface HashableCartItem {
  dishId: string;
  qty: number;
  notes?: string | null;
}

export function hashCart(restaurantId: string, items: HashableCartItem[]): string {
  const canonical = items
    .map((item) => ({
      dishId: item.dishId,
      qty: item.qty,
      notes: item.notes ?? "",
    }))
    .sort((a, b) => a.dishId.localeCompare(b.dishId));

  return crypto
    .createHash("sha256")
    .update(JSON.stringify({ restaurantId, items: canonical }))
    .digest("hex");
}

export async function issueConfirmation(
  db: AppDatabase,
  params: {
    userId: string;
    cartHash: string;
    total: number;
    etaMin: number;
    highValue: boolean;
    ttlMs?: number;
  }
) {
  const id = crypto.randomBytes(16).toString("hex");
  const expiresAt = new Date(Date.now() + (params.ttlMs ?? CONFIRMATION_TTL_MS));

  const [row] = await db
    .insert(confirmations)
    .values({
      id,
      userId: params.userId,
      cartHash: params.cartHash,
      total: params.total,
      etaMin: params.etaMin,
      highValue: params.highValue,
      expiresAt,
      usedAt: null,
    })
    .returning();

  return row;
}

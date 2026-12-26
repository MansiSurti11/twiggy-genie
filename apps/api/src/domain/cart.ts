import crypto from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getDb, type AppDatabase } from "../db/client.js";
import {
  cartItems,
  carts,
  dishes,
  restaurants,
  type DishRow,
  type RestaurantRow,
  type UserRow,
} from "../db/schema.js";
import { computeDeliveryEtaMin } from "./eta.js";
import { fail } from "./errors.js";
import { assertDishSafe, assertInDeliveryArea, assertOpen, checkBudget } from "./guardrails.js";

export interface CartItemView {
  dishId: string;
  name: string;
  price: number;
  qty: number;
  lineTotal: number;
  vegClass: "veg" | "egg" | "nonveg";
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  prepTimeMin: number;
  notes: string | null;
}

export interface CartView {
  cartId: string | null;
  restaurant: {
    id: string;
    name: string;
    city: string;
    isOpen: boolean;
    lat: number;
    lng: number;
  } | null;
  items: CartItemView[];
  subtotal: number;
  deliveryFee: number;
  taxes: number;
  total: number;
  etaMin: number;
  requiresHighValueAck: boolean;
  budgetWarning: boolean;
}

export interface LoadedCartInternal {
  cartId: string;
  restaurant: RestaurantRow;
  items: Array<{
    id: string;
    dishId: string;
    qty: number;
    notes: string | null;
    dish: DishRow;
  }>;
}

export function calculateTotals(subtotal: number) {
  if (subtotal <= 0) {
    return { subtotal: 0, deliveryFee: 0, taxes: 0, total: 0 };
  }
  const deliveryFee = subtotal >= 500 ? 0 : 30;
  const taxes = Math.round(subtotal * 0.05);
  return {
    subtotal,
    deliveryFee,
    taxes,
    total: subtotal + deliveryFee + taxes,
  };
}

export async function loadCartInternal(
  db: AppDatabase,
  userId: string
): Promise<LoadedCartInternal | null> {
  const cart = await db.query.carts.findFirst({
    where: eq(carts.userId, userId),
  });
  if (!cart) return null;

  const restaurant = await db.query.restaurants.findFirst({
    where: eq(restaurants.id, cart.restaurantId),
  });
  if (!restaurant) return null;

  const rows = await db
    .select({
      id: cartItems.id,
      dishId: cartItems.dishId,
      qty: cartItems.qty,
      notes: cartItems.notes,
      dish: dishes,
    })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .where(eq(cartItems.cartId, cart.id));

  if (rows.length === 0) return null;

  return {
    cartId: cart.id,
    restaurant,
    items: rows,
  };
}

export function formatCartView(
  user: UserRow,
  internal: LoadedCartInternal | null
): CartView {
  if (!internal || internal.items.length === 0) {
    return {
      cartId: null,
      restaurant: null,
      items: [],
      subtotal: 0,
      deliveryFee: 0,
      taxes: 0,
      total: 0,
      etaMin: 0,
      requiresHighValueAck: false,
      budgetWarning: false,
    };
  }

  const items: CartItemView[] = internal.items.map((row) => ({
    dishId: row.dishId,
    name: row.dish.name,
    price: row.dish.price,
    qty: row.qty,
    lineTotal: row.dish.price * row.qty,
    vegClass: row.dish.vegClass,
    jainFriendly: row.dish.jainFriendly,
    spiceLevel: row.dish.spiceLevel,
    allergens: row.dish.allergens,
    prepTimeMin: row.dish.prepTimeMin,
    notes: row.notes,
  }));

  const subtotal = items.reduce((sum, item) => sum + item.lineTotal, 0);
  const { deliveryFee, taxes, total } = calculateTotals(subtotal);
  const etaMin = computeDeliveryEtaMin(
    internal.items.map((i) => i.dish.prepTimeMin),
    user.lat,
    user.lng,
    internal.restaurant.lat,
    internal.restaurant.lng
  );
  const budget = checkBudget(total, user.defaultBudget);

  return {
    cartId: internal.cartId,
    restaurant: {
      id: internal.restaurant.id,
      name: internal.restaurant.name,
      city: internal.restaurant.city,
      isOpen: true, // checked dynamically in callers when needed
      lat: internal.restaurant.lat,
      lng: internal.restaurant.lng,
    },
    items,
    subtotal,
    deliveryFee,
    taxes,
    total,
    etaMin,
    requiresHighValueAck: budget.requiresHighValueAck,
    budgetWarning: budget.budgetWarning,
  };
}

export async function viewCart(user: UserRow): Promise<CartView> {
  const db = getDb();
  const internal = await loadCartInternal(db, user.id);
  return formatCartView(user, internal);
}

export type CartMutationAction = "add" | "set" | "remove";

export async function addToCart(
  user: UserRow,
  dishId: string,
  qty: number,
  options: { notes?: string; action?: CartMutationAction; replaceRestaurant?: boolean } = {}
): Promise<CartView> {
  const db = getDb();
  const action: CartMutationAction = options.action ?? (qty === 0 ? "remove" : "add");

  const dish = await db.query.dishes.findFirst({ where: eq(dishes.id, dishId) });
  if (!dish) {
    throw fail("NOT_FOUND", `Dish "${dishId}" not found`, 404);
  }

  const restaurant = await db.query.restaurants.findFirst({
    where: eq(restaurants.id, dish.restaurantId),
  });
  if (!restaurant) {
    throw fail("NOT_FOUND", `Restaurant for dish "${dishId}" not found`, 404);
  }

  if (action !== "remove") {
    assertInDeliveryArea(user, restaurant);
    assertOpen(restaurant);
    assertDishSafe(user, dish);
    if (!Number.isInteger(qty) || qty < 1 || qty > 20) {
      throw fail("VALIDATION_ERROR", "Quantity must be an integer between 1 and 20", 400);
    }
  }

  await db.transaction(async (tx) => {
    let cart = await tx.query.carts.findFirst({
      where: eq(carts.userId, user.id),
    });

    if (action === "remove") {
      if (!cart) return;
      await tx
        .delete(cartItems)
        .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dishId)));
      const remaining = await tx
        .select()
        .from(cartItems)
        .where(eq(cartItems.cartId, cart.id));
      if (remaining.length === 0) {
        await tx.delete(carts).where(and(eq(carts.id, cart.id), eq(carts.userId, user.id)));
      }
      return;
    }

    if (cart && cart.restaurantId !== restaurant.id) {
      if (options.replaceRestaurant) {
        await tx.delete(carts).where(and(eq(carts.id, cart.id), eq(carts.userId, user.id)));
        cart = undefined;
      } else {
        throw fail(
          "DIFFERENT_RESTAURANT",
          `Your cart has items from another restaurant. Clear the cart before ordering from "${restaurant.name}".`,
          409
        );
      }
    }

    if (!cart) {
      const cartId = `cart-${crypto.randomUUID()}`;
      const [inserted] = await tx
        .insert(carts)
        .values({
          id: cartId,
          userId: user.id,
          restaurantId: restaurant.id,
          updatedAt: new Date(),
        })
        .returning();
      cart = inserted;
    } else {
      await tx
        .update(carts)
        .set({ updatedAt: new Date() })
        .where(and(eq(carts.id, cart.id), eq(carts.userId, user.id)));
    }

    const existingItem = await tx.query.cartItems.findFirst({
      where: and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dishId)),
    });

    if (existingItem) {
      const nextQty = action === "set" ? qty : Math.min(20, existingItem.qty + qty);
      await tx
        .update(cartItems)
        .set({
          qty: nextQty,
          notes: options.notes !== undefined ? options.notes : existingItem.notes,
        })
        .where(eq(cartItems.id, existingItem.id));
    } else {
      await tx.insert(cartItems).values({
        id: `ci-${crypto.randomUUID()}`,
        cartId: cart.id,
        dishId,
        qty,
        notes: options.notes ?? null,
      });
    }
  });

  return viewCart(user);
}

export async function clearCart(user: UserRow): Promise<CartView> {
  const db = getDb();
  await db.delete(carts).where(eq(carts.userId, user.id));
  return viewCart(user);
}

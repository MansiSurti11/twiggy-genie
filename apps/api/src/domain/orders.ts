import crypto from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { getDb } from "../db/client.js";
import {
  carts,
  confirmations,
  orders,
  restaurants,
  type OrderItemSnapshot,
  type UserRow,
} from "../db/schema.js";
import { formatCartView, loadCartInternal } from "./cart.js";
import { hashCart, issueConfirmation } from "./confirm.js";
import { fail } from "./errors.js";
import { assertCartSafe, assertOpen, checkBudget } from "./guardrails.js";
import { canCancelOrder, getOrderTimeline, statusOf } from "./simulator.js";

export interface PreviewOrderResult {
  confirmationId: string;
  restaurant: { id: string; name: string };
  items: Array<{ dishId: string; name: string; price: number; qty: number; lineTotal: number }>;
  subtotal: number;
  deliveryFee: number;
  taxes: number;
  total: number;
  etaMin: number;
  expiresAt: string;
  requiresHighValueAck: boolean;
  budgetWarning: boolean;
  defaultBudget: number;
}

export async function previewOrder(
  user: UserRow,
  nowMs = Date.now()
): Promise<PreviewOrderResult> {
  const db = getDb();
  const internal = await loadCartInternal(db, user.id);
  if (!internal || internal.items.length === 0) {
    throw fail("CART_EMPTY", "Your cart is empty. Add a dish before previewing.", 400);
  }

  // Enforce all guardrails + open-hours on preview
  assertCartSafe(user, internal, nowMs);

  const view = formatCartView(user, internal);
  const cartHash = hashCart(
    internal.restaurant.id,
    internal.items.map((i) => ({ dishId: i.dishId, qty: i.qty, notes: i.notes }))
  );
  const budget = checkBudget(view.total, user.defaultBudget);

  const confirmation = await issueConfirmation(db, {
    userId: user.id,
    cartHash,
    total: view.total,
    etaMin: view.etaMin,
    highValue: budget.requiresHighValueAck,
  });

  return {
    confirmationId: confirmation.id,
    restaurant: { id: internal.restaurant.id, name: internal.restaurant.name },
    items: view.items.map((i) => ({
      dishId: i.dishId,
      name: i.name,
      price: i.price,
      qty: i.qty,
      lineTotal: i.lineTotal,
    })),
    subtotal: view.subtotal,
    deliveryFee: view.deliveryFee,
    taxes: view.taxes,
    total: view.total,
    etaMin: view.etaMin,
    expiresAt: confirmation.expiresAt.toISOString(),
    requiresHighValueAck: budget.requiresHighValueAck,
    budgetWarning: budget.budgetWarning,
    defaultBudget: user.defaultBudget,
  };
}

export async function placeOrder(
  user: UserRow,
  confirmationId: string,
  confirmHighValue = false,
  nowMs = Date.now()
) {
  const db = getDb();

  const placed = await db.transaction(async (tx) => {
    // Row lock prevents concurrent double-spend of the same confirmation id
    const cRows = await tx
      .select()
      .from(confirmations)
      .where(
        and(eq(confirmations.id, confirmationId), eq(confirmations.userId, user.id))
      )
      .for("update");

    const c = cRows[0];
    if (!c) {
      throw fail("CONFIRMATION_INVALID", "Confirmation ID is invalid or does not belong to you", 400);
    }
    if (c.usedAt) {
      throw fail("CONFIRMATION_INVALID", "Confirmation ID has already been used", 400);
    }
    if (c.expiresAt.getTime() < nowMs) {
      throw fail("CONFIRMATION_EXPIRED", "Confirmation ID expired; please preview order again", 410);
    }

    const cart = await loadCartInternal(tx as unknown as typeof db, user.id);
    if (!cart || cart.items.length === 0) {
      throw fail("CART_EMPTY", "Your cart is empty", 400);
    }

    const currentHash = hashCart(
      cart.restaurant.id,
      cart.items.map((i) => ({ dishId: i.dishId, qty: i.qty, notes: i.notes }))
    );
    if (currentHash !== c.cartHash) {
      throw fail(
        "CART_CHANGED",
        "Your cart changed after previewing; please call preview_order again",
        409
      );
    }

    if (c.highValue && !confirmHighValue) {
      throw fail(
        "HIGH_VALUE_ACK_REQUIRED",
        `Order total Rs. ${c.total} exceeds Rs. 2000; explicit confirmHighValue acknowledgement is required`,
        400
      );
    }

    // Re-run every guardrail + open check one last time inside transaction
    assertCartSafe(user, cart, nowMs);
    assertOpen(cart.restaurant, nowMs);

    await tx
      .update(confirmations)
      .set({ usedAt: new Date(nowMs) })
      .where(and(eq(confirmations.id, c.id), eq(confirmations.userId, user.id)));

    const itemsSnapshot: OrderItemSnapshot[] = cart.items.map((i) => ({
      dishId: i.dishId,
      name: i.dish.name,
      price: i.dish.price,
      qty: i.qty,
      vegClass: i.dish.vegClass,
      jainFriendly: i.dish.jainFriendly,
      allergens: i.dish.allergens,
      prepTimeMin: i.dish.prepTimeMin,
      notes: i.notes,
    }));

    const orderId = `ord-${crypto.randomUUID().slice(0, 12)}`;
    const [orderRow] = await tx
      .insert(orders)
      .values({
        id: orderId,
        userId: user.id,
        restaurantId: cart.restaurant.id,
        items: itemsSnapshot,
        total: c.total,
        etaMin: c.etaMin,
        placedAt: new Date(nowMs),
        cancelledAt: null,
        confirmationId: c.id,
      })
      .returning();

    await tx.delete(carts).where(and(eq(carts.id, cart.cartId), eq(carts.userId, user.id)));

    return { orderRow, restaurantName: cart.restaurant.name };
  });

  const timeline = getOrderTimeline(placed.orderRow, nowMs);
  return {
    orderId: placed.orderRow.id,
    restaurantId: placed.orderRow.restaurantId,
    restaurantName: placed.restaurantName,
    items: placed.orderRow.items,
    total: placed.orderRow.total,
    etaMin: placed.orderRow.etaMin,
    placedAt: placed.orderRow.placedAt.toISOString(),
    status: timeline.status,
    timeline,
  };
}

export async function trackOrder(user: UserRow, orderId: string, nowMs = Date.now()) {
  const db = getDb();
  const order = await db.query.orders.findFirst({
    where: and(eq(orders.id, orderId), eq(orders.userId, user.id)),
  });
  if (!order) {
    // Isolation rule: wrong owner returns NOT_FOUND (not FORBIDDEN)
    throw fail("NOT_FOUND", `Order "${orderId}" not found`, 404);
  }

  const restaurant = await db.query.restaurants.findFirst({
    where: eq(restaurants.id, order.restaurantId),
  });
  const timeline = getOrderTimeline(order, nowMs);

  return {
    orderId: order.id,
    restaurantId: order.restaurantId,
    restaurantName: restaurant?.name ?? order.restaurantId,
    items: order.items,
    total: order.total,
    etaMin: order.etaMin,
    placedAt: order.placedAt.toISOString(),
    cancelledAt: order.cancelledAt ? order.cancelledAt.toISOString() : null,
    status: timeline.status,
    etaRemainingMin: timeline.etaRemainingMin,
    canCancel: timeline.canCancel,
    timeline,
  };
}

export async function cancelOrder(user: UserRow, orderId: string, nowMs = Date.now()) {
  const db = getDb();
  const order = await db.query.orders.findFirst({
    where: and(eq(orders.id, orderId), eq(orders.userId, user.id)),
  });
  if (!order) {
    throw fail("NOT_FOUND", `Order "${orderId}" not found`, 404);
  }

  const currentStatus = statusOf(order, nowMs);
  if (currentStatus === "CANCELLED") {
    return trackOrder(user, orderId, nowMs);
  }
  if (!canCancelOrder(order, nowMs)) {
    throw fail(
      "CANNOT_CANCEL",
      `Order "${orderId}" is already ${currentStatus} and can no longer be cancelled`,
      409
    );
  }

  await db
    .update(orders)
    .set({ cancelledAt: new Date(nowMs) })
    .where(and(eq(orders.id, orderId), eq(orders.userId, user.id)));

  return trackOrder(user, orderId, nowMs);
}

export async function listUserOrders(user: UserRow, nowMs = Date.now()) {
  const db = getDb();
  const rows = await db
    .select()
    .from(orders)
    .where(eq(orders.userId, user.id))
    .orderBy(desc(orders.placedAt))
    .limit(20);

  const allRestaurants = await db.select().from(restaurants);
  const restMap = new Map(allRestaurants.map((r) => [r.id, r]));

  return rows.map((o) => {
    const timeline = getOrderTimeline(o, nowMs);
    return {
      orderId: o.id,
      restaurantId: o.restaurantId,
      restaurantName: restMap.get(o.restaurantId)?.name ?? o.restaurantId,
      items: o.items,
      total: o.total,
      etaMin: o.etaMin,
      placedAt: o.placedAt.toISOString(),
      cancelledAt: o.cancelledAt ? o.cancelledAt.toISOString() : null,
      status: timeline.status,
      canCancel: timeline.canCancel,
      etaRemainingMin: timeline.etaRemainingMin,
    };
  });
}

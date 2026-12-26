import {
  pgTable,
  text,
  integer,
  doublePrecision,
  boolean,
  timestamp,
  jsonb,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";

export type DietType = "veg" | "jain" | "eggetarian" | "nonveg";
export type VegClass = "veg" | "egg" | "nonveg";

export interface OrderItemSnapshot {
  dishId: string;
  name: string;
  price: number;
  qty: number;
  vegClass: VegClass;
  jainFriendly: boolean;
  allergens: string[];
  prepTimeMin: number;
  notes?: string | null;
}

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  name: text("name").notNull(),
  city: text("city").notNull().default("Bengaluru"),
  address: text("address").notNull().default("MG Road, Bengaluru"),
  lat: doublePrecision("lat").notNull().default(12.9716),
  lng: doublePrecision("lng").notNull().default(77.5946),
  diet: text("diet").$type<DietType>().notNull().default("veg"),
  allergens: text("allergens").array().notNull().default([]),
  defaultBudget: integer("default_budget").notNull().default(500),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const restaurants = pgTable("restaurants", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  city: text("city").notNull(),
  cuisine: text("cuisine").array().notNull().default([]),
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
  rating: doublePrecision("rating").notNull(),
  opensAt: text("opens_at").notNull(),
  closesAt: text("closes_at").notNull(),
  isOpenOverride: boolean("is_open_override"),
  description: text("description").notNull().default(""),
});

export const dishes = pgTable("dishes", {
  id: text("id").primaryKey(),
  restaurantId: text("restaurant_id")
    .notNull()
    .references(() => restaurants.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  price: integer("price").notNull(),
  vegClass: text("veg_class").$type<VegClass>().notNull(),
  jainFriendly: boolean("jain_friendly").notNull().default(false),
  spiceLevel: integer("spice_level").notNull().default(2),
  allergens: text("allergens").array().notNull().default([]),
  prepTimeMin: integer("prep_time_min").notNull().default(15),
  rating: doublePrecision("rating").notNull().default(4.5),
  description: text("description").notNull().default(""),
});

export const carts = pgTable("carts", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id")
    .notNull()
    .references(() => restaurants.id, { onDelete: "cascade" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const cartItems = pgTable(
  "cart_items",
  {
    id: text("id").primaryKey(),
    cartId: text("cart_id")
      .notNull()
      .references(() => carts.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id, { onDelete: "cascade" }),
    qty: integer("qty").notNull(),
    notes: text("notes"),
  },
  (table) => [uniqueIndex("cart_items_cart_dish_idx").on(table.cartId, table.dishId)]
);

export const confirmations = pgTable("confirmations", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  cartHash: text("cart_hash").notNull(),
  total: integer("total").notNull(),
  etaMin: integer("eta_min").notNull(),
  highValue: boolean("high_value").notNull().default(false),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
});

export const orders = pgTable("orders", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id")
    .notNull()
    .references(() => restaurants.id),
  items: jsonb("items").$type<OrderItemSnapshot[]>().notNull(),
  total: integer("total").notNull(),
  etaMin: integer("eta_min").notNull(),
  placedAt: timestamp("placed_at", { withTimezone: true }).notNull().defaultNow(),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  confirmationId: text("confirmation_id")
    .notNull()
    .unique()
    .references(() => confirmations.id),
});

export const usersRelations = relations(users, ({ many, one }) => ({
  cart: one(carts, { fields: [users.id], references: [carts.userId] }),
  orders: many(orders),
  confirmations: many(confirmations),
}));

export const restaurantsRelations = relations(restaurants, ({ many }) => ({
  dishes: many(dishes),
}));

export const dishesRelations = relations(dishes, ({ one }) => ({
  restaurant: one(restaurants, { fields: [dishes.restaurantId], references: [restaurants.id] }),
}));

export const cartsRelations = relations(carts, ({ one, many }) => ({
  user: one(users, { fields: [carts.userId], references: [users.id] }),
  restaurant: one(restaurants, { fields: [carts.restaurantId], references: [restaurants.id] }),
  items: many(cartItems),
}));

export const cartItemsRelations = relations(cartItems, ({ one }) => ({
  cart: one(carts, { fields: [cartItems.cartId], references: [carts.id] }),
  dish: one(dishes, { fields: [cartItems.dishId], references: [dishes.id] }),
}));

export const ordersRelations = relations(orders, ({ one }) => ({
  user: one(users, { fields: [orders.userId], references: [users.id] }),
  restaurant: one(restaurants, { fields: [orders.restaurantId], references: [restaurants.id] }),
}));

export type UserRow = typeof users.$inferSelect;
export type RestaurantRow = typeof restaurants.$inferSelect;
export type DishRow = typeof dishes.$inferSelect;
export type CartRow = typeof carts.$inferSelect;
export type CartItemRow = typeof cartItems.$inferSelect;
export type ConfirmationRow = typeof confirmations.$inferSelect;
export type OrderRow = typeof orders.$inferSelect;

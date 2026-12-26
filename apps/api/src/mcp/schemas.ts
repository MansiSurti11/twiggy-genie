import { z } from "zod";

export const DishOutputSchema = z.object({
  id: z.string(),
  restaurantId: z.string(),
  name: z.string(),
  price: z.number(),
  vegClass: z.enum(["veg", "egg", "nonveg"]),
  jainFriendly: z.boolean(),
  spiceLevel: z.number(),
  allergens: z.array(z.string()),
  prepTimeMin: z.number(),
  rating: z.number(),
  untrusted_description: z.string().optional(),
});

export const RestaurantOutputSchema = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.array(z.string()),
  rating: z.number(),
  isOpen: z.boolean(),
  opensAt: z.string(),
  closesAt: z.string(),
  etaMin: z.number(),
  distanceKm: z.number(),
  matchingDishes: z.array(DishOutputSchema),
  untrusted_description: z.string().optional(),
});

export const SearchRestaurantsInput = {
  query: z.string().optional().describe("Dish name, restaurant name, or food keyword"),
  cuisine: z.string().optional().describe("Cuisine filter, e.g. North Indian, South Indian, Chinese"),
  vegOnly: z.boolean().optional().describe("Restrict to vegetarian dishes only"),
  maxPrice: z.number().positive().optional().describe("Maximum dish price in INR"),
  minRating: z.number().min(0).max(5).optional().describe("Minimum restaurant rating"),
  maxEtaMin: z.number().positive().optional().describe("Maximum delivery ETA in minutes"),
  spice: z.number().int().min(0).max(5).optional().describe("Desired spice level (0-5)"),
  minSpice: z.number().int().min(0).max(5).optional().describe("Minimum spice level (0-5)"),
  maxSpice: z.number().int().min(0).max(5).optional().describe("Maximum spice level (0-5)"),
  limit: z.number().int().min(1).max(25).optional().describe("Maximum restaurants to return"),
  includeDescription: z
    .boolean()
    .optional()
    .describe("Include sanitised untrusted description (omitted by default)"),
};

export const SearchRestaurantsOutput = z.object({
  ok: z.literal(true),
  restaurants: z.array(RestaurantOutputSchema),
});

export const GetMenuInput = {
  restaurantId: z.string().min(1).describe("Restaurant ID"),
  maxPrice: z.number().positive().optional().describe("Maximum dish price in INR"),
  maxSpice: z.number().int().min(0).max(5).optional().describe("Maximum spice level (0-5)"),
  includeDescription: z
    .boolean()
    .optional()
    .describe("Include sanitised untrusted description (omitted by default)"),
};

export const GetMenuOutput = z.object({
  ok: z.literal(true),
  restaurant: z.object({
    id: z.string(),
    name: z.string(),
    city: z.string(),
    cuisine: z.array(z.string()),
    rating: z.number(),
    isOpen: z.boolean(),
    etaMin: z.number(),
    untrusted_description: z.string().optional(),
  }),
  dishes: z.array(DishOutputSchema),
  filteredOutCount: z.number(),
});

export const CartItemOutputSchema = z.object({
  dishId: z.string(),
  name: z.string(),
  price: z.number(),
  qty: z.number(),
  lineTotal: z.number(),
  vegClass: z.enum(["veg", "egg", "nonveg"]),
  jainFriendly: z.boolean(),
  spiceLevel: z.number(),
  allergens: z.array(z.string()),
  prepTimeMin: z.number(),
  notes: z.string().nullable(),
});

export const CartOutput = z.object({
  ok: z.literal(true),
  cartId: z.string().nullable(),
  restaurant: z
    .object({
      id: z.string(),
      name: z.string(),
      city: z.string(),
      isOpen: z.boolean(),
      lat: z.number(),
      lng: z.number(),
    })
    .nullable(),
  items: z.array(CartItemOutputSchema),
  subtotal: z.number(),
  deliveryFee: z.number(),
  taxes: z.number(),
  total: z.number(),
  etaMin: z.number(),
  requiresHighValueAck: z.boolean(),
  budgetWarning: z.boolean(),
});

export const AddToCartInput = {
  dishId: z.string().min(1).describe("Dish ID to add, update, or remove"),
  qty: z
    .number()
    .int()
    .min(0)
    .max(20)
    .describe("Quantity (1-20 to add/set, or 0 to remove)"),
  notes: z.string().max(120).optional().describe("Optional cooking instructions"),
  action: z
    .enum(["add", "set", "remove"])
    .optional()
    .describe("'add' increments qty (default), 'set' sets exact qty, 'remove' removes the dish"),
};

export const PreviewOrderOutput = z.object({
  ok: z.literal(true),
  confirmationId: z.string(),
  restaurant: z.object({ id: z.string(), name: z.string() }),
  items: z.array(
    z.object({
      dishId: z.string(),
      name: z.string(),
      price: z.number(),
      qty: z.number(),
      lineTotal: z.number(),
    })
  ),
  subtotal: z.number(),
  deliveryFee: z.number(),
  taxes: z.number(),
  total: z.number(),
  etaMin: z.number(),
  expiresAt: z.string(),
  requiresHighValueAck: z.boolean(),
  budgetWarning: z.boolean(),
  defaultBudget: z.number(),
});

export const PlaceOrderInput = {
  confirmationId: z.string().min(1).describe("Confirmation ID returned by preview_order"),
  confirmHighValue: z
    .boolean()
    .optional()
    .describe("Must be true when order total exceeds Rs. 2000"),
};

export const OrderTimelineSchema = z.object({
  status: z.enum([
    "PLACED",
    "ACCEPTED",
    "PREPARING",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
    "CANCELLED",
  ]),
  canCancel: z.boolean(),
  etaRemainingMin: z.number(),
  etaRemainingSec: z.number(),
  simSpeed: z.number(),
  steps: z.array(
    z.object({
      status: z.string(),
      completed: z.boolean(),
      reachedAt: z.string().nullable(),
      estimatedAt: z.string(),
    })
  ),
});

export const OrderOutput = z.object({
  ok: z.literal(true),
  orderId: z.string(),
  restaurantId: z.string(),
  restaurantName: z.string(),
  items: z.array(
    z.object({
      dishId: z.string(),
      name: z.string(),
      price: z.number(),
      qty: z.number(),
    })
  ),
  total: z.number(),
  etaMin: z.number(),
  placedAt: z.string(),
  cancelledAt: z.string().nullable().optional(),
  status: z.string(),
  etaRemainingMin: z.number().optional(),
  canCancel: z.boolean().optional(),
  timeline: OrderTimelineSchema,
});

export const TrackOrderInput = {
  orderId: z.string().min(1).describe("Order ID to track"),
};

export const CancelOrderInput = {
  orderId: z.string().min(1).describe("Order ID to cancel (only allowed before PREPARING)"),
};

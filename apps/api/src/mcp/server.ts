import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Request, Response } from "express";
import type { AuthenticatedRequest } from "../auth/middleware.js";
import type { UserRow } from "../db/schema.js";
import { addToCart, viewCart } from "../domain/cart.js";
import { DomainError } from "../domain/errors.js";
import { cancelOrder, placeOrder, previewOrder, trackOrder } from "../domain/orders.js";
import { getMenu, searchRestaurants } from "../domain/search.js";
import {
  AddToCartInput,
  CancelOrderInput,
  CartOutput,
  GetMenuInput,
  GetMenuOutput,
  OrderOutput,
  PlaceOrderInput,
  PreviewOrderOutput,
  SearchRestaurantsInput,
  SearchRestaurantsOutput,
  TrackOrderInput,
} from "./schemas.js";

function getUserFromCtx(extra: unknown): UserRow {
  const authExtra = extra as { authInfo?: { extra?: { user?: UserRow } } } | undefined;
  const user = authExtra?.authInfo?.extra?.user;
  if (!user) {
    throw new DomainError("UNAUTHORIZED", "Authenticated user missing in MCP context", 401);
  }
  return user;
}

function toolOk<T extends Record<string, unknown>>(payload: T, summary: string) {
  const structured = { ok: true as const, ...payload };
  return {
    structuredContent: structured,
    content: [{ type: "text" as const, text: `${summary}\n${JSON.stringify(structured)}` }],
  };
}

function toolFail(err: unknown) {
  if (err instanceof DomainError) {
    const body = err.toJSON();
    return {
      isError: true,
      structuredContent: body,
      content: [{ type: "text" as const, text: JSON.stringify(body) }],
    };
  }
  const message = err instanceof Error ? err.message : "Unknown error";
  const body = { ok: false as const, code: "INTERNAL_ERROR", message };
  return {
    isError: true,
    structuredContent: body,
    content: [{ type: "text" as const, text: JSON.stringify(body) }],
  };
}

export function createTwiggyMcpServer(): McpServer {
  const server = new McpServer({
    name: "twiggy-genie-mcp",
    version: "1.0.0",
  });

  server.registerTool(
    "search_restaurants",
    {
      description:
        "Search open restaurants in the user's city with ETA and safe matching dishes filtered by the user's diet and allergens.",
      inputSchema: SearchRestaurantsInput,
      outputSchema: SearchRestaurantsOutput.shape,
    },
    async (args, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        const restaurants = await searchRestaurants(user, args);
        const summary =
          restaurants.length === 0
            ? "No matching open safe restaurants found."
            : `Found ${restaurants.length} open restaurant(s): ${restaurants
                .map((r) => `${r.name} (ETA ${r.etaMin}m, ${r.matchingDishes.length} safe dishes)`)
                .join(", ")}`;
        return toolOk({ restaurants }, summary);
      } catch (err) {
        return toolFail(err);
      }
    }
  );

  server.registerTool(
    "get_menu",
    {
      description:
        "Get a restaurant's menu filtered by the user's diet and allergens (unsafe dishes are hidden).",
      inputSchema: GetMenuInput,
      outputSchema: GetMenuOutput.shape,
    },
    async (args, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        const menu = await getMenu(user, args.restaurantId, {
          maxPrice: args.maxPrice,
          maxSpice: args.maxSpice,
          includeDescription: args.includeDescription,
        });
        const summary = `${menu.restaurant.name}: ${menu.dishes.length} safe dish(es) available (${menu.filteredOutCount} filtered out for diet/allergens).`;
        return toolOk(menu, summary);
      } catch (err) {
        return toolFail(err);
      }
    }
  );

  server.registerTool(
    "add_to_cart",
    {
      description:
        "Add, update, or remove a dish in the user's cart. Enforces diet, allergen, open-hours, and single-restaurant cart rules.",
      inputSchema: AddToCartInput,
      outputSchema: CartOutput.shape,
    },
    async (args, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        const cart = await addToCart(user, args.dishId, args.qty, {
          notes: args.notes,
          action: args.action,
        });
        const summary =
          cart.items.length === 0
            ? "Cart is now empty."
            : `Cart updated (${cart.restaurant?.name}): ${cart.items
                .map((i) => `${i.qty}x ${i.name}`)
                .join(", ")}. Total Rs. ${cart.total}, ETA ${cart.etaMin}m.`;
        return toolOk(cart as unknown as Record<string, unknown>, summary);
      } catch (err) {
        return toolFail(err);
      }
    }
  );

  server.registerTool(
    "view_cart",
    {
      description: "View current cart items, subtotal, delivery fee, taxes, total, and ETA.",
      outputSchema: CartOutput.shape,
    },
    async (ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        const cart = await viewCart(user);
        const summary =
          cart.items.length === 0
            ? "Your cart is empty."
            : `Cart at ${cart.restaurant?.name}: ${cart.items
                .map((i) => `${i.qty}x ${i.name}`)
                .join(", ")}. Total Rs. ${cart.total}, ETA ${cart.etaMin}m.`;
        return toolOk(cart as unknown as Record<string, unknown>, summary);
      } catch (err) {
        return toolFail(err);
      }
    }
  );

  server.registerTool(
    "preview_order",
    {
      description:
        "Preview the current cart and issue a single-use, user-bound, 5-minute confirmationId required by place_order.",
      outputSchema: PreviewOrderOutput.shape,
    },
    async (ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        const preview = await previewOrder(user);
        const summary = `Order preview for ${preview.restaurant.name}: Total Rs. ${preview.total}, ETA ${preview.etaMin}m. confirmationId=${preview.confirmationId}${
          preview.requiresHighValueAck ? " (HIGH VALUE > Rs. 2000: requires explicit ack)" : ""
        }`;
        return toolOk(preview as unknown as Record<string, unknown>, summary);
      } catch (err) {
        return toolFail(err);
      }
    }
  );

  server.registerTool(
    "place_order",
    {
      description:
        "Place an order using a valid, unused, unexpired confirmationId issued by preview_order.",
      inputSchema: PlaceOrderInput,
      outputSchema: OrderOutput.shape,
    },
    async (args, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        const order = await placeOrder(
          user,
          args.confirmationId,
          Boolean(args.confirmHighValue)
        );
        const summary = `Order ${order.orderId} placed at ${order.restaurantName}. Total Rs. ${order.total}, status=${order.status}, ETA ${order.etaMin}m.`;
        return toolOk(order as unknown as Record<string, unknown>, summary);
      } catch (err) {
        return toolFail(err);
      }
    }
  );

  server.registerTool(
    "track_order",
    {
      description: "Track live order status, timeline steps, and remaining ETA.",
      inputSchema: TrackOrderInput,
      outputSchema: OrderOutput.shape,
    },
    async (args, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        const order = await trackOrder(user, args.orderId);
        const summary = `Order ${order.orderId} (${order.restaurantName}): status=${order.status}, ETA remaining ${order.etaRemainingMin}m.`;
        return toolOk(order as unknown as Record<string, unknown>, summary);
      } catch (err) {
        return toolFail(err);
      }
    }
  );

  server.registerTool(
    "cancel_order",
    {
      description: "Cancel an order (allowed only while status is PLACED or ACCEPTED).",
      inputSchema: CancelOrderInput,
      outputSchema: OrderOutput.shape,
    },
    async (args, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        const order = await cancelOrder(user, args.orderId);
        const summary = `Order ${order.orderId} cancelled.`;
        return toolOk(order as unknown as Record<string, unknown>, summary);
      } catch (err) {
        return toolFail(err);
      }
    }
  );

  return server;
}

export async function handleMcpRequest(req: Request, res: Response): Promise<void> {
  const authReq = req as AuthenticatedRequest;
  const server = createTwiggyMcpServer();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  res.on("close", () => {
    void transport.close();
    void server.close();
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(
      authReq as unknown as Parameters<StreamableHTTPServerTransport["handleRequest"]>[0],
      res,
      req.body
    );
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: "2.0",
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : "Internal MCP server error",
        },
        id: null,
      });
    }
  }
}

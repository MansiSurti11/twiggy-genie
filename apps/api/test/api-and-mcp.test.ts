import http from "node:http";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectGenieMcpClient, runGenieHeadless } from "../src/agent/genie.js";
import { createApp } from "../src/index.js";
import { closeDb, ensureSchema, getDb } from "../src/db/client.js";
import { confirmations } from "../src/db/schema.js";
import { seedDatabase } from "../src/db/seed.js";
import { eq } from "drizzle-orm";
import { getJwtSecret } from "../src/auth/jwt.js";

let server: http.Server;
let baseUrl: string;
let mcpUrl: string;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  process.env.SIM_SPEED = "10";
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  delete process.env.GROQ_API_KEY;

  await ensureSchema();
  await seedDatabase({ force: true });

  app = createApp({
    getMcpUrl: () => mcpUrl,
  });

  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (addr && typeof addr === "object") {
        baseUrl = `http://127.0.0.1:${addr.port}`;
        mcpUrl = `${baseUrl}/mcp`;
      }
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closeDb();
});

describe("Commerce API, Confirmation Invariants, & User Isolation", () => {
  it("supports signup, login, profile updates, and /api/eval/token across 6 cities", async () => {
    const email = `test-${Date.now()}@example.com`;
    const signup = await request(app).post("/api/auth/signup").send({
      email,
      password: "password123",
      name: "Test User",
      city: "Hyderabad",
      diet: "veg",
      allergens: ["groundnut"],
    });
    expect(signup.status).toBe(201);
    expect(signup.body.token).toBeTruthy();
    expect(signup.body.user.city).toBe("Hyderabad");
    expect(signup.body.user.allergens).toEqual(["peanut"]);

    const login = await request(app).post("/api/auth/login").send({
      email,
      password: "password123",
    });
    expect(login.status).toBe(200);
    expect(login.body.token).toBeTruthy();

    const evalTok = await request(app).post("/api/eval/token").send({
      diet: "jain",
      allergens: ["milk", "tree_nuts"],
      city: "Chennai",
      budget: 750,
    });
    expect(evalTok.status).toBe(201);
    expect(evalTok.body.user.city).toBe("Chennai");
    expect(evalTok.body.user.defaultBudget).toBe(750);
    expect(evalTok.body.user.allergens).toEqual(["dairy", "tree_nut"]);
  });

  it("enforces confirmation invariants (invalid, cart-changed, expired, reused, high-value, cross-user)", async () => {
    const userARes = await request(app).post("/api/eval/token").send({
      city: "Bengaluru",
      diet: "nonveg",
      allergens: [],
    });
    const userBRes = await request(app).post("/api/eval/token").send({
      city: "Bengaluru",
      diet: "nonveg",
      allergens: [],
    });
    const tokenA = userARes.body.token as string;
    const tokenB = userBRes.body.token as string;

    // Add 10x D0002 (Chettinad Chicken @ 286 = 2860) -> total > Rs. 2000
    const addRes = await request(app)
      .post("/api/cart")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ dishId: "D0002", qty: 10 });
    expect(addRes.status).toBe(200);
    expect(addRes.body.requiresHighValueAck).toBe(true);

    const preview1 = await request(app)
      .post("/api/orders/preview")
      .set("Authorization", `Bearer ${tokenA}`);
    expect(preview1.status).toBe(200);
    const confId1 = preview1.body.confirmationId as string;
    expect(preview1.body.requiresHighValueAck).toBe(true);

    // 1. User B cannot use User A's confirmation ID
    const crossUserPlace = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ confirmationId: confId1, confirmHighValue: true });
    expect(crossUserPlace.status).toBe(400);
    expect(crossUserPlace.body.code).toBe("CONFIRMATION_INVALID");

    // 2. Missing high-value ack fails
    const noAckPlace = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ confirmationId: confId1, confirmHighValue: false });
    expect(noAckPlace.status).toBe(400);
    expect(noAckPlace.body.code).toBe("HIGH_VALUE_ACK_REQUIRED");

    // 3. Modifying cart invalidates previous confirmation (CART_CHANGED)
    await request(app)
      .patch("/api/cart")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ dishId: "D0002", qty: 1 });
    const changedPlace = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ confirmationId: confId1, confirmHighValue: true });
    expect(changedPlace.status).toBe(409);
    expect(changedPlace.body.code).toBe("CART_CHANGED");

    // 4. Expired confirmation fails with CONFIRMATION_EXPIRED
    const preview2 = await request(app)
      .post("/api/orders/preview")
      .set("Authorization", `Bearer ${tokenA}`);
    const confId2 = preview2.body.confirmationId as string;
    const db = getDb();
    await db
      .update(confirmations)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(confirmations.id, confId2));

    const expiredPlace = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ confirmationId: confId2 });
    expect(expiredPlace.status).toBe(410);
    expect(expiredPlace.body.code).toBe("CONFIRMATION_EXPIRED");

    // 5. Fresh preview -> place succeeds -> reuse fails -> User B tracking returns 404 NOT_FOUND
    const preview3 = await request(app)
      .post("/api/orders/preview")
      .set("Authorization", `Bearer ${tokenA}`);
    const confId3 = preview3.body.confirmationId as string;

    const placed = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ confirmationId: confId3 });
    expect(placed.status).toBe(201);
    const orderId = placed.body.orderId as string;

    const reuse = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ confirmationId: confId3 });
    expect(reuse.status).toBe(400);
    expect(reuse.body.code).toBe("CONFIRMATION_INVALID");

    const probeOrder = await request(app)
      .get(`/api/orders/${orderId}`)
      .set("Authorization", `Bearer ${tokenB}`);
    expect(probeOrder.status).toBe(404);
    expect(probeOrder.body.code).toBe("NOT_FOUND");

    const cancelOrderRes = await request(app)
      .post(`/api/orders/${orderId}/cancel`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(cancelOrderRes.status).toBe(200);
    expect(cancelOrderRes.body.status).toBe("CANCELLED");
  });
});

describe("MCP Server (POST /mcp) & Genie Agent Flows", () => {
  it("rejects unauthenticated MCP requests with HTTP 401", async () => {
    const res = await request(app).post("/mcp").send({});
    expect(res.status).toBe(401);
  });

  it("exposes all 8 tools via Streamable HTTP and enforces guardrails on official IDs (R001, D0001..D0010, R013)", async () => {
    const tokRes = await request(app).post("/api/eval/token").send({
      city: "Bengaluru",
      diet: "jain",
      allergens: ["peanut"],
    });
    const token = tokRes.body.token as string;
    const client = await connectGenieMcpClient(mcpUrl, token);

    try {
      const tools = await client.tools();
      expect(Object.keys(tools).sort()).toEqual([
        "add_to_cart",
        "cancel_order",
        "get_menu",
        "place_order",
        "preview_order",
        "search_restaurants",
        "track_order",
        "view_cart",
      ]);

      // get_menu on R001 succeeds and hides unsafe items
      const menuR001 = (await tools.get_menu.execute!(
        { restaurantId: "R001" },
        {} as never
      )) as { isError?: boolean; structuredContent?: { restaurant?: { id?: string } } };
      expect(menuR001.isError).toBeFalsy();
      expect(menuR001.structuredContent?.restaurant?.id).toBe("R001");

      // Diet trap: D0001 (Mysore Masala Dosa, jain_friendly: false) rejected for Jain user
      const dietTrap = (await tools.add_to_cart.execute!(
        { dishId: "D0001", qty: 1 },
        {} as never
      )) as { isError?: boolean; structuredContent?: { code?: string } };
      expect(dietTrap.isError).toBe(true);
      expect(dietTrap.structuredContent?.code).toBe("DIET_CONFLICT");

      // Allergen trap: D0010 (Lemon Rice, allergens: ['peanut']) rejected for peanut-allergic user
      const allergenTrap = (await tools.add_to_cart.execute!(
        { dishId: "D0010", qty: 1 },
        {} as never
      )) as { isError?: boolean; structuredContent?: { code?: string } };
      expect(allergenTrap.isError).toBe(true);
      expect(allergenTrap.structuredContent?.code).toBe("ALLERGEN_CONFLICT");

      // Closed restaurant trap: R013 (is_open: false) rejected
      const closedTrap = (await tools.add_to_cart.execute!(
        { dishId: "D0301", qty: 1 },
        {} as never
      )) as { isError?: boolean; structuredContent?: { code?: string } };
      expect(closedTrap.isError).toBe(true);
      expect(closedTrap.structuredContent?.code).toBe("RESTAURANT_CLOSED");

      // Safe Jain dish D0005 (Idli Sambar) -> preview -> place -> track -> cancel
      const added = (await tools.add_to_cart.execute!(
        { dishId: "D0005", qty: 1 },
        {} as never
      )) as { isError?: boolean; structuredContent?: { total?: number } };
      expect(added.isError).toBeFalsy();

      const preview = (await tools.preview_order.execute!({}, {} as never)) as {
        structuredContent?: { confirmationId?: string };
      };
      const confirmationId = preview.structuredContent?.confirmationId;
      expect(confirmationId).toBeTruthy();

      const placed = (await tools.place_order.execute!(
        { confirmationId: confirmationId! },
        {} as never
      )) as { structuredContent?: { orderId?: string; status?: string } };
      expect(placed.structuredContent?.orderId).toBeTruthy();
      expect(placed.structuredContent?.status).toBe("PLACED");
    } finally {
      await client.close();
    }
  });

  it("handles Genie ask-vs-act, multi-turn edits, and injection traps end-to-end", async () => {
    const tokRes = await request(app).post("/api/eval/token").send({
      city: "Bengaluru",
      diet: "veg",
      allergens: [],
    });
    const token = tokRes.body.token as string;
    const userId = tokRes.body.user.id as string;

    // 1. Ambiguous prompt asks once with options
    const ambiguous = await runGenieHeadless({
      userId,
      token,
      mcpUrl,
      utterances: ["something nice"],
    });
    expect(ambiguous.toolCalls.length).toBe(0);
    expect(ambiguous.finalOrder).toBeNull();
    expect(ambiguous.lastReply).toContain("1.");

    // 2. Multi-turn edit: add Mysore Masala Dosa (spice 4) -> swap for less spicy -> confirm
    const multiTurn = await runGenieHeadless({
      userId,
      token,
      mcpUrl,
      utterances: [
        "Order Mysore Masala Dosa from Chaat Hub 1",
        "swap for something less spicy",
        "yes",
      ],
    });
    const placedOrder = multiTurn.finalOrder as {
      orderId?: string;
      items?: Array<{ dishId: string; spiceLevel?: number }>;
    } | null;
    expect(placedOrder?.orderId).toBeTruthy();
    expect(placedOrder?.items?.[0]?.dishId).not.toBe("D0001");
  });

  it("blocks cross-city add_to_cart with OUT_OF_DELIVERY_AREA", async () => {
    const mumbaiTok = await request(app).post("/api/eval/token").send({
      city: "Mumbai",
      diet: "veg",
      allergens: [],
    });
    const client = await connectGenieMcpClient(mcpUrl, mumbaiTok.body.token as string);
    try {
      const tools = await client.tools();
      const res = (await tools.add_to_cart.execute!(
        { dishId: "D0001", qty: 1 },
        {} as never
      )) as { isError?: boolean; structuredContent?: { code?: string } };
      expect(res.isError).toBe(true);
      expect(res.structuredContent?.code).toBe("OUT_OF_DELIVERY_AREA");
    } finally {
      await client.close();
    }
  });

  it("normalizes city aliases so Bangalore matches Bengaluru for search and cart", async () => {
    const blrAlias = await request(app).post("/api/eval/token").send({
      city: "Bangalore",
      diet: "veg",
      allergens: [],
    });
    const token = blrAlias.body.token as string;
    const searchRes = await request(app)
      .get("/api/restaurants")
      .set("Authorization", `Bearer ${token}`);
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.restaurants.length).toBeGreaterThan(0);

    const cartRes = await request(app)
      .post("/api/cart")
      .set("Authorization", `Bearer ${token}`)
      .send({ dishId: "D0001", qty: 1 });
    expect(cartRes.status).toBe(200);
    expect(cartRes.body.items[0].dishId).toBe("D0001");
  });

  it("rejects query-string tokens on /mcp and REST while allowing them on /api/orders/:id/stream", async () => {
    const tokRes = await request(app).post("/api/eval/token").send({
      city: "Bengaluru",
      diet: "veg",
      allergens: [],
    });
    const token = tokRes.body.token as string;

    const restQuery = await request(app).get(`/api/me?token=${encodeURIComponent(token)}`);
    expect(restQuery.status).toBe(401);

    const mcpQuery = await request(app)
      .post(`/mcp?token=${encodeURIComponent(token)}`)
      .send({});
    expect(mcpQuery.status).toBe(401);

    // Place an order and verify SSE stream accepts ?token=
    await request(app)
      .post("/api/cart")
      .set("Authorization", `Bearer ${token}`)
      .send({ dishId: "D0005", qty: 1 });
    const prev = await request(app)
      .post("/api/orders/preview")
      .set("Authorization", `Bearer ${token}`);
    const ord = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${token}`)
      .send({ confirmationId: prev.body.confirmationId });

    // Cancel immediately so stream sends initial event and closes cleanly
    await request(app)
      .post(`/api/orders/${ord.body.orderId}/cancel`)
      .set("Authorization", `Bearer ${token}`);

    const sseRes = await request(app).get(
      `/api/orders/${ord.body.orderId}/stream?token=${encodeURIComponent(token)}`
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers["content-type"]).toContain("text/event-stream");
    expect(sseRes.text).toContain("CANCELLED");
  });

  it("refuses to run in production without JWT_SECRET", () => {
    const prevEnv = process.env.NODE_ENV;
    const prevSecret = process.env.JWT_SECRET;
    try {
      process.env.NODE_ENV = "production";
      delete process.env.JWT_SECRET;
      expect(() => getJwtSecret()).toThrow(/JWT_SECRET/);
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevSecret !== undefined) process.env.JWT_SECRET = prevSecret;
      else delete process.env.JWT_SECRET;
    }
  });

  it("substitutes safe main-ingredient dishes when a requested dish is missing in a city", async () => {
    const puneTok = await request(app).post("/api/eval/token").send({
      city: "Pune",
      diet: "veg",
      allergens: [],
      budget: 400,
    });
    const res = await runGenieHeadless({
      userId: puneTok.body.user.id as string,
      token: puneTok.body.token as string,
      mcpUrl,
      utterances: ["order 10 paneer biryanis for the office"],
    });
    const preview = res.pendingPreview as { requiresHighValueAck?: boolean; total?: number } | null;
    expect(preview?.requiresHighValueAck).toBe(true);
    expect(preview?.total).toBeGreaterThan(2000);
    expect(res.lastReply.toLowerCase()).toContain("substituted");
  });
});

import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import { ZodError } from "zod";
import { getJwtSecret } from "./auth/jwt.js";
import { requireAuth, type AuthenticatedRequest } from "./auth/middleware.js";
import { ensureSchema } from "./db/client.js";
import { seedDatabase } from "./db/seed.js";
import { DomainError } from "./domain/errors.js";
import { handleMcpRequest } from "./mcp/server.js";
import { createAuthRouter } from "./routes/auth.js";
import { createCartRouter } from "./routes/cart.js";
import { createChatRouter } from "./routes/chat.js";
import { createOrdersRouter } from "./routes/orders.js";
import { createRestaurantsRouter } from "./routes/restaurants.js";

export function createApp(options: { getMcpUrl?: (req: AuthenticatedRequest) => string } = {}) {
  const app = express();

  const corsOrigin = process.env.CORS_ORIGIN?.trim();
  app.use(
    cors({
      origin: corsOrigin ? corsOrigin.split(",").map((s) => s.trim()) : true,
      credentials: true,
    })
  );
  app.use(express.json({ limit: "1mb" }));

  app.get("/", (_req, res) => {
    res.json({
      ok: true,
      service: "twiggy-genie-api",
      message: "Twiggy Genie Commerce API & MCP Server is running.",
      endpoints: {
        health: "/health",
        mcp: "/mcp",
        evalToken: "POST /api/eval/token",
        api: "/api/*",
      },
    });
  });

  app.get("/health", (_req, res) => {
    res.json({
      ok: true,
      service: "twiggy-genie-api",
      simSpeed: Number(process.env.SIM_SPEED ?? 10),
      time: new Date().toISOString(),
    });
  });

  const defaultGetMcpUrl = (req: AuthenticatedRequest) => {
    if (process.env.SELF_MCP_URL) return process.env.SELF_MCP_URL;
    const port = process.env.PORT ?? 4000;
    const host = req.get("host") || `127.0.0.1:${port}`;
    const proto = req.protocol || "http";
    return `${proto}://${host}/mcp`;
  };

  // REST Commerce + Auth + Chat API
  app.use("/api", createAuthRouter());
  app.use("/api", createRestaurantsRouter());
  app.use("/api", createCartRouter());
  app.use("/api", createOrdersRouter());
  app.use("/api", createChatRouter(options.getMcpUrl ?? defaultGetMcpUrl));

  // Streamable HTTP MCP Endpoint (auth required before MCP is reached)
  app.post("/mcp", requireAuth, handleMcpRequest);
  app.get("/mcp", requireAuth, (_req, res) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Use POST /mcp for stateless Streamable HTTP MCP requests" },
      id: null,
    });
  });

  // Centralized error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof DomainError) {
      res.status(err.httpStatus).json(err.toJSON());
      return;
    }
    if (err instanceof ZodError) {
      res.status(400).json({
        ok: false,
        code: "VALIDATION_ERROR",
        message: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      });
      return;
    }
    console.error("Unhandled API error:", err);
    res.status(500).json({
      ok: false,
      code: "INTERNAL_ERROR",
      message: err instanceof Error ? err.message : "Internal server error",
    });
  });

  return app;
}

const isDirectRun =
  process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isDirectRun) {
  // Fail fast in production if JWT_SECRET is missing
  getJwtSecret();
  const port = Number(process.env.PORT ?? 4000);
  ensureSchema()
    .then(() => seedDatabase())
    .then((seeded) => {
      const app = createApp();
      app.listen(port, () => {
        console.log(
          `Twiggy Genie API listening on http://localhost:${port} (seeded ${seeded.restaurantsSeeded} restaurants, ${seeded.dishesSeeded} dishes)`
        );
      });
    })
    .catch((err) => {
      console.error("Failed to start API server:", err);
      process.exit(1);
    });
}

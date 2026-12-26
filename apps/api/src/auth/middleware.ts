import type { NextFunction, Request, Response } from "express";
import { eq } from "drizzle-orm";
import { getDb } from "../db/client.js";
import { users, type UserRow } from "../db/schema.js";
import { verifyJwt } from "./jwt.js";

export interface AuthenticatedRequest extends Request {
  user?: UserRow;
  auth?: {
    token: string;
    clientId: string;
    scopes: string[];
    extra: {
      user: UserRow;
    };
  };
}

export function extractBearerToken(
  req: Request,
  options: { allowQueryToken?: boolean } = {}
): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  if (options.allowQueryToken) {
    const queryToken = req.query.token;
    if (typeof queryToken === "string" && queryToken.trim()) {
      return queryToken.trim();
    }
  }
  return null;
}

function createAuthMiddleware(allowQueryToken: boolean) {
  return async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    const token = extractBearerToken(req, { allowQueryToken });
    if (!token) {
      res.status(401).json({
        ok: false,
        code: "UNAUTHORIZED",
        message: "Missing Authorization: Bearer <token>",
      });
      return;
    }

    try {
      const payload = verifyJwt(token);
      const db = getDb();
      const user = await db.query.users.findFirst({
        where: eq(users.id, payload.sub),
      });

      if (!user) {
        res.status(401).json({
          ok: false,
          code: "UNAUTHORIZED",
          message: "User not found for token",
        });
        return;
      }

      req.user = user;
      req.auth = {
        token,
        clientId: user.id,
        scopes: ["mcp"],
        extra: { user },
      };
      next();
    } catch {
      res.status(401).json({
        ok: false,
        code: "UNAUTHORIZED",
        message: "Invalid or expired bearer token",
      });
    }
  };
}

/** Strict header-only Bearer JWT auth for /mcp and all REST routes. */
export const requireAuth = createAuthMiddleware(false);

/** Allows ?token= fallback ONLY on the SSE order stream route (EventSource limitation). */
export const requireStreamAuth = createAuthMiddleware(true);

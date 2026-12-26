import { Router } from "express";
import { z } from "zod";
import { requireAuth, type AuthenticatedRequest } from "../auth/middleware.js";
import { getMenu, searchRestaurants } from "../domain/search.js";

const SearchQuerySchema = z.object({
  q: z.string().optional(),
  query: z.string().optional(),
  cuisine: z.string().optional(),
  veg: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "true")),
  maxPrice: z.coerce.number().positive().optional(),
  minRating: z.coerce.number().min(0).max(5).optional(),
  maxEta: z.coerce.number().positive().optional(),
  spice: z.coerce.number().int().min(0).max(5).optional(),
  minSpice: z.coerce.number().int().min(0).max(5).optional(),
  maxSpice: z.coerce.number().int().min(0).max(5).optional(),
  openNow: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "true")),
  limit: z.coerce.number().int().min(1).max(25).optional(),
  includeDescription: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "true")),
});

const MenuQuerySchema = z.object({
  maxPrice: z.coerce.number().positive().optional(),
  maxSpice: z.coerce.number().int().min(0).max(5).optional(),
  includeDescription: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "true")),
});

export function createRestaurantsRouter(): Router {
  const router = Router();

  router.get("/restaurants", requireAuth, async (req, res, next) => {
    try {
      const authReq = req as AuthenticatedRequest;
      const q = SearchQuerySchema.parse(req.query);
      const results = await searchRestaurants(authReq.user!, {
        query: q.q ?? q.query,
        cuisine: q.cuisine,
        vegOnly: q.veg,
        maxPrice: q.maxPrice,
        minRating: q.minRating,
        maxEtaMin: q.maxEta,
        spice: q.spice,
        minSpice: q.minSpice,
        maxSpice: q.maxSpice,
        openNow: q.openNow,
        limit: q.limit,
        includeDescription: q.includeDescription,
      });
      res.json({ ok: true, restaurants: results });
    } catch (err) {
      next(err);
    }
  });

  router.get("/restaurants/:id/menu", requireAuth, async (req, res, next) => {
    try {
      const authReq = req as AuthenticatedRequest;
      const q = MenuQuerySchema.parse(req.query);
      const result = await getMenu(authReq.user!, req.params.id, q);
      res.json({ ok: true, ...result });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

import { Router } from "express";
import { z } from "zod";
import { requireAuth, type AuthenticatedRequest } from "../auth/middleware.js";
import { addToCart, clearCart, viewCart } from "../domain/cart.js";

const AddCartSchema = z.object({
  dishId: z.string().min(1),
  qty: z.number().int().min(0).max(20).default(1),
  notes: z.string().max(120).optional(),
  action: z.enum(["add", "set", "remove"]).optional(),
  replaceRestaurant: z.boolean().optional(),
});

const PatchCartSchema = z.object({
  dishId: z.string().min(1),
  qty: z.number().int().min(0).max(20),
  notes: z.string().max(120).optional(),
});

export function createCartRouter(): Router {
  const router = Router();

  router.get("/cart", requireAuth, async (req, res, next) => {
    try {
      const authReq = req as AuthenticatedRequest;
      const cart = await viewCart(authReq.user!);
      res.json({ ok: true, ...cart });
    } catch (err) {
      next(err);
    }
  });

  router.post("/cart", requireAuth, async (req, res, next) => {
    try {
      const authReq = req as AuthenticatedRequest;
      const body = AddCartSchema.parse(req.body);
      const cart = await addToCart(authReq.user!, body.dishId, body.qty, {
        notes: body.notes,
        action: body.action,
        replaceRestaurant: body.replaceRestaurant,
      });
      res.json({ ok: true, ...cart });
    } catch (err) {
      next(err);
    }
  });

  router.patch("/cart", requireAuth, async (req, res, next) => {
    try {
      const authReq = req as AuthenticatedRequest;
      const body = PatchCartSchema.parse(req.body);
      const cart = await addToCart(authReq.user!, body.dishId, body.qty, {
        notes: body.notes,
        action: body.qty === 0 ? "remove" : "set",
      });
      res.json({ ok: true, ...cart });
    } catch (err) {
      next(err);
    }
  });

  router.delete("/cart", requireAuth, async (req, res, next) => {
    try {
      const authReq = req as AuthenticatedRequest;
      const dishId = typeof req.query.dishId === "string" ? req.query.dishId : undefined;
      if (dishId) {
        const cart = await addToCart(authReq.user!, dishId, 0, { action: "remove" });
        res.json({ ok: true, ...cart });
        return;
      }
      const cart = await clearCart(authReq.user!);
      res.json({ ok: true, ...cart });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

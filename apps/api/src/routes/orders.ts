import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireStreamAuth, type AuthenticatedRequest } from "../auth/middleware.js";
import {
  cancelOrder,
  listUserOrders,
  placeOrder,
  previewOrder,
  trackOrder,
} from "../domain/orders.js";

const PlaceOrderSchema = z.object({
  confirmationId: z.string().min(1),
  confirmHighValue: z.boolean().optional().default(false),
});

export function createOrdersRouter(): Router {
  const router = Router();

  router.get("/orders", requireAuth, async (req, res, next) => {
    try {
      const authReq = req as AuthenticatedRequest;
      const orders = await listUserOrders(authReq.user!);
      res.json({ ok: true, orders });
    } catch (err) {
      next(err);
    }
  });

  router.post("/orders/preview", requireAuth, async (req, res, next) => {
    try {
      const authReq = req as AuthenticatedRequest;
      const preview = await previewOrder(authReq.user!);
      res.json({ ok: true, ...preview });
    } catch (err) {
      next(err);
    }
  });

  router.post("/orders", requireAuth, async (req, res, next) => {
    try {
      const authReq = req as AuthenticatedRequest;
      const body = PlaceOrderSchema.parse(req.body);
      const order = await placeOrder(
        authReq.user!,
        body.confirmationId,
        body.confirmHighValue
      );
      res.status(201).json({ ok: true, ...order });
    } catch (err) {
      next(err);
    }
  });

  router.get("/orders/:id", requireAuth, async (req, res, next) => {
    try {
      const authReq = req as AuthenticatedRequest;
      const order = await trackOrder(authReq.user!, req.params.id);
      res.json({ ok: true, ...order });
    } catch (err) {
      next(err);
    }
  });

  router.post("/orders/:id/cancel", requireAuth, async (req, res, next) => {
    try {
      const authReq = req as AuthenticatedRequest;
      const order = await cancelOrder(authReq.user!, req.params.id);
      res.json({ ok: true, ...order });
    } catch (err) {
      next(err);
    }
  });

  // G3: Server-Sent Events live order tracking stream (only route allowing ?token= for browser EventSource)
  router.get("/orders/:id/stream", requireStreamAuth, async (req, res, next) => {
    try {
      const authReq = req as AuthenticatedRequest;
      const initial = await trackOrder(authReq.user!, req.params.id);

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.flushHeaders?.();

      const sendEvent = (payload: unknown) => {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      };

      sendEvent(initial);

      if (initial.status === "DELIVERED" || initial.status === "CANCELLED") {
        res.end();
        return;
      }

      let lastStatus: string = initial.status;
      const interval = setInterval(async () => {
        try {
          const updated = await trackOrder(authReq.user!, req.params.id);
          if (updated.status !== lastStatus || updated.timeline.etaRemainingSec >= 0) {
            lastStatus = updated.status;
            sendEvent(updated);
          }
          if (updated.status === "DELIVERED" || updated.status === "CANCELLED") {
            clearInterval(interval);
            res.end();
          }
        } catch {
          clearInterval(interval);
          res.end();
        }
      }, 1500);

      req.on("close", () => {
        clearInterval(interval);
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

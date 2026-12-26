import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { requireAuth, type AuthenticatedRequest } from "../auth/middleware.js";
import {
  createEvalToken,
  loginUser,
  sanitizeUser,
  signupUser,
  updateUserProfile,
} from "../auth/service.js";

const DietSchema = z.enum(["veg", "jain", "eggetarian", "nonveg"]);

const SignupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  name: z.string().min(1),
  city: z.string().optional(),
  address: z.string().optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
  diet: DietSchema.optional(),
  allergens: z.array(z.string()).optional(),
  defaultBudget: z.number().int().positive().optional(),
});

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const UpdateMeSchema = z.object({
  name: z.string().min(1).optional(),
  city: z.string().min(1).optional(),
  address: z.string().min(1).optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
  diet: DietSchema.optional(),
  allergens: z.array(z.string()).optional(),
  defaultBudget: z.number().int().nonnegative().optional(),
  default_budget: z.number().int().nonnegative().optional(),
});

const EvalTokenSchema = z
  .object({
    name: z.string().optional(),
    email: z.string().email().optional(),
    city: z.string().optional(),
    address: z.string().optional(),
    lat: z.number().optional(),
    lng: z.number().optional(),
    diet: DietSchema.optional(),
    allergens: z.array(z.string()).optional(),
    budget: z.number().int().nonnegative().optional(),
    defaultBudget: z.number().int().nonnegative().optional(),
    default_budget: z.number().int().nonnegative().optional(),
  })
  .optional()
  .default({});

export const evalTokenRateLimiter = rateLimit({
  windowMs: 60_000,
  max: process.env.NODE_ENV === "test" ? 1000 : 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, code: "RATE_LIMITED", message: "Too many /api/eval/token requests" },
});

export function createAuthRouter(): Router {
  const router = Router();

  router.post("/auth/signup", async (req, res, next) => {
    try {
      const parsed = SignupSchema.parse(req.body);
      const result = await signupUser(parsed);
      res.status(201).json({ ok: true, ...result });
    } catch (err) {
      next(err);
    }
  });

  router.post("/auth/login", async (req, res, next) => {
    try {
      const parsed = LoginSchema.parse(req.body);
      const result = await loginUser(parsed.email, parsed.password);
      res.json({ ok: true, ...result });
    } catch (err) {
      next(err);
    }
  });

  router.get("/me", requireAuth, (req, res) => {
    const authReq = req as AuthenticatedRequest;
    res.json({ ok: true, user: sanitizeUser(authReq.user!) });
  });

  router.put("/me", requireAuth, async (req, res, next) => {
    try {
      const authReq = req as AuthenticatedRequest;
      const parsed = UpdateMeSchema.parse(req.body);
      const user = await updateUserProfile(authReq.user!.id, parsed);
      res.json({ ok: true, user });
    } catch (err) {
      next(err);
    }
  });

  router.post("/eval/token", evalTokenRateLimiter, async (req, res, next) => {
    try {
      const parsed = EvalTokenSchema.parse(req.body ?? {});
      const result = await createEvalToken(parsed);
      res.status(201).json({ ok: true, ...result });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

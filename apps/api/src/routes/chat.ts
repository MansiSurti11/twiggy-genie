import { formatDataStreamPart, pipeDataStreamToResponse, type CoreMessage } from "ai";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { requireAuth, type AuthenticatedRequest } from "../auth/middleware.js";
import { runGenieTurn } from "../agent/genie.js";

const ChatMessageSchema = z.object({
  role: z.enum(["user", "assistant", "system"]),
  content: z.string(),
});

const ChatRequestSchema = z.object({
  messages: z.array(ChatMessageSchema).min(1),
  pendingPreview: z
    .object({
      confirmationId: z.string().optional(),
      requiresHighValueAck: z.boolean().optional(),
      total: z.number().optional(),
    })
    .nullable()
    .optional(),
  clarifyingQuestionsAsked: z.number().int().min(0).optional(),
});

export const chatRateLimiter = rateLimit({
  windowMs: 60_000,
  max: process.env.NODE_ENV === "test" ? 1000 : 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, code: "RATE_LIMITED", message: "Too many chat requests" },
});

export function createChatRouter(getMcpUrl: (req: AuthenticatedRequest) => string): Router {
  const router = Router();

  router.post("/chat", chatRateLimiter, requireAuth, async (req, res, next) => {
    try {
      const authReq = req as AuthenticatedRequest;
      const body = ChatRequestSchema.parse(req.body);
      const messages = body.messages as CoreMessage[];
      const mcpUrl = getMcpUrl(authReq);

      pipeDataStreamToResponse(res, {
        status: 200,
        execute: async (dataStream) => {
          const turn = await runGenieTurn({
            userId: authReq.user!.id,
            token: authReq.auth!.token,
            mcpUrl,
            messages,
            pendingPreview: body.pendingPreview ?? null,
            clarifyingQuestionsAsked: body.clarifyingQuestionsAsked ?? 0,
            streamWriter: {
              writeData: (d) => dataStream.writeData(d as never),
              mergeStream: (result) => result.mergeIntoDataStream(dataStream),
            },
          });

          if (
            turn.askedClarifyingQuestion ||
            (!process.env.GEMINI_API_KEY?.trim() &&
              !process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() &&
              !process.env.GROQ_API_KEY?.trim())
          ) {
            dataStream.write(formatDataStreamPart("text", turn.reply));
          }

          dataStream.writeData({
            type: "turn_meta",
            toolCalls: turn.toolCalls,
            askedClarifyingQuestion: turn.askedClarifyingQuestion,
            clarifyingOptions: turn.clarifyingOptions ?? [],
            latestCart: turn.latestCart ?? null,
            latestPreview: turn.latestPreview ?? null,
            latestOrder: turn.latestOrder ?? null,
          } as never);
        },
        onError: (err) => {
          return err instanceof Error ? err.message : "Genie chat error";
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

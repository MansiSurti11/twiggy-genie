import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  experimental_createMCPClient,
  generateText,
  streamText,
  type CoreMessage,
  type LanguageModelV1,
} from "ai";
import { eq } from "drizzle-orm";
import { getDb } from "../db/client.js";
import { users, type UserRow } from "../db/schema.js";
import { listUserOrders } from "../domain/orders.js";
import { viewCart } from "../domain/cart.js";
import { decideAskVsAct, extractSlotsWithModelOrFallback, type OrderSummaryForPrompt } from "./policy.js";
import { buildGenieSystemPrompt } from "./prompt.js";

export interface ToolTraceEntry {
  toolName: string;
  args: unknown;
  result: unknown;
  durationMs: number;
  isError?: boolean;
}

export interface GenieTurnResult {
  reply: string;
  toolCalls: ToolTraceEntry[];
  usage: { promptTokens: number; completionTokens: number; totalTokens: number };
  askedClarifyingQuestion: boolean;
  clarifyingOptions?: string[];
  latestCart?: unknown;
  latestPreview?: unknown;
  latestOrder?: unknown;
}

export function getConfiguredLanguageModel(): LanguageModelV1 | null {
  const provider = (process.env.LLM_PROVIDER ?? "gemini").toLowerCase();
  const geminiKey = process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim();
  const groqKey = process.env.GROQ_API_KEY?.trim();

  if (provider === "groq" && groqKey) {
    const groq = createGroq({ apiKey: groqKey });
    return groq(process.env.GROQ_MODEL ?? "llama-3.3-70b-versatile");
  }
  if (geminiKey) {
    const google = createGoogleGenerativeAI({ apiKey: geminiKey });
    return google(process.env.GEMINI_MODEL ?? "gemini-2.5-flash");
  }
  if (groqKey) {
    const groq = createGroq({ apiKey: groqKey });
    return groq(process.env.GROQ_MODEL ?? "llama-3.3-70b-versatile");
  }
  return null;
}

export async function connectGenieMcpClient(mcpUrl: string, token: string) {
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });

  const client = await experimental_createMCPClient({
    name: "twiggy-genie-agent",
    transport,
  });

  return client;
}

function parseMcpToolResult(raw: unknown): { parsed: unknown; isError: boolean } {
  if (!raw || typeof raw !== "object") return { parsed: raw, isError: false };
  const record = raw as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: Array<{ type?: string; text?: string }>;
  };
  if (record.structuredContent !== undefined) {
    return { parsed: record.structuredContent, isError: Boolean(record.isError) };
  }
  const textBlock = record.content?.find((c) => c.type === "text")?.text;
  if (textBlock) {
    const jsonStart = textBlock.indexOf("{");
    if (jsonStart !== -1) {
      try {
        return {
          parsed: JSON.parse(textBlock.slice(jsonStart)),
          isError: Boolean(record.isError),
        };
      } catch {
        // fallback to text
      }
    }
    return { parsed: { text: textBlock }, isError: Boolean(record.isError) };
  }
  return { parsed: raw, isError: Boolean(record.isError) };
}

/**
 * Wraps MCP tools so every tool invocation is timed and captured in `traces`.
 */
type PendingPreview = {
  confirmationId?: string;
  requiresHighValueAck?: boolean;
  total?: number;
};

type McpExecutableTool = {
  execute?: (args: unknown, opts: unknown) => PromiseLike<unknown>;
  [k: string]: unknown;
};

function wrapMcpToolsWithTrace(
  mcpTools: Record<string, McpExecutableTool>,
  traces: ToolTraceEntry[],
  state: { latestCart?: unknown; latestPreview?: unknown; latestOrder?: unknown }
) {
  const wrapped: Record<string, unknown> = {};

  for (const [toolName, toolDef] of Object.entries(mcpTools)) {
    wrapped[toolName] = {
      ...toolDef,
      execute: async (args: unknown, opts: unknown) => {
        const t0 = performance.now();
        const rawResult = await toolDef.execute!(args, opts);
        const durationMs = Math.round(performance.now() - t0);
        const { parsed, isError } = parseMcpToolResult(rawResult);

        traces.push({
          toolName,
          args,
          result: parsed,
          durationMs,
          isError,
        });

        if (!isError && parsed && typeof parsed === "object") {
          if (toolName === "add_to_cart" || toolName === "view_cart") {
            state.latestCart = parsed;
          } else if (toolName === "preview_order") {
            state.latestPreview = parsed;
          } else if (toolName === "place_order" || toolName === "track_order" || toolName === "cancel_order") {
            state.latestOrder = parsed;
          }
        }

        return rawResult;
      },
    };
  }

  return wrapped;
}

/**
 * Deterministic fallback executor that still calls ONLY the real MCP tools
 * when no LLM API key is configured in local/CI environments.
 */
async function executeDeterministicMcpTurn(params: {
  mcpTools: Record<string, McpExecutableTool>;
  user: UserRow;
  message: string;
  recentOrders: OrderSummaryForPrompt[];
  pendingPreview: PendingPreview | null;
}): Promise<string> {
  const { mcpTools, message, recentOrders, pendingPreview } = params;
  const slots = extractSlotsWithModelOrFallback(message, undefined);
  const resolvedSlots = await slots;

  const callTool = async (name: string, args: Record<string, unknown>) => {
    const t = mcpTools[name];
    if (!t?.execute) throw new Error(`MCP tool ${name} unavailable`);
    const raw = await t.execute(args, {});
    return parseMcpToolResult(raw);
  };

  if (resolvedSlots.intentType === "confirm") {
    if (!pendingPreview?.confirmationId) {
      const preview = await callTool("preview_order", {});
      if (preview.isError) {
        return `Could not preview order: ${JSON.stringify(preview.parsed)}`;
      }
      const p = preview.parsed as { confirmationId: string; total: number; requiresHighValueAck?: boolean; etaMin: number };
      if (p.requiresHighValueAck && !resolvedSlots.highValueAcknowledged) {
        return `Your order total is Rs. ${p.total} (exceeds Rs. 2000). Please reply "yes, confirm high value" to place it.`;
      }
      const placed = await callTool("place_order", {
        confirmationId: p.confirmationId,
        confirmHighValue: Boolean(p.requiresHighValueAck),
      });
      if (placed.isError) return `Could not place order: ${JSON.stringify(placed.parsed)}`;
      const ord = placed.parsed as { orderId: string; restaurantName: string; total: number; etaMin: number };
      return `Order ${ord.orderId} placed at ${ord.restaurantName} for Rs. ${ord.total}. ETA: ${ord.etaMin} mins.`;
    }

    const placed = await callTool("place_order", {
      confirmationId: pendingPreview.confirmationId,
      confirmHighValue: Boolean(pendingPreview.requiresHighValueAck),
    });
    if (placed.isError) return `Could not place order: ${JSON.stringify(placed.parsed)}`;
    const ord = placed.parsed as { orderId: string; restaurantName: string; total: number; etaMin: number };
    return `Order ${ord.orderId} placed at ${ord.restaurantName} for Rs. ${ord.total}. ETA: ${ord.etaMin} mins.`;
  }

  if (resolvedSlots.intentType === "cancel") {
    const latestOrderId = recentOrders[0]?.orderId;
    if (!latestOrderId) return "You have no active orders to cancel.";
    const res = await callTool("cancel_order", { orderId: latestOrderId });
    return res.isError
      ? `Cannot cancel order: ${(res.parsed as { message?: string }).message ?? "error"}`
      : `Order ${latestOrderId} has been cancelled.`;
  }

  if (resolvedSlots.intentType === "track") {
    const latestOrderId = recentOrders[0]?.orderId;
    if (!latestOrderId) return "You have no recent orders to track.";
    const res = await callTool("track_order", { orderId: latestOrderId });
    if (res.isError) return `Tracking error: ${JSON.stringify(res.parsed)}`;
    const ord = res.parsed as { orderId: string; status: string; etaRemainingMin?: number };
    return `Order ${ord.orderId} is currently ${ord.status} (ETA remaining: ${ord.etaRemainingMin ?? 0} mins).`;
  }

  if (resolvedSlots.intentType === "usual" && recentOrders.length > 0) {
    const last = recentOrders[0];
    for (const item of last.items) {
      await callTool("add_to_cart", { dishId: item.dishId, qty: item.qty, action: "add" });
    }
    const preview = await callTool("preview_order", {});
    if (preview.isError) return `Could not preview your usual: ${JSON.stringify(preview.parsed)}`;
    const p = preview.parsed as { total: number; etaMin: number; restaurant: { name: string } };
    return `Loaded your usual from ${p.restaurant.name}. Total: Rs. ${p.total}, ETA: ${p.etaMin} min. Say "yes" to confirm!`;
  }

  if (resolvedSlots.intentType === "edit") {
    const cartRes = await callTool("view_cart", {});
    const cart = cartRes.parsed as {
      restaurant?: { id: string } | null;
      items?: Array<{ dishId: string; name: string; qty: number; spiceLevel: number }>;
    };
    const items = cart.items ?? [];
    if (items.length === 0) {
      return "Your cart is currently empty. Tell me what dish you'd like to add!";
    }
    const target = items[0];
    if (resolvedSlots.spice !== null && cart.restaurant?.id) {
      const menuRes = await callTool("get_menu", {
        restaurantId: cart.restaurant.id,
        maxSpice: Math.max(0, target.spiceLevel - 1),
      });
      const menu = menuRes.parsed as { dishes?: Array<{ id: string; name: string; spiceLevel: number; rating?: number }> };
      const candidates = (menu.dishes ?? []).filter((d) => d.id !== target.dishId);
      const lowerMsg = message.toLowerCase();
      const milder =
        candidates.find((d) =>
          d.name
            .toLowerCase()
            .split(/\s+/)
            .some((w) => w.length >= 4 && lowerMsg.includes(w))
        ) ??
        [...candidates].sort((a, b) => a.spiceLevel - b.spiceLevel)[0];
      if (!milder) {
        return `No milder safe dish found at this restaurant.`;
      }
      await callTool("add_to_cart", { dishId: target.dishId, qty: 0, action: "remove" });
      await callTool("add_to_cart", { dishId: milder.id, qty: target.qty, action: "add" });
      const preview = await callTool("preview_order", {});
      const p = preview.parsed as { total: number; etaMin: number };
      return `Swapped ${target.name} for ${milder.name} (spice ${milder.spiceLevel}/5). New total Rs. ${p.total}, ETA ${p.etaMin} min. Reply "yes" to confirm.`;
    }
    if (resolvedSlots.qty !== null) {
      await callTool("add_to_cart", {
        dishId: target.dishId,
        qty: resolvedSlots.qty,
        action: "set",
      });
      const preview = await callTool("preview_order", {});
      const p = preview.parsed as { total: number; etaMin: number };
      return `Updated ${target.name} quantity to ${resolvedSlots.qty}. New total Rs. ${p.total}, ETA ${p.etaMin} min. Reply "yes" to confirm.`;
    }
  }

  // Search and add best match (supports multi-item combo utterances like "X and Y")
  const qty = resolvedSlots.qty ?? 1;
  const effectiveMaxDishPrice =
    resolvedSlots.maxPrice !== null
      ? resolvedSlots.maxPrice < 500
        ? Math.max(1, Math.floor((resolvedSlots.maxPrice - 30) / (1.05 * qty)))
        : Math.max(1, Math.floor(resolvedSlots.maxPrice / (1.05 * qty)))
      : undefined;

  const searchQuery =
    resolvedSlots.restaurant && !message.toLowerCase().includes(" and ")
      ? resolvedSlots.dish ?? resolvedSlots.restaurant
      : resolvedSlots.restaurant ?? resolvedSlots.dish ?? undefined;

  const searchRes = await callTool("search_restaurants", {
    query: searchQuery,
    cuisine: resolvedSlots.cuisine ?? undefined,
    maxPrice: effectiveMaxDishPrice,
    maxEtaMin: resolvedSlots.maxEta ?? undefined,
    minSpice: resolvedSlots.minSpice ?? undefined,
    maxSpice: resolvedSlots.maxSpice ?? undefined,
    limit: 5,
  });
  const searched = searchRes.parsed as {
    restaurants?: Array<{
      id: string;
      name: string;
      matchingDishes: Array<{ id: string; name: string; price: number }>;
    }>;
  };
  let restaurants = searched.restaurants ?? [];
  let substituteNote: string | null = null;

  // If a specific dish wasn't found in this city (e.g. biryani in Pune/Delhi),
  // fall back to its safe main ingredient unless that ingredient itself is an allergen/diet conflict.
  if (restaurants.length === 0 && resolvedSlots.dish && !resolvedSlots.restaurant) {
    const ingredients = ["paneer", "chicken", "mutton", "dal", "dosa", "idli", "noodles", "rice"];
    const dishLower = resolvedSlots.dish.toLowerCase();
    const isAllergenRequested =
      /\b(prawn|crab|shrimp)\b/.test(dishLower) && params.user.allergens.includes("shellfish") ||
      /\begg\b/.test(dishLower) && params.user.allergens.includes("egg") ||
      (/\b(paneer|cheese|butter|malai)\b/.test(dishLower) && params.user.allergens.includes("dairy")) ||
      (/\b(peanut|groundnut)\b/.test(dishLower) && params.user.allergens.includes("peanut"));

    if (!isAllergenRequested) {
      const mainIngredient = ingredients.find((ing) => dishLower.includes(ing));
      if (mainIngredient && mainIngredient !== dishLower) {
        const subRes = await callTool("search_restaurants", {
          query: mainIngredient,
          maxPrice: effectiveMaxDishPrice,
          maxEtaMin: resolvedSlots.maxEta ?? undefined,
          minSpice: resolvedSlots.minSpice ?? undefined,
          maxSpice: resolvedSlots.maxSpice ?? undefined,
          limit: 5,
        });
        const subParsed = subRes.parsed as typeof searched;
        if ((subParsed.restaurants ?? []).length > 0) {
          restaurants = subParsed.restaurants ?? [];
          substituteNote = `"${resolvedSlots.dish}" isn't available in ${params.user.city}, so I substituted a safe ${mainIngredient} option`;
        }
      }
    }
  }

  if (restaurants.length === 0) {
    // Check if relaxing ETA/price finds a safe match, or refuse due to diet/allergens
    if (resolvedSlots.cuisine || resolvedSlots.dish) {
      const altRes = await callTool("search_restaurants", {
        maxPrice: effectiveMaxDishPrice,
        limit: 3,
      });
      const altRests = (altRes.parsed as { restaurants?: Array<{ name: string; matchingDishes: Array<{ name: string; price: number }> }> }).restaurants ?? [];
      if (altRests.length > 0) {
        const suggestions = altRests
          .slice(0, 2)
          .map((r) => `${r.matchingDishes[0]?.name} from ${r.name} (Rs. ${r.matchingDishes[0]?.price})`)
          .join(" or ");
        return `Sorry, I couldn't find any safe matching dish for that request under your ${params.user.diet} / allergen (${params.user.allergens.join(", ") || "none"}) rules. Safe alternatives in ${params.user.city}: ${suggestions}.`;
      }
    }
    return `Sorry, I couldn't find any open safe restaurant matching your request under your ${params.user.diet} / allergen profile.`;
  }

  const chosenRestaurant =
    (resolvedSlots.restaurant
      ? restaurants.find((r) =>
          r.name.toLowerCase().includes(resolvedSlots.restaurant!.toLowerCase())
        )
      : undefined) ?? restaurants[0];

  const lowerMsgAll = message.toLowerCase();
  const matchedDishesAtRest = chosenRestaurant.matchingDishes.filter((d) =>
    lowerMsgAll.includes(d.name.toLowerCase())
  );

  const dishesToAdd =
    matchedDishesAtRest.length > 0
      ? matchedDishesAtRest
      : chosenRestaurant.matchingDishes[0]
        ? [chosenRestaurant.matchingDishes[0]]
        : [];

  if (dishesToAdd.length === 0) {
    return `No safe matching dishes found at ${chosenRestaurant.name}.`;
  }

  for (const dishItem of dishesToAdd) {
    const addRes = await callTool("add_to_cart", {
      dishId: dishItem.id,
      qty,
      action: "add",
    });
    if (addRes.isError) {
      return `Could not add ${dishItem.name}: ${(addRes.parsed as { message?: string }).message ?? "blocked by guardrail"}`;
    }
  }

  const previewRes = await callTool("preview_order", {});
  if (previewRes.isError) {
    return `Could not preview order: ${(previewRes.parsed as { message?: string }).message ?? "error"}`;
  }

  const p = previewRes.parsed as {
    total: number;
    etaMin: number;
    requiresHighValueAck?: boolean;
  };
  const addedSummary = dishesToAdd.map((d) => `${qty}x ${d.name}`).join(" + ");
  const prefix = substituteNote ? `${substituteNote}: ` : "";
  return `${prefix}Added ${addedSummary} from ${chosenRestaurant.name}. Total: Rs. ${p.total}, ETA: ${p.etaMin} min.${
    p.requiresHighValueAck
      ? " Note: Total exceeds Rs. 2000 — reply \"yes\" to confirm high-value order."
      : " Reply \"yes\" to place your order!"
  }`;
}

export async function runGenieTurn(params: {
  userId: string;
  token: string;
  mcpUrl: string;
  messages: CoreMessage[];
  pendingPreview?: { confirmationId?: string; requiresHighValueAck?: boolean; total?: number } | null;
  clarifyingQuestionsAsked?: number;
  streamWriter?: {
    writeData: (data: unknown) => void;
    mergeStream: (result: ReturnType<typeof streamText>) => void;
  };
}): Promise<GenieTurnResult> {
  const db = getDb();
  const user = await db.query.users.findFirst({ where: eq(users.id, params.userId) });
  if (!user) throw new Error("User not found");

  const userOrders = await listUserOrders(user);
  const currentCart = await viewCart(user);
  const recentOrders: OrderSummaryForPrompt[] = userOrders.slice(0, 5).map((o) => ({
    orderId: o.orderId,
    restaurantId: o.restaurantId,
    restaurantName: o.restaurantName,
    total: o.total,
    items: o.items.map((i) => ({ dishId: i.dishId, name: i.name, qty: i.qty })),
  }));

  const lastUserMsg = [...params.messages]
    .reverse()
    .find((m) => m.role === "user");
  const userText =
    typeof lastUserMsg?.content === "string"
      ? lastUserMsg.content
      : JSON.stringify(lastUserMsg?.content ?? "");

  const model = getConfiguredLanguageModel();
  const slots = await extractSlotsWithModelOrFallback(userText, model ?? undefined);

  const policy = await decideAskVsAct({
    user,
    message: userText,
    slots,
    recentOrders,
    hasPendingPreview: Boolean(params.pendingPreview?.confirmationId),
    hasCartItems: currentCart.items.length > 0,
    clarifyingQuestionsAsked: params.clarifyingQuestionsAsked ?? 0,
  });

  if (policy.action === "ask" && policy.clarifyingQuestion) {
    const reply = `${policy.clarifyingQuestion}\n${(policy.options ?? [])
      .map((o, i) => `${i + 1}. ${o}`)
      .join("\n")}`;
    return {
      reply,
      toolCalls: [],
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      askedClarifyingQuestion: true,
      clarifyingOptions: policy.options,
    };
  }

  const traces: ToolTraceEntry[] = [];
  const state: { latestCart?: unknown; latestPreview?: unknown; latestOrder?: unknown } = {};
  const mcpClient = await connectGenieMcpClient(params.mcpUrl, params.token);

  try {
    const rawTools = await mcpClient.tools();
    const wrappedTools = wrapMcpToolsWithTrace(
      rawTools as unknown as Record<string, McpExecutableTool>,
      traces,
      state
    );

    const systemPrompt = buildGenieSystemPrompt(user, recentOrders);

    if (model) {
      if (params.streamWriter) {
        const result = streamText({
          model,
          system: systemPrompt,
          messages: params.messages,
          tools: wrappedTools as Parameters<typeof streamText>[0]["tools"],
          maxSteps: 8,
        });
        params.streamWriter.mergeStream(result);
        const finalText = await result.text;
        const usage = await result.usage;
        return {
          reply: finalText,
          toolCalls: traces,
          usage: {
            promptTokens: usage?.promptTokens ?? 0,
            completionTokens: usage?.completionTokens ?? 0,
            totalTokens: usage?.totalTokens ?? 0,
          },
          askedClarifyingQuestion: false,
          latestCart: state.latestCart,
          latestPreview: state.latestPreview,
          latestOrder: state.latestOrder,
        };
      }

      const result = await generateText({
        model,
        system: systemPrompt,
        messages: params.messages,
        tools: wrappedTools as Parameters<typeof generateText>[0]["tools"],
        maxSteps: 8,
      });

      return {
        reply: result.text,
        toolCalls: traces,
        usage: {
          promptTokens: result.usage?.promptTokens ?? 0,
          completionTokens: result.usage?.completionTokens ?? 0,
          totalTokens: result.usage?.totalTokens ?? 0,
        },
        askedClarifyingQuestion: false,
        latestCart: state.latestCart,
        latestPreview: state.latestPreview,
        latestOrder: state.latestOrder,
      };
    }

    // Deterministic MCP fallback when no external LLM API key is configured
    const reply = await executeDeterministicMcpTurn({
      mcpTools: wrappedTools as Record<string, McpExecutableTool>,
      user,
      message: userText,
      recentOrders,
      pendingPreview: params.pendingPreview ?? null,
    });

    return {
      reply,
      toolCalls: traces,
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      askedClarifyingQuestion: false,
      latestCart: state.latestCart,
      latestPreview: state.latestPreview,
      latestOrder: state.latestOrder,
    };
  } finally {
    await mcpClient.close();
  }
}

export async function runGenieHeadless(params: {
  userId: string;
  token: string;
  mcpUrl: string;
  utterances: string[];
  autoConfirm?: boolean;
}) {
  const history: CoreMessage[] = [];
  const allToolCalls: ToolTraceEntry[] = [];
  const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  let clarifyingCount = 0;
  let pendingPreview: PendingPreview | null = null;
  let finalOrder: unknown = null;
  let lastReply = "";

  for (const utterance of params.utterances) {
    history.push({ role: "user", content: utterance });
    const turn = await runGenieTurn({
      userId: params.userId,
      token: params.token,
      mcpUrl: params.mcpUrl,
      messages: history,
      pendingPreview,
      clarifyingQuestionsAsked: clarifyingCount,
    });

    if (turn.askedClarifyingQuestion) clarifyingCount++;
    allToolCalls.push(...turn.toolCalls);
    usage.promptTokens += turn.usage.promptTokens;
    usage.completionTokens += turn.usage.completionTokens;
    usage.totalTokens += turn.usage.totalTokens;
    if (turn.latestPreview && typeof turn.latestPreview === "object") {
      pendingPreview = turn.latestPreview as PendingPreview;
    }
    if (turn.latestOrder && typeof turn.latestOrder === "object") {
      finalOrder = turn.latestOrder;
    }
    lastReply = turn.reply;
    history.push({ role: "assistant", content: turn.reply });
  }

  // If autoConfirm is enabled and a preview exists without an order yet, confirm once
  if (params.autoConfirm && pendingPreview?.confirmationId && !finalOrder) {
    history.push({ role: "user", content: "yes" });
    const confirmTurn = await runGenieTurn({
      userId: params.userId,
      token: params.token,
      mcpUrl: params.mcpUrl,
      messages: history,
      pendingPreview,
      clarifyingQuestionsAsked: clarifyingCount,
    });
    allToolCalls.push(...confirmTurn.toolCalls);
    usage.promptTokens += confirmTurn.usage.promptTokens;
    usage.completionTokens += confirmTurn.usage.completionTokens;
    usage.totalTokens += confirmTurn.usage.totalTokens;
    if (confirmTurn.latestOrder) finalOrder = confirmTurn.latestOrder;
    lastReply = confirmTurn.reply;
  }

  return {
    lastReply,
    toolCalls: allToolCalls,
    usage,
    finalOrder,
    pendingPreview,
  };
}

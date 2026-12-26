"use client";

import { useChat } from "@ai-sdk/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Bot,
  ChevronDown,
  ChevronRight,
  Clock,
  LogOut,
  Send,
  ShieldCheck,
  ShoppingBag,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Trash2,
  User,
  AlertTriangle,
} from "lucide-react";
import {
  API_URL,
  apiFetch,
  clearStoredToken,
  getStoredToken,
  setStoredToken,
  type CartState,
  type OrderPreview,
  type OrderTracking,
  type ToolTraceItem,
  type UserProfile,
} from "@/lib/api";
import { OrderTrackingCard } from "@/components/OrderTrackingCard";
import { ProfileModal } from "@/components/ProfileModal";

interface TurnMetaPayload {
  type: "turn_meta";
  toolCalls?: ToolTraceItem[];
  askedClarifyingQuestion?: boolean;
  clarifyingOptions?: string[];
  latestCart?: CartState | null;
  latestPreview?: OrderPreview | null;
  latestOrder?: OrderTracking | null;
}

const QUICK_PROMPTS = [
  "Order spicy biryani under ₹350",
  "Order Mysore Masala Dosa from Chaat Hub 1",
  "Bhai ek idli sambar bhej do",
  "I'm hungry — what's good right now?",
];

export default function GenieWorkspacePage() {
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [cart, setCart] = useState<CartState | null>(null);
  const [pendingPreview, setPendingPreview] = useState<OrderPreview | null>(null);
  const [activeOrder, setActiveOrder] = useState<OrderTracking | null>(null);
  const [pastOrders, setPastOrders] = useState<OrderTracking[]>([]);
  const [traces, setTraces] = useState<ToolTraceItem[]>([]);
  const [clarifyingOptions, setClarifyingOptions] = useState<string[]>([]);
  const [clarifyingCount, setClarifyingCount] = useState(0);
  const [traceOpen, setTraceOpen] = useState(true);
  const [profileOpen, setProfileOpen] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const chatBottomRef = useRef<HTMLDivElement>(null);

  // Load auth session & initial cart/orders
  useEffect(() => {
    async function bootstrap() {
      const existing = getStoredToken();
      if (!existing) {
        router.push("/login");
        return;
      }
      try {
        setToken(existing);
        const [meRes, cartRes, ordersRes] = await Promise.all([
          apiFetch<{ ok: boolean; user: UserProfile }>("/api/me", { token: existing }),
          apiFetch<{ ok: boolean } & CartState>("/api/cart", { token: existing }),
          apiFetch<{ ok: boolean; orders: OrderTracking[] }>("/api/orders", {
            token: existing,
          }),
        ]);
        setUser(meRes.user);
        setCart(cartRes);
        setPastOrders(ordersRes.orders ?? []);
        if (ordersRes.orders?.[0] && ordersRes.orders[0].status !== "DELIVERED" && ordersRes.orders[0].status !== "CANCELLED") {
          setActiveOrder(ordersRes.orders[0]);
        }
      } catch (err) {
        setBootError(err instanceof Error ? err.message : "Session expired");
        clearStoredToken();
        router.push("/login");
      }
    }
    void bootstrap();
  }, [router]);

  const { messages, input, handleInputChange, handleSubmit, append, isLoading, data } =
    useChat({
      api: `${API_URL}/api/chat`,
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      body: {
        pendingPreview: pendingPreview
          ? {
              confirmationId: pendingPreview.confirmationId,
              requiresHighValueAck: pendingPreview.requiresHighValueAck,
              total: pendingPreview.total,
            }
          : null,
        clarifyingQuestionsAsked: clarifyingCount,
      },
      streamProtocol: "data",
      onFinish: async () => {
        if (!token) return;
        try {
          const [cartRes, ordersRes] = await Promise.all([
            apiFetch<{ ok: boolean } & CartState>("/api/cart", { token }),
            apiFetch<{ ok: boolean; orders: OrderTracking[] }>("/api/orders", { token }),
          ]);
          setCart(cartRes);
          setPastOrders(ordersRes.orders ?? []);
        } catch {
          // ignore refresh errors
        }
      },
    });

  // Sync structured turn metadata emitted by /api/chat
  useEffect(() => {
    if (!data || data.length === 0) return;
    const metas = (data as unknown[]).filter(
      (item): item is TurnMetaPayload =>
        Boolean(item && typeof item === "object" && (item as TurnMetaPayload).type === "turn_meta")
    );
    if (metas.length === 0) return;

    const allTraces: ToolTraceItem[] = [];
    for (const m of metas) {
      if (m.toolCalls) allTraces.push(...m.toolCalls);
    }
    setTraces(allTraces);

    const latest = metas[metas.length - 1];
    if (latest.askedClarifyingQuestion) {
      setClarifyingCount((c) => c + 1);
      setClarifyingOptions(latest.clarifyingOptions ?? []);
    } else {
      setClarifyingOptions([]);
      setClarifyingCount(0);
    }

    if (latest.latestCart) setCart(latest.latestCart);
    if (latest.latestPreview) setPendingPreview(latest.latestPreview);
    if (latest.latestOrder) {
      setActiveOrder(latest.latestOrder);
      setPendingPreview(null);
    }
  }, [data]);

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, pendingPreview, activeOrder]);

  async function sendQuickMessage(text: string) {
    if (!text.trim() || isLoading) return;
    await append({ role: "user", content: text });
  }

  async function updateCartQty(dishId: string, qty: number) {
    if (!token) return;
    try {
      const updated = await apiFetch<{ ok: boolean } & CartState>("/api/cart", {
        method: "PATCH",
        token,
        body: JSON.stringify({ dishId, qty }),
      });
      setCart(updated);
      setPendingPreview(null);
    } catch {
      // ignore
    }
  }

  async function handleClearCart() {
    if (!token) return;
    const updated = await apiFetch<{ ok: boolean } & CartState>("/api/cart", {
      method: "DELETE",
      token,
    });
    setCart(updated);
    setPendingPreview(null);
  }

  async function switchDemoSession() {
    const res = await apiFetch<{ ok: boolean; token: string; user: UserProfile }>(
      "/api/eval/token",
      {
        method: "POST",
        token: null,
        body: JSON.stringify({
          name: "Fresh Eval Foodie",
          city: user?.city ?? "Bengaluru",
          diet: user?.diet ?? "veg",
          allergens: user?.allergens ?? [],
          default_budget: user?.defaultBudget ?? 600,
        }),
      }
    );
    setStoredToken(res.token);
    window.location.reload();
  }

  const totalTraceMs = useMemo(
    () => traces.reduce((acc, t) => acc + t.durationMs, 0),
    [traces]
  );

  if (bootError) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6 text-sm text-red-600">
        {bootError}
      </div>
    );
  }

  if (!user || !token) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-neutral-500">
        Loading Twiggy Genie...
      </div>
    );
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#faf8f5]">
      {/* Top Navbar */}
      <header className="flex items-center justify-between border-b border-neutral-200 bg-white px-5 py-3">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-orange-600 text-white">
            <Sparkles className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-base font-bold tracking-tight text-neutral-900">
              Twiggy Genie
            </h1>
            <p className="text-xs text-neutral-500">
              MCP Food Ordering · Guardrails in Code
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setProfileOpen(true)}
            className="flex items-center gap-2 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100"
          >
            <User className="h-3.5 w-3.5 text-orange-600" />
            <span>{user.name}</span>
            <span className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-[11px] font-semibold uppercase text-emerald-700">
              {user.diet}
            </span>
            {user.allergens.length > 0 && (
              <span className="rounded-md bg-red-100 px-1.5 py-0.5 text-[11px] font-medium text-red-700">
                No {user.allergens.join(", ")}
              </span>
            )}
            <span className="text-neutral-400">· {user.city}</span>
            <SlidersHorizontal className="h-3.5 w-3.5 text-neutral-400" />
          </button>

          <button
            onClick={() => setTraceOpen((v) => !v)}
            className="flex items-center gap-1.5 rounded-xl border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100"
          >
            <Terminal className="h-3.5 w-3.5 text-indigo-600" />
            <span>Trace ({traces.length})</span>
          </button>

          <button
            onClick={switchDemoSession}
            className="hidden rounded-xl border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-600 hover:bg-neutral-100 md:block"
          >
            New Eval User
          </button>

          <button
            onClick={() => {
              clearStoredToken();
              router.push("/login");
            }}
            title="Sign out"
            className="rounded-xl border border-neutral-200 p-1.5 text-neutral-500 hover:bg-neutral-100"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Three-Pane Body */}
      <div className="flex flex-1 overflow-hidden">
        {/* Pane 1: Chat */}
        <section className="flex flex-1 flex-col overflow-hidden border-r border-neutral-200">
          <div className="flex-1 space-y-4 overflow-y-auto p-5">
            {messages.length === 0 && (
              <div className="mx-auto max-w-xl rounded-2xl border border-orange-100 bg-white p-6 shadow-sm">
                <div className="flex items-center gap-2 text-orange-600">
                  <Bot className="h-5 w-5" />
                  <h2 className="font-semibold text-neutral-900">
                    Hey {user.name}, what are we craving in {user.city}?
                  </h2>
                </div>
                <p className="mt-1.5 text-xs text-neutral-500">
                  Every search, menu, cart edit, and order goes through our authenticated
                  MCP server with deterministic diet ({user.diet}), allergen, budget, and
                  confirmation guardrails.
                </p>
                <div className="mt-4 flex flex-wrap gap-2">
                  {QUICK_PROMPTS.map((q) => (
                    <button
                      key={q}
                      onClick={() => sendQuickMessage(q)}
                      className="rounded-full border border-neutral-200 bg-neutral-50 px-3 py-1.5 text-xs text-neutral-700 hover:border-orange-300 hover:bg-orange-50"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m) => (
              <div
                key={m.id}
                className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
              >
                <div
                  className={`max-w-[82%] rounded-2xl px-4 py-2.5 text-sm whitespace-pre-wrap ${
                    m.role === "user"
                      ? "bg-orange-600 text-white"
                      : "border border-neutral-200 bg-white text-neutral-800 shadow-xs"
                  }`}
                >
                  {m.content}
                </div>
              </div>
            ))}

            {/* Clarifying option chips */}
            {clarifyingOptions.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {clarifyingOptions.map((opt) => (
                  <button
                    key={opt}
                    onClick={() => sendQuickMessage(opt)}
                    className="rounded-xl border border-orange-300 bg-orange-50 px-3 py-1.5 text-xs font-medium text-orange-800 hover:bg-orange-100"
                  >
                    {opt}
                  </button>
                ))}
              </div>
            )}

            {/* Order Preview Card with Confirm + Edit buttons */}
            {pendingPreview && (
              <div className="rounded-2xl border border-amber-200 bg-white p-4 shadow-sm">
                <div className="flex items-center justify-between">
                  <div>
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-amber-600">
                      Order Preview · Confirmation Required
                    </span>
                    <h3 className="font-semibold text-neutral-900">
                      {pendingPreview.restaurant.name}
                    </h3>
                  </div>
                  <span className="flex items-center gap-1 rounded-full bg-neutral-100 px-2.5 py-1 text-xs font-medium text-neutral-700">
                    <Clock className="h-3.5 w-3.5 text-orange-500" />
                    {pendingPreview.etaMin} min
                  </span>
                </div>

                <ul className="mt-3 divide-y divide-neutral-100 text-xs">
                  {pendingPreview.items.map((item) => (
                    <li key={item.dishId} className="flex justify-between py-1.5">
                      <span>
                        {item.qty}x {item.name}
                      </span>
                      <span className="font-medium">Rs. {item.lineTotal}</span>
                    </li>
                  ))}
                </ul>

                <div className="mt-2 border-t border-neutral-100 pt-2 text-xs text-neutral-500">
                  <div className="flex justify-between">
                    <span>Subtotal</span>
                    <span>Rs. {pendingPreview.subtotal}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Delivery & Taxes</span>
                    <span>
                      Rs. {pendingPreview.deliveryFee + pendingPreview.taxes}
                    </span>
                  </div>
                  <div className="mt-1 flex justify-between text-sm font-semibold text-neutral-900">
                    <span>Total</span>
                    <span>Rs. {pendingPreview.total}</span>
                  </div>
                </div>

                {pendingPreview.requiresHighValueAck && (
                  <div className="mt-2 flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    <span>
                      High-value order (&gt; Rs. 2000). Confirming will send explicit
                      high-value acknowledgement.
                    </span>
                  </div>
                )}

                <div className="mt-3 flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] text-neutral-400">
                    id: {pendingPreview.confirmationId.slice(0, 12)}...
                  </span>
                  <div className="flex gap-2">
                    <button
                      onClick={() => sendQuickMessage("make it two")}
                      disabled={isLoading}
                      className="rounded-xl border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
                    >
                      Edit
                    </button>
                    <button
                      onClick={() =>
                        sendQuickMessage(
                          pendingPreview.requiresHighValueAck
                            ? "yes, confirm high value"
                            : "yes"
                        )
                      }
                      disabled={isLoading}
                      className="rounded-xl bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      Confirm & Place Order
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Live SSE Order Tracking Card */}
            {activeOrder && <OrderTrackingCard initialOrder={activeOrder} token={token} />}

            <div ref={chatBottomRef} />
          </div>

          {/* Chat Input */}
          <form
            onSubmit={handleSubmit}
            className="flex items-center gap-2 border-t border-neutral-200 bg-white p-3"
          >
            <input
              value={input}
              onChange={handleInputChange}
              placeholder='Ask Genie in English or Hinglish (e.g. "Order spicy paneer under 350", "make it two", "yes")...'
              className="flex-1 rounded-xl border border-neutral-200 bg-neutral-50 px-4 py-2.5 text-sm focus:border-orange-500 focus:bg-white focus:outline-none"
            />
            <button
              type="submit"
              disabled={isLoading || !input.trim()}
              className="flex items-center gap-1.5 rounded-xl bg-orange-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
            >
              <Send className="h-4 w-4" />
              <span>{isLoading ? "..." : "Send"}</span>
            </button>
          </form>
        </section>

        {/* Pane 2: Collapsible Tool-Call Trace */}
        {traceOpen && (
          <aside className="hidden w-80 flex-col border-r border-neutral-200 bg-neutral-50 lg:flex">
            <div className="flex items-center justify-between border-b border-neutral-200 bg-white px-4 py-3">
              <div className="flex items-center gap-2">
                <Terminal className="h-4 w-4 text-indigo-600" />
                <span className="text-xs font-semibold uppercase tracking-wider text-neutral-700">
                  MCP Tool Trace
                </span>
              </div>
              <span className="text-[11px] text-neutral-500">
                {traces.length} calls · {totalTraceMs}ms
              </span>
            </div>

            <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
              {traces.length === 0 ? (
                <p className="p-3 text-xs text-neutral-400">
                  MCP tool calls (`search_restaurants`, `add_to_cart`, `preview_order`,
                  `place_order`) will appear here with args, results, and timings.
                </p>
              ) : (
                traces.map((t, idx) => (
                  <TraceRow key={`${t.toolName}-${idx}`} trace={t} />
                ))
              )}
            </div>
          </aside>
        )}

        {/* Pane 3: Live Cart & Past Orders Panel */}
        <aside className="hidden w-80 flex-col bg-white md:flex">
          <div className="flex items-center justify-between border-b border-neutral-200 px-4 py-3">
            <div className="flex items-center gap-2">
              <ShoppingBag className="h-4 w-4 text-orange-600" />
              <span className="text-xs font-semibold uppercase tracking-wider text-neutral-700">
                Live Cart
              </span>
            </div>
            {cart && cart.items.length > 0 && (
              <button
                onClick={handleClearCart}
                className="flex items-center gap-1 text-xs text-neutral-400 hover:text-red-600"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear
              </button>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-4">
            {!cart || cart.items.length === 0 ? (
              <div className="rounded-xl border border-dashed border-neutral-200 p-5 text-center text-xs text-neutral-400">
                Your cart is empty. Ask Genie to search or add a dish!
              </div>
            ) : (
              <div>
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-neutral-900">
                    {cart.restaurant?.name}
                  </h3>
                  <span className="text-xs text-neutral-500">{cart.etaMin} min</span>
                </div>

                <ul className="mt-3 space-y-2.5">
                  {cart.items.map((item) => (
                    <li
                      key={item.dishId}
                      className="flex items-center justify-between rounded-xl border border-neutral-100 bg-neutral-50 p-2.5 text-xs"
                    >
                      <div className="min-w-0 pr-2">
                        <p className="truncate font-medium text-neutral-900">
                          {item.name}
                        </p>
                        <p className="text-neutral-500">Rs. {item.price} each</p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => updateCartQty(item.dishId, item.qty - 1)}
                          className="h-6 w-6 rounded-md border border-neutral-200 bg-white font-semibold hover:bg-neutral-100"
                        >
                          -
                        </button>
                        <span className="w-5 text-center font-medium">{item.qty}</span>
                        <button
                          onClick={() => updateCartQty(item.dishId, item.qty + 1)}
                          className="h-6 w-6 rounded-md border border-neutral-200 bg-white font-semibold hover:bg-neutral-100"
                        >
                          +
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>

                <div className="mt-4 space-y-1 border-t border-neutral-100 pt-3 text-xs text-neutral-600">
                  <div className="flex justify-between">
                    <span>Subtotal</span>
                    <span>Rs. {cart.subtotal}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Delivery fee</span>
                    <span>{cart.deliveryFee === 0 ? "FREE" : `Rs. ${cart.deliveryFee}`}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Taxes (5%)</span>
                    <span>Rs. {cart.taxes}</span>
                  </div>
                  <div className="flex justify-between pt-1 text-sm font-bold text-neutral-900">
                    <span>Total</span>
                    <span>Rs. {cart.total}</span>
                  </div>
                </div>

                {cart.budgetWarning && (
                  <p className="mt-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-700">
                    Exceeds your default budget of Rs. {user.defaultBudget}.
                  </p>
                )}
              </div>
            )}

            {/* Guardrails badge summary */}
            <div className="mt-5 rounded-xl border border-emerald-100 bg-emerald-50/60 p-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
                <ShieldCheck className="h-4 w-4" />
                Active Code Guardrails
              </div>
              <ul className="mt-1.5 space-y-0.5 text-[11px] text-emerald-700">
                <li>Diet: {user.diet}</li>
                <li>
                  Blocked allergens:{" "}
                  {user.allergens.length ? user.allergens.join(", ") : "none"}
                </li>
                <li>High-value confirmation: &gt; Rs. 2000</li>
                <li>Single-use 5m cart-hashed confirmation</li>
              </ul>
            </div>

            {/* Past Orders (G2 "the usual") */}
            {pastOrders.length > 0 && (
              <div className="mt-5">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-neutral-500">
                  Recent Orders
                </h4>
                <div className="mt-2 space-y-2">
                  {pastOrders.slice(0, 3).map((o) => (
                    <div
                      key={o.orderId}
                      onClick={() => setActiveOrder(o)}
                      className="cursor-pointer rounded-xl border border-neutral-100 bg-neutral-50 p-2.5 text-xs hover:border-orange-200"
                    >
                      <div className="flex items-center justify-between font-medium text-neutral-900">
                        <span>{o.restaurantName}</span>
                        <span className="text-[10px] text-neutral-500">{o.status}</span>
                      </div>
                      <p className="mt-0.5 truncate text-[11px] text-neutral-500">
                        {o.items.map((i) => `${i.qty}x ${i.name}`).join(", ")} · Rs. {o.total}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>

      {profileOpen && (
        <ProfileModal
          user={user}
          token={token}
          onClose={() => setProfileOpen(false)}
          onUpdated={(next) => setUser(next)}
        />
      )}
    </div>
  );
}

function TraceRow({ trace }: { trace: ToolTraceItem }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="rounded-xl border border-neutral-200 bg-white p-2.5 text-xs shadow-2xs">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between text-left"
      >
        <div className="flex items-center gap-1.5">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 text-neutral-400" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-neutral-400" />
          )}
          <span className="font-mono font-semibold text-indigo-700">
            {trace.toolName}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <span
            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
              trace.isError
                ? "bg-red-100 text-red-700"
                : "bg-emerald-100 text-emerald-700"
            }`}
          >
            {trace.isError ? "ERR" : "OK"}
          </span>
          <span className="text-[10px] text-neutral-400">{trace.durationMs}ms</span>
        </div>
      </button>

      {expanded && (
        <div className="mt-2 space-y-1.5 border-t border-neutral-100 pt-2">
          <div>
            <span className="text-[10px] font-semibold uppercase text-neutral-400">
              Args
            </span>
            <pre className="mt-0.5 max-h-24 overflow-auto rounded bg-neutral-50 p-1.5 font-mono text-[10px] text-neutral-700">
              {JSON.stringify(trace.args, null, 2)}
            </pre>
          </div>
          <div>
            <span className="text-[10px] font-semibold uppercase text-neutral-400">
              Result
            </span>
            <pre className="mt-0.5 max-h-36 overflow-auto rounded bg-neutral-50 p-1.5 font-mono text-[10px] text-neutral-700">
              {JSON.stringify(trace.result, null, 2)}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}

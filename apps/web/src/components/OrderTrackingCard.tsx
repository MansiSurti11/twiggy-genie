"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Clock, Bike, ChefHat, XCircle, Package } from "lucide-react";
import { API_URL, apiFetch, type OrderTracking } from "@/lib/api";

const STEP_LABELS: Record<string, { label: string; icon: typeof Package }> = {
  PLACED: { label: "Placed", icon: Package },
  ACCEPTED: { label: "Accepted", icon: CheckCircle2 },
  PREPARING: { label: "Preparing", icon: ChefHat },
  OUT_FOR_DELIVERY: { label: "On the way", icon: Bike },
  DELIVERED: { label: "Delivered", icon: CheckCircle2 },
};

export function OrderTrackingCard({
  initialOrder,
  token,
}: {
  initialOrder: OrderTracking;
  token: string;
}) {
  const [order, setOrder] = useState<OrderTracking>(initialOrder);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setOrder(initialOrder);
  }, [initialOrder.orderId]);

  useEffect(() => {
    if (!token || !order.orderId) return;
    if (order.status === "DELIVERED" || order.status === "CANCELLED") return;

    const url = `${API_URL}/api/orders/${encodeURIComponent(order.orderId)}/stream?token=${encodeURIComponent(token)}`;
    const es = new EventSource(url);

    es.onmessage = (evt) => {
      try {
        const next = JSON.parse(evt.data) as OrderTracking;
        setOrder(next);
        if (next.status === "DELIVERED" || next.status === "CANCELLED") {
          es.close();
        }
      } catch {
        // ignore malformed chunk
      }
    };

    es.onerror = () => {
      es.close();
    };

    return () => {
      es.close();
    };
  }, [order.orderId, order.status, token]);

  async function handleCancel() {
    setCancelling(true);
    setError(null);
    try {
      const res = await apiFetch<OrderTracking & { ok: boolean }>(
        `/api/orders/${order.orderId}/cancel`,
        { method: "POST", token }
      );
      setOrder(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel order");
    } finally {
      setCancelling(false);
    }
  }

  const isCancelled = order.status === "CANCELLED";
  const isDelivered = order.status === "DELIVERED";
  const steps = order.timeline?.steps ?? [
    { status: "PLACED", completed: true, reachedAt: order.placedAt, estimatedAt: order.placedAt },
    { status: "ACCEPTED", completed: false, reachedAt: null, estimatedAt: "" },
    { status: "PREPARING", completed: false, reachedAt: null, estimatedAt: "" },
    { status: "OUT_FOR_DELIVERY", completed: false, reachedAt: null, estimatedAt: "" },
    { status: "DELIVERED", completed: false, reachedAt: null, estimatedAt: "" },
  ];

  return (
    <div className="rounded-xl border border-orange-200 bg-white p-4 shadow-sm">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-orange-600">
              Live Order SSE
            </span>
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                isCancelled
                  ? "bg-red-100 text-red-700"
                  : isDelivered
                    ? "bg-emerald-100 text-emerald-700"
                    : "bg-amber-100 text-amber-800"
              }`}
            >
              {order.status}
            </span>
          </div>
          <h4 className="mt-1 font-semibold text-neutral-900">
            {order.restaurantName} · #{order.orderId}
          </h4>
          <p className="text-xs text-neutral-500">
            {order.items.map((i) => `${i.qty}x ${i.name}`).join(", ")} · Rs. {order.total}
          </p>
        </div>

        <div className="text-right">
          {!isCancelled && !isDelivered && (
            <div className="flex items-center gap-1 text-xs font-medium text-neutral-700">
              <Clock className="h-3.5 w-3.5 text-orange-500" />
              <span>{order.timeline?.etaRemainingMin ?? order.etaMin}m left</span>
            </div>
          )}
          {order.timeline?.simSpeed && (
            <span className="text-[11px] text-neutral-400">
              {order.timeline.simSpeed}x sim
            </span>
          )}
        </div>
      </div>

      {isCancelled ? (
        <div className="mt-3 flex items-center gap-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
          <XCircle className="h-4 w-4 shrink-0" />
          <span>This order was cancelled.</span>
        </div>
      ) : (
        <div className="mt-4 grid grid-cols-5 gap-1">
          {steps.map((s) => {
            const meta = STEP_LABELS[s.status] ?? { label: s.status, icon: Package };
            const Icon = meta.icon;
            return (
              <div key={s.status} className="flex flex-col items-center text-center">
                <div
                  className={`flex h-7 w-7 items-center justify-center rounded-full border text-xs transition-colors ${
                    s.completed
                      ? "border-emerald-500 bg-emerald-500 text-white"
                      : "border-neutral-200 bg-neutral-50 text-neutral-400"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                </div>
                <span
                  className={`mt-1 text-[10px] font-medium ${
                    s.completed ? "text-neutral-900" : "text-neutral-400"
                  }`}
                >
                  {meta.label}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}

      {(order.canCancel ?? order.timeline?.canCancel) && !isCancelled && (
        <div className="mt-3 flex justify-end">
          <button
            onClick={handleCancel}
            disabled={cancelling}
            className="rounded-lg border border-red-200 px-3 py-1 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-50"
          >
            {cancelling ? "Cancelling..." : "Cancel Order"}
          </button>
        </div>
      )}
    </div>
  );
}

export type OrderStatus =
  | "PLACED"
  | "ACCEPTED"
  | "PREPARING"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "CANCELLED";

export interface SimulatorStep {
  status: Exclude<OrderStatus, "CANCELLED">;
  at: number;
}

export const ORDER_STEPS: SimulatorStep[] = [
  { status: "PLACED", at: 0 },
  { status: "ACCEPTED", at: 0.1 },
  { status: "PREPARING", at: 0.2 },
  { status: "OUT_FOR_DELIVERY", at: 0.65 },
  { status: "DELIVERED", at: 1.0 },
];

export interface SimulatableOrder {
  placedAt: Date | number;
  cancelledAt: Date | number | null;
  etaMin: number;
}

export function getSimSpeed(): number {
  const parsed = Number(process.env.SIM_SPEED ?? 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 10;
}

export function statusOf(o: SimulatableOrder, now = Date.now()): OrderStatus {
  if (o.cancelledAt) return "CANCELLED";
  const speed = getSimSpeed();
  const placedMs = o.placedAt instanceof Date ? o.placedAt.getTime() : o.placedAt;
  const etaMs = Math.max(1, o.etaMin) * 60_000;
  const frac = Math.max(0, ((now - placedMs) * speed) / etaMs);
  const matched = [...ORDER_STEPS].reverse().find((s) => frac >= s.at);
  return matched ? matched.status : "PLACED";
}

export function canCancelOrder(o: SimulatableOrder, now = Date.now()): boolean {
  const current = statusOf(o, now);
  return current === "PLACED" || current === "ACCEPTED";
}

export function getOrderTimeline(o: SimulatableOrder, now = Date.now()) {
  const current = statusOf(o, now);
  const speed = getSimSpeed();
  const placedMs = o.placedAt instanceof Date ? o.placedAt.getTime() : o.placedAt;
  const etaMs = Math.max(1, o.etaMin) * 60_000;
  const elapsedSimMs = Math.max(0, (now - placedMs) * speed);
  const remainingRealMs = current === "CANCELLED" || current === "DELIVERED"
    ? 0
    : Math.max(0, (etaMs - elapsedSimMs) / speed);

  const steps = ORDER_STEPS.map((step) => {
    const reachedAtMs = placedMs + (step.at * etaMs) / speed;
    const completed =
      current !== "CANCELLED" &&
      ORDER_STEPS.findIndex((s) => s.status === current) >=
        ORDER_STEPS.findIndex((s) => s.status === step.status);
    return {
      status: step.status,
      completed,
      reachedAt: completed ? new Date(reachedAtMs).toISOString() : null,
      estimatedAt: new Date(reachedAtMs).toISOString(),
    };
  });

  return {
    status: current,
    canCancel: canCancelOrder(o, now),
    etaRemainingMin: Math.ceil(remainingRealMs / 60_000),
    etaRemainingSec: Math.ceil(remainingRealMs / 1000),
    simSpeed: speed,
    steps,
  };
}

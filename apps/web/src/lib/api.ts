export const API_URL =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") || "http://localhost:4000";

const TOKEN_KEY = "twiggy_genie_token";

export type DietType = "veg" | "jain" | "eggetarian" | "nonveg";

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: DietType;
  allergens: string[];
  defaultBudget: number;
}

export interface CartItem {
  dishId: string;
  name: string;
  price: number;
  qty: number;
  lineTotal: number;
  vegClass: "veg" | "egg" | "nonveg";
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
}

export interface CartState {
  cartId: string | null;
  restaurant: { id: string; name: string; city: string } | null;
  items: CartItem[];
  subtotal: number;
  deliveryFee: number;
  taxes: number;
  total: number;
  etaMin: number;
  requiresHighValueAck: boolean;
  budgetWarning: boolean;
}

export interface OrderPreview {
  confirmationId: string;
  restaurant: { id: string; name: string };
  items: Array<{ dishId: string; name: string; price: number; qty: number; lineTotal: number }>;
  subtotal: number;
  deliveryFee: number;
  taxes: number;
  total: number;
  etaMin: number;
  expiresAt: string;
  requiresHighValueAck: boolean;
  budgetWarning: boolean;
  defaultBudget: number;
}

export interface OrderTracking {
  orderId: string;
  restaurantId: string;
  restaurantName: string;
  items: Array<{ dishId: string; name: string; price: number; qty: number }>;
  total: number;
  etaMin: number;
  placedAt: string;
  cancelledAt?: string | null;
  status: string;
  etaRemainingMin?: number;
  canCancel?: boolean;
  timeline?: {
    status: string;
    canCancel: boolean;
    etaRemainingMin: number;
    etaRemainingSec: number;
    simSpeed: number;
    steps: Array<{
      status: string;
      completed: boolean;
      reachedAt: string | null;
      estimatedAt: string;
    }>;
  };
}

export interface ToolTraceItem {
  toolName: string;
  args: unknown;
  result: unknown;
  durationMs: number;
  isError?: boolean;
}

export function getStoredToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string) {
  if (typeof window === "undefined") return;
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearStoredToken() {
  if (typeof window === "undefined") return;
  localStorage.removeItem(TOKEN_KEY);
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { token?: string | null } = {}
): Promise<T> {
  const token = options.token !== undefined ? options.token : getStoredToken();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${API_URL}${path}`, {
    ...options,
    headers,
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json.message || `API error ${res.status}`);
  }
  return json as T;
}

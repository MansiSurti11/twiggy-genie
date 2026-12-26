"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Sparkles } from "lucide-react";
import { apiFetch, setStoredToken, type UserProfile } from "@/lib/api";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ ok: boolean; token: string; user: UserProfile }>(
        "/api/auth/login",
        {
          method: "POST",
          token: null,
          body: JSON.stringify({ email, password }),
        }
      );
      setStoredToken(res.token);
      router.push("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Login failed");
    } finally {
      setLoading(false);
    }
  }

  async function handleQuickDemo() {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ ok: boolean; token: string; user: UserProfile }>(
        "/api/eval/token",
        {
          method: "POST",
          token: null,
          body: JSON.stringify({
            name: "Demo Foodie",
            city: "Bengaluru",
            diet: "veg",
            allergens: ["peanut"],
            default_budget: 600,
          }),
        }
      );
      setStoredToken(res.token);
      router.push("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Demo login failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl border border-neutral-200 bg-white p-8 shadow-sm">
        <div className="flex items-center gap-2 text-orange-600">
          <Sparkles className="h-6 w-6" />
          <span className="text-xl font-bold tracking-tight text-neutral-900">
            Twiggy Genie
          </span>
        </div>
        <p className="mt-1 text-sm text-neutral-500">
          Sign in to order food over MCP with deterministic guardrails.
        </p>

        <form onSubmit={handleLogin} className="mt-6 space-y-4">
          <div>
            <label className="block text-xs font-medium text-neutral-700">Email</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="demo@twiggygenie.dev"
              className="mt-1 w-full rounded-xl border border-neutral-300 px-3 py-2 text-sm"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-neutral-700">Password</label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="mt-1 w-full rounded-xl border border-neutral-300 px-3 py-2 text-sm"
              required
            />
          </div>

          {error && <p className="text-xs text-red-600">{error}</p>}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-xl bg-orange-600 py-2.5 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
          >
            {loading ? "Signing in..." : "Sign In"}
          </button>
        </form>

        <button
          type="button"
          onClick={handleQuickDemo}
          disabled={loading}
          className="mt-3 w-full rounded-xl border border-orange-200 bg-orange-50 py-2.5 text-sm font-medium text-orange-700 hover:bg-orange-100"
        >
          Instant Demo Session (Bengaluru · Veg · No Peanuts)
        </button>

        <p className="mt-5 text-center text-xs text-neutral-500">
          New here?{" "}
          <Link href="/signup" className="font-semibold text-orange-600 hover:underline">
            Create an account
          </Link>
        </p>
      </div>
    </main>
  );
}

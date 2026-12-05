import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { ClerkProvider, useAuth } from "@clerk/react";
import { configureApiTokenGetter } from "@/lib/api";

const appearance = {
  variables: {
    colorPrimary: "#0F52BA", colorBackground: "#FFFFFF", colorText: "#0F172A",
    colorInput: "#FFFFFF", colorBorder: "#E2E8F0",
    fontFamily: "'DM Sans Variable', sans-serif", borderRadius: "0.625rem",
  },
};

function ApiTokenGate({ children }: { children: ReactNode }) {
  const { getToken, isLoaded } = useAuth();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    configureApiTokenGetter(() => getToken());
    setReady(true);
    return () => configureApiTokenGetter(null);
  }, [getToken]);
  // Do not mount React Query consumers until the API has a token provider.
  if (!isLoaded || !ready) return null;
  return <>{children}</>;
}

export default function ClerkAuthProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const [config, setConfig] = useState<{ enabled: boolean; publishable_key: string; proxy_url: string } | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async (attempt = 0) => {
      try {
        const response = await fetch("/api/clerk/config");
        if (!response.ok) throw new Error(`API config returned ${response.status}`);
        const cfg = await response.json();
        if (cfg.enabled && cfg.publishable_key) {
          if (!cancelled) setConfig(cfg);
          return;
        }
      } catch {
        // The backend may still be booting; retry with a bounded backoff.
      }
      if (cancelled) return;
      if (attempt >= 20) {
        setUnavailable(true);
        return;
      }
      timer = setTimeout(() => void load(attempt + 1), 1500);
    };
    void load();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, []);

  if (unavailable) {
    return (
      <main className="grid min-h-svh place-items-center p-6">
        <section className="max-w-lg rounded-xl border bg-card p-6">
          <h1 className="text-lg font-semibold">MediCore sign-in is not configured</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Start the FastAPI backend on port 8001 and configure both Clerk API keys in backend/.env.
            Check /api/health/live and /api/clerk/config, then refresh this page.
          </p>
        </section>
      </main>
    );
  }
  if (!config) return <div className="grid min-h-svh place-items-center text-sm text-muted-foreground">Connecting to MediCore…</div>;

  return (
    <ClerkProvider
      publishableKey={config.publishable_key}
      proxyUrl={config.proxy_url || undefined}
      appearance={appearance}
      routerPush={(to) => navigate(to)}
      routerReplace={(to) => navigate(to, { replace: true })}
      signInUrl="/sign-in"
      signUpUrl="/sign-up"
      signInFallbackRedirectUrl="/"
      signUpFallbackRedirectUrl="/"
      afterSignOutUrl="/"
    >
      <ApiTokenGate>{children}</ApiTokenGate>
    </ClerkProvider>
  );
}

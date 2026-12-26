import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./index.css";
import { NotificationProvider } from "@/components/NotificationCenter";
import { WarMapFilterProvider } from "@/hooks/useWarMapFilter";
import { requestPersistentStorage } from "@/lib/persistence";
import { loadWardata } from "@/lib/wardata";

void requestPersistentStorage();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    },
  },
});

function renderBootError(error: unknown) {
  const root = document.getElementById("root");
  if (!root) return;
  const panel = document.createElement("div");
  panel.className =
    "mx-auto my-16 max-w-lg border-2 border-[var(--border-hard)] bg-[var(--surface)] p-6 text-center font-mono text-[11px] font-bold tracking-[0.05em] text-[var(--text-secondary)] uppercase shadow-[4px_4px_0_var(--shadow-hard)]";
  const title = document.createElement("div");
  title.className = "text-[var(--error)]";
  title.textContent = "Failed to load war data";
  const detail = document.createElement("div");
  detail.className = "mt-2 text-[var(--text-muted)] normal-case";
  detail.textContent = error instanceof Error ? error.message : String(error);
  const retry = document.createElement("button");
  retry.type = "button";
  retry.textContent = "Retry";
  retry.className =
    "mt-4 inline-flex h-9 cursor-pointer items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3 font-mono text-[10px] font-black tracking-[0.05em] text-[var(--text)] uppercase shadow-[2px_2px_0_var(--shadow-hard)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]";
  retry.addEventListener("click", () => window.location.reload());
  panel.append(title, detail, retry);
  root.replaceChildren(panel);
}

async function bootstrap() {
  try {
    await loadWardata();
    const { default: App } = await import("./App");
    ReactDOM.createRoot(document.getElementById("root")!).render(
      <React.StrictMode>
        <QueryClientProvider client={queryClient}>
          <NotificationProvider>
            <WarMapFilterProvider>
              <App />
            </WarMapFilterProvider>
          </NotificationProvider>
        </QueryClientProvider>
      </React.StrictMode>,
    );
  } catch (error) {
    console.error("Application bootstrap failed", error);
    renderBootError(error);
  }
}

void bootstrap();

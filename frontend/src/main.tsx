import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./index.css";
import App from "./App";
import { NotificationProvider } from "@/components/NotificationCenter";
import { WarMapFilterProvider } from "@/hooks/useWarMapFilter";
import { requestPersistentStorage } from "@/lib/persistence";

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

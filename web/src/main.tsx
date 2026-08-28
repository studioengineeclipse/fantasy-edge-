import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { httpBatchLink, TRPCClientError } from "@trpc/client";
import { createRoot } from "react-dom/client";
import superjson from "superjson";

import App from "./App";
import { UNAUTHED_ERR_MSG } from "./const";
import { trpc } from "@/lib/trpc";
import "./index.css";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

// An expired session must drop the app back to the login gate rather than
// leaving stale private data on screen.
const isUnauthorized = (error: unknown) =>
  error instanceof TRPCClientError
  && (error.data?.code === "UNAUTHORIZED" || error.message === UNAUTHED_ERR_MSG);

queryClient.getQueryCache().subscribe((event) => {
  if (event.type === "updated" && event.action.type === "error" && isUnauthorized(event.query.state.error)) {
    void queryClient.invalidateQueries();
  }
});

const trpcClient = trpc.createClient({
  links: [
    httpBatchLink({
      url: "/api/trpc",
      transformer: superjson,
      fetch: (input, init) => globalThis.fetch(input, { ...(init ?? {}), credentials: "include" }),
    }),
  ],
});

createRoot(document.getElementById("root")!).render(
  <trpc.Provider client={trpcClient} queryClient={queryClient}>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </trpc.Provider>,
);

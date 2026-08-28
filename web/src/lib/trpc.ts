import { createTRPCReact } from "@trpc/react-query";
import type { AppRouter } from "../../../api/_lib/trpc-app.mjs";

export const trpc = createTRPCReact<AppRouter>();

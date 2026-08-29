// tRPC router assembly.
//
// The recovered client calls trpc.fantasy.<procedure>; keeping that surface
// intact is why tRPC is retained rather than replaced with a bare fetch client.
// Only the context changes: Manus OAuth becomes our signed session cookie.

import { initTRPC, TRPCError } from '@trpc/server';
import superjson from 'superjson';
import { z } from 'zod';

import { SleeperDraftClient } from '@b1mu/engine/sleeper-draft-client';
import {
  createFantasyService, DraftNotInWorkspaceError, PreferencesMissingError, UnauthenticatedError,
} from './router.mjs';
import { createSleeperAdapter } from './sleeper-adapter.mjs';
import { resolveEgressAuthority } from './egress.mjs';
import {
  clearPrefsCookie, clearSessionCookie, createPrefsCookie, readPrefs, readSession,
} from './session.mjs';

const t = initTRPC.context().create({ transformer: superjson });

/** Map service-level errors onto tRPC codes the client already understands. */
function rethrow(error) {
  if (error instanceof UnauthenticatedError) {
    throw new TRPCError({ code: 'UNAUTHORIZED', message: error.message });
  }
  if (error instanceof PreferencesMissingError) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: error.message });
  }
  if (error instanceof DraftNotInWorkspaceError) {
    throw new TRPCError({ code: 'FORBIDDEN', message: error.message });
  }
  throw error;
}

const run = (fn) => async (opts) => {
  try {
    return await fn(opts);
  } catch (error) {
    return rethrow(error);
  }
};

export function buildContext({ request, config, setCookie, fetchFn = fetch }) {
  const cookieHeader = request.headers.get('cookie');
  let prefs = readPrefs(config.sessionSecret, cookieHeader);

  const sleeper = createSleeperAdapter({ fetchFn });
  const service = createFantasyService({
    getSession: () => readSession(config.sessionSecret, cookieHeader),
    getPrefs: () => prefs,
    setPrefs: (value) => {
      prefs = value;
      setCookie(createPrefsCookie(config.sessionSecret, value, { secure: config.secureCookies }));
    },
    sleeper,
    draftClient: new SleeperDraftClient({ fetchFn }),
    // Resolved once per request: capability, both authorizations, and policy
    // freshness. The service never sees a raw key.
    egressAuthority: resolveEgressAuthority({
      openaiApiKey: config.openaiApiKey,
      egressEnabled: config.egressEnabled,
      autonomousEgressEnabled: config.autonomousEgressEnabled,
      approvedPolicyHash: config.approvedEgressPolicyHash,
    }),
    fetchFn,
  });

  return { service, config, setCookie };
}

const publicProcedure = t.procedure;

export const appRouter = t.router({
  auth: t.router({
    me: publicProcedure.query(run(({ ctx }) => ctx.service.me())),
    logout: publicProcedure.mutation(({ ctx }) => {
      // Clear both cookies: leaving prefs behind would let the next visitor
      // see which Sleeper workspace this device belongs to.
      ctx.setCookie(clearSessionCookie({ secure: ctx.config.secureCookies }));
      ctx.setCookie(clearPrefsCookie({ secure: ctx.config.secureCookies }));
      return { success: true };
    }),
  }),

  fantasy: t.router({
    preferences: publicProcedure.query(run(({ ctx }) => ctx.service.preferences())),
    dashboard: publicProcedure.query(run(({ ctx }) => ctx.service.dashboard())),
    intelligence: publicProcedure.query(run(({ ctx }) => ctx.service.intelligence())),
    liveDraft: publicProcedure.query(run(({ ctx }) => ctx.service.liveDraft())),

    refresh: publicProcedure.mutation(run(({ ctx }) => ctx.service.refresh())),

    sync: publicProcedure
      .input(z.object({
        sleeperUsername: z.string().trim().min(1).max(64),
        season: z.string().regex(/^\d{4}$/).optional(),
        leagueId: z.string().max(64).nullable().optional(),
      }))
      .mutation(run(({ ctx, input }) => ctx.service.sync(input))),

    refreshDraft: publicProcedure
      .input(z.object({ draftId: z.string().min(1).max(64) }))
      .mutation(run(({ ctx, input }) => ctx.service.refreshDraft(input))),

    askOmega: publicProcedure
      .input(z.object({ question: z.string().trim().min(2).max(2000) }))
      .mutation(run(({ ctx, input }) => ctx.service.askOmega(input))),

    askDraftOmega: publicProcedure
      .input(z.object({
        draftId: z.string().min(1).max(64).nullable().optional(),
        question: z.string().trim().min(2).max(2000),
        // U = the operator asked. M = a materiality trigger fired. The second
        // needs its own authorization, so the client cannot silently upgrade.
        origin: z.enum(['U', 'M']).optional(),
      }))
      .mutation(run(({ ctx, input }) => ctx.service.askDraftOmega(input))),
  }),
});

/** @typedef {typeof appRouter} AppRouter */

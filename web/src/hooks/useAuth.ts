// Replaces @/_core/hooks/useAuth (Manus OAuth). Same shape the recovered UI
// consumes — { user, loading, isAuthenticated, logout, refresh } — backed by
// our signed session cookie instead of an OAuth portal.
import { useCallback, useMemo } from "react";
import { trpc } from "@/lib/trpc";
import { deviceStore } from "@/lib/device";

export function useAuth() {
  const utils = trpc.useUtils();
  const meQuery = trpc.auth.me.useQuery(undefined, { retry: false, refetchOnWindowFocus: false });
  const logoutMutation = trpc.auth.logout.useMutation();

  const logout = useCallback(async () => {
    try {
      await logoutMutation.mutateAsync();
    } finally {
      // Private league state cached on this device must not outlive the session
      // that was allowed to see it. The clear reports its own outcome: if the
      // browser refused, the caller says so rather than the app implying the
      // device is clean when it is not.
      const cleared = await deviceStore.clearAllPrivate();
      utils.auth.me.setData(undefined, null);
      await utils.invalidate();
      return cleared;
    }
  }, [logoutMutation, utils]);

  const state = useMemo(() => ({
    user: meQuery.data ?? null,
    loading: meQuery.isLoading || logoutMutation.isPending,
    error: meQuery.error ?? logoutMutation.error ?? null,
    isAuthenticated: Boolean(meQuery.data),
  }), [meQuery.data, meQuery.error, meQuery.isLoading, logoutMutation.error, logoutMutation.isPending]);

  return { ...state, refresh: () => meQuery.refetch(), logout };
}

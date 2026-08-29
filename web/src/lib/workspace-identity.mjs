// Workspace identity — resolved BEFORE any private device record is read.
//
// The defect this closes: the command center read a single global capsule
// (`b1mu.last-known-state.v1`) as soon as `auth.me` returned a session, then
// resolved which Sleeper account and league that session belonged to
// afterwards. Between those two moments the previous workspace's dashboard was
// already on screen. The `sessionStorage` login-refresh marker had the same
// shape of bug: keyed on `user.id` alone, so switching league inherited the
// previous workspace's "already refreshed" mark.
//
// The ordering this module enforces:
//
//   auth.me -> validated prefs -> immutable Sleeper user id + selected league
//           -> WorkspaceIdentity -> workspace cache key -> private read
//
// Identity is derived only from the IMMUTABLE Sleeper user id, never the
// display name: a rename must not silently split or merge a workspace.

export const WORKSPACE_IDENTITY = Object.freeze({
  /** No session. Nothing private may be read, cached or rendered. */
  ANONYMOUS: 'ANONYMOUS',
  /** Session exists, but preferences have not resolved yet. Still nothing. */
  PENDING: 'PENDING',
  /** Session and preferences resolved, but no Sleeper workspace configured. */
  UNCONFIGURED: 'UNCONFIGURED',
  /** A concrete workspace. Only now may its private records load. */
  RESOLVED: 'RESOLVED',
});

const identity = (status, workspace = null) => Object.freeze({ status, workspace });

/**
 * @param {{ user: unknown, prefs: { sleeperUserId?: string|null, leagueId?: string|null } | null | undefined, prefsLoading?: boolean }} input
 */
export function resolveWorkspaceIdentity({ user, prefs, prefsLoading = false }) {
  if (!user) return identity(WORKSPACE_IDENTITY.ANONYMOUS);
  // `prefs === undefined` is "not answered yet" — distinct from an answered
  // "no workspace configured". Treating them alike is what let the capsule load
  // early, so the distinction is load-bearing rather than cosmetic.
  if (prefsLoading || prefs === undefined || prefs === null) return identity(WORKSPACE_IDENTITY.PENDING);

  const sleeperUserId = prefs.sleeperUserId ?? null;
  const leagueId = prefs.leagueId ?? null;
  if (!sleeperUserId || !leagueId) return identity(WORKSPACE_IDENTITY.UNCONFIGURED);

  return identity(WORKSPACE_IDENTITY.RESOLVED, Object.freeze({ sleeperUserId, leagueId }));
}

const sameWorkspace = (a, b) => Boolean(a) && Boolean(b)
  && a.sleeperUserId === b.sleeperUserId
  && a.leagueId === b.leagueId;

/**
 * May this cached projection be rendered under the current identity?
 *
 * The record is checked against the envelope's own workspace stamp, not against
 * the key it was read from: a capsule read under workspace A survives in React
 * state after the identity moves to B, and that in-memory copy is exactly what
 * used to flash the wrong league on screen.
 */
export function admitsCachedProjection(workspaceIdentity, record) {
  if (!workspaceIdentity || workspaceIdentity.status !== WORKSPACE_IDENTITY.RESOLVED) return false;
  if (!record) return false;
  return sameWorkspace(workspaceIdentity.workspace, record.workspace);
}

/**
 * Describe the move from one workspace to another. Rotation clears the old
 * private records BEFORE the new workspace's records load, so no in-flight
 * render can straddle the two.
 */
export function workspaceTransition(from, to) {
  if (!from) return { rotate: false, from: null, to: to ?? null };
  if (sameWorkspace(from, to)) return { rotate: false, from, to };
  return { rotate: true, from, to: to ?? null };
}

/**
 * Namespace for the per-session login-refresh marker. Null while the workspace
 * is unresolved — there is nothing to mark yet.
 */
export function loginRefreshKey(workspaceIdentity) {
  if (!workspaceIdentity || workspaceIdentity.status !== WORKSPACE_IDENTITY.RESOLVED) return null;
  const { sleeperUserId, leagueId } = workspaceIdentity.workspace;
  return `b1mu.login-refresh.${sleeperUserId}.${leagueId}.v1`;
}

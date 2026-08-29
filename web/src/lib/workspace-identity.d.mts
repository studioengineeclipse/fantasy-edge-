import type { Workspace } from "./device-store.mjs";

export declare const WORKSPACE_IDENTITY: {
  readonly ANONYMOUS: "ANONYMOUS";
  readonly PENDING: "PENDING";
  readonly UNCONFIGURED: "UNCONFIGURED";
  readonly RESOLVED: "RESOLVED";
};

export type WorkspaceIdentityStatus =
  (typeof WORKSPACE_IDENTITY)[keyof typeof WORKSPACE_IDENTITY];

export interface WorkspaceIdentity {
  status: WorkspaceIdentityStatus;
  workspace: Workspace | null;
}

export declare function resolveWorkspaceIdentity(input: {
  user: unknown;
  prefs: { sleeperUserId?: string | null; leagueId?: string | null } | null | undefined;
  prefsLoading?: boolean;
}): WorkspaceIdentity;

export declare function admitsCachedProjection(
  workspaceIdentity: WorkspaceIdentity | null,
  record: { workspace?: Workspace | null } | null | undefined,
): boolean;

export declare function workspaceTransition(
  from: Workspace | null,
  to: Workspace | null,
): { rotate: boolean; from: Workspace | null; to: Workspace | null };

export declare function loginRefreshKey(
  workspaceIdentity: WorkspaceIdentity | null,
): string | null;

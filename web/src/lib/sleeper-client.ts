// Browser transport for the authenticated Sleeper proxy.
//
// The page never calls api.sleeper.app directly — every read goes through
// /api/sleeper/*, which enforces the session, the read-only allowlist and the
// payload cap. Player positions are cached per the recovered 24-hour policy so
// a draft session does not refetch megabytes on every poll.

import { deviceStore } from "./device";

const POSITIONS = ["QB", "RB", "WR", "TE"] as const;

async function proxyGet<T>(path: string, search = ""): Promise<T> {
  const response = await fetch(`/api/sleeper${path}${search}`, {
    method: "GET",
    credentials: "include",
    headers: { accept: "application/json" },
  });
  if (!response.ok) {
    let code = `HTTP_${response.status}`;
    try {
      const body = await response.json();
      code = body?.error?.code ?? code;
    } catch {
      /* non-JSON error body */
    }
    throw new Error(`Sleeper proxy request failed: ${code}`);
  }
  return response.json() as Promise<T>;
}

export const fetchDraft = (draftId: string) => proxyGet<any>(`/draft/${encodeURIComponent(draftId)}`);
export const fetchDraftPicks = (draftId: string) => proxyGet<any[]>(`/draft/${encodeURIComponent(draftId)}/picks`);

// Traded picks feed semanticHash, so they must actually be read — treating an
// unavailable read as an empty list produces a confidently wrong board identity.
export const fetchDraftTradedPicks = (draftId: string) => proxyGet<any[]>(`/draft/${encodeURIComponent(draftId)}/traded_picks`);

/**
 * The player universe, one position at a time. Requesting it unfiltered is
 * refused by the proxy: the full map exceeds the platform response limit.
 */
export async function fetchPlayerUniverse(): Promise<Record<string, unknown>> {
  const maps = await Promise.all(POSITIONS.map(async (position) => {
    const cached = await deviceStore.readPlayerCache(position);
    if (cached) return cached;
    const fresh = await proxyGet<Record<string, unknown>>("/players/nfl", `?position=${position}&active=true`);
    // A refused write costs a refetch next time; it never fails the read.
    await deviceStore.writePlayerCache(position, fresh);
    return fresh;
  }));
  return Object.assign({}, ...maps);
}

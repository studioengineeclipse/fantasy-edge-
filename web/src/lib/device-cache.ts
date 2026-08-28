// Device-local caches, split by privacy class.
//
// Two distinct things live here, and conflating them would be a leak:
//
//   PRIVATE  — this operator's league state, sync receipts and Ω answers.
//              Cleared on logout, and never rendered before auth.me confirms a
//              session. In the recovered app these were server rows; without a
//              database they are per-device, which the UI states plainly rather
//              than implying a server remembered them.
//
//   PUBLIC   — the Sleeper player universe. Not operator-specific, expensive to
//              refetch, and governed by the recovered 24-hour
//              player-cache-policy. It survives logout deliberately.
//
// Service-worker caching is a separate mechanism and must never hold any of
// this; see public/sw.js, which refuses every /api/ path.

const DB_NAME = "b1mu-fantasy-edge";
const DB_VERSION = 1;
const PRIVATE_STORE = "private_state";
const PUBLIC_STORE = "public_players";

export const PLAYER_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(PRIVATE_STORE)) db.createObjectStore(PRIVATE_STORE);
      if (!db.objectStoreNames.contains(PUBLIC_STORE)) db.createObjectStore(PUBLIC_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
  });
}

async function withStore<T>(
  store: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest,
): Promise<T | null> {
  // Storage can be unavailable entirely (private windows, blocked site data).
  // A cache miss is always an acceptable outcome; a thrown error is not.
  let db: IDBDatabase;
  try {
    db = await openDatabase();
  } catch {
    return null;
  }
  try {
    return await new Promise<T | null>((resolve, reject) => {
      const request = run(db.transaction(store, mode).objectStore(store));
      request.onsuccess = () => resolve((request.result as T) ?? null);
      request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
    });
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export async function readPrivate<T>(key: string): Promise<T | null> {
  return withStore<T>(PRIVATE_STORE, "readonly", (store) => store.get(key));
}

export async function writePrivate(key: string, value: unknown): Promise<void> {
  await withStore(PRIVATE_STORE, "readwrite", (store) => store.put(value, key));
}

/** Called on logout. Private state goes; the public player universe stays. */
export async function clearPrivateCaches(): Promise<void> {
  await withStore(PRIVATE_STORE, "readwrite", (store) => store.clear());
}

type PlayerCacheEntry = { fetchedAt: number; players: Record<string, unknown> };

export async function readPlayerCache(position: string): Promise<Record<string, unknown> | null> {
  const entry = await withStore<PlayerCacheEntry>(PUBLIC_STORE, "readonly", (store) => store.get(position));
  if (!entry || typeof entry.fetchedAt !== "number") return null;
  if (Date.now() - entry.fetchedAt > PLAYER_CACHE_TTL_MS) return null;
  return entry.players ?? null;
}

export async function writePlayerCache(position: string, players: Record<string, unknown>): Promise<void> {
  await withStore(PUBLIC_STORE, "readwrite", (store) => store.put({ fetchedAt: Date.now(), players }, position));
}

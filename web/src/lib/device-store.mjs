// Device-local storage, split by privacy class and namespaced by workspace.
//
// Three defects this replaces:
//
//   1. The draft queue lived in localStorage under `b1mu.draft.queue.*`,
//      entirely outside clearPrivateCaches(). A shortlist of the players an
//      operator was targeting survived logout on a shared device.
//
//   2. Records were global, not workspace-scoped. Signing into a different
//      Sleeper account or switching league could surface the previous
//      workspace's cached dashboard as fallback state.
//
//   3. Every IndexedDB failure was swallowed, so the app could not tell whether
//      it had persisted or cleared anything — and the README claimed sync
//      receipts and Ω history were kept when only the dashboard capsule ever
//      was. Writes and clears now return an observable result.
//
// Privacy classes:
//   PRIVATE — this operator's league state, sync receipts, Ω history, draft
//             queue. Namespaced by immutable Sleeper user id + league. Cleared
//             on logout.
//   PUBLIC  — the Sleeper player universe. Not operator-specific, expensive to
//             refetch, governed by its own freshness policy. Survives logout.

export const DEVICE_CACHE_UNAVAILABLE = 'DEVICE_CACHE_UNAVAILABLE';

/**
 * Object stores from the superseded device-cache schema, which opened the SAME
 * database name at version 1.
 *
 * `private_state` MUST be deleted: leaving it behind strands this operator's
 * league state, sync receipts and Ω answers on the device where logout can no
 * longer reach them — an orphaned store is a leak, not a leftover.
 *
 * `public_players` is deleted deliberately rather than kept. It holds only
 * re-fetchable public data, but a second stale copy of the player universe that
 * nothing reads is not a trade-off anyone chose; it is refetched under the
 * store's own TTL on first use.
 */
export const LEGACY_STORES = Object.freeze(['private_state', 'public_players']);

/**
 * Bring the shared `b1mu-fantasy-edge` database to the device-store schema.
 * Pure in the IDBDatabase it is handed, so the migration is provable without a
 * browser.
 */
export function migrateDeviceDatabase(db, store = 'device_records') {
  const removed = [];
  for (const name of LEGACY_STORES) {
    if (db.objectStoreNames.contains(name)) {
      db.deleteObjectStore(name);
      removed.push(name);
    }
  }
  if (!db.objectStoreNames.contains(store)) db.createObjectStore(store);
  return { removed };
}

const PRIVATE_PREFIX = 'private:';
const PUBLIC_PREFIX = 'public:';
const DEFAULT_HISTORY_LIMIT = 50;
const DEFAULT_PLAYER_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Namespace a record to one workspace. Keyed on the IMMUTABLE Sleeper user id,
 * never the display name, so a rename cannot silently split or merge caches.
 */
export function workspaceKey(workspace, record) {
  const userId = workspace?.sleeperUserId ?? 'unknown';
  const leagueId = workspace?.leagueId ?? 'none';
  return `${PRIVATE_PREFIX}${userId}/${leagueId}/${record}`;
}

/** In-memory backend for tests and as a fallback when storage is unavailable. */
function createMemoryBackend() {
  const rows = new Map();
  return {
    async read(key) { return rows.has(key) ? rows.get(key) : null; },
    async write(key, value) { rows.set(key, value); },
    async remove(key) { rows.delete(key); },
    async clear(prefix) {
      for (const key of [...rows.keys()]) if (key.startsWith(prefix)) rows.delete(key);
    },
    async keys() { return [...rows.keys()]; },
  };
}

export function createDeviceStore({
  backend = createMemoryBackend(),
  now = () => Date.now(),
  historyLimit = DEFAULT_HISTORY_LIMIT,
  playerTtlMs = DEFAULT_PLAYER_TTL_MS,
} = {}) {
  // A read failure degrades to "nothing cached", which is always a safe answer.
  const safeRead = async (key) => {
    try {
      return await backend.read(key);
    } catch {
      return null;
    }
  };

  // A write or clear failure must be VISIBLE. Claiming to have persisted or
  // cleared something the browser refused is exactly the kind of unearned
  // assertion this project forbids.
  const safeMutate = async (fn) => {
    try {
      await fn();
      return { ok: true, reason: null };
    } catch {
      return { ok: false, reason: DEVICE_CACHE_UNAVAILABLE };
    }
  };

  return {
    // ---------------------------------------------------------- private

    async readPrivate(workspace, record) {
      return safeRead(workspaceKey(workspace, record));
    },

    async writePrivate(workspace, record, value) {
      return safeMutate(() => backend.write(workspaceKey(workspace, record), value));
    },

    /**
     * The dashboard projection, stamped with the workspace that produced it.
     * The stamp travels with the value because the capsule outlives the read in
     * React state, and an unstamped capsule cannot prove which league it is.
     */
    async readProjection(workspace) {
      const envelope = await safeRead(workspaceKey(workspace, 'dashboard'));
      if (!envelope || !envelope.workspace) return null;
      return envelope;
    },

    async writeProjection(workspace, data) {
      return safeMutate(() => backend.write(workspaceKey(workspace, 'dashboard'), {
        workspace: { sleeperUserId: workspace?.sleeperUserId ?? null, leagueId: workspace?.leagueId ?? null },
        data,
      }));
    },

    async appendHistory(workspace, record, entry) {
      const key = workspaceKey(workspace, `history/${record}`);
      const existing = (await safeRead(key)) ?? [];
      // Bounded retention: an unbounded log of a live draft would grow without
      // limit on the device.
      const next = [...existing, entry].slice(-historyLimit);
      return safeMutate(() => backend.write(key, next));
    },

    async readHistory(workspace, record) {
      return (await safeRead(workspaceKey(workspace, `history/${record}`))) ?? [];
    },

    async readQueue(workspace, draftId) {
      return (await safeRead(workspaceKey(workspace, `draft/${draftId}/queue`))) ?? [];
    },

    async writeQueue(workspace, draftId, playerIds) {
      return safeMutate(() => backend.write(workspaceKey(workspace, `draft/${draftId}/queue`), playerIds));
    },

    /**
     * Move to a different workspace. The old records are removed BEFORE the new
     * workspace is read, so an in-flight render cannot briefly show League A
     * while the signed prefs cookie already points at League B.
     */
    async rotateWorkspace(from, to) {
      const fromPrefix = `${PRIVATE_PREFIX}${from?.sleeperUserId ?? 'unknown'}/${from?.leagueId ?? 'none'}/`;
      const result = await safeMutate(() => backend.clear(fromPrefix));
      // The destination starts empty rather than inheriting anything.
      void to;
      return result;
    },

    /** Logout. Every private record goes; the public player cache stays. */
    async clearAllPrivate() {
      return safeMutate(() => backend.clear(PRIVATE_PREFIX));
    },

    // ----------------------------------------------------------- public

    async readPlayerCache(position) {
      const entry = await safeRead(`${PUBLIC_PREFIX}players/${position}`);
      if (!entry || typeof entry.fetchedAt !== 'number') return null;
      if (now() - entry.fetchedAt > playerTtlMs) return null;
      return entry.players ?? null;
    },

    async writePlayerCache(position, players) {
      return safeMutate(() => backend.write(`${PUBLIC_PREFIX}players/${position}`, {
        fetchedAt: now(),
        players,
      }));
    },
  };
}

/** Test/fallback store over an in-memory backend. */
export function createMemoryDeviceStore(options = {}) {
  return createDeviceStore({ backend: createMemoryBackend(), ...options });
}

/** IndexedDB backend used in the browser. */
export function createIndexedDbBackend({ dbName = 'b1mu-fantasy-edge', store = 'device_records' } = {}) {
  function open() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(dbName, 3);
      request.onupgradeneeded = () => { migrateDeviceDatabase(request.result, store); };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
    });
  }

  const run = (mode, fn) => open().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    let outcome;
    fn(tx.objectStore(store), (value) => { outcome = value; });
    tx.oncomplete = () => { db.close(); resolve(outcome); };
    tx.onerror = () => { db.close(); reject(tx.error ?? new Error('device store transaction failed')); };
    tx.onabort = () => { db.close(); reject(tx.error ?? new Error('device store transaction aborted')); };
  }));

  return {
    read: (key) => run('readonly', (objectStore, set) => {
      const request = objectStore.get(key);
      request.onsuccess = () => set(request.result ?? null);
    }),
    write: (key, value) => run('readwrite', (objectStore) => { objectStore.put(value, key); }),
    remove: (key) => run('readwrite', (objectStore) => { objectStore.delete(key); }),
    clear: (prefix) => run('readwrite', (objectStore) => {
      const request = objectStore.getAllKeys();
      request.onsuccess = () => {
        for (const key of request.result ?? []) {
          if (String(key).startsWith(prefix)) objectStore.delete(key);
        }
      };
    }),
    keys: () => run('readonly', (objectStore, set) => {
      const request = objectStore.getAllKeys();
      request.onsuccess = () => set((request.result ?? []).map(String));
    }),
  };
}

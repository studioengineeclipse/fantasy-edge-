// Device-local analysis lease with fencing tokens.
//
// Autonomous Ω must run once per analysis subject, not once per poll. A plain
// "last analysed identity" record is not enough, for two reasons:
//
//   1. Check-then-act race. Two tabs both read "not yet analysed", both decide
//      to run, and the board is analysed twice. Acquisition must therefore be
//      ONE atomic transaction, never a read followed by a write.
//
//   2. The ABA problem across a suspend. Tab A takes the lease, is suspended,
//      its lease lapses, Tab B takes over and completes — then Tab A wakes and
//      writes its stale result over B's. A monotonic `leaseGeneration` fences
//      that: a commit is accepted only from the generation that currently owns
//      the lease, even when the AnalysisIdentity still matches.
//
// Scope, stated honestly: this is a DEVICE-local lease. Without shared
// persistence there is no way to deduplicate autonomous analysis across a phone
// and a laptop watching the same draft — each device will run its own. That is
// a real v1 limit, not something the lease quietly solves.
//
// BroadcastChannel may be used to *notify* other tabs, but it is never
// authority; only the atomic transaction decides who holds the lease.

import { sha256Hex } from '@b1mu/hash';

const DEFAULT_TTL_MS = 60_000;

/**
 * The analysis policy in force. Included in the lease key so that a board
 * analysed under one policy stays eligible under another — otherwise enabling
 * model egress at Gate C would silently suppress the first model analysis of
 * every board already seen deterministically.
 */
export function analysisPolicyFingerprint({ modelEnabled = false, models = [], egressPolicyVersion = 1 } = {}) {
  return sha256Hex(JSON.stringify({
    modelEnabled: Boolean(modelEnabled),
    models: [...models].map(String).sort(),
    egressPolicyVersion: Number(egressPolicyVersion),
  })).slice(0, 32);
}

function leaseKey({ workspace, draftId, analysisIdentity, policy }) {
  return `${workspace}|${draftId}|${analysisIdentity}|${policy}`;
}

/** In-memory backend, used by tests and as a fallback when storage is absent. */
export function createMemoryLeaseBackend() {
  const rows = new Map();
  return {
    async transact(key, mutate) {
      // Synchronous read-modify-write inside one call: nothing can interleave.
      const next = mutate(rows.get(key) ?? null);
      if (next !== undefined) rows.set(key, next);
      return next;
    },
    async read(key) {
      return rows.get(key) ?? null;
    },
  };
}

/**
 * IndexedDB backend. `transact` runs the mutation inside a single readwrite
 * transaction so the read and the write cannot be separated by another tab.
 */
export function createIndexedDbLeaseBackend({ dbName = 'b1mu-fantasy-edge', store = 'analysis_leases' } = {}) {
  function open() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(dbName, 2);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(store)) db.createObjectStore(store);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
    });
  }

  return {
    async transact(key, mutate) {
      const db = await open();
      try {
        return await new Promise((resolve, reject) => {
          const tx = db.transaction(store, 'readwrite');
          const objectStore = tx.objectStore(store);
          const getRequest = objectStore.get(key);
          let outcome;
          getRequest.onsuccess = () => {
            outcome = mutate(getRequest.result ?? null);
            if (outcome !== undefined) objectStore.put(outcome, key);
          };
          tx.oncomplete = () => resolve(outcome);
          tx.onerror = () => reject(tx.error ?? new Error('lease transaction failed'));
          tx.onabort = () => reject(tx.error ?? new Error('lease transaction aborted'));
        });
      } finally {
        db.close();
      }
    },
    async read(key) {
      const db = await open();
      try {
        return await new Promise((resolve, reject) => {
          const request = db.transaction(store, 'readonly').objectStore(store).get(key);
          request.onsuccess = () => resolve(request.result ?? null);
          request.onerror = () => reject(request.error ?? new Error('lease read failed'));
        });
      } finally {
        db.close();
      }
    },
  };
}

export function createLeaseStore({
  backend,
  instanceId = `inst-${Math.random().toString(36).slice(2)}`,
  now = () => Date.now(),
  ttlMs = DEFAULT_TTL_MS,
}) {
  // Storage failures degrade dedup, never the draft room. Losing the lease
  // means an extra analysis; throwing would break live observation.
  const safe = async (fn, fallback) => {
    try {
      return await fn();
    } catch {
      return fallback;
    }
  };

  return {
    /**
     * Atomically take the lease, or return null if another live generation
     * holds it or the subject is already terminally analysed.
     */
    async acquire(key) {
      const id = leaseKey(key);
      return safe(async () => backend.transact(id, (row) => {
        const timestamp = now();
        if (row?.terminal) return undefined;                    // already analysed
        if (row?.expiresAt != null && row.expiresAt > timestamp) return undefined; // still held
        return {
          ...row,
          ownerInstanceId: instanceId,
          leaseGeneration: (row?.leaseGeneration ?? 0) + 1,
          acquiredAt: timestamp,
          expiresAt: timestamp + ttlMs,
        };
      }).then((row) => (row && row.ownerInstanceId === instanceId ? row : null)), null);
    },

    /**
     * Record a terminal result — accepted only from the generation that still
     * owns the lease. This is the fence that stops a woken, superseded tab from
     * overwriting a newer completion.
     */
    async commit(key, lease, result) {
      if (!lease) return false;
      const id = leaseKey(key);
      let accepted = false;
      await safe(() => backend.transact(id, (row) => {
        if (!row) return undefined;
        // Three things must all hold. Checking the stored row against the
        // passed lease alone is not enough: a lease handle could be presented
        // by a different instance, so the CALLER's identity is checked too.
        if (row.ownerInstanceId !== instanceId) return undefined;
        if (lease.ownerInstanceId !== instanceId) return undefined;
        if (row.leaseGeneration !== lease.leaseGeneration) return undefined;
        accepted = true;
        return { ...row, terminal: { result, committedAt: now() }, expiresAt: null };
      }), undefined);
      return accepted;
    },

    /** Give the lease up without claiming the subject was analysed. */
    async release(key, lease) {
      if (!lease) return;
      const id = leaseKey(key);
      await safe(() => backend.transact(id, (row) => {
        if (!row || row.leaseGeneration !== lease.leaseGeneration) return undefined;
        return { ...row, expiresAt: 0 };
      }), undefined);
    },

    async readTerminal(key) {
      const row = await safe(() => backend.read(leaseKey(key)), null);
      return row?.terminal?.result ?? null;
    },

    async isAnalysed(key) {
      const row = await safe(() => backend.read(leaseKey(key)), null);
      return Boolean(row?.terminal);
    },
  };
}

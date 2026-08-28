import { createDraftState, pollIntervalForDraft, reconcileDraftPicks, resumeDraftStream } from './live-draft-core.mjs';

const DEFAULT_SCHEDULER = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle),
};

function safeMessage(error) {
  return error instanceof Error ? error.message : 'unknown live draft source failure';
}

export class LiveDraftRuntime {
  constructor({
    draftId,
    sleeperUserId,
    client,
    scheduler = DEFAULT_SCHEDULER,
    playerCacheTtlMs = 15 * 60 * 1000,
    onCommit = null,
    onMaterialChange = null,
    now = () => Date.now(),
  }) {
    if (!draftId) throw new Error('LiveDraftRuntime requires draftId');
    if (!client) throw new Error('LiveDraftRuntime requires a Sleeper draft client');
    this.draftId = draftId;
    this.sleeperUserId = sleeperUserId ?? null;
    this.client = client;
    this.scheduler = scheduler;
    this.playerCacheTtlMs = playerCacheTtlMs;
    this.onCommit = onCommit;
    this.onMaterialChange = onMaterialChange;
    this.now = now;
    this.running = false;
    this.startPromise = null;
    this.timer = null;
    this.refreshPromise = null;
    this.state = null;
    this.rawPicks = [];
    this.events = [];
    this.playerMap = {};
    this.playerMapLoadedAt = 0;
    this.subscribers = new Set();
    this.sourceHealth = { status: 'UNKNOWN', observedAt: null, message: null };
    this.storageHealth = { status: 'UNKNOWN', observedAt: null, message: null };
    this.sourceFailureStreak = 0;
  }

  get subscriberCount() {
    return this.subscribers.size;
  }

  start() {
    if (this.startPromise) return this.startPromise;
    this.running = true;
    this.startPromise = (async () => {
      try {
        await this.refreshNow();
        this.#scheduleNext();
        return this.state;
      } catch (error) {
        this.running = false;
        this.startPromise = null;
        throw error;
      }
    })();
    return this.startPromise;
  }

  stop() {
    this.running = false;
    if (this.timer) this.scheduler.clearTimeout(this.timer);
    this.timer = null;
    this.startPromise = null;
  }

  getSnapshot() {
    return this.state;
  }

  getEvents() {
    return [...this.events];
  }

  getSourceHealth() {
    return { ...this.sourceHealth };
  }

  getStorageHealth() {
    return { ...this.storageHealth };
  }

  exportCheckpoint() {
    if (!this.state) return null;
    return structuredClone({
      schemaVersion: 1,
      draftId: this.draftId,
      state: this.state,
      rawPicks: this.rawPicks,
      events: this.events,
      playerMap: this.playerMap,
      playerMapLoadedAt: this.playerMapLoadedAt,
      sourceHealth: this.sourceHealth,
    });
  }

  hydrate(checkpoint) {
    if (this.running || this.startPromise) throw new Error('cannot hydrate a running live draft runtime');
    if (!checkpoint || checkpoint.schemaVersion !== 1) throw new Error('unsupported live draft checkpoint');
    if (String(checkpoint.draftId) !== String(this.draftId)) throw new Error('live draft checkpoint identity mismatch');
    if (!checkpoint.state || String(checkpoint.state.draftId) !== String(this.draftId)) throw new Error('live draft checkpoint state identity mismatch');
    if (!Array.isArray(checkpoint.rawPicks) || !Array.isArray(checkpoint.events)) throw new Error('invalid live draft checkpoint history');
    const orderedEvents = [...checkpoint.events].sort((a, b) => a.sequence - b.sequence);
    for (let index = 0; index < orderedEvents.length; index += 1) {
      if (orderedEvents[index].sequence !== index + 1) throw new Error('live draft checkpoint event sequence is not contiguous');
    }
    if (checkpoint.state.sequence !== checkpoint.rawPicks.length) throw new Error('live draft checkpoint pick/state sequence mismatch');
    this.state = structuredClone(checkpoint.state);
    this.rawPicks = structuredClone(checkpoint.rawPicks);
    this.events = structuredClone(orderedEvents);
    this.playerMap = structuredClone(checkpoint.playerMap ?? {});
    this.playerMapLoadedAt = Number(checkpoint.playerMapLoadedAt) || 0;
    this.sourceHealth = structuredClone(checkpoint.sourceHealth ?? { status: 'UNKNOWN', observedAt: null, message: null });
    return this.state;
  }

  subscribe(listener, { cursor = null } = {}) {
    if (typeof listener !== 'function') throw new TypeError('draft subscriber must be a function');
    this.subscribers.add(listener);
    if (this.state) {
      const resume = cursor ? this.resume(cursor) : { mode: 'snapshot' };
      if (resume.mode === 'events') {
        for (const event of resume.events) listener({ type: 'event', event, state: this.state, sourceHealth: this.getSourceHealth() });
        if (!resume.events.length) listener({ type: 'snapshot', state: this.state, sourceHealth: this.getSourceHealth(), resumed: true });
      } else {
        listener({ type: 'snapshot', state: this.state, sourceHealth: this.getSourceHealth(), resumed: false });
      }
    }
    return () => this.subscribers.delete(listener);
  }

  resume(cursor) {
    if (!this.state) return { mode: 'snapshot' };
    return resumeDraftStream({ events: this.events, cursor, currentState: this.state });
  }

  async refreshNow() {
    if (this.refreshPromise) return this.refreshPromise;
    this.refreshPromise = this.#refresh();
    try {
      return await this.refreshPromise;
    } finally {
      this.refreshPromise = null;
    }
  }

  async #refresh() {
    try {
      const shouldRefreshPlayers = !Object.keys(this.playerMap).length || this.now() - this.playerMapLoadedAt >= this.playerCacheTtlMs;
      const [draft, picks, tradedPicks, freshPlayers] = await Promise.all([
        this.client.getDraft(this.draftId),
        this.client.getDraftPicks(this.draftId),
        this.client.getDraftTradedPicks(this.draftId),
        shouldRefreshPlayers ? this.client.getActiveFantasyPlayers() : Promise.resolve(null),
      ]);
      if (freshPlayers) {
        this.playerMap = freshPlayers;
        this.playerMapLoadedAt = this.now();
      }

      const previousState = this.state;
      const previousRawPicks = this.rawPicks;
      const { events } = reconcileDraftPicks(previousRawPicks, picks, {
        draftId: this.draftId,
        baseStateVersion: previousState?.stateVersion ?? previousRawPicks.length,
        preStateHash: previousState?.stateHash ?? 'GENESIS',
      });
      const nextState = createDraftState({
        draft,
        picks,
        tradedPicks,
        playerMap: this.playerMap,
        sleeperUserId: this.sleeperUserId,
        previousState,
      });

      this.rawPicks = structuredClone(picks);
      this.events.push(...events);
      this.state = nextState;
      this.sourceHealth = { status: 'LIVE', observedAt: nextState.observedAt, message: null };
      this.sourceFailureStreak = 0;

      if (typeof this.onCommit === 'function') {
        try {
          await this.onCommit({ state: nextState, events, rawPicks: this.rawPicks, sourceHealth: this.getSourceHealth() });
          this.storageHealth = { status: 'LIVE', observedAt: nextState.observedAt, message: null };
        } catch (error) {
          this.storageHealth = { status: 'DEGRADED', observedAt: new Date().toISOString(), message: safeMessage(error) };
          this.#emit({ type: 'storage-health', state: nextState, storageHealth: this.getStorageHealth(), sourceHealth: this.getSourceHealth() });
        }
      }

      for (const event of events) this.#emit({ type: 'event', event, state: nextState, sourceHealth: this.getSourceHealth(), storageHealth: this.getStorageHealth() });
      this.#emit({ type: previousState ? 'state' : 'snapshot', state: nextState, sourceHealth: this.getSourceHealth() });

      if (nextState.materiality?.length && typeof this.onMaterialChange === 'function') {
        const shouldSignalDeepRun = nextState.materiality.some((trigger) => trigger !== 'RUNTIME_INITIALIZED');
        if (shouldSignalDeepRun) {
          this.#emit({
            type: 'omega-status',
            status: 'RECALCULATING',
            state: nextState,
            stateVersion: nextState.stateVersion,
            materiality: nextState.materiality,
            sourceHealth: this.getSourceHealth(),
          });
        }
        Promise.resolve(this.onMaterialChange({ previousState, state: nextState, events, materiality: nextState.materiality }))
          .then((omega) => {
            if (omega == null || this.state?.stateVersion !== nextState.stateVersion) return;
            this.#emit({
              type: 'omega',
              state: nextState,
              stateVersion: nextState.stateVersion,
              omega,
              sourceHealth: this.getSourceHealth(),
            });
          })
          .catch((error) => {
            if (this.state?.stateVersion !== nextState.stateVersion) return;
            this.#emit({
              type: 'omega-error',
              state: nextState,
              stateVersion: nextState.stateVersion,
              message: safeMessage(error),
              sourceHealth: this.getSourceHealth(),
            });
          });
      }

      return nextState;
    } catch (error) {
      this.sourceFailureStreak += 1;
      if (!this.state) throw error;
      this.sourceHealth = { status: 'DEGRADED', observedAt: new Date().toISOString(), message: safeMessage(error) };
      this.#emit({ type: 'source-health', state: this.state, sourceHealth: this.getSourceHealth() });
      return this.state;
    }
  }

  #emit(message) {
    for (const subscriber of [...this.subscribers]) {
      try {
        subscriber(message);
      } catch {
        // One broken client projection must not terminate the authoritative runtime.
      }
    }
  }

  #scheduleNext() {
    if (!this.running || !this.state) return;
    if (this.timer) this.scheduler.clearTimeout(this.timer);
    const baseDelay = pollIntervalForDraft({
      status: this.state.status,
      userOnClock: this.state.userOnClock,
      userPicksAway: this.state.userPicksAway,
    });
    const delay = this.sourceFailureStreak > 0
      ? Math.min(10_000, baseDelay * (2 ** Math.min(this.sourceFailureStreak, 3)))
      : baseDelay;
    this.timer = this.scheduler.setTimeout(async () => {
      this.timer = null;
      if (!this.running) return;
      try {
        await this.refreshNow();
      } finally {
        this.#scheduleNext();
      }
    }, delay);
  }
}

export class LiveDraftRegistry {
  constructor({ createRuntime }) {
    if (typeof createRuntime !== 'function') throw new TypeError('LiveDraftRegistry requires createRuntime');
    this.createRuntime = createRuntime;
    this.runtimes = new Map();
  }

  key(userId, draftId) {
    return `${String(userId)}:${String(draftId)}`;
  }

  getOrCreate(userId, draftId, context = undefined) {
    const key = this.key(userId, draftId);
    let runtime = this.runtimes.get(key);
    if (!runtime) {
      runtime = this.createRuntime({ userId, draftId, context });
      this.runtimes.set(key, runtime);
    }
    return runtime;
  }

  get(userId, draftId) {
    return this.runtimes.get(this.key(userId, draftId)) ?? null;
  }

  stop(userId, draftId) {
    const key = this.key(userId, draftId);
    const runtime = this.runtimes.get(key);
    if (runtime) runtime.stop();
    this.runtimes.delete(key);
  }

  stopAll() {
    for (const runtime of this.runtimes.values()) runtime.stop();
    this.runtimes.clear();
  }
}

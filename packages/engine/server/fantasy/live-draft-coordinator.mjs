import { selectPrimaryDraft } from './live-draft-projection.mjs';

export class LiveDraftCoordinator {
  constructor({ listConfiguredUsers, listLeagueDrafts, ensureRuntime, schedule = setInterval, cancelSchedule = clearInterval, intervalMs = 15_000 } = {}) {
    this.listConfiguredUsers = listConfiguredUsers;
    this.listLeagueDrafts = listLeagueDrafts;
    this.ensureRuntime = ensureRuntime;
    this.schedule = schedule;
    this.cancelSchedule = cancelSchedule;
    this.intervalMs = intervalMs;
    this.armed = new Set();
    this.timer = null;
    this.tickPromise = null;
  }

  async tick() {
    if (this.tickPromise) return this.tickPromise;
    this.tickPromise = this.#tick().finally(() => { this.tickPromise = null; });
    return this.tickPromise;
  }

  async #tick() {
    const users = await this.listConfiguredUsers();
    const armedNow = [];
    const failures = [];
    await Promise.all((users ?? []).map(async (config) => {
      try {
        const drafts = await this.listLeagueDrafts(config.leagueId);
        const primary = selectPrimaryDraft(drafts);
        if (!primary || !['drafting', 'pre_draft'].includes(String(primary.status))) return;
        const draftId = String(primary.draft_id);
        const key = `${config.userId}:${draftId}`;
        if (this.armed.has(key)) return;
        await this.ensureRuntime({ userId: config.userId, sleeperUserId: config.sleeperUserId, draftId });
        this.armed.add(key);
        armedNow.push(key);
      } catch (error) {
        failures.push({ userId: config?.userId ?? null, leagueId: config?.leagueId ?? null, error: error instanceof Error ? error.message : String(error) });
      }
    }));
    return { armed: armedNow, failures };
  }

  start() {
    if (this.timer != null) return;
    void this.tick();
    this.timer = this.schedule(() => { void this.tick(); }, this.intervalMs);
  }

  stop() {
    if (this.timer == null) return;
    this.cancelSchedule(this.timer);
    this.timer = null;
  }
}

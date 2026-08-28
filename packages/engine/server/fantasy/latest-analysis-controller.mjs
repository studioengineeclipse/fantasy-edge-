export class LatestAnalysisController {
  constructor() {
    this.current = null;
  }

  next(stateVersion) {
    this.current?.controller.abort('superseded live-draft state');
    const controller = new AbortController();
    this.current = { stateVersion: Number(stateVersion), controller };
    return controller;
  }

  isCurrent(stateVersion, controller) {
    return this.current?.controller === controller
      && this.current?.stateVersion === Number(stateVersion)
      && !controller.signal.aborted;
  }

  clear(stateVersion, controller) {
    if (this.current?.controller === controller && this.current?.stateVersion === Number(stateVersion)) this.current = null;
  }

  abort() {
    this.current?.controller.abort('live-draft runtime stopped');
    this.current = null;
  }
}

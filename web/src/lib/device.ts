// The one device store this browser tab uses.
//
// Replaces device-cache.ts, whose records were global rather than
// workspace-scoped and whose write/clear failures were silently swallowed.
// Everything private is namespaced by the immutable Sleeper user id plus the
// selected league; the public player universe is a separate class that
// deliberately survives logout.
//
// Storage can be missing entirely (private windows, blocked site data). A read
// degrades to "nothing cached", which is always safe; a write or clear reports
// DEVICE_CACHE_UNAVAILABLE rather than letting the app claim it persisted or
// cleared something the browser refused.

import { createDeviceStore, createIndexedDbBackend } from "@/lib/device-store.mjs";
import type { DeviceStore } from "@/lib/device-store.mjs";

export const deviceStore: DeviceStore = createDeviceStore({
  backend: createIndexedDbBackend(),
});

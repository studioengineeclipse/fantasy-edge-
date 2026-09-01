// Service worker — offline shell only, never private data.
//
// Two rules, both load-bearing:
//
// 1. NEVER cache an API response. Session, league state, draft picks and Ω
//    answers are private to the signed-in operator. A shared browser cache
//    holding them would outlive the session and leak into the next visitor's
//    view. Every /api/ path is passed straight through, uncached. Private
//    state that IS intentionally kept on the device lives in IndexedDB instead
//    (see lib/device-cache.ts), where logout can clear it.
//
// 2. Navigation is network-first. The recovered worker used a fixed cache name
//    with cache-first navigation, which strands the operator on a stale shell
//    after a deploy — the exact failure mode that makes a PWA feel broken.
//    Here the cache name carries a build version, old versions are deleted on
//    activate, and navigation falls back to cache only when the network fails.

const VERSION = "__BUILD_VERSION__";
const SHELL_CACHE = `b1mu-shell-${VERSION}`;
const OFFLINE_URL = "/";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll([OFFLINE_URL, "/manifest.webmanifest", "/omega-icon.svg"]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== SHELL_CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Rule 1: nothing under /api/ is ever cached or served from cache.
  if (url.pathname.startsWith("/api/")) return;

  // Rule 2: network-first for navigation, so a new deploy is picked up.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            void caches.open(SHELL_CACHE).then((cache) => cache.put(OFFLINE_URL, copy));
          }
          return response;
        })
        .catch(() => caches.match(OFFLINE_URL).then((cached) => cached ?? Response.error())),
    );
    return;
  }

  // Content-hashed build assets are immutable, so cache-first is safe.
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.match(request).then((cached) => cached ?? fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          void caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      })),
    );
  }
});

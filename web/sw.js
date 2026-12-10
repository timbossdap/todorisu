const CACHE = "tasks-v68";
// Must match the ?v= in index.html, otherwise a phone can precache one build
// and run another, which is how a shipped fix keeps producing the old toast.
const V = "68";
const FILES = [
  "./index.html",
  "./idle-game.html",
  "./outlook-addin.html",
  "./manifest.json",
  ...[
    "style.css",
    "config.js",
    "theme.js",
    "js/state.js",
    "js/calendar-manager.js",
    "js/date-utils.js",
    "js/project-tags.js",
    "js/date-picker.js",
    "js/tasks-data.js",
    "js/smart-input.js",
    "js/task-edit.js",
    "js/view-upcoming.js",
    "js/view-standard.js",
    "js/view-filters.js",
    "js/view-reporting.js",
    "js/holidays.js",
    "js/view-calendar.js",
    "js/render-core.js",
    "js/nav-controls.js",
    "js/rail-drag.js",
    "js/device-pairing.js",
    "js/profile-settings.js",
    "js/sidebar.js",
    "js/mail-data.js",
    "js/mail-gmail.js",
    "js/mail.js",
    "js/search.js",
    "js/export.js",
    "js/word-editor.js",
    "js/keyboard-shortcuts.js",
    "js/notifications.js",
    "js/auth.js",
    "js/app-shortcuts.js",
  ].map((file) => `./${file}?v=${V}`),
  // No ?v= on the fonts: style.css requests them by plain path.
  "./fonts/cherry-bomb-one-latin.woff2",
  "./fonts/cherry-bomb-one-latin-ext.woff2",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  // Never proxy Supabase (or CDN) traffic through the cache. Auth headers
  // are not part of a Cache API key, so a cached REST response could be
  // stale or belong to the wrong request, and the extra lookup made the
  // first task load slower on Android.
  if (url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request))
  );
});

// Keeps the site fresh. GitHub Pages tells browsers to reuse every file for
// 10 minutes without asking, so after a deploy a normal visit shows the old
// version until a manual reload. This worker makes each page/script/style
// request revalidate with the server first (an unchanged file is just a
// tiny "304 not modified"), so a deploy shows up on the next visit.
// Only same-site files are touched; Supabase and CDN requests pass through.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  if (new URL(req.url).origin !== self.location.origin) return;

  // A navigation request can't be re-wrapped with new options, so fetch its URL.
  event.respondWith(
    req.mode === "navigate"
      ? fetch(req.url, { cache: "no-cache" })
      : fetch(req, { cache: "no-cache" })
  );
});

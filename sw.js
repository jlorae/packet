// bump CACHE to force clients to pick up a new shell
const CACHE = "packet-20270101202606";
const SHELL = ["./", "manifest.webmanifest", "icon-192.png", "icon-512.png", "icon-180.png", "landing-logo.png"];
const PAGES = ["desk/", "review/"].map(path => new URL(path, self.registration.scope).href);
self.addEventListener("install", e => { self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL))); });
async function previousCaches(){
  return (await caches.keys()).filter(k => k!==CACHE && /^packet-[0-9]{14}$/.test(k)).sort().reverse();
}
async function previousPage(key, versions){
  for(const name of versions){
    const match = await caches.match(key, {cacheName:name});
    if(match && match.ok && !match.redirected) return match;
  }
}
async function activatePacket(){
  const versions = await previousCaches();
  const current = await caches.open(CACHE);
  // Only carry forward exact visits to Desk and Review in this worker's scope.
  // Leave older caches available for a read-only fallback on a failed transfer.
  try{
    for(const key of PAGES){
      const present = await current.match(key);
      if(present && present.ok) continue;
      const page = await previousPage(key, versions);
      if(page) await current.put(key, page);
    }
  }catch(err){ return self.clients.claim(); }
  await Promise.all(versions.map(k => caches.delete(k)));
  return self.clients.claim();
}
self.addEventListener("activate", e => e.waitUntil(activatePacket()));
async function packetPage(request,u){
  // The refresh nonce must never strand a working offline page under a one-use URL.
  u.searchParams.delete("r");
  if(u.pathname.endsWith("/index.html")) u.pathname=u.pathname.slice(0,-10);
  const key=u.href;
  let response, error;
  try{ response=await fetch(request,{cache:"no-store"}); }catch(err){ error=err; }
  if(response && response.ok){
    try{
      if(!response.redirected){
        const cache=await caches.open(CACHE);
        await cache.put(key,response.clone());
      }
    }catch(err){ /* a full cache cannot invalidate the online response */ }
    return response;
  }
  try{
    const cache=await caches.open(CACHE);
    const prior=await cache.match(key);
    if(prior && prior.ok) return prior;
    if(PAGES.includes(key)){
      const fallback=await previousPage(key, await previousCaches());
      if(fallback) return fallback;
    }
  }catch(err){ /* return the original error below */ }
  if(response) return response;
  throw error;
}
// network-first for index.html (fresh packet daily), cache-first for the rest (offline shell)
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if(e.request.method !== "GET" || u.origin !== self.location.origin) return;
  if(u.pathname.endsWith("/") || u.pathname.endsWith("/index.html")){
    e.respondWith(packetPage(e.request,u));
  } else {
    e.respondWith(caches.open(CACHE).then(c => c.match(e.request)).catch(()=>null).then(r => r || fetch(e.request)));
  }
});

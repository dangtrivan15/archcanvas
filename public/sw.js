// The website's service worker: it lets ArchCanvas start without a network.
//
// - Page loads go to the network first. Only a failed or slow network falls back to the saved
//   copy, so an online visitor gets the deployed version exactly as without a worker.
// - The app's own files come from the copy saved at install, falling back to the network.
// - Requests to other origins (registry, GitHub, sign-in) are left alone: never answered, never saved.
// - It never reloads or takes over a page. A new deploy installs a new worker that waits until
//   no tab uses this one; the page shows "a newer version is waiting" instead.
//
// The build stamps BUILD (see the precache plugin in vite.config.ts), so every deploy changes
// this file's bytes, which is what makes a browser install the new worker.

const BUILD = '__ARCHCANVAS_BUILD__';
const CACHE = `archcanvas-${BUILD}`;
const MANIFEST_URL = '/precache-manifest.json';
const INDEX_URL = '/index.html';
const NAV_TIMEOUT_MS = 3000;

// How each page this worker loaded was served, by client id, until the page asks.
const servedFromCache = new Map();
const MAX_REMEMBERED = 50;

self.addEventListener('install', (event) => {
  event.waitUntil(precache());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('archcanvas-') && k !== CACHE).map((k) => caches.delete(k)))),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    if (isAppPage(url)) event.respondWith(loadPage(event));
    return;
  }
  event.respondWith(fromCacheOrNetwork(request));
});

self.addEventListener('message', (event) => {
  const port = event.ports[0];
  const type = event.data && event.data.type;
  if (!port) return;
  if (type === 'archcanvas:served-how') event.waitUntil(answerServedHow(event.source, port));
  else if (type === 'archcanvas:build') port.postMessage({ build: BUILD });
});

async function precache() {
  // The manifest must be this build's: one fetched mid-deploy may list another build's files.
  const response = await fetch(MANIFEST_URL, { cache: 'no-store' });
  if (!response.ok) throw new Error(`${MANIFEST_URL}: HTTP ${response.status}`);
  const manifest = await response.clone().json();
  if (manifest.build !== BUILD) throw new Error(`${MANIFEST_URL} is build ${manifest.build}, not ${BUILD}`);

  const cache = await caches.open(CACHE);
  try {
    // Hashed assets never change under one name; anything else is checked with the server, so a
    // stale index.html in the browser's HTTP cache can't land in this build's copy.
    await cache.addAll(
      manifest.files.map((file) => new Request(file, { cache: file.startsWith('/assets/') ? 'default' : 'no-cache' })),
    );
    await cache.put(MANIFEST_URL, response);
  } catch (error) {
    await caches.delete(CACHE);
    throw error;
  }
}

/** A navigation to a file other than index.html (the sign-in popup's page, say) isn't the app. */
function isAppPage(url) {
  return url.pathname === INDEX_URL || !/\.[^/]*$/.test(url.pathname);
}

async function loadPage(event) {
  // `no-cache` makes the browser ask the server even when its HTTP cache holds index.html.
  const network = fetch(event.request, { cache: 'no-cache' });
  network.catch(() => {}); // once the saved copy has answered, the network's failure is expected
  let timer;
  const timedOut = new Promise((resolve) => {
    timer = setTimeout(resolve, NAV_TIMEOUT_MS, null);
  });
  const response = await Promise.race([network, timedOut]).catch(() => null);
  clearTimeout(timer);
  if (response) {
    remember(event, false);
    return response;
  }
  const saved = await caches.open(CACHE).then((cache) => cache.match(INDEX_URL));
  if (!saved) return network; // nothing saved: the network's own answer, as without a worker
  remember(event, true);
  return saved;
}

async function fromCacheOrNetwork(request) {
  const saved = await caches.open(CACHE).then((cache) => cache.match(request));
  return saved || fetch(request);
}

function remember(event, fromCache) {
  // An engine without resultingClientId files every page under '', which the page then asks for.
  servedFromCache.set(event.resultingClientId || '', fromCache);
  if (servedFromCache.size > MAX_REMEMBERED) servedFromCache.delete(servedFromCache.keys().next().value);
}

async function answerServedHow(client, port) {
  const id = client && servedFromCache.has(client.id) ? client.id : '';
  const fromCache = servedFromCache.get(id) === true;
  servedFromCache.delete(id);
  const saved = await caches.open(CACHE).then((cache) => cache.match(MANIFEST_URL));
  const savedAt = saved ? (await saved.json()).savedAt : '';
  port.postMessage({ fromCache, savedAt });
}

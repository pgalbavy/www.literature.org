// sw.ts — the service worker, for reading offline. Compiled output:
// hugo/static/sw.js (tsconfig.sw.json), served from the site root so it
// covers every page. Registered by offline.ts.
//
// Pages come from the network whenever it answers, so updates to the site
// show at once; a copy is the fallback when it does not:
//
//   - Saved books (offline.ts, "Save for offline reading") are in BOOKS_CACHE,
//     and refreshed here whenever one of their pages is read online.
//   - The last RECENT_LIMIT other pages read are in PAGES_CACHE, so the page
//     in front of the reader survives a dropped connection.
//   - The CSS and JS bundles, fonts and icon sprite are in ASSETS_CACHE,
//     taken from there first: their names change when their content does.
//     Only the newest of each bundle is kept; a saved page that asks for an
//     older one gets the newest instead.
//   - A page that was never saved gets the My books page (/saved/), which
//     says the reader is offline and lists the books being read and those
//     that can be read (my-books.ts). So does the home
//     page, which is not kept: offline, it is the way in to the saved
//     books, above all in the installed app, which opens there
//     (manifest.webmanifest).
//
//   - Books opened from a file on the reader's own device (import.ts) are
//     in LOCAL_CACHE, at /local/<id>/…: only ever there, never on the
//     network. Their pages are filled-in copies of /local/template/, kept
//     with the bundles. A file shared to the installed app (Android's
//     share sheet, manifest.webmanifest "share_target") arrives as a POST
//     to /local/share; it waits in LOCAL_CACHE under /local/inbox/ for the
//     My books page to open it.
//
// The cache names are shared with offline.ts and import.ts.
"use strict";
const worker = self;
const BOOKS_CACHE = "literature-books-v1";
const PAGES_CACHE = "literature-pages-v1";
const ASSETS_CACHE = "literature-assets-v1";
const LIBRARY_CACHE = "literature-library-v1"; // saved books' details (offline.ts)
const LOCAL_CACHE = "literature-local-v1"; // books from the reader's device (import.ts)
const KNOWN_CACHES = [BOOKS_CACHE, PAGES_CACHE, ASSETS_CACHE, LIBRARY_CACHE, LOCAL_CACHE];
const LOCAL_TEMPLATE = "/local/template/";
const LOCAL_SHARE = "/local/share";
const LOCAL_INBOX = "/local/inbox/";
const SAVED_PAGE = "/saved/";
const SEARCH_INDEX = "/search-index.json";
const RECENT_LIMIT = 60;
// A saved page is shown if the network has not answered by then
const NETWORK_TIMEOUT_MS = 6000;
// Pages of this site: directories and chapters (no extension, or .html under
// hugo server), as page-loader.ts decides
function isPagePath(pathname) {
    const last = pathname.slice(pathname.lastIndexOf("/") + 1);
    return last === "" || last.endsWith(".html") || !last.includes(".");
}
function isAsset(pathname) {
    return pathname.startsWith("/bundle/") || pathname.startsWith("/fonts/");
}
// A response that can be stored and served for any request. The browser
// refuses a stored redirect as the answer to a page request, so a redirected
// response (an old .html address) is copied into a plain one.
async function storable(response) {
    if (!response.redirected)
        return response;
    return new Response(await response.blob(), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
    });
}
// /bundle/site.min.<hash>.css → "/bundle/site.min.*.css": the same bundle
// in another version
function bundleFamily(pathname) {
    const match = /^(\/bundle\/.+)\.[0-9a-f]{16,}(\.[a-z0-9]+)$/.exec(pathname);
    return match ? `${match[1]}.*${match[2]}` : null;
}
async function sameFamily(cache, pathname) {
    const family = bundleFamily(pathname);
    if (!family)
        return [];
    const keys = await cache.keys();
    return keys.filter(key => bundleFamily(new URL(key.url).pathname) === family);
}
async function cacheFirst(request) {
    const cache = await caches.open(ASSETS_CACHE);
    const cached = await cache.match(request);
    if (cached)
        return cached;
    const url = new URL(request.url);
    try {
        const response = await fetch(request);
        if (response.ok) {
            const older = await sameFamily(cache, url.pathname);
            await cache.put(request, (await storable(response.clone())));
            // Compared without any "#…": the cache keeps none, so the icons file
            // asked for as icons.<hash>.svg#icon-close is the one just stored
            const stored = new URL(request.url);
            stored.hash = "";
            await Promise.all(older.filter(key => key.url !== stored.href).map(key => cache.delete(key)));
        }
        return response;
    }
    catch (error) {
        // Offline, asked for an older bundle by a page saved before the site changed
        const [newest] = await sameFamily(cache, url.pathname);
        const fallback = newest && await cache.match(newest);
        if (fallback)
            return fallback;
        throw error;
    }
}
async function keepRecent(cache) {
    const keys = await cache.keys();
    // Oldest first: keys come back in the order they were added
    await Promise.all(keys.slice(0, Math.max(0, keys.length - RECENT_LIMIT)).map(key => cache.delete(key)));
}
// The other address of a chapter: with .html and without
function otherAddress(url) {
    if (url.pathname.endsWith("/"))
        return null;
    const other = new URL(url.href);
    other.pathname = url.pathname.endsWith(".html") ? url.pathname.slice(0, -5) : `${url.pathname}.html`;
    other.hash = "";
    return other.href;
}
async function cachedPage(url) {
    const address = new URL(url.href);
    address.hash = "";
    for (const name of [BOOKS_CACHE, PAGES_CACHE]) {
        const cache = await caches.open(name);
        const found = await cache.match(address.href) ??
            (otherAddress(address) ? await cache.match(otherAddress(address)) : undefined);
        if (found)
            return found;
    }
    return undefined;
}
function timeout(ms) {
    return new Promise((_, reject) => setTimeout(() => reject(new Error("timed out")), ms));
}
function isHome(url) {
    return url.pathname === "/" || url.pathname === "/index.html";
}
async function savedBooksPage() {
    return caches.match(SAVED_PAGE, { cacheName: ASSETS_CACHE });
}
async function networkFirst(event, request) {
    const url = new URL(request.url);
    // Offline, the home page's links lead almost nowhere, so the home address
    // (where the installed app opens) shows the My books page instead.
    // Its script still sends the reader on to their last reading place.
    const home = isHome(url);
    const saved = home ? await savedBooksPage() : await cachedPage(url);
    const network = fetch(request);
    try {
        const response = await (saved ? Promise.race([network, timeout(NETWORK_TIMEOUT_MS)]) : network);
        if (response.ok && response.type === "basic" && !home) {
            // Keep the copy current: a saved book's page where it is, others as recent
            const copy = response.clone();
            event.waitUntil((async () => {
                const books = await caches.open(BOOKS_CACHE);
                const inBook = await books.match(request.url);
                const cache = inBook ? books : await caches.open(PAGES_CACHE);
                if (!inBook)
                    await cache.delete(request.url); // re-added as the newest
                await cache.put(request.url, await storable(copy));
                if (!inBook)
                    await keepRecent(cache);
            })().catch(() => undefined));
        }
        return response;
    }
    catch (error) {
        if (saved)
            return saved;
        // Not saved: the My books page explains (offline.ts). Also for
        // page-loader.ts, whose fetch() of a page is not a navigation.
        const fallback = await savedBooksPage();
        if (fallback)
            return fallback;
        throw error;
    }
}
async function networkFirstAsset(request) {
    const cache = await caches.open(ASSETS_CACHE);
    try {
        const response = await fetch(request);
        if (response.ok)
            await cache.put(request, await storable(response.clone()));
        return response;
    }
    catch (error) {
        const cached = await cache.match(request);
        if (cached)
            return cached;
        throw error;
    }
}
// The My books page and what it needs, so that it can always be shown.
// Fetched again whenever this worker is updated.
async function cacheSavedPage() {
    const cache = await caches.open(ASSETS_CACHE);
    const response = await fetch(SAVED_PAGE, { cache: "no-cache" });
    if (!response.ok)
        return;
    const html = await response.clone().text();
    await cache.put(SAVED_PAGE, await storable(response));
    // Its stylesheet, script and icons, found in the page as the browser would
    const assets = new Set();
    // (data-import-script: the script that opens book files, import.ts)
    for (const match of html.matchAll(/(?:href|src|data-icon-sprite|data-import-script)=["']?(\/(?:bundle|fonts)\/[^"' >#]+)/g)) {
        assets.add(match[1]);
    }
    await Promise.all([...assets].map(asset => cacheFirst(new Request(asset)).catch(() => undefined)));
    // The shell of a book's pages, so a file can be opened offline
    const template = await fetch(LOCAL_TEMPLATE, { cache: "no-cache" });
    if (template.ok)
        await cache.put(LOCAL_TEMPLATE, await storable(template));
}
// A page, picture or detail of a book from the reader's device: only ever
// in LOCAL_CACHE. A page that is not there (the book was removed) gets the
// My books page.
async function localFile(request) {
    const url = new URL(request.url);
    url.hash = "";
    url.search = "";
    const cache = await caches.open(LOCAL_CACHE);
    const found = await cache.match(url.href) ?? (otherAddress(url) ? await cache.match(otherAddress(url)) : undefined);
    if (found)
        return (found.headers.get("Content-Type") ?? "").startsWith("text/html") ? currentLocalPage(found) : found;
    if (isPagePath(url.pathname)) {
        const fallback = await savedBooksPage();
        if (fallback)
            return fallback;
    }
    return new Response("Not in this browser", { status: 404, headers: { "Content-Type": "text/plain" } });
}
// A book's page as it was made (import.ts) names the site's stylesheet,
// script and icons as they were then, and their names change with every
// change to them. Served with the newest of each this browser has (only the
// newest is kept: cacheFirst()), and the newest service worker version from
// the My books page, so a book opened months ago reads like the site today.
async function currentLocalPage(response) {
    const assets = await caches.open(ASSETS_CACHE);
    const newest = new Map();
    for (const key of await assets.keys()) {
        const path = new URL(key.url).pathname;
        const family = bundleFamily(path);
        if (family)
            newest.set(family, path);
    }
    let html = await response.text();
    // (not the "#icon-…" after the icons' file name)
    html = html.replace(/\/bundle\/[^"' >)#]+/g, path => newest.get(bundleFamily(path) ?? "") ?? path);
    const saved = await assets.match(SAVED_PAGE);
    const version = saved ? /data-saved-version=["']?([^"' >]+)/.exec(await saved.text())?.[1] : undefined;
    if (version)
        html = html.replace(/data-saved-version=["']?[^"' >]+["']?/, `data-saved-version="${version}"`);
    return new Response(html, { status: response.status, headers: response.headers });
}
// Files shared to the installed app: kept for the My books page, which
// opens them (import.ts) when sent there with ?import=shared
async function receiveShare(request) {
    try {
        const form = await request.formData();
        const cache = await caches.open(LOCAL_CACHE);
        const stamp = Date.now();
        let index = 0;
        for (const value of form.getAll("book")) {
            if (typeof value === "string")
                continue;
            await cache.put(`${LOCAL_INBOX}${stamp}-${index++}`, new Response(value, {
                headers: { "Content-Type": value.type || "application/octet-stream", "X-File-Name": encodeURIComponent(value.name) },
            }));
        }
    }
    catch (error) {
        console.error("Could not receive the shared file.", error);
    }
    return Response.redirect(`${SAVED_PAGE}?import=shared`, 303);
}
worker.addEventListener("install", (event) => {
    event.waitUntil(cacheSavedPage().catch(() => undefined).then(() => worker.skipWaiting()));
});
worker.addEventListener("activate", (event) => {
    event.waitUntil((async () => {
        for (const name of await caches.keys()) {
            if (name.startsWith("literature-") && !KNOWN_CACHES.includes(name))
                await caches.delete(name);
        }
        await worker.clients.claim();
    })());
});
worker.addEventListener("fetch", (event) => {
    const request = event.request;
    const url = new URL(request.url);
    if (url.origin !== worker.location.origin)
        return;
    if (request.method === "POST" && url.pathname === LOCAL_SHARE) {
        event.respondWith(receiveShare(request));
        return;
    }
    if (request.method !== "GET")
        return;
    if (url.pathname === LOCAL_TEMPLATE) {
        event.respondWith(networkFirstAsset(request));
    }
    else if (url.pathname.startsWith("/local/")) {
        event.respondWith(localFile(request));
    }
    else if (isAsset(url.pathname)) {
        event.respondWith(cacheFirst(request));
    }
    else if (url.pathname === SAVED_PAGE) {
        event.respondWith(networkFirstAsset(request));
    }
    else if (url.pathname === SEARCH_INDEX) {
        event.respondWith(networkFirstAsset(request));
    }
    else if (isPagePath(url.pathname) && url.pathname !== "/sw.js") {
        event.respondWith(networkFirst(event, request));
    }
});
// offline.ts asks for the My books page to be refreshed after a save
worker.addEventListener("message", (event) => {
    if (event.data === "cache-saved-page")
        event.waitUntil(cacheSavedPage().catch(() => undefined));
});

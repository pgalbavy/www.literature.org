// sw.ts — the service worker, for reading offline. Compiled output:
// hugo/static/sw.js (tsconfig.sw.json), served from the site root so it
// covers every page. Registered by offline.ts.
//
// Pages come from the network whenever it answers, so updates to the site
// show at once; a copy is the fallback when it does not:
//
//   - Saved books (offline.ts, "Save for offline reading") are in BOOKS_CACHE,
//     and refreshed here whenever one of their pages is read online.
//     Their pictures are saved too, and shown from the copy.
//   - The last RECENT_LIMIT other pages read are in PAGES_CACHE, so the page
//     in front of the reader survives a dropped connection.
//   - The CSS and JS bundles, fonts and icon sprite are in ASSETS_CACHE,
//     taken from there first: their names change when their content does.
//     Only the newest of each bundle is kept; a saved page that asks for an
//     older one gets the newest instead.
//   - The search index (search.ts) keeps its name, so it comes from the
//     network when it answers, with the copy as the fallback.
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
//     with the bundles once My books has been opened. A file shared to the installed app (Android's
//     share sheet, manifest.webmanifest "share_target") arrives as a POST
//     to /local/share; it waits in LOCAL_CACHE under /local/inbox/ for the
//     My books page to open it.
//
// Page navigations use navigation preload: the browser asks the network for
// the page while this worker starts, instead of after.
//
// The cache names are shared with offline.ts.
"use strict";
const worker = self;
const BOOKS_CACHE = "literature-books-v1";
const PAGES_CACHE = "literature-pages-v1";
const ASSETS_CACHE = "literature-assets-v1";
const LIBRARY_CACHE = "literature-library-v1"; // saved books' details (offline.ts)
const LOCAL_CACHE = "literature-local-v1"; // books from the reader's device (import.ts)
const LOCAL_BOOKS_CACHE = "literature-local-books-v1"; // their details, one book.json each (my-books.ts)
const KNOWN_CACHES = [BOOKS_CACHE, PAGES_CACHE, ASSETS_CACHE, LIBRARY_CACHE, LOCAL_CACHE, LOCAL_BOOKS_CACHE];
const LOCAL_TEMPLATE = "/local/template/";
const LOCAL_SHARE = "/local/share";
const LOCAL_INBOX = "/local/inbox/";
const SAVED_PAGE = "/saved/";
const SEARCH_INDEX = "/search-index.json";
const RECENT_LIMIT = 60;
// A saved page is shown if the network has not answered by then
const NETWORK_TIMEOUT_MS = 6000;
// Fonts keep their names when replaced (static/_headers): a copy older than
// this is fetched again in the background
const FONT_REFRESH_MS = 30 * 24 * 60 * 60 * 1000;
// For pages of books from the reader's files, which this worker makes; the
// site's own pages get the same from static/_headers
const PAGE_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
// Sent with the many pages fetched to save a book or make an EPUB
// (offline.ts): they are not kept as recently read pages
const BULK_HEADER = "X-Literature-Bulk";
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
async function fetchAndKeepAsset(cache, request) {
    const url = new URL(request.url);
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
async function cacheFirst(event, request) {
    const cache = await caches.open(ASSETS_CACHE);
    const cached = await cache.match(request);
    const url = new URL(request.url);
    if (cached) {
        // A font replaced under the same name reaches the reader within a month
        const date = Date.parse(cached.headers.get("Date") ?? "");
        if (event && url.pathname.startsWith("/fonts/") && Date.now() - date > FONT_REFRESH_MS) {
            event.waitUntil(fetchAndKeepAsset(cache, request).catch(() => undefined));
        }
        return cached;
    }
    // A page saved before the site changed asks for an older bundle, which
    // cannot be had offline and is gone from the site
    const newest = async () => {
        const [key] = await sameFamily(cache, url.pathname);
        return key ? cache.match(key) : undefined;
    };
    try {
        const response = await fetchAndKeepAsset(cache, request);
        return response.ok ? response : await newest() ?? response;
    }
    catch (error) {
        const fallback = await newest();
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
// The response for a request: the one navigation preload started with this
// worker when there is one, otherwise fetched now
async function fromNetwork(event, request) {
    const preloaded = await event.preloadResponse;
    return preloaded ?? fetch(request);
}
// Keeps a copy of a page read online current: a saved book's page where it
// is, others as recent. Not the pages fetched in bulk (BULK_HEADER).
async function keepPage(request, response) {
    if (!response.ok || response.type !== "basic" || request.headers.has(BULK_HEADER))
        return;
    const books = await caches.open(BOOKS_CACHE);
    const inBook = await books.match(request.url);
    const cache = inBook ? books : await caches.open(PAGES_CACHE);
    if (!inBook)
        await cache.delete(request.url); // re-added as the newest
    await cache.put(request.url, await storable(response));
    if (!inBook)
        await keepRecent(cache);
}
async function networkFirst(event, request) {
    const url = new URL(request.url);
    // Offline, the home page's links lead almost nowhere, so the home address
    // (where the installed app opens) shows the My books page instead.
    // Its script still sends the reader on to their last reading place.
    const home = isHome(url);
    // The network is asked first, while the copies are looked up
    const network = fromNetwork(event, request);
    network.catch(() => undefined); // a failure is handled below
    const saved = home ? await savedBooksPage() : await cachedPage(url);
    try {
        const response = await (saved ? Promise.race([network, timeout(NETWORK_TIMEOUT_MS)]) : network);
        if (saved && response.status >= 500)
            return saved; // the server is in trouble
        if (!home)
            event.waitUntil(keepPage(request, response.clone()).catch(() => undefined));
        return response;
    }
    catch (error) {
        // A slow network still refreshes the copy when it answers
        if (saved && !home)
            event.waitUntil(network.then(response => keepPage(request, response)).catch(() => undefined));
        if (saved)
            return saved;
        // A page being saved or put in an EPUB (offline.ts) must fail, not be
        // given another page in its place
        if (request.headers.has(BULK_HEADER))
            throw error;
        // Not saved: the My books page explains (offline.ts). Also for
        // page-loader.ts, whose fetch() of a page is not a navigation.
        const fallback = await savedBooksPage();
        if (fallback)
            return fallback;
        throw error;
    }
}
// A picture: a saved book's from its copy, fetched again behind it in case
// it has been replaced; any other from the network
async function picture(event, request) {
    const cache = await caches.open(BOOKS_CACHE);
    const saved = await cache.match(request.url);
    if (!saved)
        return fromNetwork(event, request);
    event.waitUntil(fetch(request).then(async (response) => {
        if (response.ok)
            await cache.put(request.url, await storable(response));
    }).catch(() => undefined));
    return saved;
}
// The My books page, the shell of a book from the reader's device and the
// search index: one copy each, whatever the address's ?query (a file shared to the app opens
// /saved/?import=shared), from the network when it answers in time
async function networkFirstAsset(event, request) {
    const cache = await caches.open(ASSETS_CACHE);
    const key = new URL(request.url);
    key.search = "";
    key.hash = "";
    const network = fromNetwork(event, request);
    network.catch(() => undefined);
    const cached = await cache.match(key.href);
    try {
        const response = await (cached ? Promise.race([network, timeout(NETWORK_TIMEOUT_MS)]) : network);
        if (cached && response.status >= 500)
            return cached;
        if (response.ok)
            event.waitUntil(storable(response.clone()).then(copy => cache.put(key.href, copy)).catch(() => undefined));
        return response;
    }
    catch (error) {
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
    // Its stylesheet, scripts and icons, found in the page as the browser
    // would (data-shelf-script: the My books list, my-books.ts). Not the
    // script that opens book files or the shell of their pages, which only
    // readers who visit My books need: it fetches them (my-books.ts).
    const assets = new Set();
    for (const match of html.matchAll(/(?:href|src|data-icon-sprite|data-shelf-script)=["']?(\/(?:bundle|fonts)\/[^"' >#]+)/g)) {
        assets.add(match[1]);
    }
    await Promise.all([...assets].map(asset => cacheFirst(null, new Request(asset)).catch(() => undefined)));
}
// A page, picture or detail of a book from the reader's device: only ever
// in LOCAL_CACHE. A page that is not there (the book was removed) gets the
// My books page.
async function localFile(event, request) {
    // Never needed: these pages are not on the network
    event.waitUntil(Promise.resolve(event.preloadResponse).catch(() => undefined));
    const url = new URL(request.url);
    url.hash = "";
    url.search = "";
    // Files waiting to be opened are only read from the cache (import.ts).
    // They are never served: any site can send one here (receiveShare()), and
    // an HTML file would run its scripts as this site
    if (url.pathname.startsWith(LOCAL_INBOX))
        return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain" } });
    const cache = await caches.open(LOCAL_CACHE);
    const found = await cache.match(url.href) ?? (otherAddress(url) ? await cache.match(otherAddress(url)) : undefined);
    if (found)
        return (found.headers.get("Content-Type") ?? "").startsWith("text/html") ? currentLocalPage(found) : sandboxed(found);
    if (isPagePath(url.pathname)) {
        const fallback = await savedBooksPage();
        if (fallback)
            return fallback;
    }
    return new Response("Not in this browser", { status: 404, headers: { "Content-Type": "text/plain" } });
}
// A picture from the reader's file, served from this site: an SVG one
// opened on its own (not in an <img>) could otherwise run its scripts here
function sandboxed(response) {
    const headers = new Headers(response.headers);
    headers.set("Content-Security-Policy", "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'");
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(response.body, { status: response.status, headers });
}
// A book's page as it was made (import.ts) names the site's stylesheet,
// script and icons as they were then, and their names change with every
// change to them. Served with the newest of each this browser has (only the
// newest is kept: cacheFirst()), and the <html> element of the My books
// page (the scripts loaded when needed, the service worker's version), so a
// book opened months ago reads like the site today.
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
    const root = saved ? /<html\s[^>]*>/i.exec(await saved.text())?.[0] : undefined;
    if (root)
        html = html.replace(/<html\s[^>]*>/i, root);
    // Pictures in books opened before their sizes were kept: not left to
    // load late, which would move the text (and the pages) under the reader
    html = html.replace(/<img\b(?![^>]*\swidth=)([^>]*?)\sloading=["']?lazy["']?/gi, "<img$1");
    // Pages made before 2026-12-27 have the head script written into them,
    // which the policy would block: the site's script file instead
    const head = newest.get("/bundle/head.min.*.js");
    if (head)
        html = html.replace(/<script>[\s\S]*?<\/script>/, () => `<script src="${head}"></script>`);
    const headers = new Headers(response.headers);
    if (!html.includes("<script>"))
        headers.set("Content-Security-Policy", PAGE_CSP);
    return new Response(html, { status: response.status, headers });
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
                // X-Shared: the reader is asked before these are opened (import.ts)
                headers: { "Content-Type": value.type || "application/octet-stream", "X-File-Name": encodeURIComponent(value.name), "X-Shared": "1" },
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
        // Copies of the search index from when it was named by its content
        const assets = await caches.open(ASSETS_CACHE);
        for (const key of await assets.keys()) {
            if (new URL(key.url).pathname.startsWith("/bundle/search-index."))
                await assets.delete(key);
        }
        try {
            await worker.registration.navigationPreload?.enable();
        }
        catch (_) { /* not in this browser */ }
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
    if (url.pathname === LOCAL_TEMPLATE || url.pathname === SAVED_PAGE || url.pathname === SEARCH_INDEX) {
        event.respondWith(networkFirstAsset(event, request));
    }
    else if (url.pathname.startsWith("/local/")) {
        event.respondWith(localFile(event, request));
    }
    else if (url.pathname.startsWith("/images/")) {
        // Not those being saved (BULK_HEADER), which must come from the site
        if (!request.headers.has(BULK_HEADER))
            event.respondWith(picture(event, request));
    }
    else if (isAsset(url.pathname)) {
        event.respondWith(cacheFirst(event, request));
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

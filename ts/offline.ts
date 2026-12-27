// offline.ts — saving books for offline reading, and the list of them on
// the My books page.
// Compiled output: hugo/assets/js/offline.js (bundled before page-loader.js)
//
// The service worker (sw.ts) serves saved pages when the network does not
// answer; this script registers it and does the saving. A book's contents
// page has a "reader-book-tools" box (partials/book-tools.html) describing
// the book; its chapters are the "reader-chapter-list" below. Saving puts
// the contents page, the author's page, every chapter and their pictures into
// BOOKS_CACHE, and the book's details into LIBRARY_CACHE, which the My books page
// (/saved/, content/saved.md, my-books.ts) lists. Everything stays in this browser.
"use strict";

// Shared with sw.ts, and with the other scripts (one global scope)
const OFFLINE_BOOKS_CACHE = "literature-books-v1";
const OFFLINE_ASSETS_CACHE = "literature-assets-v1";
const OFFLINE_LIBRARY_CACHE = "literature-library-v1";
const LOCAL_CACHE_NAME = "literature-local-v1";              // books from the reader's files (import.ts)
const LOCAL_BOOKS_CACHE_NAME = "literature-local-books-v1";  // their details (my-books.ts)
const LOCAL_INBOX_PATH = "/local/inbox/";                    // files waiting to be opened (loaders.ts)
const LOCAL_TEMPLATE_PATH = "/local/template/";              // the shell of their pages
const SAVED_BOOKS_PATH = "/saved/";
const SAVE_CONCURRENCY = 4;
// Pages fetched in bulk, to save a book or make an EPUB: the service worker
// does not keep them as recently read pages (sw.ts BULK_HEADER)
const BULK_FETCH: RequestInit = { credentials: "same-origin", headers: { "X-Literature-Bulk": "1" } };

interface BookChapter { title: string; url: string }
interface BookLink { label: string; href: string; host?: string }

// A book as the book page describes it; also what the EPUB is made from
interface BookInfo {
  title: string;
  author: string;
  authorFileAs: string;
  authorUrl: string;   // absolute, this site
  url: string;         // absolute, this site
  canonicalUrl: string;
  year?: string;
  source?: string;
  updated?: string;
  penNames?: string[];
  authorLinks?: BookLink[];
  bookLinks?: BookLink[];
  chapters: BookChapter[];
}

interface SavedBook extends BookInfo {
  saved: string;       // ISO date
  pages: string[];     // every address stored for it
}

function offlineSupported(): boolean {
  return "serviceWorker" in navigator && typeof caches !== "undefined" && window.isSecureContext;
}

function registerServiceWorker(): void {
  if (!offlineSupported()) return;
  // Versioned by the My books page (partials/saved-page-version.html): when
  // the page changes, the new address installs a fresh worker, which keeps
  // a fresh copy of the page for offline use
  const version = document.documentElement.dataset.savedVersion;
  navigator.serviceWorker.register(version ? `/sw.js?v=${version}` : "/sw.js").catch(error => {
    console.error("Could not start offline reading.", error);
  });
}

// ── Books ──────────────────────────────────────────────────────────────

// The book a "reader-book-tools" box describes (partials/book-tools.html).
// Its chapters are the list below it on the book's contents page; in a
// chapter's Info dialog they are fetched when needed (bookChapters()).
function bookFromTools(tools: HTMLElement): BookInfo {
  const data = tools.dataset;
  const here = new URL(window.location.href);
  here.hash = "";
  here.search = "";
  const bookUrl = new URL(data.path ?? here.pathname, here);
  const list = tools.closest("article")?.querySelector(".reader-chapter-list");
  const chapters = list ? chapterLinks(list, bookUrl) : [];
  const json = <T>(text: string | undefined): T | undefined => {
    try { return text ? JSON.parse(text) as T : undefined; } catch (_) { return undefined; }
  };
  return {
    title: data.title ?? document.title,
    author: data.author ?? "",
    authorFileAs: data.authorFileAs ?? data.author ?? "",
    authorUrl: new URL(data.authorUrl ?? "../", bookUrl).href,
    url: bookUrl.href,
    canonicalUrl: data.url ?? bookUrl.href,
    year: data.year,
    source: data.source,
    updated: data.updated,
    penNames: json<string[]>(data.penNames),
    authorLinks: json<BookLink[]>(data.authorLinks),
    bookLinks: json<BookLink[]>(data.bookLinks),
    chapters,
  };
}

function chapterLinks(list: ParentNode, base: URL): BookChapter[] {
  return [...list.querySelectorAll<HTMLAnchorElement>("a[href]")].map(link => ({
    title: (link.textContent ?? "").trim(),
    url: new URL(link.getAttribute("href") ?? "", base).href,
  }));
}

// Fills in the chapters of a book described from a chapter's Info dialog,
// from its contents page (the saved copy when there is one)
async function bookChapters(book: BookInfo): Promise<BookChapter[]> {
  if (book.chapters.length === 0) {
    const page = new DOMParser().parseFromString(await fetchBookPage(book.url), "text/html");
    const list = page.querySelector("body > article .reader-chapter-list");
    if (list) book.chapters = chapterLinks(list, new URL(book.url));
  }
  if (book.chapters.length === 0) throw new Error(`${book.url}: no chapters found`);
  return book.chapters;
}

function libraryKey(bookUrl: string): string {
  const url = new URL(bookUrl);
  url.hash = "";
  url.search = "";
  return url.href;
}

async function savedBook(bookUrl: string): Promise<SavedBook | undefined> {
  if (!offlineSupported()) return undefined;
  const cache = await caches.open(OFFLINE_LIBRARY_CACHE);
  const response = await cache.match(libraryKey(bookUrl));
  return response ? response.json() : undefined;
}

async function savedBooks(): Promise<SavedBook[]> {
  if (!offlineSupported()) return [];
  const cache = await caches.open(OFFLINE_LIBRARY_CACHE);
  const books: SavedBook[] = [];
  for (const key of await cache.keys()) {
    try {
      const response = await cache.match(key);
      if (response) books.push(await response.json());
    } catch (error) {
      console.error("Could not read a saved book's details.", error);
    }
  }
  return books;
}

// A redirected response (an old .html address) cannot be served for a page
// request, so it is stored as a plain copy (as in sw.ts)
async function storableResponse(response: Response): Promise<Response> {
  if (!response.redirected) return response;
  return new Response(await response.blob(), {
    status: response.status, statusText: response.statusText, headers: response.headers,
  });
}

// The stylesheet, script, icons and fonts this page is using, so that saved
// pages look the same offline
function pageAssets(): string[] {
  const found = new Set<string>();
  const add = (address: string | null | undefined): void => {
    if (!address) return;
    const url = new URL(address, window.location.href);
    if (url.origin === window.location.origin && /^\/(bundle|fonts)\//.test(url.pathname)) found.add(url.href);
  };
  document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"], link[rel="preload"]').forEach(link => add(link.href));
  document.querySelectorAll<HTMLScriptElement>("script[src]").forEach(script => add(script.src));
  add(document.documentElement.dataset.iconSprite);
  // Not used by the page yet, but needed to make an EPUB of a saved book offline
  add(document.documentElement.dataset.epubScript);
  if (typeof performance?.getEntriesByType === "function") {
    performance.getEntriesByType("resource").forEach(entry => add(entry.name));
  }
  return [...found];
}

async function cacheAssets(): Promise<void> {
  const cache = await caches.open(OFFLINE_ASSETS_CACHE);
  await Promise.all(pageAssets().map(async address => {
    if (await cache.match(address)) return;
    try { await cache.add(address); } catch (_) { /* the next page view caches it */ }
  }));
  // The My books page (/saved/), shown offline for pages that were not saved
  navigator.serviceWorker?.controller?.postMessage("cache-saved-page");
}

// The pictures in a page's text: the site's own
function pagePictures(html: string, address: string): string[] {
  if (!html.includes("<img")) return [];
  const page = new DOMParser().parseFromString(html, "text/html");
  return [...page.querySelectorAll("body > article img[src]")]
    .map(image => new URL(image.getAttribute("src")!, address))
    .filter(url => url.origin === window.location.origin && url.pathname.startsWith("/images/"))
    .map(url => url.href);
}

async function saveBook(book: BookInfo, progress: (done: number, total: number, what: string) => void, signal: AbortSignal): Promise<void> {
  const pages = [book.url, book.authorUrl, ...book.chapters.map(chapter => chapter.url)];
  const pictures = new Set<string>();   // found in the pages as they arrive
  const cache = await caches.open(OFFLINE_BOOKS_CACHE);
  // Stops every download when the reader cancels, or one of them fails
  const stop = new AbortController();
  signal.addEventListener("abort", () => stop.abort(), { once: true });

  const download = async (addresses: string[], what: string, read?: (response: Response, address: string) => Promise<void>): Promise<void> => {
    let done = 0;
    let next = 0;
    progress(done, addresses.length, what);
    const worker = async (): Promise<void> => {
      while (next < addresses.length) {
        if (stop.signal.aborted) throw new DOMException("Cancelled", "AbortError");
        const address = addresses[next++];
        const response = await fetch(address, { ...BULK_FETCH, signal: stop.signal });
        if (!response.ok) throw new Error(`${address}: HTTP ${response.status}`);
        await read?.(response.clone(), address);
        await cache.put(address, await storableResponse(response));
        progress(++done, addresses.length, what);
      }
    };
    const workers = Array.from({ length: SAVE_CONCURRENCY }, () => worker().catch(error => {
      stop.abort();
      throw error;
    }));
    try {
      await Promise.all(workers);
    } catch (error) {
      await Promise.allSettled(workers);   // nothing more is stored after this
      throw error;
    }
  };

  try {
    await download(pages, "page", async (response, address) => {
      pagePictures(await response.text(), address).forEach(picture => pictures.add(picture));
    });
    if (pictures.size > 0) await download([...pictures], "picture");
  } catch (error) {
    // Nothing half saved: the author's page may belong to another saved book
    const others = await savedBooks();
    await Promise.all([...pages, ...pictures].filter(address => !others.some(other => other.pages.includes(address)))
      .map(address => cache.delete(address)));
    throw error;
  }
  await cacheAssets();
  const record: SavedBook = { ...book, saved: new Date().toISOString(), pages: [...pages, ...pictures] };
  const library = await caches.open(OFFLINE_LIBRARY_CACHE);
  await library.put(libraryKey(book.url), new Response(JSON.stringify(record), {
    headers: { "Content-Type": "application/json" },
  }));
  // Ask the browser not to clear saved books when it runs short of space
  try { await navigator.storage?.persist?.(); } catch (_) { /* noop */ }
}

async function removeBook(bookUrl: string): Promise<void> {
  const book = await savedBook(bookUrl);
  const library = await caches.open(OFFLINE_LIBRARY_CACHE);
  await library.delete(libraryKey(bookUrl));
  if (!book) return;
  // An author's page stays while another of their books is saved
  const others = await savedBooks();
  const cache = await caches.open(OFFLINE_BOOKS_CACHE);
  await Promise.all(book.pages.filter(page => !others.some(other => other.pages.includes(page)))
    .map(page => cache.delete(page)));
}

// A page of a book for the EPUB: the saved copy if there is one, so a saved
// book can be exported offline
async function fetchBookPage(url: string): Promise<string> {
  if (offlineSupported()) {
    const saved = await caches.match(url, { cacheName: OFFLINE_BOOKS_CACHE });
    if (saved) return saved.text();
  }
  const response = await fetch(url, BULK_FETCH);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.text();
}

// "29 Nov 2026, 14:05", in the reader's own time zone
function formatSavedDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString("en-GB", {
      day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
    });
  } catch (_) {
    return iso.slice(0, 10);
  }
}

// The first line of a book in the lists on the My books page: its author
// and title (a link), both in full in the link's tooltip; when space is
// short the title is cut short with an ellipsis (literature.css)
function entryHeading(link: HTMLAnchorElement, author: string): HTMLElement {
  const heading = document.createElement("div");
  heading.className = "reader-saved-heading";
  if (author) {
    const name = document.createElement("span");
    name.className = "reader-saved-author";
    name.textContent = author;
    // The title link covers the whole entry (literature.css), so its
    // tooltip carries the author's name in full too
    link.title = `${author} – ${link.title || link.textContent}`;
    const dot = document.createElement("span");
    dot.className = "reader-saved-sep";
    dot.setAttribute("aria-hidden", "true");
    dot.textContent = "–";
    heading.append(name, dot, " ");
  }
  heading.append(link);
  return heading;
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

// ── The book page ──────────────────────────────────────────────────────

let saving: AbortController | undefined;

function toolButton(className: string, icon: string, label: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `reader-button reader-book-tool ${className}`;
  setToolLabel(button, icon, label);
  return button;
}

function setToolLabel(button: HTMLButtonElement, icon: string, label: string): void {
  button.innerHTML = `${iconMarkup(icon, "md-lit")}<span></span>`;
  button.querySelector("span")!.textContent = label;
}

// Every book tools box on the page: the contents page's and the Info
// dialog's (replaced when a page loads in place). Not a book from the
// reader's own device (import.ts), whose box only tells reading-progress.ts
// which book it is: it is in this browser already.
function initializeBookTools(): void {
  document.querySelectorAll<HTMLElement>(".reader-book-tools:not([data-tools-ready]):not([data-local])")
    .forEach(tools => { void setUpBookTools(tools); });
}

async function setUpBookTools(tools: HTMLElement): Promise<void> {
  const book = bookFromTools(tools);
  tools.dataset.toolsReady = "true";
  tools.replaceChildren();

  const status = document.createElement("p");
  status.className = "reader-book-tools-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  const epub = toolButton("reader-epub-button", "file_download", "Download EPUB");
  epub.title = "Download this book as an EPUB file for e-readers and reading apps";
  epub.addEventListener("click", async () => {
    if (epub.disabled) return;
    epub.disabled = true;
    try {
      await Promise.all([loadScript("epub"), bookChapters(book)]);
      await downloadEpub(book, message => { status.textContent = message; });
    } catch (error) {
      console.error("Could not make the EPUB.", error);
      status.textContent = navigator.onLine === false
        ? "Could not make the EPUB while offline: save the book for offline reading first."
        : "Could not make the EPUB. Please reload the page and try again.";
    } finally {
      epub.disabled = false;
    }
  });

  if (offlineSupported()) {
    const save = toolButton("reader-save-button", "offline_pin", "Save for offline reading");
    const show = async (): Promise<void> => {
      const saved = await savedBook(book.url);
      save.classList.toggle("reader-book-tool--saved", Boolean(saved));
      if (saved) {
        setToolLabel(save, "delete_outline", "Remove from this browser");
        status.textContent = `Saved in this browser for offline reading on ${formatSavedDate(saved.saved)}.`;
      } else {
        setToolLabel(save, "offline_pin", "Save for offline reading");
      }
    };
    save.addEventListener("click", async () => {
      if (saving) {
        saving.abort();
        return;
      }
      if (await savedBook(book.url)) {
        await removeBook(book.url);
        status.textContent = "Removed from this browser.";
        await show();
        return;
      }
      saving = new AbortController();
      setToolLabel(save, "close", "Cancel saving");
      try {
        status.textContent = "Saving…";
        await bookChapters(book);
        await saveBook(book, (done, total, what) => {
          status.textContent = `Saving: ${done} of ${plural(total, what)}…`;
        }, saving.signal);
        await show();
        status.textContent = `Saved: ${plural(book.chapters.length, "chapter")}, readable offline in this browser. See My books in the menu.`;
      } catch (error) {
        if ((error as Error).name === "AbortError") {
          status.textContent = "Saving cancelled.";
        } else {
          console.error("Could not save the book.", error);
          status.textContent = "Could not save the book. Please check the connection and try again.";
        }
        await show();
      } finally {
        saving = undefined;
      }
    });
    tools.append(save);
    await show();
  }
  tools.append(epub, status);
  tools.hidden = false;
}

function initializeOfflinePage(): void {
  initializeBookTools();
}

registerServiceWorker();
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initializeOfflinePage);
} else {
  initializeOfflinePage();
}
window.addEventListener(PAGE_LOADED_EVENT, initializeOfflinePage);

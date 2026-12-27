// loaders.ts — the scripts loaded only when they are needed, and opening
// book files. Compiled output: hugo/assets/js/loaders.js (bundled after
// offline.js).
//
// Every page loads one bundle (baseof.html). These are left out of it, and
// their addresses put on <html data-…-script>; they run in the bundle's
// global scope when loaded:
//
//   shelf   my-books.js, the My books page (/saved/, content/saved.md). That
//           page names it in a <script> of its own too, so it shows at once.
//   epub    epub.js, making an EPUB (offline.ts, my-books.ts)
//   import  import.js, opening a book file (import.ts)
//
// Book files are opened from My books ("Open a book file…"), or dropped on
// any page but a chapter, or shared to the installed app (sw.ts). Files
// dropped elsewhere wait in the inbox, as shared ones do, for My books to
// open them there, so the progress and the result show where the books are.
// On a chapter a dropped file is left to the browser, so a stray drag while
// reading does nothing here.
"use strict";

type LazyScript = "shelf" | "epub" | "import";
const lazyScripts = new Map<LazyScript, Promise<void>>();

function loadScript(name: LazyScript): Promise<void> {
  let loading = lazyScripts.get(name);
  if (!loading) {
    loading = new Promise<void>((resolve, reject) => {
      const address = document.documentElement.dataset[`${name}Script`];
      if (!address) {
        reject(new Error(`No address for the ${name} script`));
        return;
      }
      const script = document.createElement("script");
      script.src = address;
      script.onload = () => resolve();
      script.onerror = () => {
        lazyScripts.delete(name);   // try again next time
        reject(new Error(`Could not load ${address}`));
      };
      document.head.append(script);
    });
    lazyScripts.set(name, loading);
  }
  return loading;
}

// ── My books ───────────────────────────────────────────────────────────

function onMyBooksPage(): boolean {
  return document.querySelector("body > article [data-saved-books]") !== null;
}

// my-books.ts sets itself up once loaded, and then follows pages loading in
// place itself
function loadShelf(): void {
  if (!onMyBooksPage() || window.literatureShelf) return;
  // Opened as My books: its own <script> runs it, after this bundle
  const address = document.documentElement.dataset.shelfScript;
  if (address && document.querySelector(`script[src="${CSS.escape(address)}"]`)) return;
  loadScript("shelf").catch(error => console.error("Could not show My books.", error));
}

// ── Opening book files ─────────────────────────────────────────────────

function importSupported(): boolean {
  return offlineSupported() && typeof DecompressionStream === "function" && Boolean(window.crypto?.subtle);
}

// The last word on opening files, kept for My books to show when it appears
let bookFilesMessage = "";

function reportBookFiles(message: string): void {
  bookFilesMessage = message;
  const status = document.querySelector<HTMLElement>("body > article [data-import] .reader-import-status");
  if (status) status.textContent = message;
}

async function openBookFiles(work: (report: (message: string) => void) => Promise<unknown>): Promise<void> {
  reportBookFiles("Opening…");
  try {
    await loadScript("import");
    await work(reportBookFiles);
  } catch (error) {
    console.error("Could not open the file.", error);
    reportBookFiles(navigator.onLine === false
      ? "Could not open the file while offline: open My books once online first."
      : "Could not open the file. Please reload the page and try again.");
  }
  window.literatureShelf?.show();
}

function openChosenFiles(files: FileList | File[] | null | undefined): void {
  const list = [...(files ?? [])];
  if (list.length === 0) return;
  void openBookFiles(report => window.literatureImport!.importFiles(list, report));
}

// Files dropped away from My books: into the inbox, then My books opens them
async function sendToMyBooks(files: File[]): Promise<void> {
  const cache = await caches.open(LOCAL_CACHE_NAME);
  const stamp = Date.now();
  await Promise.all(files.map((file, index) => cache.put(`${LOCAL_INBOX_PATH}${stamp}-${index}`, new Response(file, {
    headers: { "Content-Type": file.type || "application/octet-stream", "X-File-Name": encodeURIComponent(file.name) },
  }))));
  const address = `${SAVED_BOOKS_PATH}?import=shared`;
  if (window.literatureNavigate) window.literatureNavigate(address);
  else window.location.assign(address);
}

// A chapter: text to read, with its running head. My books, Help and
// Contact share the text layout but have no running head; a book's list of
// chapters has the running head (a book from a file) but not the layout.
function readingChapter(): boolean {
  return document.querySelector("body > article.reader-content") !== null &&
    document.querySelector(".reader-running-head") !== null;
}

function acceptsDroppedFiles(event: DragEvent): boolean {
  return Boolean(event.dataTransfer?.types.includes("Files")) && importSupported() && !readingChapter();
}

// Set up once: pages load in place, so each drop checks the page
function initializeDrop(): void {
  window.addEventListener("dragover", (event: DragEvent) => {
    if (!acceptsDroppedFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  });
  window.addEventListener("drop", (event: DragEvent) => {
    if (!acceptsDroppedFiles(event)) return;
    event.preventDefault();
    const files = [...(event.dataTransfer?.files ?? [])];
    if (files.length === 0) return;
    if (onMyBooksPage() && document.querySelector("body > article [data-import]:not([hidden])")) {
      openChosenFiles(files);
    } else {
      sendToMyBooks(files).catch(error => console.error("Could not keep the dropped files.", error));
    }
  });
}

function initializeLoaders(): void {
  initializeDrop();
  loadShelf();
  window.addEventListener(PAGE_LOADED_EVENT, loadShelf);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initializeLoaders);
} else {
  initializeLoaders();
}

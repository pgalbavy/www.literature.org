// my-books.ts — the My books page (/saved/, content/saved.md): one list of
// every book the reader has something of, whatever it is. Compiled output:
// hugo/assets/js/my-books.js (bundled after epub.js).
//
// A book is listed once, as a card under its author's name (shelfGroups()):
// its title, then a row for each reason it is here, and its Chapters and
// Share buttons. Each row
// opens with a small icon saying what it is (the key above the list,
// content/saved.md, names them):
//
//   import_contacts  the reading place: the paragraph the reader was at
//                    (reading-progress.ts)
//   bookmark         a bookmark (reading-progress.ts), in reading order
//   offline_pin      the copy saved in this browser for reading offline
//                    (offline.ts)
//   upload_file      a book opened from a file on the reader's device
//                    (import.ts)
//
// Each row has its own Remove, so taking one thing away leaves the rest;
// a book with nothing left leaves the list. The book done with most
// recently comes first. Everything stays in this browser.
//
// Books from the reader's own files have no Share: their pages are only in
// this browser. Opening a file ("Open a book file…", a file dropped on any
// page but a chapter, or one shared to the installed app, which arrives here as
// ?import=shared) loads import.ts, which is not in the bundle, the first
// time it is needed.
"use strict";

interface ShelfBook {
  path: string;           // "/authors/<author>/<book>/"
  title: string;
  author: string;
  reading?: BookProgress;
  bookmarks: Bookmark[];
  saved?: SavedBook;
  local?: LocalBookRecord;
  latest: string;         // ISO date of the newest of them
}

// What a row's icon means, for its tooltip and for screen readers
const SHELF_KINDS = {
  reading: { icon: "import_contacts", label: "Where you are reading" },
  bookmark: { icon: "bookmark", label: "Bookmark" },
  saved: { icon: "offline_pin", label: "Saved for offline reading" },
  local: { icon: "upload_file", label: "Your file" },
};
const SHELF_LOCAL_CACHE = "literature-local-v1";   // sw.ts LOCAL_CACHE, import.ts
type ShelfKind = keyof typeof SHELF_KINDS;

// A book's address, with its final "/", from any address of it
function shelfPath(address: string): string {
  return new URL(address, window.location.origin).pathname.replace(/(\/index)?\.html$/, "").replace(/\/?$/, "/");
}

// The books opened from the reader's own files (import.ts)
async function localBooks(): Promise<LocalBookRecord[]> {
  if (!offlineSupported()) return [];
  const cache = await caches.open(SHELF_LOCAL_CACHE);
  const books: LocalBookRecord[] = [];
  for (const key of await cache.keys()) {
    if (!key.url.endsWith("/book.json")) continue;
    try {
      const response = await cache.match(key);
      if (!response) continue;
      const record = await response.json() as LocalBookRecord;
      // Books opened before sizes were kept: measured once, and kept
      if (typeof record.size !== "number") {
        record.size = 0;
        for (const address of record.pages) record.size += (await (await cache.match(address))?.blob())?.size ?? 0;
        await cache.put(key, new Response(JSON.stringify(record), { headers: { "Content-Type": "application/json" } }));
      }
      books.push(record);
    } catch (error) {
      console.error("Could not read an opened book's details.", error);
    }
  }
  return books;
}

// "840 KB", "3.2 MB"
function formatSize(bytes: number): string {
  return bytes < 1048576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
}

// A book from the reader's file goes, and with it the place and bookmarks
// in it, which would lead nowhere
async function removeLocalBook(record: LocalBookRecord): Promise<void> {
  const cache = await caches.open(SHELF_LOCAL_CACHE);
  await cache.delete(`${record.url}book.json`);
  await Promise.all(record.pages.map(address => cache.delete(address)));
  forgetProgress(record.url);
  writeBookmarks(readBookmarks().filter(mark => shelfPath(mark.book) !== record.url));
}

// Every book with a reading place, bookmarks, a saved copy, or from a file
async function shelfBooks(): Promise<ShelfBook[]> {
  const books = new Map<string, ShelfBook>();
  const book = (path: string, title: string, author: string, when: string): ShelfBook => {
    let entry = books.get(path);
    if (!entry) {
      entry = { path, title, author, bookmarks: [], latest: "" };
      books.set(path, entry);
    }
    if (when > entry.latest) entry.latest = when;
    return entry;
  };
  for (const place of Object.values(readingPlaces())) {
    book(shelfPath(place.book), place.title, place.author, place.updated).reading = place;
  }
  for (const mark of readBookmarks()) {
    book(shelfPath(mark.book), mark.title, mark.author, mark.added).bookmarks.push(mark);
  }
  try {
    for (const saved of await savedBooks()) {
      // The saved copy's title and author are the book page's own
      const entry = book(shelfPath(saved.url), saved.title, saved.author, saved.saved);
      entry.title = saved.title;
      entry.author = saved.author;
      entry.saved = saved;
    }
  } catch (error) {
    console.error("Could not list the saved books.", error);
  }
  try {
    for (const local of await localBooks()) {
      const entry = book(local.url, local.title, local.author, local.imported);
      entry.title = local.title;
      entry.author = local.author;
      entry.local = local;
    }
  } catch (error) {
    console.error("Could not list the opened books.", error);
  }
  const paragraphNumber = (mark: Bookmark): number => parseInt(mark.paragraph.replace(/\D+/g, ""), 10) || 0;
  for (const entry of books.values()) {
    entry.bookmarks.sort((a, b) => a.chapterIndex - b.chapterIndex || paragraphNumber(a) - paragraphNumber(b));
  }
  return [...books.values()].sort((a, b) => b.latest.localeCompare(a.latest) || a.title.localeCompare(b.title));
}

// ── Pieces of a card ───────────────────────────────────────────────────

// "29 Nov", or "29 Nov 2025" in another year
function shortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
  const options: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" };
  if (date.getFullYear() !== new Date().getFullYear()) options.year = "numeric";
  return date.toLocaleDateString("en-GB", options);
}

// A small button in a row: its icon only, its name on hover and for
// screen readers
function rowButton(icon: string, description: string, action: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "reader-button reader-shelf-button";
  button.innerHTML = iconMarkup(icon, "md-lit");
  button.title = description;
  button.setAttribute("aria-label", description);
  button.addEventListener("click", action);
  return button;
}

// A row of a card: the kind's icon, a line (a link to the place, or plain
// words) and the paragraph's opening words under it, when, and buttons
function shelfRow(kind: ShelfKind, text: string, href: string | null, words: string,
  when: string, whenLabel: string, buttons: HTMLElement[]): HTMLLIElement {
  const row = document.createElement("li");
  row.className = `reader-shelf-row reader-shelf-${kind}`;

  const { icon, label } = SHELF_KINDS[kind];
  const marker = document.createElement("span");
  marker.className = "reader-shelf-kind";
  marker.title = label;
  marker.innerHTML = iconMarkup(icon, "md-lit");

  const body = document.createElement("div");
  body.className = "reader-shelf-text";
  const line = document.createElement(href ? "a" : "span");
  line.className = "reader-shelf-line";
  if (line instanceof HTMLAnchorElement && href) line.href = href;
  // The kind leads a link for screen readers, as the icon does on screen
  // (the saved row's own words already say what it is)
  if (href) {
    const hidden = document.createElement("span");
    hidden.className = "reader-visually-hidden";
    hidden.textContent = `${label}: `;
    line.append(hidden);
  }
  line.append(text);
  body.append(line);
  if (words) {
    const quote = document.createElement("span");
    quote.className = "reader-reading-words";
    quote.textContent = quoted(words);
    quote.setAttribute("dir", "auto");   // a book's words may read right to left
    body.append(quote);
  }

  const date = document.createElement("span");
  date.className = "reader-shelf-when";
  date.textContent = shortDate(when);
  date.title = `${whenLabel} ${formatSavedDate(when)}`;

  const actions = document.createElement("span");
  actions.className = "reader-shelf-actions";
  actions.append(...buttons);
  row.append(marker, body, date, actions);
  return row;
}

function readingRow(book: ShelfBook, place: BookProgress, share: (url: string) => void): HTMLLIElement {
  return shelfRow("reading", `${place.chapterTitle} · ${place.percent}% read`, placeAddress(place), place.words,
    place.updated, "Read", [
      rowButton("bookmark_border", `Bookmark your place in ${book.title}`, () => {
        const { percent: _percent, updated: _updated, chapterIndex, ...where } = place;
        const bookmarks = readBookmarks();
        if (!bookmarks.some(mark => samePlace(mark, where))) {
          writeBookmarks([...bookmarks, { ...where, chapterIndex: chapterIndex ?? 0, added: new Date().toISOString() }]);
        }
        // The bookmark replaces the place, until the book is read on
        forgetProgress(place.book);
        void showMyBooks(`a.reader-shelf-line[href="${CSS.escape(placeAddress(where))}"]`);
      }),
      ...(book.local ? [] : [rowButton("share", `Share your place in ${book.title}`, () => share(siteAddress(placeAddress(place))))]),
      rowButton("delete_outline", `Forget your place in ${book.title}`, () => {
        forgetProgress(place.book);
        void showMyBooks();
      }),
    ]);
}

function bookmarkRow(book: ShelfBook, mark: Bookmark, share: (url: string) => void): HTMLLIElement {
  return shelfRow("bookmark", mark.chapterTitle, placeAddress(mark), mark.words, mark.added, "Added", [
    ...(book.local ? [] : [rowButton("share", `Share this bookmark in ${book.title}, ${mark.chapterTitle}`,
      () => share(siteAddress(placeAddress(mark))))]),
    rowButton("delete_outline", `Remove this bookmark in ${book.title}, ${mark.chapterTitle}`, () => {
      writeBookmarks(readBookmarks().filter(other => !samePlace(other, mark)));
      void showMyBooks();
    }),
  ]);
}

function savedRow(book: ShelfBook, saved: SavedBook): HTMLLIElement {
  const epub = rowButton("file_download", `Download ${book.title} as an EPUB file`, async () => {
    epub.disabled = true;
    try { await downloadEpub(saved, () => undefined); } catch (error) {
      console.error("Could not make the EPUB.", error);
    } finally { epub.disabled = false; }
  });
  return shelfRow("saved", `Saved offline · ${plural(saved.chapters.length, "chapter")}`, null, "",
    saved.saved, "Saved", [
      epub,
      rowButton("delete_outline", `Remove ${book.title} from this browser`, async () => {
        await removeBook(saved.url);
        void showMyBooks();
      }),
    ]);
}

function localRow(book: ShelfBook, local: LocalBookRecord): HTMLLIElement {
  return shelfRow("local", `${local.format} file · ${plural(local.chapters.length, "chapter")} · ${formatSize(local.size)} · ${local.fileName}`, null, "",
    local.imported, "Opened", [
      rowButton("delete_outline", `Remove ${book.title}, your place and bookmarks in it, from this browser`, async () => {
        await removeLocalBook(local);
        void showMyBooks();
      }),
    ]);
}

// grouped: under its author's name (shelfGroups()), so the card leaves it out
function shelfCard(book: ShelfBook, grouped = false): HTMLLIElement {
  const card = document.createElement("li");
  card.className = "reader-saved-book reader-shelf-book";

  // The title goes to the reading place when there is one
  const link = document.createElement("a");
  link.className = "reader-saved-title";
  link.href = book.reading ? placeAddress(book.reading) : book.path;
  link.textContent = book.title;
  if (book.local) link.setAttribute("dir", "auto");
  link.title = book.reading ? `${book.title}: continue reading at ${book.reading.chapterTitle}` : book.title;
  const heading = document.createElement("div");
  heading.className = "reader-saved-text";
  heading.append(entryHeading(link, grouped ? "" : book.author));
  // Under its author's name: "– Title", like an item in an outline
  if (grouped) {
    card.classList.add("reader-shelf-grouped");
    const dash = document.createElement("span");
    dash.className = "reader-shelf-dash";
    dash.setAttribute("aria-hidden", "true");
    dash.textContent = "–";
    heading.querySelector(".reader-saved-heading")?.prepend(dash);
  }

  // "Link copied." when a share falls back to copying (shareAddress(),
  // reader-settings.ts), at the end of the card's buttons
  const status = document.createElement("span");
  status.className = "reader-saved-status";
  status.setAttribute("role", "status");
  const share = (url: string): void => {
    void shareAddress(url, book.author ? `${book.title} by ${book.author}` : book.title, status);
  };

  const rows = document.createElement("ul");
  rows.className = "reader-shelf-rows";
  if (book.reading) rows.append(readingRow(book, book.reading, share));
  rows.append(...book.bookmarks.map(mark => bookmarkRow(book, mark, share)));
  if (book.saved) rows.append(savedRow(book, book.saved));
  if (book.local) rows.append(localRow(book, book.local));

  const actions = document.createElement("div");
  actions.className = "reader-saved-actions";
  const contents = document.createElement("a");
  contents.className = "reader-button reader-book-tool";
  contents.href = book.path;
  contents.innerHTML = `${iconMarkup("format_list_numbered", "md-lit")}<span>Chapters</span>`;
  contents.setAttribute("aria-label", `Chapters of ${book.title}`);
  const shareBook = toolButton("reader-share-tool", "share", "Share");
  shareBook.title = `Share ${book.title}`;
  shareBook.setAttribute("aria-label", `Share ${book.title}`);
  shareBook.addEventListener("click", () => share(book.saved?.canonicalUrl || siteAddress(book.path)));
  // A book from the reader's file is only in this browser: nothing to share
  if (book.local) actions.append(contents);
  else actions.append(contents, shareBook, status);

  card.append(heading, rows, actions);
  return card;
}

// ── Authors ────────────────────────────────────────────────────────────
// Each author is named once, with their books under the name as an
// outline ("– Title"), however many there are. Books come sorted
// (sortShelf()); sorted by Most recent, an author's group goes where their
// most recent book would be, and keeps that order inside.

// ── Sorting ────────────────────────────────────────────────────────────
// "Sort by": Author (the default), by surname and then each author's books
// by title; or Most recent, the book used last first. The choice is kept
// in this browser.

const SHELF_SORT_KEY = "literature.org.myBooksSort";
type ShelfSort = "author" | "recent";

function shelfSort(): ShelfSort {
  try {
    return localStorage.getItem(SHELF_SORT_KEY) === "recent" ? "recent" : "author";
  } catch (_) {
    return "author";
  }
}

// "Bram Stoker" → "stoker bram stoker": the surname first, then the name in
// full. The first of several authors ("A and B", "A & B"); "Jr." and the
// like are not surnames. A saved book knows its author's surname
// ("Stoker, Bram").
function authorSortKey(book: ShelfBook): string {
  const fileAs = book.saved?.authorFileAs;
  if (fileAs && fileAs.includes(",")) return `${fileAs.toLowerCase()} ${book.author.toLowerCase()}`;
  const first = book.author.split(/\s+(?:and|&)\s+|;|,\s+(?=\p{Lu})/u)[0] ?? "";
  const words = first.replace(/[.,]/g, " ").split(/\s+/).filter(Boolean)
    .filter((word, index, all) => index === 0 || !/^(jr|sr|[ivx]+)$/i.test(word) || index < all.length - 1);
  return `${(words[words.length - 1] ?? "").toLowerCase()} ${book.author.toLowerCase()}`;
}

// Titles without "The", "A" or "An" at the start
function titleSortKey(title: string): string {
  return title.toLowerCase().replace(/^(the|a|an)\s+/, "");
}

function sortShelf(books: ShelfBook[], sort: ShelfSort): ShelfBook[] {
  if (sort === "recent") return books;   // as shelfBooks() gives them
  const named = books.filter(book => book.author.trim());
  const unnamed = books.filter(book => !book.author.trim());
  const byTitle = (a: ShelfBook, b: ShelfBook): number => titleSortKey(a.title).localeCompare(titleSortKey(b.title));
  named.sort((a, b) => authorSortKey(a).localeCompare(authorSortKey(b)) || byTitle(a, b));
  return [...named, ...unnamed.sort(byTitle)];
}

// The drop-down above the list (content/saved.md): shown when there are
// books to sort
function initializeShelfSort(): void {
  const select = document.querySelector<HTMLSelectElement>("body > article [data-shelf-sort] select");
  if (!select || select.dataset.ready) return;
  select.dataset.ready = "true";
  select.value = shelfSort();
  select.addEventListener("change", () => {
    try { localStorage.setItem(SHELF_SORT_KEY, select.value); } catch (_) { /* this page only */ }
    void showMyBooks();
  });
}

// "Bram Stoker", "bram  stoker" and "J. R. R. Tolkien" / "J.R.R. Tolkien"
// are one author
function authorKey(author: string): string {
  return author.toLowerCase().replace(/[.\s]+/g, " ").trim();
}

function shelfGroups(books: ShelfBook[]): ShelfBook[][] {
  const groups: ShelfBook[][] = [];
  const byAuthor = new Map<string, ShelfBook[]>();
  for (const book of books) {
    const key = authorKey(book.author);
    const group = key ? byAuthor.get(key) : undefined;
    if (group) {
      group.push(book);
    } else {
      const created = [book];
      if (key) byAuthor.set(key, created);
      groups.push(created);
    }
  }
  return groups;
}

function authorGroup(books: ShelfBook[]): HTMLLIElement {
  const item = document.createElement("li");
  item.className = "reader-shelf-author";
  const name = document.createElement("h2");
  name.className = "reader-shelf-author-name";
  // To the author's page, when one of the books is the site's own
  const sitePath = books.map(book => book.path).find(path => path.startsWith("/authors/"));
  if (sitePath) {
    const link = document.createElement("a");
    link.href = sitePath.split("/").slice(0, 3).join("/") + "/";
    link.textContent = books[0].author;
    name.append(link);
  } else {
    name.textContent = books[0].author;
  }
  if (books.some(book => book.local)) name.setAttribute("dir", "auto");
  const list = document.createElement("ul");
  list.className = "reader-saved-books reader-shelf-author-books";
  list.setAttribute("aria-label", `Books by ${books[0].author}`);
  list.append(...books.map(book => shelfCard(book, true)));
  item.append(name, list);
  return item;
}

// ── The page ───────────────────────────────────────────────────────────

let shelfShowing = 0;

// Lists everything; then focuses the element matching focusAfter, if
// given (a button that has gone with its row)
async function showMyBooks(focusAfter?: string): Promise<void> {
  const page = document.querySelector<HTMLElement>("body > article [data-saved-books]");
  if (!page) return;
  // Served by sw.ts offline for the home page, and for a page that was
  // never saved
  const path = window.location.pathname;
  const atHome = path === "/" || path === "/index.html";
  const offlineNote = page.querySelector<HTMLElement>(".reader-saved-offline");
  const homeNote = page.querySelector<HTMLElement>(".reader-saved-offline-home");
  if (offlineNote) offlineNote.hidden = path === SAVED_BOOKS_PATH || atHome;
  if (homeNote) homeNote.hidden = !atHome;
  const container = page.querySelector<HTMLElement>("[data-my-books]");
  if (!container) return;

  const showing = ++shelfShowing;
  const select = page.querySelector<HTMLSelectElement>("[data-shelf-sort] select");
  const sort: ShelfSort = select?.value === "recent" ? "recent" : select ? "author" : shelfSort();
  const books = sortShelf(await shelfBooks(), sort);
  if (showing !== shelfShowing) return;   // a newer listing has started
  const sortBox = page.querySelector<HTMLElement>("[data-shelf-sort]");
  if (sortBox) sortBox.hidden = books.length < 2;

  const parts: HTMLElement[] = [];
  if (books.length === 0) {
    const empty = document.createElement("p");
    empty.className = "reader-saved-empty";
    empty.textContent = "The books you read, bookmark or save appear here.";
    parts.push(empty);
  } else {
    const list = document.createElement("ul");
    list.className = "reader-saved-books";
    // Each author once, their books under them; a book with no author alone
    list.append(...shelfGroups(books).map(group => group[0].author.trim() ? authorGroup(group) : shelfCard(group[0])));
    parts.push(list);
  }

  const note = document.createElement("p");
  note.className = "reader-saved-usage";
  if (!offlineSupported()) {
    note.textContent = "This browser cannot save books for offline reading.";
    parts.push(note);
  } else {
    // How much this browser is keeping: all of it, from its own estimate,
    // which covers both kinds of book (and the site's own files)
    const savedCount = books.filter(book => book.saved).length;
    const localCount = books.filter(book => book.local).length;
    const kinds = [
      savedCount ? `${plural(savedCount, "book")} saved for offline reading` : "",
      localCount ? `${plural(localCount, "book")} from your files` : "",
    ].filter(Boolean);
    try {
      const estimate = await navigator.storage?.estimate?.();
      if (kinds.length > 0 && estimate?.usage) {
        const what = kinds.join(" and ");
        note.textContent = `${what.charAt(0).toUpperCase()}${what.slice(1)}, using about ${formatSize(estimate.usage)} of this browser's storage.`;
        parts.push(note);
      }
    } catch (_) { /* noop */ }
  }
  if (showing !== shelfShowing) return;
  container.replaceChildren(...parts);
  if (focusAfter) container.querySelector<HTMLElement>(focusAfter)?.focus();
}

// ── Opening book files ─────────────────────────────────────────────────

let importScript: Promise<void> | undefined;

// import.ts, the first time it is needed (its address: baseof.html)
function loadImportScript(): Promise<void> {
  importScript ??= new Promise<void>((resolve, reject) => {
    const address = document.documentElement.dataset.importScript;
    if (!address) { reject(new Error("No import script")); return; }
    const script = document.createElement("script");
    script.src = address;
    script.onload = () => resolve();
    script.onerror = () => { importScript = undefined; reject(new Error(`Could not load ${address}`)); };
    document.head.append(script);
  });
  return importScript;
}

function importSupported(): boolean {
  return offlineSupported() && typeof DecompressionStream === "function" && Boolean(window.crypto?.subtle);
}

async function openBookFiles(work: (report: (message: string) => void) => Promise<unknown>): Promise<void> {
  const status = document.querySelector<HTMLElement>("body > article [data-import] .reader-import-status");
  const report = (message: string): void => { if (status) status.textContent = message; };
  report("Opening…");
  try {
    await loadImportScript();
    await work(report);
  } catch (error) {
    console.error("Could not open the file.", error);
    report(navigator.onLine === false
      ? "Could not open the file while offline: open My books once online first."
      : "Could not open the file. Please try again.");
  }
  await showMyBooks();
}

function openChosenFiles(files: FileList | File[] | null | undefined): void {
  const list = [...(files ?? [])];
  if (list.length === 0) return;
  void openBookFiles(report => window.literatureImport!.importFiles(list, report));
}

// "Open a book file…", and files dropped on the page; ready once per page
function initializeImport(): void {
  const page = document.querySelector<HTMLElement>("body > article [data-saved-books]");
  const box = page?.querySelector<HTMLElement>("[data-import]");
  if (!page || !box || box.dataset.ready) return;
  box.dataset.ready = "true";
  if (!importSupported()) return;
  box.hidden = false;
  const input = box.querySelector<HTMLInputElement>("input[type=file]");
  box.querySelector("button")?.addEventListener("click", () => input?.click());
  input?.addEventListener("change", () => {
    openChosenFiles(input.files);
    input.value = "";
  });
  // Files shared to the installed app (sw.ts keeps them for this)
  const address = new URL(window.location.href);
  if (address.searchParams.get("import") === "shared") {
    address.searchParams.delete("import");
    history.replaceState(history.state, "", address.pathname + address.search + address.hash);
    void openBookFiles(report => window.literatureImport!.importInbox(report));
  }
}

// Files dropped on any page but a chapter: on My books they open there;
// elsewhere My books loads in place (page-loader.ts) and opens them, so the
// progress and the result show where the books are. On a chapter a dropped
// file is left to the browser, so a stray drag while reading does nothing
// here. Set up once: pages load in place, so each drop checks the page.
let droppedFiles: File[] | undefined;

function onMyBooks(): boolean {
  return document.querySelector("body > article [data-import]:not([hidden])") !== null;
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
    if (onMyBooks()) {
      openChosenFiles(files);
    } else if (window.literatureNavigate) {
      droppedFiles = files;
      window.literatureNavigate(SAVED_BOOKS_PATH);
    } else {
      void openBookFiles(report => window.literatureImport!.importFiles(files, report))
        .then(() => window.location.assign(SAVED_BOOKS_PATH));
    }
  });
}

// My books has loaded in place after a drop elsewhere: open the files
function openDroppedFiles(): void {
  if (!droppedFiles || !onMyBooks()) return;
  const files = droppedFiles;
  droppedFiles = undefined;
  openChosenFiles(files);
}

function initializeMyBooks(): void {
  initializeDrop();
  window.addEventListener(PAGE_LOADED_EVENT, () => {
    initializeShelfSort();
    initializeImport();
    openDroppedFiles();
    void showMyBooks();
  });
  // Back to a page kept by the browser, or reading in another tab
  window.addEventListener("pageshow", (event: PageTransitionEvent) => {
    if (event.persisted) void showMyBooks();
  });
  window.addEventListener("storage", (event: StorageEvent) => {
    if (event.key === PROGRESS_KEY || event.key === BOOKMARKS_KEY) void showMyBooks();
  });
  initializeShelfSort();
  initializeImport();
  void showMyBooks();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initializeMyBooks);
} else {
  initializeMyBooks();
}

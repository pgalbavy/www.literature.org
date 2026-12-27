// reading-progress.ts — where the reader is in each book, and their
// bookmarks. Compiled output: hugo/assets/js/reading-progress.js (bundled
// after reader-mode.js).
//
// On a chapter, the paragraph being read is recorded for its book: the
// chapter, the paragraph's id and its opening words (a cue to show beside
// the place, and a way to find the paragraph again), and roughly how far
// through the book that is. On the book's contents page this gives a
// "Continue reading" link above the chapter list, and the chapter being
// read is marked in the list.
//
// Bookmarks are paragraphs the reader marks by clicking or tapping the
// paragraph's bookmark spot: its first-line indent, or the inset beside
// verse (reader-settings.ts adds the spots). A bookmarked paragraph's spot
// shows a filled ribbon, and a click on it removes the bookmark. The B key
// does the same for the paragraph at the top of the page.
//
// The My books page (content/saved.md, my-books.ts) lists every book being
// read and every bookmark. Everything stays in this browser (localStorage), like the
// reader Settings.
"use strict";

const BOOKMARKS_KEY = "literature.org.bookmarks";
const PROGRESS_WORDS = 80;      // characters of a paragraph kept as a cue
const PROGRESS_LIMIT = 200;     // books remembered; the oldest go first
const BOOKMARKS_LIMIT = 1000;   // bookmarks kept; the oldest go first

// A place in a book: a paragraph of a chapter
interface BookPlace {
  book: string;           // the book's address, "/authors/<author>/<book>/"
  title: string;
  author: string;         // as it reads in a sentence, "Bram Stoker"
  chapter: string;        // the chapter's address, without the #paragraph
  chapterTitle: string;
  paragraph: string;      // the paragraph's id
  words: string;          // its opening words
}

interface BookProgress extends BookPlace {
  percent: number;        // roughly how far through the book, 0 to 100
  chapterIndex?: number;  // for a bookmark made from it (not kept before 2026-11-29)
  updated: string;        // ISO date
  through?: number;       // how much of the paragraph is behind, 0 to 1: a long one runs over several pages
}

interface Bookmark extends BookPlace {
  chapterIndex: number;   // to list a book's bookmarks in reading order
  added: string;          // ISO date
}

type ProgressStore = { [book: string]: BookProgress };

// ── Storage ────────────────────────────────────────────────────────────

function readStored<T>(key: string, fallback: T): T {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? "null");
    return parsed && typeof parsed === "object" && Array.isArray(parsed) === Array.isArray(fallback) ? parsed : fallback;
  } catch (_) {
    return fallback;
  }
}

function writeStored(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.error("Could not save the reading place or bookmarks in this browser.", error);
  }
}

function readProgress(): ProgressStore {
  return readStored<ProgressStore>(PROGRESS_KEY, {});
}

function writeProgress(store: ProgressStore): void {
  const books = Object.values(store);
  if (books.length > PROGRESS_LIMIT) {
    books.sort((a, b) => b.updated.localeCompare(a.updated));
    store = Object.fromEntries(books.slice(0, PROGRESS_LIMIT).map(entry => [entry.book, entry]));
  }
  writeStored(PROGRESS_KEY, store);
}

function readBookmarks(): Bookmark[] {
  return readStored<Bookmark[]>(BOOKMARKS_KEY, []);
}

function writeBookmarks(bookmarks: Bookmark[]): void {
  if (bookmarks.length > BOOKMARKS_LIMIT) {
    bookmarks = [...bookmarks].sort((a, b) => b.added.localeCompare(a.added)).slice(0, BOOKMARKS_LIMIT);
  }
  writeStored(BOOKMARKS_KEY, bookmarks);
}

// ── The chapter showing ────────────────────────────────────────────────

// "/authors/<author>/<book>/<chapter>" → "/authors/<author>/<book>/", and
// for a book from the reader's own device (import.ts)
// "/local/<id>/<chapter>" → "/local/<id>/"
function bookOfChapter(pathname: string): string | null {
  const parts = pathname.split("/").filter(Boolean);
  if (parts.length >= 4 && parts[0] === "authors") return `/${parts.slice(0, 3).join("/")}/`;
  if (parts.length >= 3 && parts[0] === "local" && parts[1] !== "template") return `/${parts.slice(0, 2).join("/")}/`;
  return null;
}

// A page's path as compared: without .html (hugo server, old links), a
// directory's index.html, or a final "/"
function plainPath(path: string): string {
  return path.replace(/(\/index)?\.html$/, "").replace(/\/$/, "");
}

// Addresses with and without .html are the same page
function samePath(a: string, b: string): boolean {
  return plainPath(a) === plainPath(b);
}

// The opening words of a paragraph, cut at a word
function openingWords(paragraph: HTMLElement): string {
  const text = (paragraph.textContent ?? "").replace(/\s+/g, " ").trim();
  if (text.length <= PROGRESS_WORDS) return text;
  const cut = text.slice(0, PROGRESS_WORDS);
  const space = cut.lastIndexOf(" ");
  return `${(space > PROGRESS_WORDS / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.–—-]+$/, "")}…`;
}

// In quotation marks, unless the paragraph opens with its own
function quoted(words: string): string {
  return /^["'“‘]/.test(words) ? words : `“${words}”`;
}

// Which chapter of how many, from the toolbar's chapter drop-down (a book
// with one chapter has none): its data-chapter-index and -count, or for
// books opened from a file before 2026-12-01, its list
function chapterPosition(): { index: number; count: number } {
  const menu = document.querySelector<HTMLElement>(".reader-chapter-menu");
  const index = parseInt(menu?.dataset.chapterIndex ?? "", 10);
  const count = parseInt(menu?.dataset.chapterCount ?? "", 10);
  if (index >= 0 && count > index) return { index, count };
  return chapterPositionFromList();
}

function chapterPositionFromList(): { index: number; count: number } {
  const items = [...document.querySelectorAll(".reader-chapter-menu .reader-crumb-menu-list li")];
  const index = items.findIndex(item => item.classList.contains("reader-crumb-menu-current"));
  return items.length > 0 && index >= 0 ? { index, count: items.length } : { index: 0, count: 1 };
}

// A chapter is showing: it has a running head (partials/topbar.html)
function chapterShowing(): boolean {
  return document.querySelector(".reader-running-head") !== null && bookOfChapter(window.location.pathname) !== null;
}

// The place of a paragraph in the chapter showing, from its running head;
// null when no chapter is showing
function placeOf(paragraph: HTMLElement | undefined): BookPlace | null {
  const head = document.querySelector<HTMLElement>(".reader-running-head");
  const book = bookOfChapter(window.location.pathname);
  if (!head || !book || !paragraph) return null;
  return {
    book,
    title: head.querySelector(".reader-running-book")?.textContent?.trim() ?? "",
    author: head.dataset.author ?? "",
    chapter: window.location.pathname,
    chapterTitle: head.dataset.chapter ?? "",
    paragraph: paragraph.id,
    words: openingWords(paragraph),
  };
}

function placeAddress(place: BookPlace): string {
  return `${place.chapter}#${encodeURIComponent(place.paragraph)}`;
}

function samePlace(a: BookPlace, b: BookPlace): boolean {
  return samePath(a.chapter, b.chapter) && a.paragraph === b.paragraph;
}

// ── Recording the reading place ────────────────────────────────────────

// The place is worked out as the reader moves, but stored at most once a
// second (and when the page is hidden or left): scrolling passes many
// paragraphs a second, and each store rewrites every book's place.
const RECORD_DELAY_MS = 1000;
let lastRecorded = "";
const pendingPlaces = new Map<string, BookProgress>();
let pendingTimer: number | undefined;

function recordProgress(): void {
  const reader = window.literatureReader;
  const paragraph = reader?.visibleParagraph();
  const place = placeOf(paragraph);
  if (!reader || !paragraph || !place) return;
  const through = Math.round(partRead(paragraph) * 1000) / 1000;
  const key = `${placeAddress(place)} ${through}`;
  if (key === lastRecorded) return;
  lastRecorded = key;

  const paragraphs = reader.ensureParagraphIds();
  const within = paragraphs.length > 1 ? paragraphs.indexOf(paragraph) / (paragraphs.length - 1) : 0;
  const { index, count } = chapterPosition();
  pendingPlaces.set(place.book, {
    ...place,
    through,
    percent: Math.round(((index + Math.max(0, within)) / count) * 100),
    chapterIndex: index,
    updated: new Date().toISOString(),
  });
  pendingTimer ??= window.setTimeout(flushProgress, RECORD_DELAY_MS);
}

function flushProgress(): void {
  window.clearTimeout(pendingTimer);
  pendingTimer = undefined;
  if (pendingPlaces.size === 0) return;
  const store = readProgress();
  let latest: BookProgress | undefined;
  for (const progress of pendingPlaces.values()) {
    store[progress.book] = progress;
    if (!latest || progress.updated > latest.updated) latest = progress;
  }
  pendingPlaces.clear();
  writeProgress(store);
  // For the home page to reopen (reader-settings.ts)
  if (latest) saveLastLocation(placeAddress(latest));
}

// After a scroll or a page turn: the reading place
let recordPending = false;
function scheduleRecord(): void {
  if (recordPending) return;
  recordPending = true;
  window.requestAnimationFrame(() => {
    recordPending = false;
    recordProgress();
  });
}

// ── Bookmarks, on chapters ─────────────────────────────────────────────

let bookmarkStatus: HTMLElement | undefined;
let bookmarkStatusTimer: number | undefined;

// The bookmarks among the paragraphs on screen
function bookmarksOnScreen(): Bookmark[] {
  const onScreen = new Set((window.literatureReader?.visibleParagraphs() ?? []).map(paragraph => paragraph.id));
  return readBookmarks().filter(mark => samePath(mark.chapter, window.location.pathname) && onScreen.has(mark.paragraph));
}

function announceBookmark(message: string): void {
  if (!bookmarkStatus) return;
  bookmarkStatus.textContent = message;
  window.clearTimeout(bookmarkStatusTimer);
  bookmarkStatusTimer = window.setTimeout(() => { if (bookmarkStatus) bookmarkStatus.textContent = ""; }, 2000);
}

function addBookmark(place: BookPlace): void {
  flushProgress();   // so a place waiting to be stored cannot undo the next lines
  writeBookmarks([...readBookmarks(), { ...place, chapterIndex: chapterPosition().index, added: new Date().toISOString() }]);
  // A bookmark replaces the same place in Continue reading; the next page
  // turn records a new one (recordProgress() skips the place it has
  // already recorded)
  const progress = readProgress()[place.book];
  if (progress && samePlace(progress, place)) forgetProgress(place.book);
  announceBookmark("Bookmark added");
}

function removeBookmarks(marks: Bookmark[]): void {
  writeBookmarks(readBookmarks().filter(mark => !marks.some(other => samePlace(other, mark))));
  announceBookmark(marks.length > 1 ? "Bookmarks removed" : "Bookmark removed");
}

function bookmarksChanged(): void {
  markBookmarks();
}

// A click on a paragraph's bookmark spot (its first-line indent, or the
// inset beside verse; reader-settings.ts): bookmark it, or remove its
// bookmark
function toggleParagraphBookmark(paragraph: HTMLParagraphElement): void {
  const place = placeOf(paragraph);
  if (!place) return;
  const existing = readBookmarks().filter(mark => samePlace(mark, place));
  if (existing.length > 0) removeBookmarks(existing);
  else addBookmark(place);
  bookmarksChanged();
}

// The B key: remove the bookmarks on screen if there are any, otherwise add
// one at the paragraph at the top of the page
function toggleBookmarkOnScreen(): void {
  const marks = bookmarksOnScreen();
  if (marks.length > 0) {
    removeBookmarks(marks);
  } else {
    const place = placeOf(window.literatureReader?.visibleParagraph());
    if (!place) return;
    addBookmark(place);
  }
  bookmarksChanged();
}

// The bookmark spot a point is on, if any. Its area is more than the empty
// span: the whole height of the first line, from a little outside the text
// (further for a mouse than a finger, which also turns pages there) to just
// past the indent. Found by geometry, as page mode cuts off anything that
// reaches outside the text. It comes before the page-turn zones
// (reader-mode.ts).
function bookmarkSpotAt(x: number, y: number, target: EventTarget | null, touch = false): HTMLElement | null {
  const article = document.querySelector<HTMLElement>("body > article");
  if (!article || !(target instanceof Element) || !chapterShowing()) return null;
  const spot = target.closest<HTMLElement>(".reader-bookmark-spot");
  if (spot) return spot;
  // Only the text and the blank space round it: not links, or anything over it
  if (!(article.contains(target) || target.contains(article)) ||
      target.closest("a, button, input, select, textarea, summary, [contenteditable]")) return null;
  const box = article.getBoundingClientRect();
  for (const paragraph of window.literatureReader?.visibleParagraphs() ?? []) {
    const candidate = paragraph.querySelector<HTMLElement>(":scope > .reader-bookmark-spot");
    if (!candidate) continue;
    const rect = candidate.getBoundingClientRect();
    // Not one on a page to either side
    if (rect.right <= box.left || rect.left >= box.right) continue;
    const style = window.getComputedStyle(paragraph);
    const em = parseFloat(style.fontSize);
    const line = parseFloat(style.lineHeight) || em * 1.5;
    if (Math.abs(y - (rect.top + rect.height / 2)) > line / 2) continue;
    const outside = em * (touch ? 0.3 : 0.7);
    const inside = em * 0.3;
    const rtl = style.direction === "rtl";
    if (x >= rect.left - (rtl ? inside : outside) && x <= rect.right + (rtl ? outside : inside)) return candidate;
  }
  return null;
}

// The bookmark cursor and the faint ribbon, anywhere in a spot's area
let hoveredSpot: HTMLElement | null = null;

function hoverBookmarkSpot(spot: HTMLElement | null): void {
  document.documentElement.toggleAttribute("data-reader-bookmark-zone", spot !== null);
  if (spot === hoveredSpot) return;
  hoveredSpot?.classList.remove("reader-spot-hover", "reader-spot-clicked");
  spot?.classList.add("reader-spot-hover");
  hoveredSpot = spot;
}

// The spots' clicks, the B key, and the brief "Bookmark added" message
// (bottom right, literature.css). The paragraphs are replaced when a page
// loads in place, so clicks are matched as they happen.
function initializeBookmarks(): void {
  bookmarkStatus = document.createElement("span");
  bookmarkStatus.className = "reader-bookmark-status";
  bookmarkStatus.setAttribute("role", "status");
  document.body.append(bookmarkStatus);

  // A drag that ends in a spot's area selects text, and is not a click on it
  let pressed: { x: number; y: number } | undefined;
  document.addEventListener("mousedown", (event: MouseEvent) => {
    pressed = { x: event.clientX, y: event.clientY };
  }, { passive: true });

  // The cursor: worked out once a frame, however fast the mouse moves
  let lastMove: MouseEvent | undefined;
  document.addEventListener("mousemove", (event: MouseEvent) => {
    if (!lastMove) {
      window.requestAnimationFrame(() => {
        const move = lastMove!;
        lastMove = undefined;
        hoverBookmarkSpot(bookmarkSpotAt(move.clientX, move.clientY, move.target));
      });
    }
    lastMove = event;
  }, { passive: true });

  document.addEventListener("click", (event: MouseEvent) => {
    if (event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    if (pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 12) return;
    const spot = bookmarkSpotAt(event.clientX, event.clientY, event.target, (event as PointerEvent).pointerType === "touch");
    const paragraph = spot?.parentElement;
    if (!spot || !(paragraph instanceof HTMLParagraphElement)) return;
    event.preventDefault();
    toggleParagraphBookmark(paragraph);
    // No hover hint until the pointer leaves, so a removed bookmark looks
    // removed straight away (hoverBookmarkSpot() takes this off)
    hoverBookmarkSpot(spot);
    spot.classList.add("reader-spot-clicked");
  });

  document.addEventListener("keydown", (event: KeyboardEvent) => {
    if (event.key !== "b" && event.key !== "B") return;
    if (document.documentElement.dataset.readerLetterKeys === "false") return;
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!chapterShowing() || document.querySelector("dialog[open]")) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, textarea, select, [contenteditable]")) return;
    event.preventDefault();
    toggleBookmarkOnScreen();
  });
}

// The bookmarked paragraphs of the chapter showing: their spots show a
// filled ribbon. Only the colour changes, so the pages keep their layout.
function markBookmarks(): void {
  if (!chapterShowing()) return;
  const marked = new Set(readBookmarks()
    .filter(mark => samePath(mark.chapter, window.location.pathname)).map(mark => mark.paragraph));
  for (const paragraph of window.literatureReader?.ensureParagraphIds() ?? []) {
    const bookmarked = marked.has(paragraph.id);
    if (paragraph.classList.contains("reader-bookmarked") === bookmarked) continue;
    paragraph.classList.toggle("reader-bookmarked", bookmarked);
    const spot = paragraph.querySelector<HTMLElement>(":scope > .reader-bookmark-spot");
    if (spot) spot.title = bookmarked ? "Remove this bookmark" : "Bookmark this paragraph";
  }
}

// ── The book's contents page ───────────────────────────────────────────

function showBookProgress(): void {
  const article = document.querySelector<HTMLElement>("body > article");
  const tools = article?.querySelector<HTMLElement>(".reader-book-tools[data-path]");
  const list = article?.querySelector<HTMLElement>(".reader-chapter-list");
  if (!article || !tools || !list) return;
  article.querySelector(".reader-continue")?.remove();
  list.querySelectorAll(".reader-chapter-reading").forEach(item => item.classList.remove("reader-chapter-reading"));
  list.querySelectorAll(".reader-chapter-reading-note").forEach(note => note.remove());

  // Book addresses are stored with their final "/"
  const progress = readingPlaces()[(tools.dataset.path ?? "").replace(/\/?$/, "/")];
  if (!progress) return;

  // The chapter being read, in the list; marked by a bar for the eye and
  // by words for screen readers
  const current = [...list.querySelectorAll<HTMLAnchorElement>("a[href]")]
    .find(link => samePath(new URL(link.href).pathname, progress.chapter));
  if (current) {
    current.closest("li")?.classList.add("reader-chapter-reading");
    const note = document.createElement("span");
    note.className = "reader-visually-hidden reader-chapter-reading-note";
    note.textContent = " (you are reading this chapter)";
    current.append(note);
  }

  const link = document.createElement("a");
  link.className = "reader-continue";
  link.href = placeAddress(progress);
  const text = document.createElement("span");
  text.className = "reader-continue-text";
  // One line each; the spaces between them keep the words apart when the
  // link is read out as one name
  const line = (className: string, content: string): void => {
    const span = document.createElement("span");
    span.className = className;
    span.textContent = content;
    text.append(span, " ");
  };
  line("reader-continue-label", "Continue reading");
  line("reader-continue-where", `${progress.chapterTitle} · ${progress.percent}% through the book`);
  if (progress.words) line("reader-reading-words", quoted(progress.words));
  link.innerHTML = iconMarkup("import_contacts", "md-lit");
  link.append(text);
  list.before(link);
}

// ── For the My books page (my-books.ts) ────────────────────────────────

function siteAddress(path: string): string {
  return new URL(path, window.location.origin).href;
}

// The reading places, less any that are bookmarked: a bookmark replaces
// the same place in Continue reading (and is forgotten from it), until the
// book is read on
function readingPlaces(): ProgressStore {
  const bookmarks = readBookmarks();
  const store = readProgress();
  const bookmarked = Object.values(store).filter(book => bookmarks.some(mark => samePlace(mark, book)));
  if (bookmarked.length > 0) {
    bookmarked.forEach(book => delete store[book.book]);
    writeProgress(store);
  }
  return store;
}

function forgetProgress(book: string): void {
  pendingPlaces.delete(book);
  const store = readProgress();
  delete store[book];
  writeProgress(store);
}

// ── Start ──────────────────────────────────────────────────────────────

function showProgress(): void {
  markBookmarks();
  showBookProgress();
}

function initializeReadingProgress(): void {
  initializeBookmarks();
  // Listeners on the window: pages load in place (page-loader.ts), and
  // recordProgress() checks that a chapter is showing
  window.addEventListener("scroll", scheduleRecord, { passive: true });
  window.addEventListener("resize", scheduleRecord);
  window.addEventListener(READER_PAGE_EVENT, scheduleRecord);
  window.addEventListener(READER_SETTINGS_EVENT, scheduleRecord);
  const leaving = (): void => {
    recordProgress();
    flushProgress();
  };
  window.addEventListener("pagehide", leaving);
  // Phones often close a hidden page without a pagehide
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") leaving();
  });
  window.addEventListener(PAGE_LOADED_EVENT, () => {
    flushProgress();   // the chapter just left, before the new page shows places
    lastRecorded = "";
    scheduleRecord();
    showProgress();
  });
  // Back to a page kept by the browser, or reading in another tab: the
  // places and bookmarks may have changed
  window.addEventListener("pageshow", (event: PageTransitionEvent) => {
    if (event.persisted) showProgress();
  });
  window.addEventListener("storage", (event: StorageEvent) => {
    if (event.key === PROGRESS_KEY || event.key === BOOKMARKS_KEY) showProgress();
  });
  scheduleRecord();
  showProgress();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initializeReadingProgress);
} else {
  initializeReadingProgress();
}

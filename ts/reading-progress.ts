// reading-progress.ts — where the reader is in each book. Compiled output:
// hugo/assets/js/reading-progress.js (bundled after reader-mode.js).
//
// On a chapter, the paragraph being read is recorded for its book: the
// chapter, the paragraph's id and its opening words (a cue to show beside
// the place, and a way to find the paragraph again), and roughly how far
// through the book that is. On the book's contents page this gives a
// "Continue reading" link above the chapter list, and the chapter being
// read is marked in the list; the My books page (content/saved.md) lists
// every book being read. Everything stays in this browser (localStorage),
// like the reader Settings.
"use strict";

const PROGRESS_KEY = "literature.org.readingProgress";
const PROGRESS_WORDS = 80;      // characters of the paragraph kept as a cue
const PROGRESS_LIMIT = 200;     // books remembered; the oldest go first

interface BookProgress {
  book: string;           // the book's address, "/authors/<author>/<book>/"
  title: string;
  author: string;         // as it reads in a sentence, "Bram Stoker"
  chapter: string;        // the chapter's address, without the #paragraph
  chapterTitle: string;
  paragraph: string;      // the paragraph's id
  words: string;          // its opening words
  percent: number;        // roughly how far through the book, 0 to 100
  updated: string;        // ISO date
}

type ProgressStore = { [book: string]: BookProgress };

// ── Storage ────────────────────────────────────────────────────────────

function readProgress(): ProgressStore {
  try {
    const parsed = JSON.parse(localStorage.getItem(PROGRESS_KEY) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (_) {
    return {};
  }
}

function writeProgress(store: ProgressStore): void {
  const books = Object.values(store);
  if (books.length > PROGRESS_LIMIT) {
    books.sort((a, b) => b.updated.localeCompare(a.updated));
    store = Object.fromEntries(books.slice(0, PROGRESS_LIMIT).map(entry => [entry.book, entry]));
  }
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(store));
  } catch (error) {
    console.error("Could not save the reading place in this browser.", error);
  }
}

// ── Recording, on chapters ─────────────────────────────────────────────

// "/authors/<author>/<book>/<chapter>" → "/authors/<author>/<book>/"
function bookOfChapter(pathname: string): string | null {
  const parts = pathname.split("/").filter(Boolean);
  return parts.length >= 4 && parts[0] === "authors" ? `/${parts.slice(0, 3).join("/")}/` : null;
}

// Addresses with and without .html (hugo server, old links) are the same page
function samePath(a: string, b: string): boolean {
  const plain = (path: string): string => path.replace(/\.html$/, "").replace(/\/$/, "");
  return plain(a) === plain(b);
}

// The opening words of a paragraph, cut at a word
function openingWords(paragraph: HTMLElement): string {
  const text = (paragraph.textContent ?? "").replace(/\s+/g, " ").trim();
  if (text.length <= PROGRESS_WORDS) return text;
  const cut = text.slice(0, PROGRESS_WORDS);
  const space = cut.lastIndexOf(" ");
  return `${(space > PROGRESS_WORDS / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.–—-]+$/, "")}…`;
}

// Which chapter of how many, from the toolbar's chapter drop-down (a book
// with one chapter has none)
function chapterPosition(): { index: number; count: number } {
  const items = [...document.querySelectorAll(".reader-chapter-menu .reader-crumb-menu-list li")];
  const index = items.findIndex(item => item.classList.contains("reader-crumb-menu-current"));
  return items.length > 0 && index >= 0 ? { index, count: items.length } : { index: 0, count: 1 };
}

let lastRecorded = "";

function recordProgress(): void {
  const head = document.querySelector<HTMLElement>(".reader-running-head");
  const book = bookOfChapter(window.location.pathname);
  const reader = window.literatureReader;
  if (!head || !book || !reader) return;
  const paragraph = reader.visibleParagraph();
  if (!paragraph) return;

  const chapter = window.location.pathname;
  const key = `${chapter}#${paragraph.id}`;
  if (key === lastRecorded) return;
  lastRecorded = key;

  const paragraphs = reader.ensureParagraphIds();
  const within = paragraphs.length > 1 ? paragraphs.indexOf(paragraph) / (paragraphs.length - 1) : 0;
  const { index, count } = chapterPosition();
  const store = readProgress();
  store[book] = {
    book,
    title: head.querySelector(".reader-running-book")?.textContent?.trim() ?? "",
    author: head.dataset.author ?? "",
    chapter,
    chapterTitle: head.dataset.chapter ?? "",
    paragraph: paragraph.id,
    words: openingWords(paragraph),
    percent: Math.round(((index + Math.max(0, within)) / count) * 100),
    updated: new Date().toISOString(),
  };
  writeProgress(store);
}

let recordPending = false;
function scheduleRecord(): void {
  if (recordPending) return;
  recordPending = true;
  window.requestAnimationFrame(() => {
    recordPending = false;
    recordProgress();
  });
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
  const progress = readProgress()[(tools.dataset.path ?? "").replace(/\/?$/, "/")];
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
  link.href = `${progress.chapter}#${encodeURIComponent(progress.paragraph)}`;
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
  // In quotation marks, unless the paragraph opens with its own
  if (progress.words) {
    line("reader-reading-words", /^["'“‘]/.test(progress.words) ? progress.words : `“${progress.words}”`);
  }
  link.innerHTML = iconMarkup("import_contacts", "md-lit");
  link.append(text);
  list.before(link);
}

// ── The My books page ──────────────────────────────────────────────────

// "Continue reading": every book being read, the most recent first
function showReadingList(): void {
  const container = document.querySelector<HTMLElement>("body > article [data-reading-list]");
  if (!container) return;
  const books = Object.values(readProgress()).sort((a, b) => b.updated.localeCompare(a.updated));
  if (books.length === 0) {
    const empty = document.createElement("p");
    empty.className = "reader-saved-empty";
    empty.textContent = "The books you read appear here, so you can pick up where you left off.";
    container.replaceChildren(empty);
    return;
  }

  const items = document.createElement("ul");
  items.className = "reader-saved-books";
  for (const book of books) {
    const item = document.createElement("li");
    item.className = "reader-saved-book";
    const text = document.createElement("div");
    text.className = "reader-saved-text";
    const span = (className: string, content: string): void => {
      const element = document.createElement("span");
      element.className = className;
      element.textContent = content;
      text.append(element);
    };

    const link = document.createElement("a");
    link.className = "reader-saved-title";
    link.href = `${book.chapter}#${encodeURIComponent(book.paragraph)}`;
    link.textContent = book.title;
    link.title = `${book.title}: continue reading at ${book.chapterTitle}`;   // in full, as the line may be cut short
    text.append(link);
    if (book.author) {
      span("reader-saved-author", book.author);
      text.lastElementChild!.setAttribute("title", book.author);   // in full, as the line may be cut short
    }
    span("reader-saved-details", `${book.chapterTitle} · ${book.percent}% through the book`);
    if (book.words) {
      span("reader-reading-words", /^["'“‘]/.test(book.words) ? book.words : `“${book.words}”`);
    }
    span("reader-saved-details", `Last read ${formatSavedDate(book.updated)}`);

    const actions = document.createElement("div");
    actions.className = "reader-saved-actions";
    const contents = document.createElement("a");
    contents.className = "w3-button reader-book-tool reader-tool-compact";
    contents.href = book.book;
    contents.innerHTML = `${iconMarkup("format_list_numbered", "md-lit")}<span>Chapters</span>`;
    contents.title = `Chapters of ${book.title}`;
    contents.setAttribute("aria-label", `Chapters of ${book.title}`);
    const remove = toolButton("reader-remove-button reader-tool-compact", "delete_outline", "Remove");
    remove.title = `Forget your place in ${book.title}`;
    remove.setAttribute("aria-label", `Remove ${book.title} from Continue reading`);
    remove.addEventListener("click", () => {
      const store = readProgress();
      delete store[book.book];
      writeProgress(store);
      showReadingList();
    });
    const address = (path: string): string => new URL(path, window.location.origin).href;
    actions.append(contents, ...shareTools(book.title, book.author, [
      ["Book", `Share ${book.title}`, address(book.book)],
      ["Place", `Share your place in ${book.title}`, address(link.getAttribute("href")!)],
    ]), remove);
    item.append(text, actions);
    items.append(item);
  }
  container.replaceChildren(items);
}

// ── Start ──────────────────────────────────────────────────────────────

function showProgress(): void {
  showBookProgress();
  showReadingList();
}

function initializeReadingProgress(): void {
  // Listeners on the window: pages load in place (page-loader.ts), and
  // recordProgress() checks that a chapter is showing
  window.addEventListener("scroll", scheduleRecord, { passive: true });
  window.addEventListener(READER_PAGE_EVENT, scheduleRecord);
  window.addEventListener("pagehide", recordProgress);
  window.addEventListener(PAGE_LOADED_EVENT, () => {
    lastRecorded = "";
    scheduleRecord();
    showProgress();
  });
  // Back to a page kept by the browser, or reading in another tab: the
  // places may have moved
  window.addEventListener("pageshow", (event: PageTransitionEvent) => {
    if (event.persisted) showProgress();
  });
  window.addEventListener("storage", (event: StorageEvent) => {
    if (event.key === PROGRESS_KEY) showProgress();
  });
  scheduleRecord();
  showProgress();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initializeReadingProgress);
} else {
  initializeReadingProgress();
}

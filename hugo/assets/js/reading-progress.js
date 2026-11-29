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
// The My books page (content/saved.md) lists every book being read and
// every bookmark. Everything stays in this browser (localStorage), like the
// reader Settings.
"use strict";
const PROGRESS_KEY = "literature.org.readingProgress";
const BOOKMARKS_KEY = "literature.org.bookmarks";
const PROGRESS_WORDS = 80; // characters of a paragraph kept as a cue
const PROGRESS_LIMIT = 200; // books remembered; the oldest go first
const BOOKMARKS_LIMIT = 1000; // bookmarks kept; the oldest go first
// ── Storage ────────────────────────────────────────────────────────────
function readStored(key, fallback) {
    try {
        const parsed = JSON.parse(localStorage.getItem(key) ?? "null");
        return parsed && typeof parsed === "object" && Array.isArray(parsed) === Array.isArray(fallback) ? parsed : fallback;
    }
    catch (_) {
        return fallback;
    }
}
function writeStored(key, value) {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    }
    catch (error) {
        console.error("Could not save the reading place or bookmarks in this browser.", error);
    }
}
function readProgress() {
    return readStored(PROGRESS_KEY, {});
}
function writeProgress(store) {
    const books = Object.values(store);
    if (books.length > PROGRESS_LIMIT) {
        books.sort((a, b) => b.updated.localeCompare(a.updated));
        store = Object.fromEntries(books.slice(0, PROGRESS_LIMIT).map(entry => [entry.book, entry]));
    }
    writeStored(PROGRESS_KEY, store);
}
function readBookmarks() {
    return readStored(BOOKMARKS_KEY, []);
}
function writeBookmarks(bookmarks) {
    if (bookmarks.length > BOOKMARKS_LIMIT) {
        bookmarks = [...bookmarks].sort((a, b) => b.added.localeCompare(a.added)).slice(0, BOOKMARKS_LIMIT);
    }
    writeStored(BOOKMARKS_KEY, bookmarks);
}
// ── The chapter showing ────────────────────────────────────────────────
// "/authors/<author>/<book>/<chapter>" → "/authors/<author>/<book>/"
function bookOfChapter(pathname) {
    const parts = pathname.split("/").filter(Boolean);
    return parts.length >= 4 && parts[0] === "authors" ? `/${parts.slice(0, 3).join("/")}/` : null;
}
// Addresses with and without .html (hugo server, old links) are the same page
function samePath(a, b) {
    const plain = (path) => path.replace(/\.html$/, "").replace(/\/$/, "");
    return plain(a) === plain(b);
}
// The opening words of a paragraph, cut at a word
function openingWords(paragraph) {
    const text = (paragraph.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text.length <= PROGRESS_WORDS)
        return text;
    const cut = text.slice(0, PROGRESS_WORDS);
    const space = cut.lastIndexOf(" ");
    return `${(space > PROGRESS_WORDS / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.–—-]+$/, "")}…`;
}
// In quotation marks, unless the paragraph opens with its own
function quoted(words) {
    return /^["'“‘]/.test(words) ? words : `“${words}”`;
}
// Which chapter of how many, from the toolbar's chapter drop-down (a book
// with one chapter has none)
function chapterPosition() {
    const items = [...document.querySelectorAll(".reader-chapter-menu .reader-crumb-menu-list li")];
    const index = items.findIndex(item => item.classList.contains("reader-crumb-menu-current"));
    return items.length > 0 && index >= 0 ? { index, count: items.length } : { index: 0, count: 1 };
}
// A chapter is showing: it has a running head (partials/topbar.html)
function chapterShowing() {
    return document.querySelector(".reader-running-head") !== null && bookOfChapter(window.location.pathname) !== null;
}
// The place of a paragraph in the chapter showing, from its running head;
// null when no chapter is showing
function placeOf(paragraph) {
    const head = document.querySelector(".reader-running-head");
    const book = bookOfChapter(window.location.pathname);
    if (!head || !book || !paragraph)
        return null;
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
function placeAddress(place) {
    return `${place.chapter}#${encodeURIComponent(place.paragraph)}`;
}
function samePlace(a, b) {
    return samePath(a.chapter, b.chapter) && a.paragraph === b.paragraph;
}
// ── Recording the reading place ────────────────────────────────────────
let lastRecorded = "";
function recordProgress() {
    const reader = window.literatureReader;
    const paragraph = reader?.visibleParagraph();
    const place = placeOf(paragraph);
    if (!reader || !paragraph || !place)
        return;
    const key = placeAddress(place);
    if (key === lastRecorded)
        return;
    lastRecorded = key;
    const paragraphs = reader.ensureParagraphIds();
    const within = paragraphs.length > 1 ? paragraphs.indexOf(paragraph) / (paragraphs.length - 1) : 0;
    const { index, count } = chapterPosition();
    const store = readProgress();
    store[place.book] = {
        ...place,
        percent: Math.round(((index + Math.max(0, within)) / count) * 100),
        chapterIndex: index,
        updated: new Date().toISOString(),
    };
    writeProgress(store);
}
// After a scroll or a page turn: the reading place
let recordPending = false;
function scheduleRecord() {
    if (recordPending)
        return;
    recordPending = true;
    window.requestAnimationFrame(() => {
        recordPending = false;
        recordProgress();
    });
}
// ── Bookmarks, on chapters ─────────────────────────────────────────────
let bookmarkStatus;
let bookmarkStatusTimer;
// The bookmarks among the paragraphs on screen
function bookmarksOnScreen() {
    const onScreen = new Set((window.literatureReader?.visibleParagraphs() ?? []).map(paragraph => paragraph.id));
    return readBookmarks().filter(mark => samePath(mark.chapter, window.location.pathname) && onScreen.has(mark.paragraph));
}
function announceBookmark(message) {
    if (!bookmarkStatus)
        return;
    bookmarkStatus.textContent = message;
    window.clearTimeout(bookmarkStatusTimer);
    bookmarkStatusTimer = window.setTimeout(() => { if (bookmarkStatus)
        bookmarkStatus.textContent = ""; }, 2000);
}
function addBookmark(place) {
    writeBookmarks([...readBookmarks(), { ...place, chapterIndex: chapterPosition().index, added: new Date().toISOString() }]);
    // A bookmark replaces the same place in Continue reading; the next page
    // turn records a new one (recordProgress() skips the place it has
    // already recorded)
    const progress = readProgress()[place.book];
    if (progress && samePlace(progress, place))
        forgetProgress(place.book);
    announceBookmark("Bookmark added");
}
function removeBookmarks(marks) {
    writeBookmarks(readBookmarks().filter(mark => !marks.some(other => samePlace(other, mark))));
    announceBookmark(marks.length > 1 ? "Bookmarks removed" : "Bookmark removed");
}
function bookmarksChanged() {
    markBookmarks();
    showBookmarkList();
}
// A click on a paragraph's bookmark spot (its first-line indent, or the
// inset beside verse; reader-settings.ts): bookmark it, or remove its
// bookmark
function toggleParagraphBookmark(paragraph) {
    const place = placeOf(paragraph);
    if (!place)
        return;
    const existing = readBookmarks().filter(mark => samePlace(mark, place));
    if (existing.length > 0)
        removeBookmarks(existing);
    else
        addBookmark(place);
    bookmarksChanged();
}
// The B key: remove the bookmarks on screen if there are any, otherwise add
// one at the paragraph at the top of the page
function toggleBookmarkOnScreen() {
    const marks = bookmarksOnScreen();
    if (marks.length > 0) {
        removeBookmarks(marks);
    }
    else {
        const place = placeOf(window.literatureReader?.visibleParagraph());
        if (!place)
            return;
        addBookmark(place);
    }
    bookmarksChanged();
}
// The spots' clicks, the B key, and the brief "Bookmark added" message
// (bottom right, literature.css). The paragraphs are replaced when a page
// loads in place, so clicks are matched as they happen.
function initializeBookmarks() {
    bookmarkStatus = document.createElement("span");
    bookmarkStatus.className = "reader-bookmark-status";
    bookmarkStatus.setAttribute("role", "status");
    document.body.append(bookmarkStatus);
    document.addEventListener("click", (event) => {
        const spot = event.target instanceof Element ? event.target.closest(".reader-bookmark-spot") : null;
        const paragraph = spot?.parentElement;
        if (!spot || !(paragraph instanceof HTMLParagraphElement))
            return;
        event.preventDefault();
        toggleParagraphBookmark(paragraph);
        // No hover hint until the pointer leaves, so a removed bookmark looks
        // removed straight away
        spot.classList.add("reader-spot-clicked");
        spot.addEventListener("mouseleave", () => spot.classList.remove("reader-spot-clicked"), { once: true });
    });
    document.addEventListener("keydown", (event) => {
        if (event.key !== "b" && event.key !== "B")
            return;
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey)
            return;
        if (!chapterShowing() || document.querySelector("dialog[open]"))
            return;
        const target = event.target;
        if (target?.closest("input, textarea, select, [contenteditable]"))
            return;
        event.preventDefault();
        toggleBookmarkOnScreen();
    });
}
// The bookmarked paragraphs of the chapter showing: their spots show a
// filled ribbon. Only the colour changes, so the pages keep their layout.
function markBookmarks() {
    if (!chapterShowing())
        return;
    const marked = new Set(readBookmarks()
        .filter(mark => samePath(mark.chapter, window.location.pathname)).map(mark => mark.paragraph));
    for (const paragraph of window.literatureReader?.ensureParagraphIds() ?? []) {
        const bookmarked = marked.has(paragraph.id);
        if (paragraph.classList.contains("reader-bookmarked") === bookmarked)
            continue;
        paragraph.classList.toggle("reader-bookmarked", bookmarked);
        const spot = paragraph.querySelector(":scope > .reader-bookmark-spot");
        if (spot)
            spot.title = bookmarked ? "Remove this bookmark" : "Bookmark this paragraph";
    }
}
// ── The book's contents page ───────────────────────────────────────────
function showBookProgress() {
    const article = document.querySelector("body > article");
    const tools = article?.querySelector(".reader-book-tools[data-path]");
    const list = article?.querySelector(".reader-chapter-list");
    if (!article || !tools || !list)
        return;
    article.querySelector(".reader-continue")?.remove();
    list.querySelectorAll(".reader-chapter-reading").forEach(item => item.classList.remove("reader-chapter-reading"));
    list.querySelectorAll(".reader-chapter-reading-note").forEach(note => note.remove());
    // Book addresses are stored with their final "/"
    const progress = readingPlaces()[(tools.dataset.path ?? "").replace(/\/?$/, "/")];
    if (!progress)
        return;
    // The chapter being read, in the list; marked by a bar for the eye and
    // by words for screen readers
    const current = [...list.querySelectorAll("a[href]")]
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
    const line = (className, content) => {
        const span = document.createElement("span");
        span.className = className;
        span.textContent = content;
        text.append(span, " ");
    };
    line("reader-continue-label", "Continue reading");
    line("reader-continue-where", `${progress.chapterTitle} · ${progress.percent}% through the book`);
    if (progress.words)
        line("reader-reading-words", quoted(progress.words));
    link.innerHTML = iconMarkup("import_contacts", "md-lit");
    link.append(text);
    list.before(link);
}
// ── The My books page ──────────────────────────────────────────────────
// An entry in a list: the book's title (a link) and author on one line,
// lines of detail, one line each, and buttons underneath (offline.ts,
// entryHeading())
function listEntry(href, label, linkTitle, author) {
    const item = document.createElement("li");
    item.className = "reader-saved-book";
    const text = document.createElement("div");
    text.className = "reader-saved-text";
    const link = document.createElement("a");
    link.className = "reader-saved-title";
    link.href = href;
    link.textContent = label;
    link.title = linkTitle;
    text.append(entryHeading(link, author));
    const actions = document.createElement("div");
    actions.className = "reader-saved-actions";
    item.append(text, actions);
    const line = (className, content) => {
        const span = document.createElement("span");
        span.className = className;
        span.textContent = content;
        text.append(span);
    };
    return { item, line, actions };
}
function removeButton(label, description, remove) {
    const button = toolButton("reader-remove-button reader-tool-compact", "delete_outline", "Remove");
    button.title = label;
    button.setAttribute("aria-label", description);
    button.addEventListener("click", remove);
    return button;
}
function emptyNote(text) {
    const note = document.createElement("p");
    note.className = "reader-saved-empty";
    note.textContent = text;
    return note;
}
function siteAddress(path) {
    return new URL(path, window.location.origin).href;
}
// The reading places, less any that are bookmarked: a bookmark replaces
// the same place in Continue reading (and is forgotten from it), until the
// book is read on
function readingPlaces() {
    const bookmarks = readBookmarks();
    const store = readProgress();
    const bookmarked = Object.values(store).filter(book => bookmarks.some(mark => samePlace(mark, book)));
    if (bookmarked.length > 0) {
        bookmarked.forEach(book => delete store[book.book]);
        writeProgress(store);
    }
    return store;
}
function forgetProgress(book) {
    const store = readProgress();
    delete store[book];
    writeProgress(store);
}
// Bookmark for an entry in Continue reading: the place becomes a bookmark
// and the book leaves Continue reading, until it is read again. Focus moves
// to the new bookmark, as the button has gone.
function bookmarkPlaceButton(book) {
    const button = toolButton("reader-bookmark-tool reader-tool-compact", "bookmark_border", "Bookmark");
    button.title = `Bookmark your place in ${book.title} and remove it from Continue reading`;
    button.setAttribute("aria-label", `Move your place in ${book.title} to Bookmarks`);
    button.addEventListener("click", () => {
        const { percent: _percent, updated: _updated, chapterIndex, ...place } = book;
        const bookmarks = readBookmarks();
        if (!bookmarks.some(mark => samePlace(mark, place))) {
            writeBookmarks([...bookmarks, { ...place, chapterIndex: chapterIndex ?? 0, added: new Date().toISOString() }]);
        }
        forgetProgress(book.book);
        showReadingList();
        showBookmarkList();
        const address = placeAddress(place);
        [...document.querySelectorAll("[data-bookmark-list] a.reader-saved-title")]
            .find(link => link.getAttribute("href") === address)?.focus();
    });
    return button;
}
// An entry for a place in a book, the same in Continue reading and
// Bookmarks: the book's title (to the place) and author, where in the book,
// the paragraph's opening words; then Chapters, Share: Book | Place, any
// other buttons, Remove, and when
function placeEntry(place, where, when, linkTitle, placeLabel, extra, remove) {
    const { item, line, actions } = listEntry(placeAddress(place), place.title, linkTitle, place.author);
    line("reader-saved-details", where);
    if (place.words)
        line("reader-reading-words", quoted(place.words));
    const contents = document.createElement("a");
    contents.className = "reader-button reader-book-tool reader-tool-compact";
    contents.href = place.book;
    contents.innerHTML = `${iconMarkup("format_list_numbered", "md-lit")}<span>Chapters</span>`;
    contents.title = `Chapters of ${place.title}`;
    contents.setAttribute("aria-label", `Chapters of ${place.title}`);
    actions.append(contents, ...shareTools(place.title, place.author, [
        ["Book", `Share ${place.title}`, siteAddress(place.book)],
        ["Place", placeLabel, siteAddress(placeAddress(place))],
    ]), ...extra, remove, entryWhen(when));
    return item;
}
function placeList(items) {
    const list = document.createElement("ul");
    list.className = "reader-saved-books";
    list.append(...items);
    return list;
}
// "Continue reading": every book being read, the most recent first
function showReadingList() {
    const container = document.querySelector("body > article [data-reading-list]");
    if (!container)
        return;
    const books = Object.values(readingPlaces()).sort((a, b) => b.updated.localeCompare(a.updated));
    if (books.length === 0) {
        container.replaceChildren(emptyNote("The books you read appear here, so you can pick up where you left off."));
        return;
    }
    container.replaceChildren(placeList(books.map(book => placeEntry(book, `${book.chapterTitle} · ${book.percent}% read`, `Read ${formatSavedDate(book.updated)}`, `${book.title}: continue reading at ${book.chapterTitle}`, `Share your place in ${book.title}`, [bookmarkPlaceButton(book)], removeButton(`Forget your place in ${book.title}`, `Remove ${book.title} from Continue reading`, () => {
        forgetProgress(book.book);
        showReadingList();
    })))));
}
// "Bookmarks": the book bookmarked most recently first, and each book's
// bookmarks in reading order
function showBookmarkList() {
    const container = document.querySelector("body > article [data-bookmark-list]");
    if (!container)
        return;
    const bookmarks = readBookmarks();
    if (bookmarks.length === 0) {
        container.replaceChildren(emptyNote("Bookmarks you add while reading appear here. To add one, click or tap the indent at the start of a paragraph, or press B."));
        return;
    }
    const latest = new Map(); // book → when it was last bookmarked
    for (const mark of bookmarks) {
        if ((latest.get(mark.book) ?? "") < mark.added)
            latest.set(mark.book, mark.added);
    }
    const paragraphNumber = (mark) => parseInt(mark.paragraph.replace(/\D+/g, ""), 10) || 0;
    const ordered = [...bookmarks].sort((a, b) => latest.get(b.book).localeCompare(latest.get(a.book)) || a.book.localeCompare(b.book) ||
        a.chapterIndex - b.chapterIndex || paragraphNumber(a) - paragraphNumber(b));
    container.replaceChildren(placeList(ordered.map(mark => placeEntry(mark, mark.chapterTitle, `Added ${formatSavedDate(mark.added)}`, `${mark.title}: ${mark.chapterTitle}`, `Share this bookmark in ${mark.title}`, [], removeButton(`Remove this bookmark in ${mark.title}`, `Remove this bookmark in ${mark.title}, ${mark.chapterTitle}`, () => {
        writeBookmarks(readBookmarks().filter(other => !samePlace(other, mark)));
        showBookmarkList();
    })))));
}
// ── Start ──────────────────────────────────────────────────────────────
function showProgress() {
    markBookmarks();
    showBookProgress();
    showReadingList();
    showBookmarkList();
}
function initializeReadingProgress() {
    initializeBookmarks();
    // Listeners on the window: pages load in place (page-loader.ts), and
    // recordProgress() checks that a chapter is showing
    window.addEventListener("scroll", scheduleRecord, { passive: true });
    window.addEventListener("resize", scheduleRecord);
    window.addEventListener(READER_PAGE_EVENT, scheduleRecord);
    window.addEventListener(READER_SETTINGS_EVENT, scheduleRecord);
    window.addEventListener("pagehide", recordProgress);
    window.addEventListener(PAGE_LOADED_EVENT, () => {
        lastRecorded = "";
        scheduleRecord();
        showProgress();
    });
    // Back to a page kept by the browser, or reading in another tab: the
    // places and bookmarks may have changed
    window.addEventListener("pageshow", (event) => {
        if (event.persisted)
            showProgress();
    });
    window.addEventListener("storage", (event) => {
        if (event.key === PROGRESS_KEY || event.key === BOOKMARKS_KEY)
            showProgress();
    });
    scheduleRecord();
    showProgress();
}
if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initializeReadingProgress);
}
else {
    initializeReadingProgress();
}

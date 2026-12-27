// my-books.ts — the My books page (/saved/, content/saved.md): one list of
// every book the reader has something of, whatever it is. Compiled output:
// hugo/assets/js/my-books.js, which is not in the bundle: the My books page
// names it itself, and loaders.ts loads it when that page loads in place.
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
// this browser. Opening a file ("Open a book file…", or a file dropped on
// any page but a chapter or shared to the installed app, which arrive here
// as ?import=shared) is loaders.ts's, with import.ts.
"use strict";
// What a row's icon means, for its tooltip and for screen readers
const SHELF_KINDS = {
    reading: { icon: "import_contacts", label: "Where you are reading" },
    bookmark: { icon: "bookmark", label: "Bookmark" },
    saved: { icon: "offline_pin", label: "Saved for offline reading" },
    local: { icon: "upload_file", label: "Your file" },
};
// A book's address, with its final "/", from any address of it
function shelfPath(address) {
    return `${plainPath(new URL(address, window.location.origin).pathname)}/`;
}
// Books opened before their details had a cache of their own kept them
// with their pages, where finding them meant listing every page and picture
// of every book: moved, once
const LOCAL_BOOKS_MOVED = "/local/moved";
async function moveLocalBookRecords(records) {
    if (await records.match(LOCAL_BOOKS_MOVED))
        return;
    const pages = await caches.open(LOCAL_CACHE_NAME);
    for (const key of await pages.keys()) {
        if (!key.url.endsWith("/book.json"))
            continue;
        const response = await pages.match(key);
        if (response)
            await records.put(key, response);
        await pages.delete(key);
    }
    await records.put(LOCAL_BOOKS_MOVED, new Response(""));
}
// The books opened from the reader's own files (import.ts)
async function localBooks() {
    if (!offlineSupported())
        return [];
    const records = await caches.open(LOCAL_BOOKS_CACHE_NAME);
    await moveLocalBookRecords(records);
    const cache = await caches.open(LOCAL_CACHE_NAME);
    const books = [];
    for (const key of await records.keys()) {
        if (!key.url.endsWith("/book.json"))
            continue;
        try {
            const response = await records.match(key);
            if (!response)
                continue;
            const record = await response.json();
            // Books opened before sizes were kept: measured once, and kept
            if (typeof record.size !== "number") {
                record.size = 0;
                for (const address of record.pages)
                    record.size += (await (await cache.match(address))?.blob())?.size ?? 0;
                await records.put(key, new Response(JSON.stringify(record), { headers: { "Content-Type": "application/json" } }));
            }
            books.push(record);
        }
        catch (error) {
            console.error("Could not read an opened book's details.", error);
        }
    }
    return books;
}
// "840 KB", "3.2 MB"
function formatSize(bytes) {
    return bytes < 1048576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
}
// A book from the reader's file goes, and with it the place and bookmarks
// in it, which would lead nowhere
async function removeLocalBook(record) {
    await (await caches.open(LOCAL_BOOKS_CACHE_NAME)).delete(`${record.url}book.json`);
    const cache = await caches.open(LOCAL_CACHE_NAME);
    await Promise.all(record.pages.map(address => cache.delete(address)));
    forgetProgress(record.url);
    writeBookmarks(readBookmarks().filter(mark => shelfPath(mark.book) !== record.url));
}
// Every book with a reading place, bookmarks, a saved copy, or from a file
async function shelfBooks() {
    const books = new Map();
    const book = (path, title, author, when) => {
        let entry = books.get(path);
        if (!entry) {
            entry = { path, title, author, bookmarks: [], latest: "" };
            books.set(path, entry);
        }
        if (when > entry.latest)
            entry.latest = when;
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
    }
    catch (error) {
        console.error("Could not list the saved books.", error);
    }
    try {
        for (const local of await localBooks()) {
            const entry = book(local.url, local.title, local.author, local.imported);
            entry.title = local.title;
            entry.author = local.author;
            entry.local = local;
        }
    }
    catch (error) {
        console.error("Could not list the opened books.", error);
    }
    const paragraphNumber = (mark) => parseInt(mark.paragraph.replace(/\D+/g, ""), 10) || 0;
    for (const entry of books.values()) {
        entry.bookmarks.sort((a, b) => a.chapterIndex - b.chapterIndex || paragraphNumber(a) - paragraphNumber(b));
    }
    return [...books.values()].sort((a, b) => b.latest.localeCompare(a.latest) || a.title.localeCompare(b.title));
}
// ── Pieces of a card ───────────────────────────────────────────────────
// "29 Nov", or "29 Nov 2025" in another year
function shortDate(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime()))
        return iso.slice(0, 10);
    const options = { day: "numeric", month: "short" };
    if (date.getFullYear() !== new Date().getFullYear())
        options.year = "numeric";
    return date.toLocaleDateString("en-GB", options);
}
// A small button in a row: its icon only, its name on hover and for
// screen readers
function rowButton(icon, description, action) {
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
function shelfRow(kind, text, href, words, when, whenLabel, buttons) {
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
    if (line instanceof HTMLAnchorElement && href)
        line.href = href;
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
        quote.setAttribute("dir", "auto"); // a book's words may read right to left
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
function readingRow(book, place, share) {
    return shelfRow("reading", `${place.chapterTitle} · ${place.percent}% read`, placeAddress(place), place.words, place.updated, "Read", [
        rowButton("bookmark_border", `Bookmark your place in ${book.title}`, () => {
            const { percent: _percent, updated: _updated, through: _through, chapterIndex, ...where } = place;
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
function bookmarkRow(book, mark, share) {
    return shelfRow("bookmark", mark.chapterTitle, placeAddress(mark), mark.words, mark.added, "Added", [
        ...(book.local ? [] : [rowButton("share", `Share this bookmark in ${book.title}, ${mark.chapterTitle}`, () => share(siteAddress(placeAddress(mark))))]),
        rowButton("delete_outline", `Remove this bookmark in ${book.title}, ${mark.chapterTitle}`, () => {
            writeBookmarks(readBookmarks().filter(other => !samePlace(other, mark)));
            void showMyBooks();
        }),
    ]);
}
function savedRow(book, saved) {
    const epub = rowButton("file_download", `Download ${book.title} as an EPUB file`, async () => {
        epub.disabled = true;
        try {
            await loadScript("epub");
            await downloadEpub(saved, () => undefined);
        }
        catch (error) {
            console.error("Could not make the EPUB.", error);
        }
        finally {
            epub.disabled = false;
        }
    });
    return shelfRow("saved", `Saved offline · ${plural(saved.chapters.length, "chapter")}`, null, "", saved.saved, "Saved", [
        epub,
        rowButton("delete_outline", `Remove ${book.title} from this browser`, async () => {
            await removeBook(saved.url);
            void showMyBooks();
        }),
    ]);
}
function localRow(book, local) {
    return shelfRow("local", `${local.format} file · ${plural(local.chapters.length, "chapter")} · ${formatSize(local.size)} · ${local.fileName}`, null, "", local.imported, "Opened", [
        rowButton("delete_outline", `Remove ${book.title}, your place and bookmarks in it, from this browser`, async () => {
            await removeLocalBook(local);
            void showMyBooks();
        }),
    ]);
}
// grouped: under its author's name (shelfGroups()), so the card leaves it out
function shelfCard(book, grouped = false) {
    const card = document.createElement("li");
    card.className = "reader-saved-book reader-shelf-book";
    // The title goes to the reading place when there is one
    const link = document.createElement("a");
    link.className = "reader-saved-title";
    link.href = book.reading ? placeAddress(book.reading) : book.path;
    link.textContent = book.title;
    if (book.local)
        link.setAttribute("dir", "auto");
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
    const share = (url) => {
        void shareAddress(url, book.author ? `${book.title} by ${book.author}` : book.title, status);
    };
    const rows = document.createElement("ul");
    rows.className = "reader-shelf-rows";
    if (book.reading)
        rows.append(readingRow(book, book.reading, share));
    rows.append(...book.bookmarks.map(mark => bookmarkRow(book, mark, share)));
    if (book.saved)
        rows.append(savedRow(book, book.saved));
    if (book.local)
        rows.append(localRow(book, book.local));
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
    if (book.local)
        actions.append(contents);
    else
        actions.append(contents, shareBook, status);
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
function shelfSort() {
    try {
        return localStorage.getItem(SHELF_SORT_KEY) === "recent" ? "recent" : "author";
    }
    catch (_) {
        return "author";
    }
}
// "Bram Stoker" → "stoker bram stoker": the surname first, then the name in
// full. The first of several authors ("A and B", "A & B"); "Jr." and the
// like are not surnames. A saved book knows its author's surname
// ("Stoker, Bram").
function authorSortKey(book) {
    const fileAs = book.saved?.authorFileAs;
    if (fileAs && fileAs.includes(","))
        return `${fileAs.toLowerCase()} ${book.author.toLowerCase()}`;
    const first = book.author.split(/\s+(?:and|&)\s+|;|,\s+(?=\p{Lu})/u)[0] ?? "";
    const words = first.replace(/[.,]/g, " ").split(/\s+/).filter(Boolean)
        .filter((word, index, all) => index === 0 || !/^(jr|sr|[ivx]+)$/i.test(word) || index < all.length - 1);
    return `${(words[words.length - 1] ?? "").toLowerCase()} ${book.author.toLowerCase()}`;
}
// Titles without "The", "A" or "An" at the start
function titleSortKey(title) {
    return title.toLowerCase().replace(/^(the|a|an)\s+/, "");
}
function sortShelf(books, sort) {
    if (sort === "recent")
        return books; // as shelfBooks() gives them
    const named = books.filter(book => book.author.trim());
    const unnamed = books.filter(book => !book.author.trim());
    const byTitle = (a, b) => titleSortKey(a.title).localeCompare(titleSortKey(b.title));
    named.sort((a, b) => authorSortKey(a).localeCompare(authorSortKey(b)) || byTitle(a, b));
    return [...named, ...unnamed.sort(byTitle)];
}
// The drop-down above the list (content/saved.md): shown when there are
// books to sort
function initializeShelfSort() {
    const select = document.querySelector("body > article [data-shelf-sort] select");
    if (!select || select.dataset.ready)
        return;
    select.dataset.ready = "true";
    select.value = shelfSort();
    select.addEventListener("change", () => {
        try {
            localStorage.setItem(SHELF_SORT_KEY, select.value);
        }
        catch (_) { /* this page only */ }
        void showMyBooks();
    });
}
// "Bram Stoker", "bram  stoker" and "J. R. R. Tolkien" / "J.R.R. Tolkien"
// are one author
function authorKey(author) {
    return author.toLowerCase().replace(/[.\s]+/g, " ").trim();
}
function shelfGroups(books) {
    const groups = [];
    const byAuthor = new Map();
    for (const book of books) {
        const key = authorKey(book.author);
        const group = key ? byAuthor.get(key) : undefined;
        if (group) {
            group.push(book);
        }
        else {
            const created = [book];
            if (key)
                byAuthor.set(key, created);
            groups.push(created);
        }
    }
    return groups;
}
function authorGroup(books) {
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
    }
    else {
        name.textContent = books[0].author;
    }
    if (books.some(book => book.local))
        name.setAttribute("dir", "auto");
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
async function showMyBooks(focusAfter) {
    refreshInfoShelves();
    const page = document.querySelector("body > article [data-saved-books]");
    if (!page)
        return;
    // Served by sw.ts offline for the home page, and for a page that was
    // never saved
    const path = window.location.pathname;
    const atHome = path === "/" || path === "/index.html";
    const offlineNote = page.querySelector(".reader-saved-offline");
    const homeNote = page.querySelector(".reader-saved-offline-home");
    if (offlineNote)
        offlineNote.hidden = path === SAVED_BOOKS_PATH || atHome;
    if (homeNote)
        homeNote.hidden = !atHome;
    const container = page.querySelector("[data-my-books]");
    if (!container)
        return;
    const showing = ++shelfShowing;
    const select = page.querySelector("[data-shelf-sort] select");
    const sort = select?.value === "recent" ? "recent" : select ? "author" : shelfSort();
    const books = sortShelf(await shelfBooks(), sort);
    if (showing !== shelfShowing)
        return; // a newer listing has started
    const sortBox = page.querySelector("[data-shelf-sort]");
    if (sortBox)
        sortBox.hidden = books.length < 2;
    const parts = [];
    if (books.length === 0) {
        const empty = document.createElement("p");
        empty.className = "reader-saved-empty";
        empty.textContent = "The books you read, bookmark or save appear here.";
        parts.push(empty);
    }
    else {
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
    }
    else {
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
        }
        catch (_) { /* noop */ }
    }
    if (showing !== shelfShowing)
        return;
    container.replaceChildren(...parts);
    if (focusAfter)
        container.querySelector(focusAfter)?.focus();
}
// ── In the Info dialog (partials/info-book.html, info-author.html) ─────
// A book's info lists the reader's bookmarks in that book, and nothing
// else. An author's page lists their books here, each with the reader's
// place, bookmarks and downloaded copy. Plain text, as the rest of the
// dialog; filled when the dialog
// opens (hugo-nav.ts), and again when this list changes (showMyBooks()).
const infoTokens = new WeakMap();
async function fillInfoShelf(box) {
    const bookPath = box.dataset.shelfBook;
    const authorPath = box.dataset.shelfAuthor;
    const content = box.querySelector("[data-shelf-content]");
    if (!content || (!bookPath && !authorPath))
        return;
    // Each box has its own token: a newer fill of this box supersedes it
    const token = (infoTokens.get(box) ?? 0) + 1;
    infoTokens.set(box, token);
    const all = await shelfBooks();
    if (infoTokens.get(box) !== token || !box.isConnected)
        return;
    const books = all.filter(book => bookPath ? book.path === bookPath : book.path.startsWith(authorPath ?? ""));
    if (bookPath) {
        // This book's bookmarks only, in reading order
        const marks = books[0]?.bookmarks ?? [];
        content.replaceChildren(...(marks.length > 0 ? [infoList(marks.map(mark => infoItem("", mark.chapterTitle, placeAddress(mark), mark.words, mark.added)))] : []));
    }
    else {
        content.replaceChildren(...sortShelf(books, "author").map(infoBook));
    }
    box.hidden = content.childElementCount === 0;
}
// The plain lists of the Info dialog (ts/hugo-nav.ts's dialog styles)
function infoList(items) {
    const list = document.createElement("ul");
    list.className = "reader-info-marks";
    list.append(...items.map(item => {
        const li = document.createElement("li");
        li.append(item);
        return li;
    }));
    return list;
}
// One line of a list: an optional kind ("Bookmark"), the text (a link when
// there is an address), its date, and the words it starts with
function infoItem(kind, text, href, words, when) {
    const item = document.createElement("div");
    item.className = "reader-info-mark";
    const line = document.createElement("div");
    line.className = "reader-info-mark-line";
    if (kind) {
        const label = document.createElement("span");
        label.className = "reader-info-mark-kind";
        label.textContent = kind;
        line.append(label);
    }
    const body = href ? document.createElement("a") : document.createElement("span");
    if (href)
        body.href = href;
    body.textContent = text;
    const date = document.createElement("span");
    date.className = "reader-info-mark-when";
    date.textContent = shortDate(when);
    line.append(body, date);
    item.append(line);
    if (words) {
        const quote = document.createElement("div");
        quote.className = "reader-info-mark-words";
        quote.textContent = quoted(words);
        quote.setAttribute("dir", "auto");
        item.append(quote);
    }
    return item;
}
// An author's book in their popup: its title, then the reader's place in
// it, its bookmarks, and whether it is downloaded
function infoBook(book) {
    const section = document.createElement("div");
    section.className = "reader-info-shelf-book";
    const title = document.createElement("p");
    title.className = "reader-info-shelf-book-title";
    const link = document.createElement("a");
    link.href = book.path;
    link.textContent = book.title;
    title.append(link);
    const items = [];
    if (book.reading) {
        const place = book.reading;
        items.push(infoItem("Reading", `${place.chapterTitle} · ${place.percent}% read`, placeAddress(place), place.words, place.updated));
    }
    for (const mark of book.bookmarks)
        items.push(infoItem("Bookmark", mark.chapterTitle, placeAddress(mark), mark.words, mark.added));
    if (book.saved)
        items.push(infoItem("Downloaded", "For reading offline", null, "", book.saved.saved));
    section.append(title);
    if (items.length > 0)
        section.append(infoList(items));
    return section;
}
// The open dialog's lists follow the reader's places, bookmarks and saved
// books, however they change
function refreshInfoShelves() {
    for (const box of document.querySelectorAll("[data-shelf-book], [data-shelf-author]")) {
        if (box.closest("dialog")?.open)
            void fillInfoShelf(box);
    }
}
// ── Opening book files ─────────────────────────────────────────────────
// "Open a book file…" (loaders.ts opens them); ready once per page
function initializeImport() {
    const page = document.querySelector("body > article [data-saved-books]");
    const box = page?.querySelector("[data-import]");
    if (!page || !box || box.dataset.ready)
        return;
    box.dataset.ready = "true";
    if (!importSupported())
        return;
    box.hidden = false;
    const status = box.querySelector(".reader-import-status");
    if (status)
        status.textContent = bookFilesMessage;
    const input = box.querySelector("input[type=file]");
    box.querySelector("button")?.addEventListener("click", () => input?.click());
    input?.addEventListener("change", () => {
        openChosenFiles(input.files);
        input.value = "";
    });
    // Files shared to the installed app or dropped on another page, waiting
    // in the inbox (sw.ts, loaders.ts)
    const address = new URL(window.location.href);
    if (address.searchParams.get("import") === "shared") {
        address.searchParams.delete("import");
        history.replaceState(history.state, "", address.pathname + address.search + address.hash);
        void openBookFiles(report => window.literatureImport.importInbox(report));
    }
    else {
        prepareImport();
    }
}
// Readers who come here may open a file, perhaps offline later: the script
// that opens them and the shell of their pages are fetched (and so kept by
// the service worker) once the page is settled
function prepareImport() {
    const fetchQuietly = () => {
        const script = document.documentElement.dataset.importScript;
        if (script)
            void fetch(script).catch(() => undefined);
        void fetch(LOCAL_TEMPLATE_PATH, { credentials: "same-origin" }).catch(() => undefined);
    };
    if (typeof window.requestIdleCallback === "function")
        window.requestIdleCallback(fetchQuietly, { timeout: 5000 });
    else
        window.setTimeout(fetchQuietly, 2000);
}
function initializeMyBooks() {
    window.literatureShelf = {
        show: () => { void showMyBooks(); },
        fillInfo: (box) => { void fillInfoShelf(box); },
    };
    window.addEventListener(PAGE_LOADED_EVENT, () => {
        initializeShelfSort();
        initializeImport();
        void showMyBooks();
    });
    // Back to a page kept by the browser, or reading in another tab
    window.addEventListener("pageshow", (event) => {
        if (event.persisted)
            void showMyBooks();
    });
    window.addEventListener("storage", (event) => {
        if (event.key === PROGRESS_KEY || event.key === BOOKMARKS_KEY)
            void showMyBooks();
    });
    initializeShelfSort();
    initializeImport();
    void showMyBooks();
}
if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initializeMyBooks);
}
else {
    initializeMyBooks();
}

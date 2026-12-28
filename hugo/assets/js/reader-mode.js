// reader-mode.ts — page mode for chapter pages, and full screen on every
// page. Compiled output: hugo/assets/js/reader-mode.js
//
// Pages can be loaded in place (page-loader.ts): activatePage() sets up
// whatever page the document now shows. In page mode the chapter article becomes a fixed box below the toolbar and
// CSS columns flow the text into page-width columns (two per screen in book
// mode). Turning a page moves the box sideways by one screen, so pages always
// break between lines. Settings come from reader-settings.js, which must be
// loaded first.
"use strict";
// ── Constants ──────────────────────────────────────────────────────────
const OPEN_AT_END_KEY = "literature.org.openAtEnd";
const FULLSCREEN_KEY = "literature.org.fullscreen"; // per tab; kept for good in the installed app
const MARGIN_ZONE = 0.1; // fraction of the text width that turns the page on a click or tap
const MARGIN_ZONE_MAX = 80; // px, so the zones stay narrow on wide screens
const PAGE_TURN_MS = 180; // page-turn slide-and-fade duration
const PAGE_TURN_SHIFT = 16; // px the new page slides in from
const TAP_MAX_TIME = 300; // ms a tap may last
const TAP_MAX_MOVE = 12; // px a tap may move
const TOUCH_GUARD_MS = 700; // ms after a tap turn in which mouse events are ignored
const SWIPE_DISTANCE = 50; // px
const SWIPE_MAX_TIME = 800; // ms
const WHEEL_THRESHOLD = 40; // accumulated wheel delta per page turn
const WHEEL_COOLDOWN = 350; // ms between wheel page turns
const RESUME_GRACE_MS = 1000; // ms after a return in which a lost full screen is the system's doing
// ── State ──────────────────────────────────────────────────────────────
let pagedActive = false;
let currentPage = 0; // 0-based
let pageCount = 1;
// The paragraph fragment at the top of the current page, so relayouts
// (font size, width, window size) keep the reader at the same text.
let pageAnchor;
let pageFraction = 0;
let realignTimer;
// ── Layout ─────────────────────────────────────────────────────────────
function pagedArticle() {
    return document.querySelector("article.reader-content");
}
// Page mode is for a book's chapters (the site's, or from the reader's own
// file), which have a running head; My books, Help, Contact and the like
// share the text layout but always scroll
function wantsPaged() {
    const settings = window.literatureReader?.getSettings();
    return settings?.mode === "page" && pagedArticle() !== null &&
        document.querySelector(".reader-running-head") !== null;
}
// ── Right to left ──────────────────────────────────────────────────────
// A book from the reader's own file (import.ts) may read right to left
// (Hebrew, Arabic). Its columns then run from the right, and browsers count
// its scroll position from 0 at the right edge, going negative to the left.
// Pages are measured from the start edge either way; turning to the next
// page moves left, so the keys, swipes, margins and the slide are mirrored.
// The toolbar's arrows stay Previous and Next, as part of the site's
// left-to-right controls.
function isRtl(article) {
    return getComputedStyle(article).direction === "rtl";
}
// How far the box is scrolled from its start edge
function scrollStart(article) {
    return isRtl(article) ? -article.scrollLeft : article.scrollLeft;
}
function setScrollStart(article, distance) {
    article.scrollLeft = isRtl(article) ? -distance : distance;
}
// The page that lies in a direction on screen: forward is left in
// right-to-left text
function forwardIsLeft() {
    const article = pagedArticle();
    return article !== null && isRtl(article);
}
function columnGap(article) {
    const gap = parseFloat(getComputedStyle(article).columnGap);
    return Number.isFinite(gap) ? gap : 0;
}
// Distance between the starts of two consecutive screens of text. Uses the
// exact (fractional) content width: clientWidth is rounded to whole pixels,
// and that error accumulates page by page until the first letters of each
// line are cut off deep into a chapter.
function pageStride(article) {
    const style = getComputedStyle(article);
    const px = (value) => parseFloat(value) || 0;
    const box = article.getBoundingClientRect().width;
    const width = box > 0
        ? box - px(style.paddingLeft) - px(style.paddingRight) - px(style.borderLeftWidth) - px(style.borderRightWidth)
        : article.clientWidth;
    return Math.max(1, width + columnGap(article));
}
// With two columns per screen, a chapter ending in an odd column leaves the
// last screen half empty. The browser will not scroll past the content, so
// the last page turn would stop a column short and move the right page to
// the left. A blank full-height block fills the empty column so every
// screen is a whole number of columns. It is unbreakable (inline-block), so
// it always starts a new column rather than sharing the last one.
function fillLastSpread(article) {
    let spacer = article.querySelector(":scope > .reader-page-spacer");
    if (spacer)
        spacer.style.display = "none"; // measure the text alone
    const columns = parseInt(getComputedStyle(article).columnCount, 10) || 1;
    if (!pagedActive || columns < 2)
        return;
    const columnStride = pageStride(article) / columns;
    const used = Math.round((article.scrollWidth + columnGap(article)) / columnStride);
    if (used % columns === 0)
        return;
    if (!spacer) {
        spacer = document.createElement("div");
        spacer.className = "reader-page-spacer";
        spacer.setAttribute("aria-hidden", "true");
        article.appendChild(spacer);
    }
    spacer.style.display = "";
}
function measurePages(article) {
    fillLastSpread(article);
    const stride = pageStride(article);
    pageCount = Math.max(1, Math.ceil((article.scrollWidth + columnGap(article)) / stride - 0.05));
    currentPage = Math.min(currentPage, pageCount - 1);
}
function updateToolbarHeight() {
    const toolbar = document.querySelector(".reader-toolbar");
    const height = toolbar ? Math.ceil(toolbar.getBoundingClientRect().height) : 40;
    document.documentElement.style.setProperty("--reader-toolbar-height", `${height}px`);
}
// The chapter's name, from the running head (partials/topbar.html)
function chapterName() {
    return document.querySelector(".reader-running-head")?.dataset.chapter ?? "";
}
// The bottom bar in page mode: the chapter's name in the centre, and the
// progress where there is room for it. One page: its number on the left
// and the percentage on the right. Two pages side by side: each page's number
// under its outer edge, as in a printed book, and the percentage beside the
// chapter's name. A screen is one page turn but two pages, so pages are
// counted one by one; the blank page after a chapter that ends on the left
// (fillLastSpread) has no number.
function updateProgressBar() {
    updateNavButtons();
    const bar = document.querySelector(".reader-progress-bar");
    if (!bar)
        return;
    bar.hidden = !pagedActive;
    const article = pagedArticle();
    if (!pagedActive || !article)
        return;
    // Right-to-left text: the first page's number on the right
    bar.dir = isRtl(article) ? "rtl" : "ltr";
    const columns = parseInt(getComputedStyle(article).columnCount, 10) || 1;
    const spacer = article.querySelector(":scope > .reader-page-spacer");
    const blank = columns > 1 && spacer && spacer.style.display !== "none" ? 1 : 0;
    const total = Math.max(1, pageCount * columns - blank);
    const first = currentPage * columns + 1;
    const last = Math.min(first + columns - 1, total);
    const percent = Math.round((last / total) * 100);
    const spread = columns > 1;
    const cell = (className, text) => {
        const span = document.createElement("span");
        span.className = className;
        span.textContent = text;
        return span;
    };
    const middle = cell("reader-progress-middle", "");
    const name = chapterName();
    if (name)
        middle.append(cell("reader-progress-chapter", name));
    if (spread)
        middle.append(cell("reader-progress-percent", `${name ? "· " : ""}${percent}%`));
    bar.replaceChildren(cell("reader-progress-start", String(first)), middle, cell("reader-progress-end", spread ? (last > first ? String(last) : "") : `${percent}%`));
    const pages = last > first ? `Pages ${first} and ${last} of ${total}` : `Page ${first} of ${total}`;
    bar.setAttribute("aria-label", `${name ? `${name}: ` : ""}${pages}, ${percent}%`);
    // Line the ends up with the text above, clear of the faint Settings
    // button in the bottom left corner
    const barBox = bar.getBoundingClientRect();
    const textBox = article.getBoundingClientRect();
    const style = getComputedStyle(article);
    const textLeft = textBox.left + (parseFloat(style.paddingLeft) || 0);
    const textRight = textBox.right - (parseFloat(style.paddingRight) || 0);
    let left = Math.max(0, textLeft - barBox.left);
    let right = Math.max(0, barBox.right - textRight);
    const settings = document.querySelector(".reader-corner-settings");
    if (settings && getComputedStyle(settings).display !== "none") {
        left = Math.max(left, settings.getBoundingClientRect().right - barBox.left + 8);
    }
    // The same on both sides, so the chapter's name stays centred
    const inset = Math.max(left, right);
    bar.style.paddingLeft = bar.style.paddingRight = `${inset}px`;
}
// ── Toolbar arrows ─────────────────────────────────────────────────────
// The template renders them as chapter links (or disabled spans when there
// is no previous / next chapter). In page mode they turn pages instead and
// only move chapter at the first / last page.
function navButtons() {
    const buttons = document.querySelectorAll(".reader-toolbar-actions .reader-chapter-nav");
    return { back: buttons[0] ?? null, forward: buttons[1] ?? null };
}
function setNavButton(button, label, enabled) {
    if (!button)
        return;
    if (button.dataset.chapterLabel === undefined)
        button.dataset.chapterLabel = button.title;
    button.title = label;
    button.setAttribute("aria-label", label);
    if (button.tagName === "A")
        return;
    // A disabled span from the template: make it a working button in page mode
    button.classList.toggle("reader-disabled", !enabled);
    button.setAttribute("aria-disabled", String(!enabled));
    if (enabled) {
        button.setAttribute("role", "button");
        button.tabIndex = 0;
    }
    else {
        button.removeAttribute("role");
        button.removeAttribute("tabindex");
    }
}
function updateNavButtons() {
    const { back, forward } = navButtons();
    // Grey margin cursors (literature.css) where a turn has nowhere to go
    const root = document.documentElement.dataset;
    root.readerNoPrev = String(pagedActive && currentPage === 0 && chapterLink("prev") === null);
    root.readerNoNext = String(pagedActive && currentPage >= pageCount - 1 && chapterLink("next") === null);
    if (!pagedActive) {
        // Restore the chapter-only behaviour from the template
        for (const button of [back, forward]) {
            if (!button || button.dataset.chapterLabel === undefined)
                continue;
            setNavButton(button, button.dataset.chapterLabel, button.tagName === "A");
        }
        return;
    }
    const atStart = currentPage === 0;
    const atEnd = currentPage >= pageCount - 1;
    setNavButton(back, atStart ? (chapterLink("prev") ? "Previous chapter" : "No previous chapter") : "Previous page", !atStart || chapterLink("prev") !== null);
    setNavButton(forward, atEnd ? (chapterLink("next") ? "Next chapter" : "No next chapter") : "Next page", !atEnd || chapterLink("next") !== null);
}
// Called again for the new arrows after a page loads in place
function initializeNavButtons() {
    const { back, forward } = navButtons();
    const wire = (button, turn) => {
        if (!button || button.dataset.navWired)
            return;
        button.dataset.navWired = "true";
        button.addEventListener("click", (event) => {
            if (!pagedActive)
                return; // scroll mode: the plain chapter link
            event.preventDefault();
            if (button.getAttribute("aria-disabled") !== "true")
                turn();
        });
        button.addEventListener("keydown", (event) => {
            if (!pagedActive || button.tagName === "A" || (event.key !== "Enter" && event.key !== " "))
                return;
            event.preventDefault();
            if (button.getAttribute("aria-disabled") !== "true")
                turn();
        });
    };
    wire(back, prevPage);
    wire(forward, nextPage);
}
// The first paragraph on the page, and which of its parts (it may run over
// from the page before) is the one showing
function findAnchor(article) {
    const paragraph = window.literatureReader?.visibleParagraph();
    if (!paragraph)
        return undefined;
    const box = article.getBoundingClientRect();
    const fragment = [...paragraph.getClientRects()]
        .findIndex((rect) => rect.width > 0 && rect.right > box.left && rect.left < box.right);
    return { element: paragraph, fragment: Math.max(0, fragment) };
}
// A short slide-and-fade in the direction of travel, so a page turn is
// visible without being showy. Skipped when the reader prefers less motion.
function animatePageTurn(article, direction) {
    if (typeof article.animate !== "function")
        return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
        return;
    article.animate([
        { opacity: 0.4, transform: `translateX(${direction * PAGE_TURN_SHIFT}px)` },
        { opacity: 1, transform: "none" },
    ], { duration: PAGE_TURN_MS, easing: "ease-out" });
}
function showPage(page, rememberAnchor = true, animate = false) {
    const article = pagedArticle();
    if (!article || !pagedActive)
        return;
    const previous = currentPage;
    currentPage = Math.max(0, Math.min(page, pageCount - 1));
    // Rounded per page from the exact stride, so the error never accumulates
    setScrollStart(article, Math.round(currentPage * pageStride(article)));
    // Mirrored margin cursors (literature.css)
    document.documentElement.dataset.readerRtl = String(isRtl(article));
    if (rememberAnchor) {
        pageAnchor = findAnchor(article);
        pageFraction = pageCount > 1 ? currentPage / (pageCount - 1) : 0;
        schedulePlace();
    }
    updateProgressBar();
    window.dispatchEvent(new CustomEvent(READER_PAGE_EVENT, {
        detail: { page: currentPage + 1, pages: pageCount },
    }));
    // Last: the slide moves the page box on screen, so everything above must
    // measure it first (the bottom bar, lined up with the text, would
    // otherwise copy the offset)
    if (animate && currentPage !== previous)
        animatePageTurn(article, Math.sign(currentPage - previous) * (isRtl(article) ? -1 : 1));
}
function pageOfElement(element, fragment = 0) {
    const article = pagedArticle();
    if (!article)
        return 0;
    const rects = element.getClientRects();
    const rect = rects[Math.min(fragment, rects.length - 1)] ?? element.getBoundingClientRect();
    const box = article.getBoundingClientRect();
    // From the start edge: the left, or the right in right-to-left text
    const offset = (isRtl(article) ? box.right - rect.right : rect.left - box.left) + scrollStart(article);
    return Math.max(0, Math.floor((offset + 1) / pageStride(article)));
}
function fragmentTarget() {
    if (!window.location.hash)
        return null;
    let fragment = window.location.hash.slice(1);
    try {
        fragment = decodeURIComponent(fragment);
    }
    catch (_) { /* use as is */ }
    return document.getElementById(fragment);
}
// Re-measure after anything that changes the layout, keeping the reader on
// the page that holds the text they were reading.
function relayout() {
    const article = pagedArticle();
    if (!article) {
        updateToolbarHeight();
        return;
    }
    if (!pagedActive) {
        // Scroll mode: only the toolbar's height, which the running head and the
        // text's top margin follow
        updateToolbarHeight();
        return;
    }
    updateToolbarHeight();
    measurePages(article);
    if (pageAnchor && article.contains(pageAnchor.element)) {
        showPage(pageOfElement(pageAnchor.element, pageAnchor.fragment), false);
    }
    else {
        showPage(Math.round(pageFraction * (pageCount - 1)), false);
    }
}
// fresh: a chapter just loaded, so honour the URL fragment and a "continue
// from the end" request from the following chapter (openAtEnd when loaded in
// place, sessionStorage after a normal load). Otherwise keep the paragraph
// the reader was looking at in scroll mode.
function enterPaged(fresh, openAtEnd = false, place) {
    const article = pagedArticle();
    if (!article)
        return;
    const anchor = fresh ? undefined : window.literatureReader?.visibleParagraph();
    pagedActive = true;
    window.scrollTo(0, 0);
    updateToolbarHeight();
    document.documentElement.dataset.readerPaged = "true";
    measurePages(article);
    let startPage = 0;
    if (fresh) {
        try {
            openAtEnd || (openAtEnd = sessionStorage.getItem(OPEN_AT_END_KEY) === window.location.pathname);
            sessionStorage.removeItem(OPEN_AT_END_KEY);
        }
        catch (_) { /* noop */ }
        const target = fragmentTarget();
        const kept = place && document.getElementById(place.paragraph);
        // The place before the #fragment: the reader may have read on from it
        if (kept)
            startPage = pageOfElement(kept, place.fragment);
        else if (place)
            startPage = Math.round(place.fraction * (pageCount - 1));
        else if (target)
            startPage = pageOfElement(target, Math.round(keptPart(target) * target.getClientRects().length));
        else if (openAtEnd)
            startPage = pageCount - 1;
    }
    else if (anchor) {
        startPage = pageOfElement(anchor);
    }
    showPage(startPage);
}
function leavePaged() {
    const article = pagedArticle();
    const anchor = pageAnchor?.element;
    pagedActive = false;
    document.documentElement.dataset.readerPaged = "false";
    delete document.documentElement.dataset.readerRtl;
    if (article) {
        fillLastSpread(article); // removes the spacer outside page mode
        article.scrollLeft = 0;
    }
    updateProgressBar();
    anchor?.scrollIntoView({ block: "start" });
}
// After a Settings change: switch mode, keeping the reader's place
function applyMode() {
    if (wantsPaged()) {
        if (pagedActive)
            relayout();
        else
            enterPaged(false);
    }
    else if (pagedActive) {
        leavePaged();
    }
    else {
        document.documentElement.dataset.readerPaged = "false";
        updateProgressBar();
    }
}
const PLACE_DELAY_MS = 250; // browsers limit how often an entry may change
let placeTimer;
let placePath = ""; // the chapter showing
function savePlace() {
    window.clearTimeout(placeTimer);
    placeTimer = undefined;
    // Not while another entry's page is still on its way (page-loader.ts)
    if (!pagedArticle() || window.location.pathname !== placePath)
        return;
    const anchor = pagedActive ? pageAnchor : undefined;
    const paragraph = anchor?.element ?? window.literatureReader?.visibleParagraph();
    const place = {
        path: placePath,
        paragraph: paragraph?.id ?? "",
        fragment: anchor?.fragment ?? 0,
        offset: paragraph?.getBoundingClientRect().top ?? 0,
        fraction: pageFraction,
    };
    try {
        history.replaceState({ ...(history.state ?? {}), readerPlace: place }, "");
    }
    catch (_) { /* refused: too many changes */ }
}
function schedulePlace() {
    placeTimer ?? (placeTimer = window.setTimeout(savePlace, PLACE_DELAY_MS));
}
function savedPlace() {
    const place = history.state?.readerPlace;
    return place?.path === window.location.pathname ? place : undefined;
}
// The home page, "Continue reading" and My books lead to the paragraph of a
// book's reading place. A long one runs over several pages, so how much of it
// was behind is kept too (reading-progress.ts).
// How much of a paragraph is before the page, or above the top of the window
function partRead(paragraph) {
    const article = pagedArticle();
    if (!article)
        return 0;
    if (pagedActive) {
        const box = article.getBoundingClientRect();
        const parts = [...paragraph.getClientRects()].filter((rect) => rect.width > 0);
        const showing = parts.findIndex((rect) => rect.right > box.left && rect.left < box.right);
        return showing > 0 ? showing / parts.length : 0;
    }
    const rect = paragraph.getBoundingClientRect();
    return rect.height > 0 ? Math.min(0.99, Math.max(0, (readingBounds().top - rect.top) / rect.height)) : 0;
}
// The same for the paragraph a #fragment leads to, when it is where the
// reader is in this book; 0 for any other
function keptPart(target) {
    const book = bookOfChapter(window.location.pathname);
    const place = book ? readProgress()[book] : undefined;
    return place && place.paragraph === target.id && samePath(place.chapter, window.location.pathname) ? place.through ?? 0 : 0;
}
// Scroll mode: after anything else that scrolls a page just shown
function restoreScroll(place) {
    window.requestAnimationFrame(() => {
        const paragraph = document.getElementById(place.paragraph);
        if (!paragraph || window.location.pathname !== place.path)
            return;
        // At the very start, leave the heading above the first paragraph showing
        if (paragraph.id === "reader-paragraph-1" && place.offset > 0)
            return;
        window.scrollBy(0, paragraph.getBoundingClientRect().top - place.offset);
    });
}
// ── Page turning ───────────────────────────────────────────────────────
function chapterLink(rel) {
    return document.querySelector(`.reader-toolbar a[rel="${rel}"]`);
}
function nextPage() {
    if (!pagedActive)
        return;
    if (currentPage < pageCount - 1) {
        showPage(currentPage + 1, true, true);
        return;
    }
    const next = chapterLink("next");
    if (next)
        goToChapter(next.href);
}
function prevPage() {
    if (!pagedActive)
        return;
    if (currentPage > 0) {
        showPage(currentPage - 1, true, true);
        return;
    }
    const previous = chapterLink("prev");
    if (previous)
        goToChapter(previous.href, true);
}
// Through page-loader.ts, which keeps full screen; a normal load without it
function goToChapter(href, openAtEnd = false) {
    if (window.literatureNavigate) {
        window.literatureNavigate(href, { openAtEnd });
        return;
    }
    if (openAtEnd) {
        try {
            sessionStorage.setItem(OPEN_AT_END_KEY, new URL(href, window.location.href).pathname);
        }
        catch (_) { /* noop */ }
    }
    window.location.assign(href);
}
function isInteractive(target) {
    return target instanceof Element &&
        target.closest("a, button, input, select, textarea, summary, [contenteditable], .reader-bookmark-spot") !== null;
}
// Which page-turn zone, if any, a point is in: left of the text (or its first
// strip) turns back, right of it turns forward. The toolbar, drawer,
// progress bar, dialogs and links are never zones.
function turnZoneAt(x, y, target, touch = false) {
    const article = pagedArticle();
    if (!pagedActive || !article || isInteractive(target) || pictureZoomTarget(target, x, y))
        return null;
    // A paragraph's bookmark area comes first (reading-progress.ts)
    if (bookmarkSpotAt(x, y, target, touch))
        return null;
    if (target instanceof Element &&
        target.closest(".reader-toolbar, #sidebar, .reader-progress-bar, dialog"))
        return null;
    const box = article.getBoundingClientRect();
    if (y < box.top || y > box.bottom)
        return null;
    const strip = Math.min(box.width * MARGIN_ZONE, MARGIN_ZONE_MAX);
    if (x < box.left + strip)
        return forwardIsLeft() ? "next" : "prev";
    if (x > box.right - strip)
        return forwardIsLeft() ? "prev" : "next";
    return null;
}
function turnPage(zone) {
    window.getSelection()?.removeAllRanges();
    if (zone === "prev")
        prevPage();
    else
        nextPage();
}
// ── Input handlers ─────────────────────────────────────────────────────
function handleKeyDown(event) {
    if (!pagedActive || event.defaultPrevented)
        return;
    if (event.altKey || event.ctrlKey || event.metaKey)
        return;
    // Only text entry and an open dialog keep the keys; focus left on a drawer
    // or toolbar button (e.g. after closing Settings) must not block paging.
    const target = event.target;
    if (target instanceof Element && target.closest("input, select, textarea, [contenteditable]"))
        return;
    if (document.querySelector("dialog[open]"))
        return;
    let handled = true;
    switch (event.key) {
        case "ArrowRight":
            if (forwardIsLeft())
                prevPage();
            else
                nextPage();
            break;
        case "ArrowLeft":
            if (forwardIsLeft())
                nextPage();
            else
                prevPage();
            break;
        case "PageDown":
            nextPage();
            break;
        case "PageUp":
            prevPage();
            break;
        case " ":
            if (isInteractive(target)) {
                handled = false;
                break;
            }
            if (event.shiftKey)
                prevPage();
            else
                nextPage();
            break;
        case "Home":
            showPage(0);
            break;
        case "End":
            showPage(pageCount - 1);
            break;
        default:
            handled = false;
    }
    if (handled)
        event.preventDefault();
}
function initializeInput(article) {
    document.addEventListener("keydown", handleKeyDown);
    // Mouse wheel and trackpad: one page per gesture step
    let wheelTotal = 0;
    let lastWheelTurn = 0;
    // On the whole page (text and blank margins), not the toolbar or drawer
    document.addEventListener("wheel", (event) => {
        if (!pagedActive || event.ctrlKey || event.metaKey)
            return;
        if (event.target instanceof Element &&
            event.target.closest(".reader-toolbar, #sidebar, dialog"))
            return;
        event.preventDefault();
        // Sideways on a trackpad: towards the next page, which is left in
        // right-to-left text
        const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY
            : event.deltaX * (forwardIsLeft() ? -1 : 1);
        const now = Date.now();
        if (now - lastWheelTurn < WHEEL_COOLDOWN)
            return;
        wheelTotal += delta;
        if (Math.abs(wheelTotal) < WHEEL_THRESHOLD)
            return;
        if (wheelTotal > 0)
            nextPage();
        else
            prevPage();
        wheelTotal = 0;
        lastWheelTurn = now;
    }, { passive: false });
    // Horizontal swipe
    let swipe;
    article.addEventListener("touchstart", (event) => {
        if (!pagedActive || event.touches.length !== 1 || isInteractive(event.target)) {
            swipe = undefined;
            return;
        }
        const touch = event.touches[0];
        swipe = { x: touch.clientX, y: touch.clientY, time: Date.now() };
    }, { passive: true });
    article.addEventListener("touchend", (event) => {
        if (!swipe || event.touches.length !== 0) {
            swipe = undefined;
            return;
        }
        const touch = event.changedTouches[0];
        const dx = touch.clientX - swipe.x;
        const dy = touch.clientY - swipe.y;
        const elapsed = Date.now() - swipe.time;
        swipe = undefined;
        if (elapsed > SWIPE_MAX_TIME || Math.abs(dx) < SWIPE_DISTANCE || Math.abs(dx) < Math.abs(dy) * 1.2)
            return;
        if ((dx < 0) !== forwardIsLeft())
            nextPage();
        else
            prevPage();
    }, { passive: true });
    article.addEventListener("touchcancel", () => { swipe = undefined; }, { passive: true });
    // A short click in the margins: the blank space either side of the text
    // plus a narrow strip at each edge of the text. The cursor shows the zone.
    // Only a quick press that does not move counts, so a long press or a drag
    // still selects text there, and a click that ends with text selected
    // (a double-click on a word, say) is left alone.
    let lastTouchTurn = 0;
    let clickStart;
    document.addEventListener("mousedown", (event) => {
        clickStart = event.button === 0
            ? { x: event.clientX, y: event.clientY, time: Date.now() }
            : undefined;
    }, { passive: true });
    document.addEventListener("click", (event) => {
        const start = clickStart;
        clickStart = undefined;
        // A tap already turned the page; ignore any copy the browser makes of it
        if (!start || Date.now() - lastTouchTurn < TOUCH_GUARD_MS)
            return;
        if (event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey)
            return;
        if (Date.now() - start.time > TAP_MAX_TIME ||
            Math.hypot(event.clientX - start.x, event.clientY - start.y) > TAP_MAX_MOVE)
            return;
        if (!(window.getSelection()?.isCollapsed ?? true))
            return;
        const zone = turnZoneAt(event.clientX, event.clientY, event.target);
        if (!zone)
            return;
        event.preventDefault();
        turnPage(zone);
    });
    // Single tap in the same zones on touch screens. Touch selects text with a
    // long press, so a quick tap that does not move is safe to use; drags,
    // long presses and swipes are not taps.
    let tapStart;
    document.addEventListener("touchstart", (event) => {
        tapStart = undefined;
        if (!pagedActive || event.touches.length !== 1)
            return;
        const touch = event.touches[0];
        tapStart = { x: touch.clientX, y: touch.clientY, time: Date.now() };
    }, { passive: true });
    document.addEventListener("touchend", (event) => {
        const start = tapStart;
        tapStart = undefined;
        if (!start || event.touches.length !== 0)
            return;
        const touch = event.changedTouches[0];
        const now = Date.now();
        if (now - start.time > TAP_MAX_TIME ||
            Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > TAP_MAX_MOVE)
            return;
        const zone = turnZoneAt(touch.clientX, touch.clientY, event.target, true);
        if (!zone)
            return;
        event.preventDefault(); // no synthetic mouse click after the tap
        lastTouchTurn = now;
        turnPage(zone);
    }, { passive: false });
    // The margin cursors: worked out once a frame, however fast the mouse moves
    let lastMove;
    document.addEventListener("mousemove", (event) => {
        if (!pagedActive && document.documentElement.dataset.readerTurnZone === "none")
            return;
        if (!lastMove) {
            window.requestAnimationFrame(() => {
                const move = lastMove;
                lastMove = undefined;
                const zone = turnZoneAt(move.clientX, move.clientY, move.target) ?? "none";
                if (document.documentElement.dataset.readerTurnZone !== zone) {
                    document.documentElement.dataset.readerTurnZone = zone;
                }
            });
        }
        lastMove = event;
    }, { passive: true });
    // Keep pages aligned when the browser scrolls the box itself, for example
    // find-in-page or tabbing to a link on another page.
    article.addEventListener("scroll", () => {
        if (!pagedActive)
            return;
        window.clearTimeout(realignTimer);
        realignTimer = window.setTimeout(() => {
            const stride = pageStride(article);
            const page = Math.round(scrollStart(article) / stride);
            if (page !== currentPage || Math.abs(scrollStart(article) - page * stride) > 1)
                showPage(page);
        }, 120);
    }, { passive: true });
    // In-chapter links such as footnotes
    window.addEventListener("hashchange", () => {
        const target = fragmentTarget();
        if (pagedActive && target)
            showPage(pageOfElement(target));
    });
}
// ── Full screen ────────────────────────────────────────────────────────
// Full screen hides the toolbar on every page, leaving faint menu, info,
// full screen, back and forward buttons, the faint Settings button that
// every page has (and the progress bar in page mode). It works in page, book and scroll
// mode. Where the browser has a Fullscreen API it is used as well; elsewhere
// (iPhone) the page is still made immersive. data-reader-fullscreen on <html>
// drives the CSS.
//
// Links within the site load in place (page-loader.ts), so full screen lasts
// while the reader moves around. A real page load (reload) always ends
// browser full screen, so the layout follows it out, except where there is
// no Fullscreen API and the layout is all there is. The browser's own full
// screen (F11 when the page does not catch it, or the browser's menu) gives
// no event: it is noticed from the window filling the screen, and the layout
// follows it in and out.
//
// The installed app keeps full screen until the reader leaves it: it is
// remembered after the app is closed, and survives the system ending browser
// full screen while the app is in the background. Browsers only allow full
// screen from a tap, click or key, so the layout comes back at once and the
// next of those asks again.
let immersive = false;
let leavingPage = false;
let browserFullscreen = false; // the browser's own full screen, not the page's
let installedApp = false; // running as the installed app, not in a tab
let resumedAt = -Infinity; // when the app last came back into view
function isInstalledApp() {
    return navigator.standalone === true || // iPhone and iPad
        ["standalone", "minimal-ui", "fullscreen"].some((mode) => window.matchMedia?.(`(display-mode: ${mode})`).matches);
}
function fullscreenStore() {
    return installedApp ? localStorage : sessionStorage;
}
function fullscreenElement() {
    return document.fullscreenElement ?? document.webkitFullscreenElement ?? null;
}
function fullscreenSupported() {
    const root = document.documentElement;
    return typeof root.requestFullscreen === "function" || typeof root.webkitRequestFullscreen === "function";
}
function requestBrowserFullscreen() {
    if (fullscreenElement() || !fullscreenSupported())
        return;
    const root = document.documentElement;
    try {
        const result = root.requestFullscreen
            ? root.requestFullscreen({ navigationUI: "hide" })
            : root.webkitRequestFullscreen();
        result?.catch?.(() => { });
    }
    catch (_) { /* noop */ }
}
function exitBrowserFullscreen() {
    if (!fullscreenElement())
        return;
    const doc = document;
    try {
        const result = document.exitFullscreen ? document.exitFullscreen() : doc.webkitExitFullscreen?.();
        result?.catch?.(() => { });
    }
    catch (_) { /* noop */ }
}
// The browser's own full screen: the display-mode media query where the
// browser reports it, otherwise a desktop window exactly filling the screen
// (phones are left out: their browsers can fill the screen when the address
// bar hides).
function inBrowserFullscreen() {
    if (fullscreenElement())
        return false; // the page's own request
    if (window.matchMedia?.("(display-mode: fullscreen)").matches)
        return true;
    if (!window.matchMedia?.("(hover: hover) and (pointer: fine)").matches)
        return false;
    return Math.abs(window.innerWidth - screen.width) <= 1 && Math.abs(window.innerHeight - screen.height) <= 1;
}
// Called again for the new toolbar after a page loads in place
function updateFullscreenButton() {
    const button = document.querySelector(".reader-fullscreen-toggle");
    if (!button)
        return;
    const label = immersive ? "Exit full screen" : "Full screen";
    // The browser's own full screen can only be left with its own key
    const key = immersive && !browserFullscreen ? "Esc" : "F11";
    button.title = `${label} (${key})`;
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-pressed", String(immersive));
    const sprite = document.documentElement.dataset.iconSprite ?? "";
    button.querySelector(".icon use")
        ?.setAttribute("href", `${sprite}#icon-${immersive ? "fullscreen_exit" : "fullscreen"}`);
}
function setImmersive(on) {
    if (on === immersive)
        return;
    immersive = on;
    document.documentElement.dataset.readerFullscreen = String(on);
    try {
        if (on)
            fullscreenStore().setItem(FULLSCREEN_KEY, "true");
        else
            fullscreenStore().removeItem(FULLSCREEN_KEY);
    }
    catch (_) { /* noop */ }
    if (on && document.getElementById("sidebar")?.dataset.open === "true")
        window.w3_close?.();
    updateFullscreenButton();
    // The text box grows into the space the drawer rail and toolbar used
    window.requestAnimationFrame(relayout);
}
function enterFullscreen() {
    setImmersive(true);
    requestBrowserFullscreen();
}
function exitFullscreen() {
    setImmersive(false);
    exitBrowserFullscreen();
}
function toggleFullscreen() {
    if (immersive)
        exitFullscreen();
    else
        enterFullscreen();
}
function handleFullscreenChange() {
    if (fullscreenElement())
        setImmersive(true);
    else if (!leavingPage && !browserFullscreen && !endedBySystem())
        setImmersive(false); // Esc or the browser's own exit
}
// In the installed app, full screen lost while the reader was elsewhere. The
// event may only arrive once the app is back in view.
function endedBySystem() {
    return installedApp &&
        (document.hidden || !document.hasFocus() || performance.now() - resumedAt < RESUME_GRACE_MS);
}
// Ask again for a full screen the installed app should be in, from a tap,
// click or key. The full screen button and F11 do their own asking.
function resumeFullscreen(event) {
    if (!installedApp || !immersive || browserFullscreen)
        return;
    if (event.target instanceof Element && event.target.closest(".reader-fullscreen-toggle"))
        return;
    if (event instanceof KeyboardEvent &&
        (event.key === "Escape" || event.key === "F11" || event.altKey || event.ctrlKey || event.metaKey))
        return;
    requestBrowserFullscreen();
}
// Follow the browser's own full screen in and out
function checkBrowserFullscreen() {
    if (installedApp && document.hidden)
        return; // a minimised window measures nothing
    const now = inBrowserFullscreen();
    if (now === browserFullscreen)
        return;
    browserFullscreen = now;
    if (now)
        setImmersive(true);
    else if (!fullscreenElement())
        setImmersive(false);
    updateFullscreenButton();
}
function initializeFullscreen() {
    // On the document: the toolbar is replaced when a page loads in place
    document.addEventListener("click", (event) => {
        if (!(event.target instanceof Element) || !event.target.closest(".reader-fullscreen-toggle"))
            return;
        event.preventDefault();
        toggleFullscreen();
    });
    // Faint Settings button, bottom left, on every page
    const settings = document.createElement("button");
    settings.type = "button";
    settings.className = "reader-corner-settings";
    settings.title = "Reading Settings";
    settings.setAttribute("aria-label", "Reading Settings");
    settings.innerHTML = iconMarkup("settings", "md-lit");
    settings.addEventListener("click", () => window.literatureReader?.openSettings());
    document.body.appendChild(settings);
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    document.addEventListener("webkitfullscreenchange", handleFullscreenChange);
    window.addEventListener("pagehide", () => { leavingPage = true; });
    window.addEventListener("pageshow", () => { leavingPage = false; });
    window.matchMedia?.("(display-mode: fullscreen)").addEventListener?.("change", checkBrowserFullscreen);
    window.addEventListener("resize", checkBrowserFullscreen);
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden)
            resumedAt = performance.now();
    });
    // Captured, so that nothing on the page can stop them first
    document.addEventListener("pointerup", resumeFullscreen, true);
    document.addEventListener("keydown", resumeFullscreen, true);
    document.addEventListener("keydown", (event) => {
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey)
            return;
        if (event.key === "F11" && !event.shiftKey && fullscreenSupported()) {
            // In the browser's own full screen, F11 is the browser's way out
            if (browserFullscreen || (!fullscreenElement() && inBrowserFullscreen()))
                return;
            event.preventDefault();
            toggleFullscreen();
        }
        else if (event.key === "Escape" && immersive && !document.querySelector("dialog[open]")) {
            // In browser full screen the browser takes Esc itself; this covers the rest
            event.preventDefault();
            exitFullscreen();
        }
    });
    installedApp = isInstalledApp();
    let remembered = false;
    try {
        remembered = fullscreenStore().getItem(FULLSCREEN_KEY) === "true";
    }
    catch (_) { /* noop */ }
    if (remembered && (installedApp || !fullscreenSupported()))
        setImmersive(true);
    else if (remembered) {
        try {
            sessionStorage.removeItem(FULLSCREEN_KEY);
        }
        catch (_) { /* noop */ }
    }
    checkBrowserFullscreen();
    updateFullscreenButton();
}
// ── Pages ──────────────────────────────────────────────────────────────
// Pictures that arrive after the text is laid out: one relayout a frame,
// however many arrive together
let relayoutPending = false;
function scheduleRelayout() {
    if (relayoutPending)
        return;
    relayoutPending = true;
    window.requestAnimationFrame(() => {
        relayoutPending = false;
        relayout();
    });
}
function watchImages(article) {
    article.querySelectorAll("img").forEach((image) => {
        if (!image.complete)
            image.addEventListener("load", scheduleRelayout, { once: true });
    });
}
// Sets up whatever page the document shows: on the first load, and after
// page-loader.ts has swapped in another page. Chapters get page or scroll
// mode; other pages leave page mode.
function activatePage(initial, openAtEnd = false) {
    updateToolbarHeight();
    updateFullscreenButton();
    const article = pagedArticle();
    if (!article) {
        pagedActive = false;
        const root = document.documentElement.dataset;
        root.readerPaged = "false";
        root.readerTurnZone = "none";
        const page = document.querySelector("body > article");
        if (page)
            page.scrollLeft = 0; // it was the paged text box
        updateProgressBar();
        return;
    }
    window.literatureReader?.ensureParagraphIds();
    initializeNavButtons();
    watchImages(article);
    pageAnchor = undefined;
    pageFraction = 0;
    currentPage = 0;
    window.clearTimeout(placeTimer);
    placeTimer = undefined;
    placePath = window.location.pathname;
    const place = savedPlace(); // read before this page stores its own
    const target = fragmentTarget();
    const part = target ? keptPart(target) : 0;
    if (wantsPaged()) {
        pagedActive = false; // a new chapter: lay it out from the start
        enterPaged(true, openAtEnd, place);
        // The same slide as a page turn, in the direction of travel
        if (!initial)
            animatePageTurn(article, openAtEnd ? -1 : 1);
    }
    else {
        pagedActive = false;
        document.documentElement.dataset.readerPaged = "false";
        updateProgressBar();
        if (place)
            restoreScroll(place);
        else if (target && part > 0) {
            window.requestAnimationFrame(() => {
                const rect = target.getBoundingClientRect();
                window.scrollBy(0, rect.top + part * rect.height - readingBounds().top);
            });
        }
    }
}
// ── Public API ─────────────────────────────────────────────────────────
let readerModeInitialized = false;
function initializeReaderMode() {
    if (readerModeInitialized)
        return;
    readerModeInitialized = true;
    // Every page has one <article>; it is kept when pages load in place, so
    // its listeners are set up once and check what the page holds
    const article = document.querySelector("body > article");
    if (article)
        initializeInput(article);
    initializeFullscreen();
    window.addEventListener(READER_SETTINGS_EVENT, (event) => {
        const { changed } = event.detail;
        if (changed.some((key) => key !== "theme" && key !== "resumeLastLocation"))
            applyMode();
    });
    window.addEventListener(PAGE_LOADED_EVENT, (event) => {
        const detail = event.detail;
        activatePage(false, detail?.openAtEnd ?? false);
    });
    // Scroll mode's place (page mode stores it as pages turn)
    window.addEventListener("scroll", () => { if (!pagedActive)
        schedulePlace(); }, { passive: true });
    window.addEventListener("pagehide", savePlace);
    // The page box changes size with the window, the drawer and the toolbar
    if (article && typeof ResizeObserver === "function") {
        let pending = false;
        new ResizeObserver(() => {
            if (pending)
                return;
            pending = true;
            window.requestAnimationFrame(() => { pending = false; relayout(); });
        }).observe(article);
    }
    else {
        window.addEventListener("resize", relayout);
    }
    // The toolbar's height can change with the window when the page does not
    window.addEventListener("resize", updateToolbarHeight);
    document.fonts?.ready.then(relayout);
    // A face first needed later (italics, or Greek, in a chapter loaded in
    // place) changes the text's length without changing the page box's size
    document.fonts?.addEventListener?.("loadingdone", scheduleRelayout);
    activatePage(true);
}
window.w3_nextPage = nextPage;
window.w3_prevPage = prevPage;
window.initializeReaderMode = initializeReaderMode;
if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initializeReaderMode);
}
else {
    initializeReaderMode();
}

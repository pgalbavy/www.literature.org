"use strict";
// hugo-nav.ts — Navigation drawer, swipe gestures, toolbar menus and the
// running head. Compiled output: hugo/assets/js/hugo-nav.js
// Sent by page-loader.ts after it swaps another page into this one; the
// scripts set up the new page's parts.
const PAGE_LOADED_EVENT = "literature-page-loaded";
// Sent by reader-settings.ts when the reader changes a setting, and by
// reader-mode.ts when a page turns. The scripts share one global scope and
// this one loads first, so the names are defined here for all of them.
const READER_SETTINGS_EVENT = "reader-settings-changed";
const READER_PAGE_EVENT = "reader-page-changed";
// Each book's reading place (reading-progress.ts), which reader-mode.ts
// reads as it lays out a chapter
const PROGRESS_KEY = "literature.org.readingProgress";
// A click on a dialog's backdrop (outside its box) closes it: Settings,
// Info and Search
function closeOnBackdropClick(dialog) {
    dialog.addEventListener("click", event => {
        if (event.target !== dialog)
            return;
        const bounds = dialog.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right ||
            event.clientY < bounds.top || event.clientY > bounds.bottom) {
            dialog.close();
        }
    });
}
function initializeNavigationDrawer() {
    const sidebar = document.getElementById("sidebar");
    if (!sidebar || sidebar.dataset.drawerInitialized)
        return sidebar;
    sidebar.dataset.drawerInitialized = "true";
    // Escape key closes drawer
    document.addEventListener("keydown", event => {
        if (event.key === "Escape" && sidebar.dataset.open === "true") {
            event.preventDefault();
            w3_close();
        }
    });
    // The drawer opens over the page, so every page starts with it closed
    setNavigationToggleState(false);
    return sidebar;
}
function setNavigationToggleState(open) {
    const sidebar = document.getElementById("sidebar");
    if (sidebar) {
        sidebar.dataset.open = String(open);
        sidebar.setAttribute("aria-hidden", String(!open));
        sidebar.inert = !open;
    }
    document.documentElement.dataset.readerNavigationOpen = String(open);
    document.querySelectorAll(".reader-menu-toggle").forEach(toggle => {
        const btn = toggle;
        btn.setAttribute("aria-expanded", String(open));
        btn.setAttribute("aria-label", open ? "Close navigation menu" : "Open navigation menu");
        btn.title = open ? "Close navigation menu" : "Open navigation menu";
    });
}
// The drawer's buttons and home link, which a page loading in place
// replaces. Pages kept in the browser from before 2026-12-27 still have
// onclick attributes, removed here so they do not act as well (capture: this
// runs before them).
document.addEventListener("click", (event) => {
    const control = event.target instanceof Element
        ? event.target.closest(".reader-menu-toggle, .reader-drawer-close, .reader-drawer-scrim, .reader-drawer a[href='/']") : null;
    if (!control)
        return;
    control.removeAttribute("onclick");
    if (control.matches(".reader-menu-toggle"))
        w3_toggle();
    else if (control.matches("a"))
        window.__literatureHomeClick?.(); // reader-settings.ts
    else
        w3_close();
}, true);
// Public window globals
function w3_open() {
    const sidebar = initializeNavigationDrawer();
    if (!sidebar || sidebar.dataset.open === "true")
        return;
    setNavigationToggleState(true);
    sidebar.querySelector(".reader-drawer-close")?.focus();
}
function w3_close() {
    const sidebar = initializeNavigationDrawer();
    if (!sidebar || sidebar.dataset.open !== "true")
        return;
    const restoreFocus = sidebar.contains(document.activeElement);
    setNavigationToggleState(false);
    if (restoreFocus)
        document.querySelector(".reader-menu-toggle")?.focus();
}
function w3_toggle() {
    const sidebar = initializeNavigationDrawer();
    if (sidebar?.dataset.open === "true")
        w3_close();
    else
        w3_open();
}
// Assign to window for Hugo template onclick handlers
if (typeof window !== "undefined") {
    window.w3_open = w3_open;
    window.w3_close = w3_close;
    window.w3_toggle = w3_toggle;
}
// "Skip to the text" (baseof.html): focus the text without the #fragment
// a plain link would leave in the address bar, and without page mode
// turning to the start of the chapter. Registered before page-loader.ts,
// which leaves clicks another script has handled.
document.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest(".reader-skip-link") : null;
    const article = document.querySelector("body > article");
    if (!link || !article)
        return;
    event.preventDefault();
    if (!article.hasAttribute("tabindex"))
        article.tabIndex = -1;
    article.focus({ preventScroll: document.documentElement.dataset.readerPaged === "true" });
});
// Swipe between chapters in scroll mode. On the page's <article>, which is
// kept when pages load in place, so it checks for a chapter each time.
function initializeSwipeNavigation() {
    const article = document.querySelector("body > article");
    if (!article)
        return;
    let start;
    article.addEventListener("touchstart", (event) => {
        // In page mode reader-mode.js turns pages (and chapters at the ends)
        if (!article.classList.contains("reader-content") ||
            document.documentElement.dataset.readerPaged === "true" ||
            event.touches.length !== 1 || event.target.closest("a, button, input, select, textarea")) {
            start = undefined;
            return;
        }
        const touch = event.touches[0];
        start = { x: touch.pageX, y: touch.pageY, time: Date.now() };
    }, { passive: true });
    article.addEventListener("touchend", (event) => {
        if (!start)
            return;
        if (event.touches.length !== 0) {
            start = undefined;
            return;
        }
        const touch = event.changedTouches[0];
        const deltaX = touch.pageX - start.x;
        const deltaY = touch.pageY - start.y;
        const elapsed = Date.now() - start.time;
        start = undefined;
        // Only trigger if swipe is fast enough, long enough, and horizontal
        if (elapsed > 1000 || Math.abs(deltaX) < 80 || Math.abs(deltaX) < Math.abs(deltaY) * 1.3)
            return;
        // Looked up now: loading a chapter in place replaces the links. In
        // right-to-left text (a book from the reader's own file) the next
        // chapter is to the left, so a swipe to the right.
        const rtl = getComputedStyle(article).direction === "rtl";
        const link = document.querySelector((deltaX < 0) !== rtl ? 'a[rel="next"]' : 'a[rel="prev"]');
        if (!link)
            return;
        if (window.literatureNavigate)
            window.literatureNavigate(link.href);
        else
            window.location.assign(link.href);
    }, { passive: true });
    article.addEventListener("touchcancel", () => {
        start = undefined;
    }, { passive: true });
}
// Toolbar drop-downs (book and chapter): open below their menu item, shifted
// left only as far as needed to stay on screen; only one open at a time.
// Menus are looked up when used, because loading a page in place
// (page-loader.ts) replaces the toolbar; bindCrumbMenus() wires the new ones.
function crumbMenus() {
    return [...document.querySelectorAll(".reader-crumb-menu")];
}
function positionCrumbMenu(menu) {
    const list = menu.querySelector(".reader-crumb-menu-list");
    if (!list || !menu.open)
        return;
    list.style.left = "0px";
    const margin = 8;
    const bounds = list.getBoundingClientRect();
    const overflow = bounds.right - (window.innerWidth - margin);
    const shift = Math.min(Math.max(overflow, 0), bounds.left - margin);
    if (shift > 0)
        list.style.left = `${-shift}px`;
}
// A long list (every chapter of War and Peace) opens with the entry for
// this page in the middle
function scrollCrumbMenuToCurrent(menu) {
    const list = menu.querySelector(".reader-crumb-menu-list");
    const current = list?.querySelector(".reader-crumb-menu-current");
    if (list && current)
        list.scrollTop = current.offsetTop - (list.clientHeight - current.offsetHeight) / 2;
}
function bindCrumbMenus() {
    for (const menu of crumbMenus()) {
        if (menu.dataset.crumbMenuBound)
            continue;
        menu.dataset.crumbMenuBound = "true";
        menu.addEventListener("toggle", () => {
            if (!menu.open)
                return;
            crumbMenus().forEach(other => { if (other !== menu)
                other.open = false; });
            positionCrumbMenu(menu);
            scrollCrumbMenuToCurrent(menu);
        });
    }
}
function initializeCrumbMenus() {
    bindCrumbMenus();
    window.addEventListener("resize", () => crumbMenus().forEach(positionCrumbMenu));
    // Click elsewhere or Escape closes an open menu
    document.addEventListener("click", event => {
        crumbMenus().forEach(menu => {
            if (menu.open && !menu.contains(event.target))
                menu.open = false;
        });
    });
    document.addEventListener("keydown", event => {
        if (event.key !== "Escape")
            return;
        const open = crumbMenus().find(menu => menu.open);
        if (!open)
            return;
        open.open = false;
        open.querySelector("summary")?.focus();
    });
}
// Breadcrumb labels: the CSS container queries choose which labels to show,
// but flexbox can still squeeze a shown label down to a character or two.
// Hide any label truncated below a readable width so its crumb is icon-only.
// Labels give way in the same order as their flex-shrink weights (author,
// then book, then chapter), re-measuring after each so a hidden label's
// space goes to the others.
function updateCrumbLabels() {
    const crumbs = document.querySelector(".reader-breadcrumbs");
    if (!crumbs)
        return;
    const squeezed = "reader-breadcrumb-label--squeezed";
    const minimumEms = 4;
    const labels = [...crumbs.querySelectorAll(".reader-breadcrumb-label")];
    labels.forEach(label => label.classList.remove(squeezed));
    const weight = (label) => {
        const crumb = label.closest(".reader-breadcrumbs > *");
        return crumb ? parseFloat(getComputedStyle(crumb).flexShrink) || 0 : 0;
    };
    labels.sort((a, b) => weight(b) - weight(a));
    for (const label of labels) {
        const style = getComputedStyle(label);
        if (style.display === "none")
            continue;
        const minimum = parseFloat(style.fontSize) * minimumEms;
        if (label.scrollWidth > label.clientWidth && label.clientWidth < minimum) {
            label.classList.add(squeezed);
        }
    }
}
// The toolbar's width does not depend on the labels, so hiding one cannot
// trigger another resize. Called again for the new toolbar after a page
// loads in place.
let crumbObserver;
let crumbToolbarWidth = -1;
function observeCrumbToolbar() {
    const toolbar = document.querySelector(".reader-breadcrumbs")?.parentElement;
    if (!toolbar || typeof ResizeObserver !== "function")
        return;
    crumbObserver ?? (crumbObserver = new ResizeObserver(entries => {
        const next = entries[entries.length - 1].contentRect.width;
        if (next === crumbToolbarWidth)
            return;
        crumbToolbarWidth = next;
        updateCrumbLabels();
    }));
    crumbObserver.disconnect();
    crumbToolbarWidth = -1;
    crumbObserver.observe(toolbar);
}
function initializeCrumbLabels() {
    observeCrumbToolbar();
    document.fonts?.ready.then(updateCrumbLabels);
}
// Running head (partials/topbar.html): "Author · Title" centred as one
// line. When it does not fit (the title, which gives way first, is cut
// short), the author is dropped and the title has the whole line
// (literature.css, "Running head"). The head is replaced when a page loads
// in place, so the observer moves to the new one.
let runningHeadObserver;
function fitRunningHead() {
    const line = document.querySelector(".reader-running-head-line");
    if (!line)
        return;
    delete line.dataset.titleOnly;
    const author = line.querySelector(".reader-running-author");
    const book = line.querySelector(".reader-running-book");
    if (!author || !book)
        return;
    const clipped = (el) => el.scrollWidth > el.clientWidth + 1;
    if (clipped(author) || clipped(book))
        line.dataset.titleOnly = "true";
}
function observeRunningHead() {
    const head = document.querySelector(".reader-running-head");
    if (typeof ResizeObserver === "undefined") {
        fitRunningHead();
        return;
    }
    runningHeadObserver ?? (runningHeadObserver = new ResizeObserver(() => fitRunningHead()));
    runningHeadObserver.disconnect();
    if (head)
        runningHeadObserver.observe(head);
}
function initializeRunningHead() {
    observeRunningHead();
    // Its text grows and shrinks with the reader's text size, its box does not
    window.addEventListener(READER_SETTINGS_EVENT, () => window.requestAnimationFrame(fitRunningHead));
    // Widths change once the web font arrives
    document.fonts?.ready.then(fitRunningHead).catch(() => undefined);
}
// The Info dialog's lists of the reader's own books (my-books.ts): my-books.js
// is loaded the first time one is needed, unless this is the My books page,
// which has it already
async function fillInfoShelves(dialog) {
    const boxes = dialog.querySelectorAll("[data-shelf-book], [data-shelf-author]");
    if (boxes.length === 0)
        return;
    try {
        if (!window.literatureShelf)
            await loadScript("shelf");
    }
    catch (error) {
        console.error("Could not list your books here.", error);
        return;
    }
    for (const box of boxes)
        window.literatureShelf?.fillInfo(box);
}
// Info dialog (partials/info-dialog.html): opened by the info button in the
// top bar; the close button, Escape and a click on the
// backdrop close it, returning focus to the button that opened it. The
// buttons and the dialog's contents are replaced when a page loads in place,
// so clicks are matched as they happen rather than bound once.
function initializeInfoDialog() {
    const dialog = document.querySelector("#reader-info");
    if (!dialog)
        return;
    let opener = null;
    document.addEventListener("click", event => {
        const button = event.target instanceof Element ? event.target.closest(".reader-info-toggle") : null;
        if (!button || dialog.open)
            return;
        opener = button;
        dialog.showModal();
        void fillInfoShelves(dialog);
    });
    dialog.addEventListener("click", event => {
        if (event.target instanceof Element && event.target.closest(".reader-info-close"))
            dialog.close();
    });
    closeOnBackdropClick(dialog);
    dialog.addEventListener("close", () => {
        // The drawer may have closed meanwhile; only refocus a visible button
        if (opener && opener.offsetParent !== null)
            opener.focus();
        opener = null;
    });
}
// Initialize on DOM ready
document.addEventListener("DOMContentLoaded", () => {
    initializeNavigationDrawer();
    initializeSwipeNavigation();
    initializeCrumbMenus();
    initializeCrumbLabels();
    initializeInfoDialog();
    // page-loader.ts swapped another page into this one
    initializeRunningHead();
    window.addEventListener(PAGE_LOADED_EVENT, () => {
        setNavigationToggleState(false); // also updates the new menu button
        bindCrumbMenus();
        observeCrumbToolbar();
        observeRunningHead();
    });
});
// Single-letter shortcuts, beside the reader's arrows, "/" for search and "b" for a bookmark: m opens the menu, s the
// reading settings, c the chapter list and i the book's information. Each one presses the button that is there, so a
// key does nothing on a page without it; typing, an open dialog and modifier keys leave the keys alone.
document.addEventListener("keydown", event => {
    if (event.defaultPrevented || document.documentElement.dataset.readerLetterKeys === "false" || event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.key.length !== 1)
        return;
    const target = event.target;
    if (target?.closest("input, textarea, select, [contenteditable]") || document.querySelector("dialog[open]"))
        return;
    const press = (selector) => {
        const control = [...document.querySelectorAll(selector)].find(element => element.getClientRects().length > 0)
            ?? document.querySelector(selector);
        if (!control)
            return;
        event.preventDefault();
        control.click();
        if (control instanceof HTMLElement && control.matches("summary"))
            control.focus();
    };
    switch (event.key.toLowerCase()) {
        case "m":
            press(".reader-menu-toggle");
            break;
        case "s":
            press(".reader-settings-button");
            break;
        case "c":
            press(".reader-chapter-menu summary");
            break;
        case "i":
            press(".reader-info-toggle");
            break;
    }
});

// reader-settings.ts — reading Settings dialog, last-location resume, share,
// and font-size gestures. Compiled output: hugo/assets/js/reader-settings.js
//
// This script is the single owner of the reader Settings. Other scripts read
// and change them through window.literatureReader and listen for the
// "reader-settings-changed" event.
"use strict";
// ── Icons ──────────────────────────────────────────────────────────────
// Markup for an icon from the SVG sprite file, whose hashed address the
// Hugo layouts put on <html data-icon-sprite>
// (hugo/layouts/partials/icon-sprite-url.html). Also used by reader-mode.ts.
function iconMarkup(name, className = "") {
    const classes = className ? `icon ${className}` : "icon";
    const sprite = document.documentElement.dataset.iconSprite ?? "";
    return `<svg class="${classes}" aria-hidden="true" focusable="false"><use href="${sprite}#icon-${name}"></use></svg>`;
}
// ── Constants ──────────────────────────────────────────────────────────
const STORAGE_KEY = "literature.org.readerSettings";
const LAST_LOCATION_KEY = "literature.org.lastReadingLocation";
const HOME_VISITED_KEY = "literature.org.home-visited";
const MIN_SIZE = 6;
const MAX_SIZE = 32;
const DEFAULTS = {
    width: "normal",
    font: "open-sans",
    size: 16,
    lineSpacing: "normal",
    theme: "system",
    resumeLastLocation: true,
    mode: "page",
    bookMode: true,
    letterKeys: true,
};
const LEGACY_SIZES = { small: 14, medium: 16, large: 20 };
const ALLOWED = {
    width: ["narrow", "normal", "wide"],
    font: ["open-sans", "karla", "literata", "georgia", "times", "arial", "verdana", "opendyslexic"],
    theme: ["light", "dark", "system"],
    lineSpacing: ["normal", "medium", "double"],
    mode: ["scroll", "page"],
};
// The font choices in Settings. Each entry is styled in its own face, which
// desktop Chrome and Firefox show as a preview (other browsers draw their
// own plain menu). The families match --reader-font-family in literature.css.
const FONT_CHOICES = [
    ["arial", "Arial", "sans-serif", "Arial, sans-serif"],
    ["georgia", "Georgia", "serif", "Georgia, serif"],
    ["karla", "Karla", "", "Karla, sans-serif"],
    ["literata", "Literata", "serif, made for reading on screen", "Literata, Georgia, serif"],
    ["opendyslexic", "Open Dyslexic", "dyslexia-friendly", "'OpenDyslexic', sans-serif"],
    ["open-sans", "Open Sans", "default", "'Open Sans', Karla, sans-serif"],
    ["times", "Times New Roman", "serif", "'Times New Roman', serif"],
    ["verdana", "Verdana", "sans-serif", "Verdana, sans-serif"],
];
// ── State ──────────────────────────────────────────────────────────────
let readerSettings = { ...DEFAULTS };
let dialog;
let readerStatus;
let loadError = false;
// ── Helpers ────────────────────────────────────────────────────────────
function readerArticle() {
    return document.querySelector("article.reader-content");
}
function clampSize(size) {
    return Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.round(size)));
}
function isAllowed(key, value) {
    if (key === "size")
        return Number.isInteger(value) && value >= MIN_SIZE && value <= MAX_SIZE;
    if (key === "resumeLastLocation" || key === "bookMode" || key === "letterKeys")
        return typeof value === "boolean";
    const allowed = ALLOWED[key];
    return allowed !== undefined && allowed.includes(value);
}
function setStatus(message) {
    if (readerStatus)
        readerStatus.textContent = message;
}
// The bars and running head grow and shrink with the text at 40% of its
// rate: 1 at 16pt (literature.css, --reader-ui-scale). head.ts repeats this
// before the first paint.
function uiScale(size) {
    return Math.round((1 + ((size - 16) / 16) * 0.4) * 1000) / 1000;
}
function applySettings() {
    const root = document.documentElement;
    root.dataset.readerWidth = readerSettings.width;
    root.dataset.readerFont = readerSettings.font;
    root.dataset.readerSize = String(readerSettings.size);
    root.dataset.readerTheme = readerSettings.theme;
    root.dataset.readerLineSpacing = readerSettings.lineSpacing;
    root.dataset.readerMode = readerSettings.mode;
    root.dataset.readerBookmode = String(readerSettings.bookMode);
    root.dataset.readerLetterKeys = String(readerSettings.letterKeys);
    root.style.setProperty("--reader-font-size", `${readerSettings.size}pt`);
    root.style.setProperty("--reader-ui-scale", String(uiScale(readerSettings.size)));
}
function loadSettings() {
    try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved === null)
            return;
        const parsed = JSON.parse(saved);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new Error("Saved reader Settings are not an object.");
        }
        for (const key of Object.keys(DEFAULTS)) {
            const value = key === "size" && typeof parsed.size === "string" &&
                Object.prototype.hasOwnProperty.call(LEGACY_SIZES, parsed.size)
                ? LEGACY_SIZES[parsed.size]
                : parsed[key];
            if (isAllowed(key, value))
                readerSettings[key] = value;
        }
    }
    catch (error) {
        console.error("Could not read saved reader Settings.", error);
        loadError = true;
    }
}
function saveSettings(successMessage) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(readerSettings));
        setStatus(successMessage);
    }
    catch (error) {
        console.error("Could not save reader Settings in this browser.", error);
        setStatus("Settings apply for this visit, but could not be saved in this browser.");
    }
}
// Apply, save and announce a change. Invalid values are ignored.
function updateSettings(changes, message = "Settings saved in this browser.") {
    const changed = [];
    for (const key of Object.keys(changes)) {
        const value = changes[key];
        if (!isAllowed(key, value) || readerSettings[key] === value)
            continue;
        readerSettings[key] = value;
        changed.push(key);
    }
    if (changed.length === 0)
        return;
    applySettings();
    syncControls();
    saveSettings(message);
    window.dispatchEvent(new CustomEvent(READER_SETTINGS_EVENT, {
        detail: { settings: { ...readerSettings }, changed },
    }));
    if (changed.includes("resumeLastLocation"))
        initializeLastLocation();
}
function resetSettings() {
    const changed = Object.keys(DEFAULTS)
        .filter((key) => readerSettings[key] !== DEFAULTS[key]);
    readerSettings = { ...DEFAULTS };
    applySettings();
    syncControls();
    saveSettings("Reading Settings reset to defaults.");
    window.dispatchEvent(new CustomEvent(READER_SETTINGS_EVENT, {
        detail: { settings: { ...readerSettings }, changed },
    }));
    initializeLastLocation();
}
// Give every paragraph a stable id so a location can be saved and shared.
// On chapters every paragraph also opens with a bookmark spot: an empty
// span that is the first-line indent of prose, and that reading-progress.ts
// turns into a bookmark when clicked. Verse (lines broken, or opening with
// spaces) is inset as a whole instead, with the spot in the inset, so its
// lines stay aligned (literature.css, "Bookmark spots"). Both are in place
// before page mode measures its pages (reader-mode.ts, activatePage()).
//
// Called on every scroll and page turn, so the list is kept until the page
// changes: loading a page in place (page-loader.ts) replaces the article's
// children, and with them its first child.
let paragraphList;
// Puts a verse line's spot just before its first word, after any spaces that
// indent the line, so the bookmark area is beside the text. Its negative
// margin (literature.css) leaves the text where it was.
function insertBeforeText(paragraph, spot) {
    for (const node of paragraph.childNodes) {
        if (!(node instanceof Text)) {
            paragraph.insertBefore(spot, node);
            return;
        }
        const spaces = node.data.length - node.data.replace(/^[\s\u00a0]+/, "").length;
        if (spaces === node.data.length)
            continue;
        paragraph.insertBefore(spot, spaces > 0 ? node.splitText(spaces) : node);
        return;
    }
    paragraph.append(spot);
}
function ensureParagraphIds() {
    const article = readerArticle();
    if (!article)
        return [];
    const chapter = document.querySelector(".reader-running-head") !== null;
    if (paragraphList && paragraphList.article === article && paragraphList.first === article.firstChild &&
        paragraphList.chapter === chapter) {
        return paragraphList.paragraphs;
    }
    const paragraphs = [...article.querySelectorAll("p")];
    paragraphList = { article, first: article.firstChild, chapter, paragraphs };
    paragraphs.forEach((paragraph, index) => {
        if (!paragraph.id)
            paragraph.id = `reader-paragraph-${index + 1}`;
        if (!chapter || paragraph.querySelector(":scope > .reader-bookmark-spot"))
            return;
        // A paragraph that is only a picture (books from readers' files,
        // import.ts): no indent to bookmark it by, and the picture centred
        // (literature.css)
        if (!(paragraph.textContent ?? "").trim() && paragraph.querySelector("img")) {
            paragraph.classList.add("reader-picture");
            return;
        }
        if (paragraph.querySelector("br") || /^[\s\u00a0]/.test(paragraph.textContent ?? "")) {
            paragraph.classList.add("reader-verse");
        }
        const spot = document.createElement("span");
        spot.className = "reader-bookmark-spot";
        spot.setAttribute("aria-hidden", "true");
        spot.title = "Bookmark this paragraph";
        insertBeforeText(paragraph, spot);
    });
    return paragraphs;
}
function isPaged() {
    return document.documentElement.dataset.readerPaged === "true";
}
// The area of the screen the text is read in: the page box in page mode,
// otherwise the viewport below the toolbar and the running head that
// hangs below it on chapters (partials/topbar.html).
function readingBounds() {
    const article = readerArticle();
    if (isPaged() && article) {
        const box = article.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom, left: box.left, right: box.right };
    }
    const toolbarBottom = Math.max(document.querySelector(".reader-toolbar")?.getBoundingClientRect().bottom ?? 0, document.querySelector(".reader-running-head")?.getBoundingClientRect().bottom ?? 0);
    return { top: Math.max(0, toolbarBottom), bottom: window.innerHeight, left: 0, right: window.innerWidth };
}
// The paragraphs with some of their text on screen, in order. They come one
// after another in reading order: down the page when scrolling, and across
// the columns (from the right in right-to-left text) in page mode. So the
// first is found by halving (a long chapter has hundreds of paragraphs, and
// this runs on every scroll), and the search stops at the first paragraph
// after the area.
function visibleParagraphs(firstOnly = false) {
    const area = readingBounds();
    const paged = isPaged();
    const article = readerArticle();
    const rtl = paged && article !== null && getComputedStyle(article).direction === "rtl";
    const paragraphs = ensureParagraphIds();
    const boxes = (index) => [...paragraphs[index].getClientRects()].filter(rect => rect.width > 0 || rect.height > 0);
    // Wholly before the area: its last part ends before the area starts
    const before = (rects) => {
        const last = rects[rects.length - 1];
        if (!paged)
            return last.bottom <= area.top;
        return rtl ? last.left >= area.right : last.right <= area.left;
    };
    // Wholly after it: its first part starts after the area ends
    const after = (rects) => {
        const first = rects[0];
        if (!paged)
            return first.top >= area.bottom;
        return rtl ? first.right <= area.left : first.left >= area.right;
    };
    // The first paragraph not wholly before the area. One with no box (hidden)
    // is judged by the next one that has.
    let low = 0;
    let high = paragraphs.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        let probe = middle;
        let rects = boxes(probe);
        while (rects.length === 0 && ++probe < high)
            rects = boxes(probe);
        if (rects.length > 0 && before(rects))
            low = probe + 1;
        else
            high = middle;
    }
    const found = [];
    for (let index = low; index < paragraphs.length; index++) {
        const rects = boxes(index);
        if (rects.length === 0)
            continue;
        if (after(rects))
            break;
        const onScreen = rects.some((rect) => rect.bottom > area.top && rect.top < area.bottom &&
            rect.right > area.left && rect.left < area.right);
        if (onScreen) {
            found.push(paragraphs[index]);
            if (firstOnly)
                break;
        }
        else if (found.length > 0) {
            break;
        }
    }
    return found;
}
function visibleParagraph() {
    return visibleParagraphs(true)[0];
}
function syncControls() {
    if (!dialog)
        return;
    dialog.querySelectorAll("[name]").forEach((el) => {
        const value = readerSettings[el.name];
        if (el.type === "checkbox")
            el.checked = Boolean(value);
        else if (el.type === "radio")
            el.checked = el.value === String(value);
        else
            el.value = String(value);
    });
    const sizeValue = dialog.querySelector("#reader-settings-size-value");
    if (sizeValue)
        sizeValue.textContent = `${readerSettings.size} pt`;
    const sizeSlider = dialog.querySelector("#reader-settings-size");
    if (sizeSlider)
        sizeSlider.setAttribute("aria-valuetext", `${readerSettings.size} points`);
    // Two pages side by side only applies in page mode
    const bookMode = dialog.querySelector("[name=bookMode]");
    if (bookMode)
        bookMode.disabled = readerSettings.mode !== "page";
}
// ── Dialog ─────────────────────────────────────────────────────────────
// A row of the Settings grid: a label and a set of radio buttons drawn as
// one joined bar of buttons. They stay real radios, so the arrow keys move
// between them and syncControls() and the change handler treat them as such.
function segmented(name, label, choices) {
    const labelId = `reader-settings-${name}-label`;
    return `
      <span id="${labelId}">${label}</span>
      <div class="reader-settings-segmented" role="radiogroup" aria-labelledby="${labelId}">${choices.map(([value, icon, text]) => `
        <label><input type="radio" name="${name}" value="${value}"><span>${iconMarkup(icon)} ${text}</span></label>`).join("")}
      </div>`;
}
function createDialog() {
    dialog = document.createElement("dialog");
    dialog.className = "reader-settings-dialog";
    dialog.setAttribute("aria-labelledby", "reader-settings-title");
    dialog.innerHTML = `
    <div class="reader-settings-heading">
      <h2 id="reader-settings-title">Reading Settings</h2>
      <button class="reader-button" type="button" aria-label="Close reading Settings">
        ${iconMarkup("close", "md-lit")}
      </button>
    </div>
    <h3 class="reader-settings-group">Text</h3>
    <div class="reader-settings-grid">
      <label for="reader-settings-font">Font</label>
      <select id="reader-settings-font" name="font">${FONT_CHOICES.map(([value, name, note, family]) => `
        <option value="${value}" style="font-family: ${family}">${name}${note ? ` (${note})` : ""}</option>`).join("")}
      </select>
      <label for="reader-settings-size">Size</label>
      <div class="reader-settings-size">
        <button type="button" class="reader-settings-step" data-step="-1" aria-label="Smaller text">A</button>
        <input id="reader-settings-size" name="size" type="range" min="${MIN_SIZE}" max="${MAX_SIZE}" step="1" value="16"
          aria-describedby="reader-settings-size-value">
        <button type="button" class="reader-settings-step reader-settings-step-up" data-step="1" aria-label="Larger text">A</button>
        <output id="reader-settings-size-value" for="reader-settings-size">16 pt</output>
      </div>
      ${segmented("theme", "Theme", [
        ["light", "wb_sunny", "Light"],
        ["dark", "brightness_3", "Dark"],
        ["system", "brightness_auto", "System"],
    ])}
    </div>
    <h3 class="reader-settings-group">Layout</h3>
    <div class="reader-settings-grid">
      ${segmented("width", "Width", [
        ["narrow", "format_indent_decrease", "Narrow"],
        ["normal", "format_align_justify", "Normal"],
        ["wide", "format_indent_increase", "Wide"],
    ])}
      ${segmented("lineSpacing", "Line spacing", [
        ["normal", "line_spacing_normal", "Normal"],
        ["medium", "line_spacing_medium", "Medium"],
        ["double", "line_spacing_double", "Double"],
    ])}
      ${segmented("mode", "Mode", [
        ["page", "import_contacts", "Page"],
        ["scroll", "vertical_align_bottom", "Scroll"],
    ])}
      <label class="reader-settings-check reader-settings-book-mode">
        <input type="checkbox" name="bookMode">
        Two pages side by side on wide screens
      </label>
    </div>
    <label class="reader-settings-check">
      <input type="checkbox" name="resumeLastLocation">
      Reopen my last reading place when I visit the home page
    </label>
    <label class="reader-settings-check">
      <input type="checkbox" name="letterKeys">
      Keyboard shortcuts with single letters (/ b m s c i)
    </label>
    <p class="reader-settings-privacy">Saved only in this browser, never sent to literature.org. <a href="#" class="reader-settings-reset-link">Reset to defaults</a></p>
    <p class="reader-settings-status" role="status" aria-live="polite"></p>
  `;
    addVersionControls(dialog);
    document.body.appendChild(dialog);
    readerStatus = dialog.querySelector(".reader-settings-status") ?? undefined;
    if (loadError)
        setStatus("Saved Settings could not be read. Defaults are being used.");
    dialog.querySelector(".reader-settings-heading button")
        ?.addEventListener("click", () => dialog.close());
    dialog.querySelectorAll(".reader-settings-step").forEach((button) => {
        button.addEventListener("click", () => {
            updateSettings({ size: clampSize(readerSettings.size + Number(button.dataset.step)) });
        });
    });
    dialog.querySelector(".reader-settings-reset-link")?.addEventListener("click", (event) => {
        event.preventDefault();
        resetSettings();
    });
    closeOnBackdropClick(dialog);
    dialog.addEventListener("change", (event) => {
        const control = event.target;
        if (!control.name)
            return;
        const value = control.type === "checkbox"
            ? control.checked
            : control.name === "size" ? Number(control.value) : control.value;
        updateSettings({ [control.name]: value });
    });
    // Live preview while the size slider is dragged; "change" saves it.
    dialog.addEventListener("input", (event) => {
        const control = event.target;
        if (control.name !== "size")
            return;
        updateSettings({ size: Number(control.value) });
    });
}
// ── Font-size gestures ─────────────────────────────────────────────────
// Pinch and Ctrl+wheel set the text size on every page. Set up once: the
// page's <article> is kept when pages load in place (page-loader.ts).
function initializeFontSizeGestures() {
    const article = document.querySelector("body > article");
    if (!article || article.dataset.fontSizeGesturesInitialized)
        return;
    article.dataset.fontSizeGesturesInitialized = "true";
    // Two-finger pinch
    let pinch;
    const distanceBetweenTouches = (touches) => {
        if (touches.length < 2)
            return 0;
        return Math.hypot(touches[0].pageX - touches[1].pageX, touches[0].pageY - touches[1].pageY);
    };
    article.addEventListener("touchstart", (event) => {
        if (event.touches.length !== 2) {
            pinch = undefined;
            return;
        }
        if (event.target instanceof Element && event.target.closest("a, button, input, select, textarea"))
            return;
        const distance = distanceBetweenTouches(event.touches);
        if (distance > 0)
            pinch = { distance, size: readerSettings.size };
    }, { passive: true });
    article.addEventListener("touchmove", (event) => {
        if (!pinch || event.touches.length !== 2)
            return;
        event.preventDefault();
        updateSettings({ size: clampSize(pinch.size * distanceBetweenTouches(event.touches) / pinch.distance) });
    }, { passive: false });
    const finishPinch = () => { pinch = undefined; };
    article.addEventListener("touchend", (event) => {
        if (event.touches.length < 2)
            finishPinch();
    }, { passive: true });
    article.addEventListener("touchcancel", finishPinch, { passive: true });
    // Ctrl/Cmd + mouse wheel anywhere on the page, instead of browser zoom
    let wheelDelta = 0;
    document.addEventListener("wheel", (event) => {
        if (!event.ctrlKey && !event.metaKey)
            return;
        if (Math.abs(event.deltaY) < Math.abs(event.deltaX))
            return;
        event.preventDefault();
        wheelDelta -= event.deltaY * 0.02;
        const steps = Math.trunc(wheelDelta);
        if (steps === 0)
            return;
        wheelDelta -= steps;
        updateSettings({ size: clampSize(readerSettings.size + steps) });
    }, { passive: false });
}
// ── Settings button ────────────────────────────────────────────────────
function addSettingsButton(drawer) {
    if (drawer.querySelector(".reader-settings-button"))
        return;
    const menu = drawer.querySelector("#sidebar-links") || drawer;
    const button = document.createElement("button");
    button.className = "reader-bar-item reader-button reader-settings-button";
    button.type = "button";
    button.title = "Reading Settings";
    button.setAttribute("aria-label", "Reading Settings");
    button.innerHTML = `${iconMarkup("settings", "md-lit")}<span class="reader-drawer-label">Reading Settings</span>`;
    button.addEventListener("click", openSettings);
    menu.insertBefore(button, menu.querySelector(".reader-drawer-help"));
}
function openSettings() {
    if (!dialog || dialog.open)
        return;
    syncControls();
    dialog.showModal();
}
// ── Last location ──────────────────────────────────────────────────────
// atLoad: a real page load. Only that may send the home page on to the last
// location; the reader going home within the site (page-loader.ts) or
// changing the setting must stay there.
function initializeLastLocation(atLoad = false) {
    if (!readerSettings.resumeLastLocation)
        return;
    // On the home page, offer to continue where the reader left off
    if ((window.location.pathname === "/" || window.location.pathname === "/index.html") &&
        !window.location.search && !window.location.hash) {
        if (!atLoad)
            return;
        try {
            // Don't redirect if the reader explicitly navigated home in this tab
            if (sessionStorage.getItem(HOME_VISITED_KEY))
                return;
            if (document.referrer && new URL(document.referrer).origin === window.location.origin)
                return;
            const savedLocation = localStorage.getItem(LAST_LOCATION_KEY);
            if (!savedLocation)
                return;
            const destination = new URL(savedLocation, window.location.origin);
            // Only a chapter of a book (bookOfChapter(), reading-progress.ts):
            // before 2026-12-01 other pages such as My books were saved too
            if (destination.origin !== window.location.origin || !bookOfChapter(destination.pathname))
                return;
            window.location.replace(destination.href);
        }
        catch (error) {
            console.error("Could not restore the last reading location.", error);
        }
        return;
    }
    const article = readerArticle();
    if (!article || article.dataset.lastLocationInitialized)
        return;
    article.dataset.lastLocationInitialized = "true";
    ensureParagraphIds();
    // In page mode, reader-mode.js turns to the page holding the fragment.
    if (window.location.hash && readerSettings.mode !== "page") {
        let fragment;
        try {
            fragment = decodeURIComponent(window.location.hash.slice(1));
        }
        catch (error) {
            fragment = window.location.hash.slice(1);
        }
        document.getElementById(fragment)?.scrollIntoView({ block: "start" });
    }
    // The location itself is saved with the reading place (reading-progress.ts)
}
// The last reading location, for the home page to reopen: called by
// reading-progress.ts as it records the reading place in a chapter
function saveLastLocation(address) {
    if (!readerSettings.resumeLastLocation)
        return;
    try {
        localStorage.setItem(LAST_LOCATION_KEY, address);
    }
    catch (error) {
        console.error("Could not save the last reading location.", error);
    }
}
// ── Share button ───────────────────────────────────────────────────────
// What the Share button shares on this page, from its address:
// /, /authors/, /authors/<author>/, /authors/<author>/<book>/ and chapters
// below that. Only chapters share a paragraph-level reading location.
function shareTarget() {
    const parts = window.location.pathname.split("/").filter(Boolean);
    if (parts.length === 0 || (parts.length === 1 && parts[0] === "index.html")) {
        return { label: "Share literature.org", chapter: false };
    }
    if (parts[0] === "authors") {
        if (parts.length === 1)
            return { label: "Share the authors list", chapter: false };
        if (parts.length === 2)
            return { label: "Share this author", chapter: false };
        if (parts.length === 3)
            return { label: "Share this book", chapter: false };
        if (readerArticle())
            return { label: "Share this location", chapter: true };
    }
    return { label: "Share this page", chapter: false };
}
// In the drawer, under Search, on every page but those of a book
// from the reader's own device (/local/, import.ts): they are only in this
// browser, so a link to one would lead nowhere
function initializeShareButton(drawer) {
    const menu = drawer.querySelector("#sidebar-links") || drawer;
    if (menu.querySelector(".reader-share-button"))
        return;
    if (window.location.pathname.startsWith("/local/"))
        return;
    const target = shareTarget();
    const button = document.createElement("button");
    button.className = "reader-bar-item reader-button reader-share-button";
    button.type = "button";
    button.title = target.label;
    button.setAttribute("aria-label", target.label);
    button.innerHTML = `${iconMarkup("share", "md-lit")}<span class="reader-drawer-label">${target.label}</span>`;
    const statusEl = document.createElement("span");
    statusEl.className = "reader-visually-hidden";
    statusEl.setAttribute("role", "status");
    statusEl.setAttribute("aria-live", "polite");
    const divider = menu.querySelector(".reader-drawer-divider");
    menu.insertBefore(button, divider);
    menu.insertBefore(statusEl, divider);
    button.addEventListener("click", () => {
        const destination = new URL(window.location.href);
        destination.hash = "";
        if (target.chapter) {
            const paragraph = visibleParagraph();
            if (paragraph)
                destination.hash = paragraph.id;
        }
        void shareAddress(destination.href, document.title, statusEl);
    });
}
// Share an address with the device's share sheet where there is one,
// otherwise copy it. What happened goes in `status`, a role="status" element
// (read out by screen readers, and shown where the page shows it). Also used
// by the lists on the My books page (reading-progress.ts, offline.ts).
async function shareAddress(url, title, status) {
    if (typeof navigator.share === "function") {
        try {
            await navigator.share({ title, url });
        }
        catch (error) {
            if (error.name === "AbortError")
                return;
            console.error("Could not share.", error);
            status.textContent = "Could not share.";
        }
        return;
    }
    try {
        await navigator.clipboard.writeText(url);
        status.textContent = "Link copied.";
        setTimeout(() => { status.textContent = ""; }, 2000);
    }
    catch (error) {
        console.error("Could not copy the link.", error);
        status.textContent = `Copy: ${url}`;
    }
}
// ── Public API ─────────────────────────────────────────────────────────
// Called from the drawer's home link so the home page does not redirect
window.__literatureHomeClick = function () {
    try {
        sessionStorage.setItem(HOME_VISITED_KEY, "true");
    }
    catch (_) { /* noop */ }
};
window.literatureReader = {
    getSettings: () => ({ ...readerSettings }),
    updateSettings,
    visibleParagraph,
    visibleParagraphs: () => visibleParagraphs(),
    ensureParagraphIds,
    openSettings,
};
window.initializeReaderSettings = function (drawer) {
    if (!document.body || !drawer)
        return;
    if (!dialog) {
        createDialog();
        syncControls();
        initializeLastLocation(true);
    }
    initializeFontSizeGestures();
    initializeShareButton(drawer);
    addSettingsButton(drawer);
};
// ── Initialization ─────────────────────────────────────────────────────
// Apply saved Settings as soon as this deferred script runs, before
// reader-mode.js lays out the page.
loadSettings();
applySettings();
function startReaderSettings() {
    window.initializeReaderSettings(document.getElementById("sidebar"));
    // page-loader.ts swapped another page in (PAGE_LOADED_EVENT, hugo-nav.ts):
    // Share and Settings go back into the new drawer links, and a chapter may
    // now need its paragraphs and gestures
    window.addEventListener(PAGE_LOADED_EVENT, () => {
        window.initializeReaderSettings(document.getElementById("sidebar"));
        initializeLastLocation(); // once a chapter is shown; no-op after that
    });
}
if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startReaderSettings);
}
else {
    startReaderSettings();
}

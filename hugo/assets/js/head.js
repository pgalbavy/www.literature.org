"use strict";
// head.ts — run from <head> before the page is drawn (partials/head.html),
// apart from the bundle. Compiled output: hugo/assets/js/head.js. A file, not
// a script written into the page, so the Content-Security-Policy
// (static/_headers) need allow no inline scripts.
(() => {
    "use strict";
    const root = document.documentElement;
    // Lets the CSS hide controls that need the scripts (literature.css,
    // "Without JavaScript")
    root.classList.add("js");
    const preloadFont = () => {
        const link = document.createElement("link");
        link.rel = "preload";
        link.as = "font";
        link.type = "font/woff2";
        link.crossOrigin = "anonymous";
        link.href = "/fonts/open-sans-latin-400-normal.woff2";
        document.head.appendChild(link);
    };
    // The reader's font, theme, text size and line spacing change the page, so set
    // them
    // now; reader-settings.js checks and applies all Settings later
    try {
        const saved = JSON.parse(localStorage.getItem("literature.org.readerSettings") || "{}") || {};
        for (const key of ["font", "theme", "lineSpacing"]) {
            const value = saved[key];
            if (typeof value === "string" && /^[a-z-]+$/.test(value)) {
                root.dataset["reader" + key.charAt(0).toUpperCase() + key.slice(1)] = value;
            }
        }
        // The site's font is fetched early only for readers who read in it
        if (!root.dataset.readerFont || root.dataset.readerFont === "open-sans")
            preloadFont();
        // 6 to 32
        if (typeof saved.size === "number" && Math.min(Math.max(saved.size, 6), 32) === saved.size) {
            root.dataset.readerSize = String(saved.size);
            root.style.setProperty("--reader-font-size", saved.size + "pt");
            // The bars follow at 40% of the rate (uiScale() in reader-settings.ts)
            root.style.setProperty("--reader-ui-scale", String(1 + (saved.size - 16) / 16 * 0.4));
        }
    }
    catch (_) {
        // reader-settings.js reports unreadable Settings; the default font
        preloadFont();
    }
})();

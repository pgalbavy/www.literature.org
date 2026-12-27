"use strict";
// not-found.ts — the 404 page (layouts/404.html): suggests the nearest book
// or author page that exists, e.g. the book's contents for a chapter address
// that no longer works. Compiled output: hugo/assets/js/not-found.js
(() => {
    "use strict";
    const suggestion = document.querySelector(".reader-not-found-suggestion");
    const parts = location.pathname.split("/").filter(Boolean);
    if (!suggestion || parts[0] !== "authors" || typeof fetch !== "function")
        return;
    const candidates = [];
    for (let depth = Math.min(parts.length - 1, 3); depth >= 2; depth--) {
        candidates.push("/" + parts.slice(0, depth).join("/") + "/");
    }
    const next = () => {
        const path = candidates.shift();
        if (!path)
            return;
        fetch(path, { credentials: "same-origin" }).then(async (response) => {
            if (!response.ok) {
                next();
                return;
            }
            const title = new DOMParser().parseFromString(await response.text(), "text/html").title.replace(/ - literature\.org$/, "");
            const link = document.createElement("a");
            link.href = path;
            link.textContent = title || path;
            suggestion.append("You may be looking for ", link, ".");
            suggestion.hidden = false;
        }).catch(() => { });
    };
    next();
})();

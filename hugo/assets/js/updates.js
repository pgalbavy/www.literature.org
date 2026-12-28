// updates.ts — the site's version, the notice of what changed, and checking
// for a newer version. Compiled output: hugo/assets/js/updates.js
//
// The releases come from hugo/data/releases.json, newest first: the build
// puts them into the bundle as SITE_RELEASES (baseof.html), so they are
// those of the code that is running, and the newest version number into
// /version.json, which says what the site has now.
//
// Pages load in place (page-loader.ts), so an app left open keeps running
// the old code. A newer version found on coming back to it is taken at the
// next page, by loading that page normally.
"use strict";
const RELEASE_SEEN_KEY = "literature.org.release"; // the last one the reader was told of
const UPDATE_CHECK_MS = 60 * 60 * 1000; // at most this often on coming back
let updateWaiting = false; // read by page-loader.ts
let lastUpdateCheck = Date.now();
// "v1.2.3" → [1, 2, 3]; positive when a is newer than b
function compareVersions(a, b) {
    const parts = (version) => (version.match(/\d+/g) ?? []).map(Number);
    const left = parts(a), right = parts(b);
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
        const difference = (left[i] ?? 0) - (right[i] ?? 0);
        if (difference)
            return difference;
    }
    return 0;
}
async function checkForUpdate() {
    lastUpdateCheck = Date.now();
    try {
        const response = await fetch("/version.json", { cache: "no-store" });
        if (!response.ok)
            return "failed";
        const { version } = await response.json();
        if (compareVersions(String(version), SITE_RELEASES[0].version) <= 0)
            return "current";
        updateWaiting = true;
        return "newer";
    }
    catch (_) {
        return "failed"; // offline
    }
}
function showReleaseNotes(releases, title, onClose) {
    const dialog = document.createElement("dialog");
    dialog.className = "reader-settings-dialog reader-release-dialog";
    dialog.setAttribute("aria-labelledby", "reader-release-title");
    dialog.innerHTML = `
    <div class="reader-settings-heading">
      <h2 id="reader-release-title"></h2>
      <button class="reader-button" type="button" aria-label="Close">${iconMarkup("close", "md-lit")}</button>
    </div>`;
    dialog.querySelector("h2").textContent = title;
    for (const release of releases) {
        const heading = document.createElement("h3");
        heading.className = "reader-settings-group";
        heading.textContent = `${release.version} · ${release.date}`;
        const list = document.createElement("ul");
        for (const note of release.notes)
            list.appendChild(document.createElement("li")).textContent = note;
        dialog.append(heading, list);
    }
    dialog.querySelector("button").addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => { dialog.remove(); onClose?.(); });
    closeOnBackdropClick(dialog);
    document.body.appendChild(dialog);
    dialog.showModal();
}
// "v2.1.3" → "v2.1": patch releases (fixes) are not announced (RELEASING.md)
function featureVersion(version) {
    return version.replace(/\.\d+$/, "");
}
// Once after an update. A first visit is told nothing. Remembered only when
// the box is closed, in case the page moves on before it is read.
function announceRelease() {
    const current = SITE_RELEASES[0].version;
    const remember = () => {
        try {
            localStorage.setItem(RELEASE_SEEN_KEY, current);
        }
        catch (_) { /* noop */ }
    };
    let seen;
    let returning;
    try {
        seen = localStorage.getItem(RELEASE_SEEN_KEY);
        // Readers from before versions were kept have other things saved
        returning = Object.keys(localStorage).some(key => key.startsWith("literature.org."));
    }
    catch (_) {
        return; // nothing can be remembered, so it would show every time
    }
    if (seen === null && !returning) {
        remember();
        return;
    }
    // An older page from the offline copies must not announce itself
    if (seen !== null && compareVersions(current, seen) <= 0)
        return;
    if (seen !== null && compareVersions(featureVersion(current), featureVersion(seen)) <= 0) {
        remember();
        return;
    }
    // A reader from before versions were kept is told of the latest features
    const unseen = seen === null ?
        SITE_RELEASES.filter(release => featureVersion(release.version) === featureVersion(current)) :
        SITE_RELEASES.filter(release => compareVersions(release.version, seen) > 0);
    showReleaseNotes(unseen, "literature.org has been updated", remember);
}
// The version line in Reading Settings (reader-settings.ts)
function addVersionControls(dialog) {
    const section = document.createElement("div");
    section.className = "reader-settings-version";
    section.innerHTML = `
    <p>Version ${SITE_RELEASES[0].version}</p>
    <p><button type="button" data-action="check">Check for updates</button>
      <button type="button" data-action="notes">What’s new</button>
      <button type="button" data-action="reload">Reload</button></p>
    <p role="status" aria-live="polite"></p>`;
    const status = section.querySelector("[role=status]");
    section.addEventListener("click", async (event) => {
        const action = event.target.closest("[data-action]")?.dataset.action;
        if (action === "reload")
            window.location.reload();
        else if (action === "notes")
            showReleaseNotes(SITE_RELEASES, "What’s new");
        else if (action === "check") {
            status.textContent = "Checking…";
            const result = await checkForUpdate();
            if (result === "newer")
                window.location.reload();
            else
                status.textContent = result === "current" ? "You have the latest version." : "Could not check: are you offline?";
        }
    });
    dialog.appendChild(section);
}
function initializeUpdates() {
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden && !updateWaiting && Date.now() - lastUpdateCheck > UPDATE_CHECK_MS)
            void checkForUpdate();
    });
    announceRelease();
}
if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initializeUpdates);
}
else {
    initializeUpdates();
}

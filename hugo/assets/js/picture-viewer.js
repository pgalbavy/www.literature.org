// picture-viewer.ts — a picture shown smaller than it is, in the text of a
// chapter (in practice a book from the reader's own file, import.ts), opens
// as large as the screen allows. Compiled output:
// hugo/assets/js/picture-viewer.js (bundled after my-books.js).
//
// Such pictures are marked "reader-zoomable": a zoom-in cursor, reachable
// with Tab, and a click, tap, Enter or Space opens the viewer. In it the
// picture fits the screen; selecting it shows it at its full size, to
// scroll (or pinch) around, centred where it was selected, and selecting
// it again fits it back. Esc, the close button or a click outside the
// picture closes it. In page mode only the middle of a picture opens it
// (pictureZoomTarget), and a click or tap near its edges in the page's side
// strips still turns the page (turnZoneAt(), reader-mode.ts), as does a
// swipe across it. A picture inside a link is left to the link (an anchor
// without href is not one).
"use strict";
let pictureViewer;
let pictureOpener;
// The middle of a picture, in each direction, that opens it in page mode
const PICTURE_ZOOM_AREA = 0.6;
// The zoomable picture at a point, if the point opens it: anywhere on it when
// scrolling, but only its middle in page mode, where a tap at the side of the
// page turns it, and a picture (a cover, say) can fill the page.
function pictureZoomTarget(target, x, y) {
    const image = target instanceof Element ? target.closest("img.reader-zoomable") : null;
    if (!image || !pagedActive)
        return image;
    const box = image.getBoundingClientRect();
    const edge = (1 - PICTURE_ZOOM_AREA) / 2;
    return Math.abs((x - box.left) / box.width - 0.5) <= 0.5 - edge &&
        Math.abs((y - box.top) / box.height - 0.5) <= 0.5 - edge ? image : null;
}
// Shown smaller than its own size, so there is more to see
function pictureScaledDown(image) {
    const box = image.getBoundingClientRect();
    return image.complete && image.naturalWidth > 0 && box.width > 0 &&
        (image.naturalWidth > box.width + 1 || image.naturalHeight > box.height + 1);
}
// The pictures of the chapter showing: marked or unmarked as they are now
function markZoomablePictures() {
    document.querySelectorAll("body > article.reader-content img").forEach(image => {
        if (!image.complete) {
            image.addEventListener("load", markZoomablePictures, { once: true });
            return;
        }
        const zoomable = !image.closest("a[href]") && pictureScaledDown(image);
        if (image.classList.contains("reader-zoomable") === zoomable)
            return;
        image.classList.toggle("reader-zoomable", zoomable);
        if (zoomable) {
            image.tabIndex = 0;
            image.setAttribute("role", "button");
            image.setAttribute("aria-label", `Show the picture full size${image.alt ? `: ${image.alt}` : ""}`);
        }
        else {
            image.removeAttribute("tabindex");
            image.removeAttribute("role");
            image.removeAttribute("aria-label");
        }
    });
}
// The viewer's picture as large as the screen allows (up to four times its
// own size), or at its own size when zoomed. Sized here rather than with
// object-fit, so its white background (for diagrams drawn on nothing)
// covers only the picture.
function sizeViewerPicture() {
    if (!pictureViewer?.open)
        return;
    const frame = pictureViewer.querySelector(".reader-picture-frame");
    const image = frame.querySelector(".reader-picture-full");
    if (!image.naturalWidth)
        return;
    const zoomed = pictureViewer.classList.contains("reader-picture-zoomed");
    const fit = Math.min((frame.clientWidth - 32) / image.naturalWidth, (frame.clientHeight - 32) / image.naturalHeight, 4);
    const scale = zoomed ? 1 : Math.max(0.05, fit);
    image.style.width = `${Math.round(image.naturalWidth * scale)}px`;
    image.style.height = `${Math.round(image.naturalHeight * scale)}px`;
    // Zooming in only when fitting made it smaller
    pictureViewer.classList.toggle("reader-picture-can-zoom", fit < 1);
    image.title = fit < 1 ? (zoomed ? "Fit to the screen" : "Show full size") : "";
}
function buildPictureViewer() {
    const dialog = document.createElement("dialog");
    dialog.className = "reader-picture-viewer";
    dialog.setAttribute("aria-label", "Picture");
    const frame = document.createElement("div");
    frame.className = "reader-picture-frame";
    const image = document.createElement("img");
    image.className = "reader-picture-full";
    image.alt = "";
    frame.append(image);
    const close = document.createElement("button");
    close.type = "button";
    close.className = "reader-button reader-picture-close";
    close.setAttribute("aria-label", "Close");
    close.title = "Close (Esc)";
    close.innerHTML = iconMarkup("close", "md-lit");
    close.addEventListener("click", () => dialog.close());
    dialog.append(frame, close);
    // The picture: between fitting the screen and its full size, keeping the
    // point selected under the pointer. Anywhere else: close.
    frame.addEventListener("click", (event) => {
        if (event.target !== image) {
            dialog.close();
            return;
        }
        if (!dialog.classList.contains("reader-picture-can-zoom"))
            return;
        const zoomed = dialog.classList.contains("reader-picture-zoomed");
        const box = image.getBoundingClientRect();
        const x = (event.clientX - box.left) / box.width;
        const y = (event.clientY - box.top) / box.height;
        dialog.classList.toggle("reader-picture-zoomed", !zoomed);
        sizeViewerPicture();
        if (!zoomed) {
            frame.scrollLeft = x * image.offsetWidth - frame.clientWidth / 2;
            frame.scrollTop = y * image.offsetHeight - frame.clientHeight / 2;
        }
    });
    image.addEventListener("load", sizeViewerPicture);
    dialog.addEventListener("close", () => {
        dialog.classList.remove("reader-picture-zoomed");
        image.removeAttribute("src");
        image.removeAttribute("style");
        pictureOpener?.focus({ preventScroll: true });
        pictureOpener = undefined;
    });
    document.body.append(dialog);
    return dialog;
}
function openPictureViewer(source) {
    pictureViewer ?? (pictureViewer = buildPictureViewer());
    const image = pictureViewer.querySelector(".reader-picture-full");
    pictureViewer.classList.remove("reader-picture-zoomed");
    pictureOpener = source;
    pictureViewer.showModal();
    image.alt = source.alt;
    image.src = source.currentSrc || source.src;
    if (image.complete)
        sizeViewerPicture();
    pictureViewer.querySelector(".reader-picture-close")?.focus({ preventScroll: true });
}
function initializePictureViewer() {
    // Before page mode's own click handling (a click in the margins turns
    // the page), so a picture there opens instead
    document.addEventListener("click", (event) => {
        const image = pictureZoomTarget(event.target, event.clientX, event.clientY);
        if (!image || event.button !== 0)
            return;
        event.preventDefault();
        event.stopPropagation();
        openPictureViewer(image);
    }, true);
    // The zoom-in pointer only where a click opens the picture
    document.addEventListener("mousemove", (event) => {
        const image = event.target instanceof Element ? event.target.closest("img.reader-zoomable") : null;
        if (image)
            image.classList.toggle("reader-zoom-here", pictureZoomTarget(image, event.clientX, event.clientY) !== null);
    }, { passive: true });
    document.addEventListener("keydown", (event) => {
        const image = event.target instanceof HTMLImageElement && event.target.classList.contains("reader-zoomable") ? event.target : null;
        if (!image || (event.key !== "Enter" && event.key !== " "))
            return;
        event.preventDefault();
        event.stopPropagation();
        openPictureViewer(image);
    }, true);
    // Whether a picture is shown smaller changes with the page, the window
    // and the reader's Settings
    window.addEventListener(PAGE_LOADED_EVENT, markZoomablePictures);
    window.addEventListener(READER_SETTINGS_EVENT, () => window.requestAnimationFrame(markZoomablePictures));
    let resizeTimer;
    window.addEventListener("resize", () => {
        window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => {
            markZoomablePictures();
            sizeViewerPicture();
        }, 150);
    });
    markZoomablePictures();
}
if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initializePictureViewer);
}
else {
    initializePictureViewer();
}

// import.ts — opening a book file from the reader's own device: EPUB, MOBI
// (older Kindle books), FB2, HTML or plain text. Compiled output: hugo/assets/js/import.js, which is
// NOT in the bundle: loaders.ts loads it the first time a file is opened,
// from <html data-import-script> (layouts/_default/baseof.html). It runs in the bundle's global scope, so
// its own top-level names start with "import" or "IMPORT_".
//
// A file is read once, here, and turned into pages like the site's own: a
// contents page at /local/<id>/ and one page per chapter at
// /local/<id>/chapter-001…, each a filled-in copy of /local/template/
// (layouts/local/single.html), with its pictures beside them. They are kept
// in LOCAL_CACHE, where the service worker (sw.ts) serves them from, so the
// reader, the reading place, bookmarks and pages loading in place all work
// as on the site; nothing is sent anywhere. <id> is from a hash of the
// file, so opening the same file again finds the book already there.
//
// The text is copied through a whitelist of text elements, as epub.ts does
// for the site's books: no scripts, styles, classes or the file's own
// layout, which also keeps the reader's Settings in charge. Ids are kept,
// prefixed "b-" so they cannot clash with the page's own, for the book's
// links between chapters and to its notes.
//
// Pages of an imported book are marked (the "reader-local" class, another
// accent colour, "Your file" in the running head and a note on the contents
// page) so they are not mistaken for, or shown as, literature.org's books.
"use strict";
// Its caches and addresses are offline.ts's: LOCAL_CACHE_NAME (pages and
// pictures), LOCAL_BOOKS_CACHE_NAME (each book's details, book.json),
// LOCAL_TEMPLATE_PATH and LOCAL_INBOX_PATH
const IMPORT_MAX_BYTES = 200 * 1024 * 1024;
const IMPORT_PART_CHARS = 40000; // text without chapters is split into parts this long
const IMPORT_MIN_CHAPTER_CHARS = 200; // a "chapter" with less after its heading is a contents line
const IMPORT_ID_PREFIX = "b-";
const FB2_NS = "http://www.gribuser.ru/xml/fictionbook/2.0";
const XLINK_NS = "http://www.w3.org/1999/xlink";
const IMPORT_EPUB_NS = "http://www.idpf.org/2007/ops";
class ImportError extends Error {
}
class ImportZip {
    constructor(bytes) {
        this.bytes = bytes;
        this.entries = new Map();
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        // The end of the central directory: its signature, searched for from
        // the end, past any comment
        let end = -1;
        for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 65558); at--) {
            if (this.view.getUint32(at, true) === 0x06054b50) {
                end = at;
                break;
            }
        }
        if (end < 0)
            throw new ImportError("it is not a complete zip file");
        const count = this.view.getUint16(end + 10, true);
        let at = this.view.getUint32(end + 16, true);
        if (at === 0xffffffff)
            throw new ImportError("it is a kind of zip file (ZIP64) this cannot read");
        const utf8 = new TextDecoder("utf-8");
        const latin = new TextDecoder("windows-1252");
        for (let i = 0; i < count; i++) {
            if (this.view.getUint32(at, true) !== 0x02014b50)
                throw new ImportError("its zip directory is damaged");
            const flags = this.view.getUint16(at + 8, true);
            const method = this.view.getUint16(at + 10, true);
            const size = this.view.getUint32(at + 20, true);
            const nameLength = this.view.getUint16(at + 28, true);
            const extraLength = this.view.getUint16(at + 30, true);
            const commentLength = this.view.getUint16(at + 32, true);
            const offset = this.view.getUint32(at + 42, true);
            const raw = bytes.subarray(at + 46, at + 46 + nameLength);
            const name = (flags & 0x800 ? utf8 : latin).decode(raw);
            if (!name.endsWith("/"))
                this.entries.set(name, { name, method, size, offset });
            at += 46 + nameLength + extraLength + commentLength;
        }
    }
    has(name) {
        return this.entries.has(name);
    }
    // A name as written, or differing only in case (some books' links do)
    find(name) {
        if (this.entries.has(name))
            return name;
        const lower = name.toLowerCase();
        return [...this.entries.keys()].find(entry => entry.toLowerCase() === lower);
    }
    async read(name) {
        const entry = this.entries.get(name);
        if (!entry)
            throw new ImportError(`${name} is missing`);
        const at = entry.offset;
        if (this.view.getUint32(at, true) !== 0x04034b50)
            throw new ImportError(`${name} is damaged`);
        const start = at + 30 + this.view.getUint16(at + 26, true) + this.view.getUint16(at + 28, true);
        const data = this.bytes.subarray(start, start + entry.size);
        if (entry.method === 0)
            return data;
        if (entry.method !== 8)
            throw new ImportError(`${name} is compressed in a way this cannot read`);
        // Deflate, which browsers undo themselves
        const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    async text(name) {
        return importDecode(await this.read(name));
    }
}
// ── Text ───────────────────────────────────────────────────────────────
// Bytes as text: by its byte-order mark, the encoding it declares (XML or
// HTML), UTF-8 if it is valid, otherwise Windows-1252 (older files)
function importDecode(bytes) {
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
        return new TextDecoder("utf-8").decode(bytes.subarray(3));
    if (bytes[0] === 0xff && bytes[1] === 0xfe)
        return new TextDecoder("utf-16le").decode(bytes.subarray(2));
    if (bytes[0] === 0xfe && bytes[1] === 0xff)
        return new TextDecoder("utf-16be").decode(bytes.subarray(2));
    const start = new TextDecoder("windows-1252").decode(bytes.subarray(0, 1024));
    const declared = /<\?xml[^>]*encoding=["']([\w.:-]+)/i.exec(start)?.[1] ??
        /<meta[^>]+charset=["']?([\w.:-]+)/i.exec(start)?.[1];
    if (declared) {
        try {
            return new TextDecoder(declared.toLowerCase()).decode(bytes);
        }
        catch (_) { /* unknown name: guess */ }
    }
    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    }
    catch (_) {
        return new TextDecoder("windows-1252").decode(bytes);
    }
}
function importSpaces(text) {
    return text.replace(/\s+/g, " ").trim();
}
const IMPORT_SMALL_WORDS = new Set(["a", "an", "and", "as", "at", "but", "by", "for", "in", "of", "on", "or", "the", "to", "with"]);
// "CHAPTER IV. THE STORM" → "Chapter IV. The Storm"; text in mixed case
// is left as it is. Capitals on every word are an English habit: in other
// alphabets only the first word has one ("ГЛАВА ПЕРВАЯ" → "Глава первая").
function importTitleCase(text) {
    if (/\p{Ll}/u.test(text) || !/\p{Lu}{2}/u.test(text))
        return text;
    const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
    const letters = text.match(/\p{L}/gu)?.length ?? 0;
    if (latin < letters / 2) {
        let start = true;
        return text.toLowerCase().replace(/\p{L}|[.:;!?]/gu, char => {
            if (/[.:;!?]/.test(char)) {
                start = true;
                return char;
            }
            const result = start ? char.toUpperCase() : char;
            start = false;
            return result;
        });
    }
    // The first word, and any after a full stop or colon, is capitalised
    let first = true;
    return text.toLowerCase().replace(/[\p{L}\p{N}'’]+|[.:;!?]/gu, word => {
        if (/^[.:;!?]$/.test(word)) {
            first = true;
            return word;
        }
        const keep = /^[ivxlcdm]+$/.test(word) && word.length <= 7 ? word.toUpperCase()
            : !first && IMPORT_SMALL_WORDS.has(word) ? word
                : word.charAt(0).toUpperCase() + word.slice(1);
        first = false;
        return keep;
    });
}
// A heading's words, with its line breaks as spaces; each line cased on
// its own ("CHAPTER I.<br>Down the Rabbit-Hole")
function importHeadingText(element) {
    const copy = element.cloneNode(true);
    copy.querySelectorAll("a[href^='#'] sup, sup a[href^='#']").forEach(note => note.remove());
    const breakMark = "\u2028";
    copy.querySelectorAll("br").forEach(br => br.replaceWith(breakMark));
    return (copy.textContent ?? "").split(breakMark).map(line => importTitleCase(importSpaces(line))).filter(Boolean).join(" ");
}
// Elements by their local name, in any namespace (OPF, NCX and FB2 files
// write theirs with and without prefixes)
function importByName(root, name) {
    return root ? [...root.getElementsByTagName("*")].filter(element => element.localName === name) : [];
}
function importParseXml(text, type = "application/xml") {
    const doc = new DOMParser().parseFromString(text, type);
    return doc.getElementsByTagName("parsererror").length > 0 ? null : doc;
}
// A content document of an EPUB or a zipped HTML book. Strict XHTML first:
// the HTML parser misreads "<a id="x"/>", which XHTML books use. Files that
// are not well formed (or use &nbsp;, which XML does not know) as HTML.
function importParseXhtml(text) {
    return importParseXml(text, "application/xhtml+xml") ?? new DOMParser().parseFromString(text, "text/html");
}
// "OEBPS/text/ch1.xhtml" + "../images/a.png" → "OEBPS/images/a.png"
function importResolve(base, href) {
    const parts = base.split("/").slice(0, -1);
    for (const part of href.split("/")) {
        if (part === "..")
            parts.pop();
        else if (part !== "." && part !== "")
            parts.push(part);
    }
    return parts.join("/");
}
function importSplitHref(base, href) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(href))
        return null; // another site, mailto: and the like
    const hash = href.indexOf("#");
    let file = hash >= 0 ? href.slice(0, hash) : href;
    const fragment = hash >= 0 ? href.slice(hash + 1) : "";
    file = file.replace(/\?.*$/, "");
    try {
        file = decodeURIComponent(file);
    }
    catch (_) { /* as written */ }
    let id = fragment;
    try {
        id = decodeURIComponent(fragment);
    }
    catch (_) { /* as written */ }
    return { path: file ? importResolve(base, file) : base, fragment: id };
}
// ── EPUB ───────────────────────────────────────────────────────────────
const IMPORT_FONT_OBFUSCATION = ["http://www.idpf.org/2008/embedding", "http://ns.adobe.com/pdf/enc#RC"];
async function importEpub(zip) {
    // Books from shops are locked to their apps: their text cannot be read.
    // Only fonts may be scrambled in a book that is not.
    if (zip.has("META-INF/rights.xml"))
        throw new ImportError("it is protected by DRM (copy protection), which only the app it was bought for can open");
    if (zip.has("META-INF/encryption.xml")) {
        const encryption = importParseXml(await zip.text("META-INF/encryption.xml"));
        const methods = encryption ? [...importByName(encryption, "EncryptionMethod")].map(method => method.getAttribute("Algorithm") ?? "") : ["?"];
        if (methods.some(method => !IMPORT_FONT_OBFUSCATION.includes(method))) {
            throw new ImportError("it is protected by DRM (copy protection), which only the app it was bought for can open");
        }
    }
    const container = importParseXml(await zip.text("META-INF/container.xml"));
    const opfPath = importByName(container, "rootfile")[0]?.getAttribute("full-path");
    if (!opfPath || !zip.has(opfPath))
        throw new ImportError("its list of contents is missing");
    const opf = importParseXml(await zip.text(opfPath));
    if (!opf)
        throw new ImportError("its list of contents is damaged");
    const meta = (name) => [...importByName(opf, name)].map(element => importSpaces(element.textContent ?? "")).filter(Boolean);
    const title = meta("title")[0] ?? "";
    const author = meta("creator").join(" & ");
    const language = meta("language")[0] ?? "";
    const manifest = new Map();
    for (const item of importByName(opf, "item")) {
        const href = item.getAttribute("href");
        if (!href)
            continue;
        manifest.set(item.getAttribute("id") ?? href, {
            path: importSplitHref(opfPath, href)?.path ?? href,
            type: item.getAttribute("media-type") ?? "",
            properties: item.getAttribute("properties") ?? "",
        });
    }
    const spine = importByName(opf, "spine")[0];
    const files = [...importByName(opf, "itemref")]
        .map(ref => manifest.get(ref.getAttribute("idref") ?? ""))
        .filter((item) => Boolean(item && /html/.test(item.type) && zip.find(item.path)));
    if (files.length === 0)
        throw new ImportError("it has no text");
    // Chapter titles from its contents: the EPUB 3 list, else the EPUB 2 one
    const titles = new Map();
    const nav = [...manifest.values()].find(item => item.properties.split(/\s+/).includes("nav"));
    const ncx = manifest.get(spine?.getAttribute("toc") ?? "") ??
        [...manifest.values()].find(item => item.type === "application/x-dtbncx+xml");
    if (nav && zip.find(nav.path)) {
        const doc = importParseXhtml(await zip.text(zip.find(nav.path)));
        const navs = [...doc.getElementsByTagName("nav")];
        const toc = navs.find(element => (element.getAttributeNS(IMPORT_EPUB_NS, "type") ?? element.getAttribute("epub:type") ?? "").includes("toc")) ?? navs[0];
        for (const link of toc ? [...toc.getElementsByTagName("a")] : []) {
            const target = importSplitHref(nav.path, link.getAttribute("href") ?? "");
            const text = importSpaces(link.textContent ?? "");
            if (target && text && !titles.has(target.path))
                titles.set(target.path, text);
        }
    }
    if (titles.size === 0 && ncx && zip.find(ncx.path)) {
        const doc = importParseXml(await zip.text(zip.find(ncx.path)));
        for (const point of doc ? [...importByName(doc, "navPoint")] : []) {
            const label = importSpaces(importByName(point, "text")[0]?.textContent ?? "");
            const target = importSplitHref(ncx.path, importByName(point, "content")[0]?.getAttribute("src") ?? "");
            if (target && label && !titles.has(target.path))
                titles.set(target.path, label);
        }
    }
    // Right to left: from the reading order, or the first page that says
    let direction = spine?.getAttribute("page-progression-direction") ?? "";
    const chapters = [];
    for (const file of files) {
        const path = zip.find(file.path);
        const doc = importParseXhtml(await zip.text(path));
        const body = doc.getElementsByTagName("body")[0];
        if (!body)
            continue;
        if (!/^(rtl|ltr)$/.test(direction))
            direction = body.getAttribute("dir") ?? doc.documentElement.getAttribute("dir") ?? "";
        const hasText = importSpaces(body.textContent ?? "").length > 0;
        const hasPicture = body.querySelector("img, image") !== null;
        if (!hasText && !hasPicture)
            continue; // blank pages
        const heading = body.querySelector("h1, h2, h3");
        const title = titles.get(file.path) ?? (heading ? importHeadingText(heading) : "");
        chapters.push({
            title: title || (chapters.length === 0 && !hasText ? "Cover" : `Section ${chapters.length + 1}`),
            nodes: [...body.childNodes],
            path,
        });
    }
    return { title, author, language, format: "EPUB", direction, chapters, zip };
}
// ── FB2 (FictionBook) ──────────────────────────────────────────────────
function fb2Children(element, name) {
    return [...element.children].filter(child => child.localName === name);
}
function fb2Text(element) {
    return element ? importSpaces(element.textContent ?? "") : "";
}
async function importFb2(text) {
    const xml = importParseXml(text);
    if (!xml || xml.documentElement.localName !== "FictionBook")
        throw new ImportError("it is not a FictionBook file this can read");
    const info = importByName(xml, "title-info")[0];
    const title = fb2Text(importByName(info, "book-title")[0]);
    const authors = info ? fb2Children(info, "author").map(author => ["first-name", "middle-name", "last-name"].map(part => fb2Text(fb2Children(author, part)[0])).filter(Boolean).join(" ") ||
        fb2Text(fb2Children(author, "nickname")[0])).filter(Boolean) : [];
    const language = fb2Text(importByName(info, "lang")[0]);
    const pictures = new Map();
    for (const binary of importByName(xml, "binary")) {
        try {
            const data = atob((binary.textContent ?? "").replace(/\s+/g, ""));
            const bytes = Uint8Array.from(data, char => char.charCodeAt(0));
            pictures.set(`#${binary.getAttribute("id")}`, new Blob([bytes], { type: binary.getAttribute("content-type") ?? "image/jpeg" }));
        }
        catch (_) { /* a damaged picture is left out */ }
    }
    // FB2's own elements become HTML ones in a scratch document, which the
    // whitelist then copies like any other book's
    const doc = document.implementation.createHTMLDocument("");
    const convert = (node, depth) => {
        if (node.nodeType === Node.TEXT_NODE)
            return [doc.createTextNode(node.textContent ?? "")];
        if (node.nodeType !== Node.ELEMENT_NODE)
            return [];
        const element = node;
        const children = () => [...element.childNodes].flatMap(child => convert(child, depth));
        const make = (name, content = children()) => {
            const made = doc.createElement(name);
            const id = element.getAttribute("id");
            if (id)
                made.id = id;
            made.append(...content);
            return made;
        };
        switch (element.localName) {
            case "p": return [make("p")];
            case "emphasis": return [make("em")];
            case "strong": return [make("strong")];
            case "strikethrough": return [make("s")];
            case "sub":
            case "sup":
            case "code":
            case "table":
            case "tr":
            case "td":
            case "th":
                return [make(element.localName)];
            case "subtitle": return [make("h4")];
            case "title": {
                // A section's own title is the chapter's; deeper ones are headings
                const lines = fb2Children(element, "p").map(p => p.textContent ?? "");
                const heading = make(`h${Math.min(6, depth + 2)}`, []);
                lines.forEach((line, index) => heading.append(...(index ? [doc.createElement("br")] : []), line));
                return [heading];
            }
            case "section": return [make("div", [...element.childNodes].flatMap(child => convert(child, depth + 1)))];
            case "epigraph":
            case "cite": return [make("blockquote")];
            case "text-author": return [make("p", [make("em")])];
            case "poem": return [make("div")];
            case "stanza": {
                const stanza = make("p", []);
                fb2Children(element, "v").forEach((line, index) => {
                    if (index)
                        stanza.append(doc.createElement("br"));
                    stanza.append(...[...line.childNodes].flatMap(child => convert(child, depth)));
                });
                return [stanza];
            }
            case "a": {
                const link = make("a");
                const href = element.getAttributeNS(XLINK_NS, "href") ?? element.getAttribute("l:href") ?? element.getAttribute("href");
                if (href)
                    link.setAttribute("href", href);
                return [link];
            }
            case "image": {
                const href = element.getAttributeNS(XLINK_NS, "href") ?? element.getAttribute("l:href") ?? element.getAttribute("href");
                if (!href)
                    return [];
                const image = doc.createElement("img");
                image.setAttribute("src", href);
                image.alt = element.getAttribute("alt") ?? "";
                return [image];
            }
            case "empty-line": return [];
            default: return children();
        }
    };
    const bodies = [...xml.documentElement.children].filter(child => child.localName === "body");
    const main = bodies.find(body => !body.getAttribute("name")) ?? bodies[0];
    if (!main)
        throw new ImportError("it has no text");
    let sections = fb2Children(main, "section");
    // One section holding the rest: its sections are the chapters
    if (sections.length === 1 && fb2Children(sections[0], "section").length > 1)
        sections = fb2Children(sections[0], "section");
    const chapters = [];
    const sectionChapter = (section, fallback) => {
        const title = fb2Children(section, "title")[0];
        const nodes = [...section.childNodes].filter(child => child !== title).flatMap(child => convert(child, 1));
        const id = section.getAttribute("id");
        if (id) {
            const anchor = doc.createElement("span");
            anchor.id = id;
            nodes.unshift(anchor);
        }
        chapters.push({ title: importTitleCase(fb2Children(title ?? section, "p").map(fb2Text).join(". ")) || fallback, nodes, path: "" });
    };
    if (sections.length === 0)
        sectionChapter(main, title || "Text");
    sections.forEach((section, index) => sectionChapter(section, `Section ${index + 1}`));
    // Notes and comments: one page each, at the end
    for (const body of bodies.filter(body => body !== main)) {
        sectionChapter(body, body.getAttribute("name") === "comments" ? "Comments" : "Notes");
    }
    return { title, author: authors.join(" & "), language, format: "FB2", chapters, pictures };
}
// ── HTML ───────────────────────────────────────────────────────────────
// Project Gutenberg's notes about itself, before and after the book: by
// their ids in its HTML, and by the "*** START OF…" and "*** END OF…" lines
// otherwise (its Kindle books have no ids)
function importRemoveBoilerplate(body) {
    body.querySelectorAll("#pg-header, #pg-footer, .pg-boilerplate, #pg-start-separator, #pg-end-separator, script, style")
        .forEach(element => element.remove());
    const marker = (pattern) => [...body.querySelectorAll("p, div, pre, span, h1, h2, h3, h4, h5, h6, td")]
        .filter(element => pattern.test(element.textContent ?? ""))
        .find(element => ![...element.children].some(child => pattern.test(child.textContent ?? "")));
    // The marker, and everything before (or after) it, at every level up
    const cut = (element, side) => {
        for (let node = element; node && node !== body; node = node.parentNode) {
            while (node[side])
                node[side].remove();
        }
        element.remove();
    };
    const start = marker(/\*{3}\s*START OF (THE|THIS) PROJECT GUTENBERG/i);
    if (start)
        cut(start, "previousSibling");
    const end = marker(/\*{3}\s*END OF (THE|THIS) PROJECT GUTENBERG/i);
    if (end)
        cut(end, "nextSibling");
}
// byBreaks: chapters are separated by page breaks marked data-import-break
// (MOBI's <mbp:pagebreak>), not by headings
function importHtml(text, path, zip, byBreaks = false) {
    // XHTML (from a zip, mostly) strictly, as in an EPUB; other pages as HTML
    const doc = /^\s*<\?xml/.test(text) ? importParseXhtml(text) : new DOMParser().parseFromString(text, "text/html");
    const body = doc.body ?? doc.getElementsByTagName("body")[0];
    if (!body)
        throw new ImportError("it has no text");
    importRemoveBoilerplate(body);
    let title = importSpaces(doc.querySelector("title")?.textContent ?? "");
    const metaAuthor = doc.querySelector('meta[name="author" i], meta[name="dc.creator" i], meta[name="DC.Creator"]')?.getAttribute("content") ?? "";
    let author = importSpaces(metaAuthor);
    const gutenberg = /^The Project Gutenberg e?Book of (.+?)(?:,? by (.+))?$/i.exec(title);
    if (gutenberg) {
        title = gutenberg[1];
        author || (author = gutenberg[2] ?? "");
    }
    const language = doc.documentElement.getAttribute("lang") ?? "";
    // Chapters start at the highest level of heading used more than once
    // (Project Gutenberg's books: one <h1> for the title, an <h2> each)
    let headings = [];
    for (const level of ["h1", "h2", "h3"]) {
        headings = [...body.querySelectorAll(level)].filter(heading => importSpaces(heading.textContent ?? ""));
        if (headings.length >= 2)
            break;
    }
    const chapters = [];
    const breaks = byBreaks ? [...body.querySelectorAll("[data-import-break]")] : [];
    if (breaks.length > 0) {
        chapters.push(...importBreakChapters(body, breaks, path));
        if (chapters.length < 2) {
            chapters.length = 0;
            chapters.push(...importParts([...body.childNodes], title || "Text", path));
        }
    }
    else if (headings.length < 2) {
        chapters.push(...importParts([...body.childNodes], title || "Text", path));
    }
    else {
        if (!title && body.querySelector("h1"))
            title = importHeadingText(body.querySelector("h1"));
        const piece = (from, to) => [...body.childNodes].flatMap(child => importClip(child, from, to));
        // Before the first chapter: the title page, if there is more than a title
        const front = piece(null, headings[0]);
        const frontText = importSpaces(front.map(node => node.textContent ?? "").join(" "));
        if (frontText.length > Math.max(120, title.length + author.length + 40)) {
            chapters.push({ title: "Title page", nodes: front, path });
        }
        headings.forEach((heading, index) => {
            // The heading is the page's title, so it is marked to be left out
            // (its ids still lead here: importCleaner)
            heading.setAttribute("data-import-heading", "");
            chapters.push({ title: importHeadingText(heading), nodes: piece(heading, headings[index + 1] ?? null), path });
        });
    }
    const direction = body.getAttribute("dir") ?? doc.documentElement.getAttribute("dir") ?? "";
    return { title, author, language, format: "HTML", direction, chapters, zip };
}
// A copy of the part of a node from start (included) to end (not
// included), in document order; null for the start or end of the book. A
// chapter's heading usually sits inside a <div> with its text, so the
// elements around a start or end are copied without what lies outside.
function importClip(node, start, end) {
    if (end && node === end)
        return [];
    const holdsStart = start !== null && node !== start && node.contains(start);
    const holdsEnd = end !== null && node.contains(end);
    if (!holdsStart && !holdsEnd) {
        const afterStart = !start || node === start || (start.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
        const beforeEnd = !end || (node.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
        return afterStart && beforeEnd ? [node.cloneNode(true)] : [];
    }
    const copy = node.cloneNode(false);
    for (const child of node.childNodes) {
        for (const part of importClip(child, start, end))
            copy.appendChild(part);
    }
    return [copy];
}
// Chapters between page breaks, each titled by its first short line, as
// in Kindle books, whose chapter titles are styled paragraphs rather than
// headings: "CHAPTER I." with "Down the Rabbit-Hole" under it becomes
// "Chapter I. Down the Rabbit-Hole". Those lines are left out of the text
// (marked as importHtml's headings are).
function importBreakChapters(body, breaks, path) {
    const chapters = [];
    const bounds = [null, ...breaks, null];
    for (let i = 0; i + 1 < bounds.length; i++) {
        const nodes = [...body.childNodes].flatMap(child => importClip(child, bounds[i], bounds[i + 1]));
        const holder = body.ownerDocument.createElement("div");
        holder.append(...nodes);
        if (!importSpaces(holder.textContent ?? "") && !holder.querySelector("img"))
            continue;
        // Lines: blocks with text of their own, in order
        const lines = [...holder.querySelectorAll("p, div, h1, h2, h3, h4, h5, h6, td, li")]
            .filter(block => !block.querySelector("p, div, h1, h2, h3, h4, h5, h6, table, li") && importSpaces(block.textContent ?? ""));
        let title = "";
        const first = lines[0];
        const firstText = first ? importHeadingText(first) : "";
        if (first && firstText.length <= 80) {
            title = firstText;
            first.setAttribute("data-import-heading", "");
            const second = lines[1];
            const secondText = second ? importHeadingText(second) : "";
            // A bare "CHAPTER I." and a short line after it that is not a sentence
            const bare = IMPORT_HEADING.test(firstText) || IMPORT_NUMBER_HEADING.test(firstText) || IMPORT_FOREIGN_HEADING.test(firstText);
            const sentence = /[!?…]["”’]?$/.test(secondText) || secondText.split(/\s+/).length > 10;
            if (second && bare && secondText.length <= 80 && !sentence) {
                title = `${firstText}${/[.:]$/.test(firstText) ? " " : ": "}${secondText}`;
                second.setAttribute("data-import-heading", "");
            }
        }
        chapters.push({ title: title || `Section ${chapters.length + 1}`, nodes: [...holder.childNodes], path });
    }
    // Everything before the first chapter (or the contents) is one title page,
    // its lines kept in the text: Kindle books put a page break between the
    // title, the author and the edition
    const chapterLike = (chapter) => IMPORT_HEADING.test(chapter.title) || IMPORT_FOREIGN_HEADING.test(chapter.title) || /^(table of )?contents$/i.test(chapter.title);
    const firstChapter = chapters.findIndex(chapterLike);
    if (firstChapter > 0) {
        const front = chapters.splice(0, firstChapter);
        const nodes = front.flatMap(chapter => chapter.nodes);
        for (const node of nodes) {
            if (node instanceof Element) {
                node.removeAttribute("data-import-heading");
                node.querySelectorAll("[data-import-heading]").forEach(line => line.removeAttribute("data-import-heading"));
            }
        }
        chapters.unshift({ title: "Title page", nodes, path });
    }
    return chapters;
}
// Text without chapters, in parts of about IMPORT_PART_CHARS each; one
// page when it is short
function importParts(nodes, title, path) {
    const total = nodes.reduce((sum, node) => sum + (node.textContent ?? "").length, 0);
    if (total <= IMPORT_PART_CHARS * 1.5)
        return [{ title, nodes, path }];
    const parts = [];
    let current = [];
    let size = 0;
    for (const node of nodes) {
        current.push(node);
        size += (node.textContent ?? "").length;
        if (size >= IMPORT_PART_CHARS && node.nodeType === Node.ELEMENT_NODE) {
            parts.push({ title: `Part ${parts.length + 1}`, nodes: current, path });
            current = [];
            size = 0;
        }
    }
    if (current.some(node => importSpaces(node.textContent ?? "")))
        parts.push({ title: `Part ${parts.length + 1}`, nodes: current, path });
    return parts;
}
// ── Plain text ─────────────────────────────────────────────────────────
// "CHAPTER XII.", "Book the First", "Part 2: The Return"; "PREFACE";
// "XII." alone
const IMPORT_NUMBERS = "[IVXLCDM]+|\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\\w+teen|twenty[\\w-]*|thirty[\\w-]*|forty[\\w-]*|fifty[\\w-]*|the\\s+\\w+|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last|final";
const IMPORT_HEADING = new RegExp(`^(chapter|book|part|volume|act|scene|letter|stave|canto|section)\\s+(${IMPORT_NUMBERS})\\b`, "i");
const IMPORT_NAMED_HEADING = /^(prologue|epilogue|preface|introduction|foreword|afterword|appendix|conclusion|the end)\b[^.!?]{0,40}$/i;
// Other languages' words for a chapter, part or book, followed by its
// number or name ("Глава первая", "Chapitre XII", "Kapitel 3", "פרק א"),
// and Chinese and Japanese "第十二章". Not \b, which only knows ASCII letters.
const IMPORT_FOREIGN_HEADING = new RegExp("^(глава|часть|книга|розділ|rozdział|część|kapitola|chapitre|livre|partie|kapitel|teil|buch|capítulo|capitulo|parte|libro|capitolo|hoofdstuk|boek|deel|luku|fejezet|bölüm|κεφάλαιο|μέρος|פרק|חלק|الفصل|الباب|الجزء|فصل)(?=[\\s.:]|$)\\s*[\\p{L}\\p{N}]", "iu");
const IMPORT_CJK_HEADING = /^第[0-9０-９一二三四五六七八九十百千零〇两]+[章回节節卷部篇话話]/u;
const IMPORT_NUMBER_HEADING = /^([IVXLC]{1,7}|\d{1,3})\.?$/;
function importText(text, fileTitle) {
    text = text.replace(/\r\n?/g, "\n");
    // Project Gutenberg's header (with the title and author) and licence
    let header = "";
    const start = /^\*{3}\s*START OF (THE|THIS) PROJECT GUTENBERG.*$/im.exec(text);
    if (start) {
        header = text.slice(0, start.index);
        text = text.slice(start.index + start[0].length);
    }
    const end = /^\*{3}\s*END OF (THE|THIS) PROJECT GUTENBERG/im.exec(text);
    if (end)
        text = text.slice(0, end.index);
    const field = (name) => importSpaces(new RegExp(`^${name}:\\s*(.+)$`, "im").exec(header)?.[1] ?? "");
    const paragraphs = text.split(/\n[ \t]*\n+/).map(paragraph => paragraph.replace(/^\n+|\s+$/g, "")).filter(Boolean);
    const singleLine = (paragraph) => !paragraph.includes("\n") && paragraph.trim().length <= 70;
    const isHeading = (paragraph) => {
        const line = paragraph.trim();
        return singleLine(paragraph) && (IMPORT_HEADING.test(line) || IMPORT_NAMED_HEADING.test(line) || IMPORT_NUMBER_HEADING.test(line) ||
            (line.split(/\s+/).length <= 8 && (IMPORT_FOREIGN_HEADING.test(line) || IMPORT_CJK_HEADING.test(line))));
    };
    // A short line in capitals after a heading is its title: "CHAPTER I." "THE STORM."
    const isSubtitle = (paragraph) => paragraph !== undefined && singleLine(paragraph) && !isHeading(paragraph) &&
        paragraph.trim().length <= 60 && !/\p{Ll}/u.test(paragraph) && /\p{Lu}/u.test(paragraph);
    // Headings with text after them; ones without are a list of contents
    const candidates = paragraphs.map((paragraph, index) => isHeading(paragraph) ? index : -1).filter(index => index >= 0);
    const starts = [];
    candidates.forEach((index, n) => {
        const next = candidates[n + 1] ?? paragraphs.length;
        const body = paragraphs.slice(index + 1, next).join(" ").length;
        if (body >= IMPORT_MIN_CHAPTER_CHARS)
            starts.push(index);
    });
    const doc = document.implementation.createHTMLDocument("");
    const toNodes = (from, to) => paragraphs.slice(from, to).map(paragraph => {
        const lines = paragraph.split("\n");
        const element = doc.createElement("p");
        // Short or indented lines are verse, letters and the like: line by line
        const verse = lines.length > 1 && (lines.slice(0, -1).every(line => line.trim().length < 55) || lines.every(line => /^\s/.test(line)));
        const words = verse ? lines.map(line => line.trim()) : [lines.map(line => line.trim()).join(" ")];
        words.forEach((line, index) => {
            if (index)
                element.append(doc.createElement("br"));
            // _italics_, as Project Gutenberg writes them
            line.split(/_([^_]+)_/).forEach((part, n) => {
                if (n % 2) {
                    const em = doc.createElement("em");
                    em.textContent = part;
                    element.append(em);
                }
                else if (part) {
                    element.append(part);
                }
            });
        });
        return element;
    });
    // Not from Project Gutenberg: a short first line before any chapter is
    // most likely the title
    let skip = 0;
    let title = field("Title");
    if (!title && paragraphs[0] && singleLine(paragraphs[0]) && !isHeading(paragraphs[0]) && paragraphs[0].trim().length <= 80 &&
        (starts.length === 0 || starts[0] > 0)) {
        title = importTitleCase(paragraphs[0].trim());
        skip = 1;
    }
    title || (title = fileTitle);
    const chapters = [];
    if (starts.length < 2) {
        chapters.push(...importParts(toNodes(skip, paragraphs.length), title, ""));
    }
    else {
        const front = toNodes(skip, starts[0]);
        if (importSpaces(front.map(node => node.textContent).join(" ")).length > 100)
            chapters.push({ title: "Title page", nodes: front, path: "" });
        starts.forEach((index, n) => {
            let heading = importTitleCase(paragraphs[index].trim());
            let first = index + 1;
            if (isSubtitle(paragraphs[first])) {
                const subtitle = importTitleCase(paragraphs[first].trim());
                heading = `${heading}${/[.:]$/.test(heading) ? " " : ": "}${subtitle}`;
                first++;
            }
            chapters.push({ title: heading, nodes: toNodes(first, starts[n + 1] ?? paragraphs.length), path: "" });
        });
    }
    return { title, author: field("Author"), language: importLanguage(field("Language")), format: "Text", chapters };
}
// A language as a code for lang="": Project Gutenberg's text files name it
// ("English"); anything not recognisable is left out
const IMPORT_LANGUAGES = {
    english: "en", french: "fr", german: "de", spanish: "es", italian: "it", portuguese: "pt", dutch: "nl",
    latin: "la", russian: "ru", swedish: "sv", danish: "da", norwegian: "no", finnish: "fi", polish: "pl", greek: "el",
    ukrainian: "uk", czech: "cs", hungarian: "hu", turkish: "tr", hebrew: "he", arabic: "ar", persian: "fa", farsi: "fa",
    urdu: "ur", yiddish: "yi", chinese: "zh", japanese: "ja", korean: "ko", esperanto: "eo", welsh: "cy", irish: "ga",
};
// Languages written right to left
const IMPORT_RTL_LANGUAGES = new Set(["ar", "arc", "ckb", "dv", "fa", "he", "iw", "ps", "sd", "syr", "ug", "ur", "yi"]);
// The direction of a book: as its file says; else from its language; else
// right to left if most of its letters are in a right-to-left script
function importDirection(book, language) {
    const said = (book.direction ?? "").toLowerCase();
    if (said === "rtl" || said === "ltr")
        return said;
    if (language && IMPORT_RTL_LANGUAGES.has(language.toLowerCase().split("-")[0]))
        return "rtl";
    let sample = "";
    for (const chapter of book.chapters) {
        sample += chapter.nodes.map(node => node.textContent ?? "").join(" ");
        if (sample.length > 20000)
            break;
    }
    const letters = sample.match(/\p{L}/gu)?.length ?? 0;
    const rtl = sample.match(/[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/gu)?.length ?? 0;
    return letters > 0 && rtl / letters > 0.5 ? "rtl" : "ltr";
}
function importLanguage(language) {
    const name = language.trim().toLowerCase();
    if (IMPORT_LANGUAGES[name])
        return IMPORT_LANGUAGES[name];
    return /^[a-z]{2,3}(-[a-z0-9]{1,8})*$/i.test(name) ? language.trim() : "";
}
// ── MOBI (older Kindle books) and PalmDOC ──────────────────────────────
// A Palm database: a header, then numbered records. In a MOBI file record 0
// describes the book (PalmDOC and MOBI headers, then EXTH metadata), the
// next ones are its text in 4 KB pieces, and pictures follow. The text is
// old HTML with Mobipocket's own markup: <mbp:pagebreak/>, links by byte
// position (<a filepos=…>) and pictures by record (<img recindex=…>).
// Newer Kindle files (KF8, AZW3) keep their text in pieces reassembled from
// index tables; files that hold both versions are read from the older one.
// A plain PalmDOC file (TEXtREAd) is text in the same records.
class ImportPalm {
    constructor(bytes) {
        this.bytes = bytes;
        this.offsets = [];
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const count = this.view.getUint16(76);
        for (let i = 0; i < count; i++)
            this.offsets.push(this.view.getUint32(78 + i * 8));
        this.offsets.push(bytes.length);
    }
    get count() {
        return this.offsets.length - 1;
    }
    record(index) {
        if (index < 0 || index >= this.count)
            throw new ImportError("it is damaged (a missing record)");
        return this.bytes.subarray(this.offsets[index], this.offsets[index + 1]);
    }
}
// PalmDOC's compression: literal bytes, runs of copied bytes, and earlier
// text repeated from up to 2047 bytes back
function importPalmDecompress(data) {
    const out = [];
    for (let i = 0; i < data.length;) {
        const c = data[i++];
        if (c === 0 || (c >= 9 && c <= 0x7f)) {
            out.push(c);
        }
        else if (c <= 8) {
            for (let n = 0; n < c && i < data.length; n++)
                out.push(data[i++]);
        }
        else if (c >= 0xc0) {
            out.push(0x20, c ^ 0x80);
        }
        else {
            const pair = (c << 8) | (data[i++] ?? 0);
            const distance = (pair >> 3) & 0x7ff;
            const length = (pair & 7) + 3;
            for (let n = 0; n < length; n++)
                out.push(out[out.length - distance] ?? 0x20);
        }
    }
    return out;
}
// Bytes some MOBI files add to the end of each text record (flags in the
// MOBI header): sizes written backwards, and a few bytes for a character
// split across records
function importTrailingSize(data, flags) {
    let size = 0;
    for (let bits = flags >> 1; bits; bits >>= 1) {
        if (!(bits & 1))
            continue;
        let value = 0;
        let shift = 0;
        for (let at = data.length - size - 1; at >= 0 && shift < 28; at--) {
            const byte = data[at];
            value |= (byte & 0x7f) << shift;
            shift += 7;
            if (byte & 0x80)
                break;
        }
        size += value;
    }
    if (flags & 1)
        size += (data[data.length - size - 1] & 0x3) + 1;
    return Math.min(size, data.length);
}
function importPalmText(palm, header, flags) {
    const compression = header.getUint16(0);
    const records = header.getUint16(8);
    if (compression === 17480)
        throw new ImportError("it is compressed in a Kindle format this cannot read (HUFF/CDIC): Calibre (calibre-ebook.com) can turn it into an EPUB");
    if (compression !== 1 && compression !== 2)
        throw new ImportError("it is compressed in a way this cannot read");
    const parts = [];
    for (let index = 1; index <= records && index < palm.count; index++) {
        let data = palm.record(index);
        data = data.subarray(0, data.length - importTrailingSize(data, flags));
        parts.push(compression === 2 ? importPalmDecompress(data) : [...data]);
    }
    return new Uint8Array(parts.flat());
}
const IMPORT_PICTURE_MAGIC = [
    [[0xff, 0xd8, 0xff], "image/jpeg"], [[0x89, 0x50, 0x4e, 0x47], "image/png"], [[0x47, 0x49, 0x46, 0x38], "image/gif"],
];
async function importMobi(bytes, fileTitle) {
    const palm = new ImportPalm(bytes);
    const zero = palm.record(0);
    const header = new DataView(zero.buffer, zero.byteOffset, zero.byteLength);
    const type = new TextDecoder("latin1").decode(bytes.subarray(60, 68));
    // Plain PalmDOC: text
    if (type === "TEXtREAd") {
        const text = importDecode(importPalmText(palm, header, 0));
        const book = importText(text, fileTitle);
        book.format = "PalmDOC";
        return book;
    }
    if (header.getUint16(12) !== 0)
        throw new ImportError("it is protected by DRM (copy protection), which only the app it was bought for can open");
    if (new TextDecoder("latin1").decode(zero.subarray(16, 20)) !== "MOBI")
        throw new ImportError("it is not a Kindle book this can read");
    const mobiLength = header.getUint32(20);
    const encoding = header.getUint32(28) === 65001 ? "utf-8" : "windows-1252";
    const version = header.getUint32(36);
    const firstImage = header.getUint32(0x6c);
    const flags = mobiLength >= 0xe4 && zero.length >= 0xf4 ? header.getUint16(0xf2) : 0;
    const decoder = new TextDecoder(encoding);
    // EXTH metadata: author (100), title (503), language (524), and where the
    // newer (KF8) half of a combined file starts (121)
    const exth = new Map();
    let kf8Boundary = -1;
    if (header.getUint32(0x80) & 0x40) {
        let at = 16 + mobiLength;
        if (new TextDecoder("latin1").decode(zero.subarray(at, at + 4)) === "EXTH") {
            const count = header.getUint32(at + 8);
            at += 12;
            for (let i = 0; i < count && at + 8 <= zero.length; i++) {
                const kind = header.getUint32(at);
                const size = header.getUint32(at + 4);
                const data = zero.subarray(at + 8, at + size);
                if (kind === 121 && data.length >= 4)
                    kf8Boundary = new DataView(data.buffer, data.byteOffset, 4).getUint32(0);
                else if (!exth.has(kind))
                    exth.set(kind, decoder.decode(data));
                at += Math.max(8, size);
            }
        }
    }
    if (version >= 8 && kf8Boundary < 0) {
        throw new ImportError("it is a newer Kindle book (KF8 or AZW3), which this cannot read yet: Calibre (calibre-ebook.com) can turn it into an EPUB");
    }
    const nameOffset = header.getUint32(0x54);
    const nameLength = header.getUint32(0x58);
    const fullName = decoder.decode(zero.subarray(nameOffset, nameOffset + nameLength));
    // Links by byte position become anchors at those positions (at the start
    // of the tag they fall in), then ordinary links to them
    let raw = importPalmText(palm, header, flags);
    const latin = new TextDecoder("latin1").decode(raw);
    const positions = [...new Set([...latin.matchAll(/filepos=["']?(\d+)/gi)].map(match => parseInt(match[1], 10)))]
        .filter(position => position < raw.length).sort((a, b) => b - a);
    if (positions.length > 0) {
        const pieces = [];
        let end = raw.length;
        for (const position of positions) {
            let at = position;
            const open = latin.lastIndexOf("<", at);
            if (open >= 0 && open > latin.lastIndexOf(">", at - 1))
                at = open; // inside a tag
            pieces.unshift(raw.subarray(at, end));
            pieces.unshift(new TextEncoder().encode(`<a id="filepos${position}"></a>`));
            end = at;
        }
        pieces.unshift(raw.subarray(0, end));
        const joined = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
        let offset = 0;
        for (const piece of pieces) {
            joined.set(piece, offset);
            offset += piece.length;
        }
        raw = joined;
    }
    let html = decoder.decode(raw)
        .replace(/\bfilepos=["']?0*(\d+)["']?/gi, 'href="#filepos$1"')
        .replace(/<mbp:pagebreak\s*\/?>/gi, '<hr data-import-break="">')
        .replace(/<\/?mbp:[^>]*>/gi, "");
    // Pictures by record number
    const pictures = new Map();
    html = html.replace(/\brecindex=["']?0*(\d+)["']?/gi, (_, number) => {
        const index = firstImage + parseInt(number, 10) - 1;
        const key = `mobi-picture-${number}`;
        if (!pictures.has(key) && firstImage > 0 && index < palm.count) {
            const data = palm.record(index);
            const type = IMPORT_PICTURE_MAGIC.find(([magic]) => magic.every((byte, n) => data[n] === byte))?.[1];
            if (type)
                pictures.set(key, new Blob([data.slice()], { type }));
        }
        return `src="${key}"`;
    });
    const book = importHtml(html, "", undefined, true);
    book.format = "MOBI";
    book.pictures = pictures;
    book.title = importSpaces(exth.get(503) ?? "") || importSpaces(fullName) || book.title;
    book.author = importSpaces(exth.get(100) ?? "") || book.author;
    book.language = importSpaces(exth.get(524) ?? "") || book.language;
    // A short book on one page: named after itself
    if (book.chapters.length === 1 && book.chapters[0].title === "Text")
        book.chapters[0].title = book.title;
    return book;
}
// ── Reading a file ─────────────────────────────────────────────────────
function importStartsWith(bytes, text) {
    return [...text].every((char, index) => bytes[index] === char.charCodeAt(0));
}
async function importRead(file) {
    if (file.size > IMPORT_MAX_BYTES)
        throw new ImportError("it is too large to open here");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const name = file.name.toLowerCase();
    const fileTitle = file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
    if (importStartsWith(bytes, "%PDF"))
        throw new ImportError("PDF files cannot be opened here: use an EPUB, MOBI, FB2, HTML or text file");
    if (bytes.length > 78 && /^(BOOKMOBI|TEXtREAd)$/.test(new TextDecoder("latin1").decode(bytes.subarray(60, 68)))) {
        return { book: await importMobi(bytes, fileTitle), bytes };
    }
    if (importStartsWith(bytes, "PK\u0003\u0004")) {
        const zip = new ImportZip(bytes);
        if (zip.has("META-INF/container.xml"))
            return { book: await importEpub(zip), bytes };
        const names = [...zip.entries.keys()];
        const fb2 = names.find(entry => entry.toLowerCase().endsWith(".fb2"));
        if (fb2)
            return { book: await importFb2(await zip.text(fb2)), bytes };
        // A zipped HTML book: its largest page (Project Gutenberg's are one page)
        const pages = names.filter(entry => /\.x?html?$/i.test(entry)).sort((a, b) => zip.entries.get(b).size - zip.entries.get(a).size);
        if (pages[0])
            return { book: importHtml(await zip.text(pages[0]), pages[0], zip), bytes };
        const texts = names.filter(entry => entry.toLowerCase().endsWith(".txt")).sort((a, b) => zip.entries.get(b).size - zip.entries.get(a).size);
        if (texts[0])
            return { book: importText(await zip.text(texts[0]), fileTitle), bytes };
        throw new ImportError("the zip file holds no book this can open");
    }
    // Text of some kind: not if it has the nul bytes of other binary files
    if (bytes.subarray(0, 4096).includes(0) && !(bytes[0] === 0xff || bytes[0] === 0xfe)) {
        throw new ImportError("it is not a kind of file this can open: EPUB, MOBI, FB2, HTML or text");
    }
    const text = importDecode(bytes);
    const opening = text.slice(0, 2048);
    if (name.endsWith(".fb2") || /<FictionBook[\s>]/.test(opening))
        return { book: await importFb2(text), bytes };
    if (/\.x?html?$/.test(name) || /^\s*(<\?xml[^>]*>\s*)?(<!doctype html|<html)/i.test(opening))
        return { book: importHtml(text, "", undefined), bytes };
    return { book: importText(text, fileTitle), bytes };
}
// ── The whitelist ──────────────────────────────────────────────────────
// ruby, rt and rp: the small reading guides set over Chinese and Japanese
// characters (furigana), which would otherwise run into the text; bdi and
// bdo: text set apart in its own direction
const IMPORT_KEEP = new Set(["ruby", "rt", "rp", "rb", "rtc", "bdi", "bdo",
    "p", "em", "strong", "i", "b", "u", "s", "br", "hr", "blockquote", "q", "cite",
    "ul", "ol", "li", "dl", "dt", "dd", "h2", "h3", "h4", "h5", "h6", "sup", "sub", "small", "pre", "code",
    "abbr", "a", "div", "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption", "figure", "figcaption", "img"]);
const IMPORT_RENAME = {
    h1: "h2", section: "div", article: "div", aside: "div", header: "div", footer: "div", main: "div",
    center: "div", big: "strong", tt: "code", strike: "s", del: "s", ins: "u",
};
const IMPORT_DROP = new Set(["script", "style", "head", "title", "meta", "link", "button", "form", "input",
    "select", "textarea", "iframe", "object", "embed", "video", "audio", "noscript", "template", "canvas", "math", "nav"]);
const IMPORT_PICTURE_TYPES = {
    jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", avif: "image/avif",
};
// Shared while a book's chapters are copied: its pictures, and which page
// each id and file ended up on, for its links
class ImportCleaner {
    constructor(book, base) {
        this.book = book;
        this.base = base;
        this.doc = document.implementation.createHTMLDocument("");
        this.pictures = new Map(); // source → page address
        this.ids = new Map(); // "path#id" → chapter
        this.files = new Map(); // path → its first chapter
        this.chapter = 0;
        this.path = "";
    }
    clean(nodes) {
        const fragment = this.doc.createDocumentFragment();
        if (!this.files.has(this.path))
            this.files.set(this.path, this.chapter);
        for (const node of nodes)
            this.copy(node, fragment);
        return fragment;
    }
    recordIds(element) {
        const id = element.getAttribute("id") ?? element.getAttribute("name");
        if (id && !this.ids.has(`${this.path}#${id}`))
            this.ids.set(`${this.path}#${id}`, this.chapter);
    }
    copy(node, target) {
        if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) {
            target.appendChild(this.doc.createTextNode(node.textContent ?? ""));
            return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE)
            return;
        const element = node;
        let name = element.localName.toLowerCase();
        this.recordIds(element);
        // The heading that is the page's title (importHtml): only its ids
        if (element.hasAttribute("data-import-heading")) {
            element.querySelectorAll("[id], a[name]").forEach(inner => this.recordIds(inner));
            return;
        }
        if (element.hasAttribute("data-import-break"))
            return;
        if (IMPORT_DROP.has(name) || element.hasAttribute("hidden"))
            return;
        // A cover in SVG (common in EPUBs): its picture
        if (name === "svg") {
            const image = importByName(element, "image")[0];
            const href = image?.getAttributeNS(XLINK_NS, "href") ?? image?.getAttribute("href");
            if (href)
                this.picture(href, element.getAttribute("aria-label") ?? "", target);
            return;
        }
        name = IMPORT_RENAME[name] ?? name;
        // Italic and bold written with classes or styles
        if (name === "span" || !IMPORT_KEEP.has(name)) {
            const hints = `${element.getAttribute("class") ?? ""} ${element.getAttribute("style") ?? ""}`.toLowerCase();
            const styled = /\bital|font-style:\s*italic|\bemph/.test(hints) ? "em" : /\bbold|font-weight:\s*(bold|[6-9]00)/.test(hints) ? "strong" : "";
            if (styled && name === "span")
                name = styled;
            // Words marked with their own direction ("English" inside Hebrew)
            // keep it, set apart as <bdi>
            else if (name === "span" && /^(ltr|rtl)$/i.test(element.getAttribute("dir") ?? ""))
                name = "bdi";
        }
        if (name === "img") {
            this.picture(element.getAttribute("src") ?? "", element.getAttribute("alt") ?? "", target);
            return;
        }
        if (!IMPORT_KEEP.has(name)) {
            // Unknown elements: their content. An id on one still leads here.
            const id = element.getAttribute("id");
            if (id)
                target.appendChild(this.anchor(id));
            for (const child of element.childNodes)
                this.copy(child, target);
            return;
        }
        const copy = this.doc.createElement(name);
        const id = element.getAttribute("id") ?? (name === "a" ? element.getAttribute("name") : null);
        if (id)
            copy.id = importId(id);
        const dir = (element.getAttribute("dir") ?? "").toLowerCase();
        if (dir === "rtl" || dir === "ltr" || dir === "auto")
            copy.setAttribute("dir", dir);
        const lang = element.getAttribute("lang") ?? element.getAttributeNS("http://www.w3.org/XML/1998/namespace", "lang");
        if (lang)
            copy.setAttribute("lang", lang);
        const title = element.getAttribute("title");
        if (title)
            copy.title = title;
        for (const span of ["colspan", "rowspan"]) {
            const value = element.getAttribute(span);
            if (value && /^\d{1,3}$/.test(value))
                copy.setAttribute(span, value);
        }
        if (name === "a") {
            const href = element.getAttribute("href") ?? "";
            if (/^(https?:|mailto:)/i.test(href)) {
                copy.setAttribute("href", href);
                copy.setAttribute("rel", "noopener noreferrer");
            }
            else if (href) {
                const target = importSplitHref(this.path, href);
                if (target)
                    copy.setAttribute("data-import-target", `${target.path}#${target.fragment}`);
            }
        }
        for (const child of element.childNodes)
            this.copy(child, copy);
        target.appendChild(copy);
    }
    anchor(id) {
        const anchor = this.doc.createElement("span");
        anchor.id = importId(id);
        return anchor;
    }
    // A picture: from the zip, from an FB2 file's own pictures, or a small
    // one written into the page (data:); otherwise left out
    picture(src, alt, target) {
        let key = "";
        let blob = null;
        if (/^data:image\/(png|jpe?g|gif|webp);/i.test(src)) {
            const image = this.doc.createElement("img");
            image.src = src;
            image.alt = alt;
            target.appendChild(image);
            return;
        }
        if (this.book.pictures?.has(src)) {
            key = src;
            blob = this.book.pictures.get(src);
        }
        else if (this.book.zip) {
            const path = importSplitHref(this.path, src)?.path;
            const found = path ? this.book.zip.find(path) : undefined;
            if (!found)
                return;
            key = found;
        }
        else {
            return;
        }
        let entry = this.pictures.get(key);
        if (!entry) {
            const extension = (blob ? blob.type.split("/")[1]?.replace("jpeg", "jpg").replace("svg+xml", "svg") : key.split(".").pop() ?? "").toLowerCase();
            if (!IMPORT_PICTURE_TYPES[extension])
                return;
            entry = { url: `${this.base}images/${this.pictures.size + 1}.${extension}`, blob };
            this.pictures.set(key, entry);
        }
        const image = this.doc.createElement("img");
        image.setAttribute("src", entry.url);
        image.alt = alt;
        // Lazily, as its size is known before it loads (importFile()), so it
        // takes its place in the text at once
        image.loading = "lazy";
        target.appendChild(image);
    }
    // The book's own links, once every chapter is copied: to the page and
    // place they lead to, or plain text when they lead out of the book
    resolveLinks(fragment, chapterUrl) {
        fragment.querySelectorAll("a[data-import-target]").forEach(link => {
            const target = link.getAttribute("data-import-target");
            link.removeAttribute("data-import-target");
            const hash = target.indexOf("#");
            const path = target.slice(0, hash);
            const fragmentId = target.slice(hash + 1);
            const chapter = fragmentId ? this.ids.get(target) : undefined;
            if (chapter !== undefined) {
                link.setAttribute("href", `${chapterUrl(chapter)}#${importId(fragmentId)}`);
            }
            else if (this.files.has(path)) {
                link.setAttribute("href", chapterUrl(this.files.get(path)));
            }
            else if (!link.id) {
                link.replaceWith(...link.childNodes);
            }
        });
    }
}
function importId(id) {
    return IMPORT_ID_PREFIX + id.replace(/\s+/g, "_");
}
function importPageTitle(text) {
    return text.length > 80 ? `${text.slice(0, 77)}…` : text;
}
// A page of the book: the template filled in
function importPage(template, record, page) {
    const doc = template.cloneNode(true);
    const contents = page.chapterIndex < 0;
    const chapter = contents ? null : record.chapters[page.chapterIndex];
    const byline = record.author ? `${record.title} by ${record.author}` : record.title;
    // Not literature.org's: no site name in the title, no address of its own
    doc.title = contents ? `${byline} (your file)` : `${page.title} - ${byline} (your file)`;
    doc.querySelectorAll('link[rel="canonical"], meta[property], meta[name^="twitter:"], script[type="application/ld+json"]').forEach(element => element.remove());
    doc.querySelector('meta[name="description"]')?.setAttribute("content", `${byline}, opened from a file on this device.`);
    // The chapter drop-down
    const menu = doc.querySelector(".reader-chapter-menu");
    const label = menu?.querySelector(".reader-breadcrumb-label");
    if (label)
        label.textContent = contents ? "Chapters" : page.title;
    // The book's own words in the site's left-to-right bars and lists are set
    // apart in their own direction, so a Hebrew or Arabic title reads right
    if (label && !contents)
        label.setAttribute("dir", "auto");
    menu?.querySelector("summary")?.setAttribute("aria-label", `Choose a chapter: ${contents ? "Chapters" : page.title}`);
    menu?.querySelector("summary")?.setAttribute("title", contents ? "Chapters" : page.title);
    // The chapters around this one, as on the site's own books
    // (partials/breadcrumbs.html), and a link to the rest on the contents page
    const list = menu?.querySelector(".reader-crumb-menu-list");
    const count = record.chapters.length;
    if (!contents) {
        menu?.setAttribute("data-chapter-index", String(page.chapterIndex));
        menu?.setAttribute("data-chapter-count", String(count));
    }
    const [from, to] = importMenuWindow(page.chapterIndex, count);
    record.chapters.slice(from, to).forEach((entry, offset) => {
        const item = doc.createElement("li");
        const link = doc.createElement("a");
        link.href = entry.url;
        link.textContent = entry.title;
        link.setAttribute("dir", "auto");
        if (from + offset === page.chapterIndex) {
            item.className = "reader-crumb-menu-current";
            link.setAttribute("aria-current", "page");
        }
        item.append(link);
        list?.append(item);
    });
    if (from > 0 || to < count) {
        const item = doc.createElement("li");
        item.className = "reader-crumb-menu-all";
        const link = doc.createElement("a");
        const target = record.chapters[contents ? to : page.chapterIndex];
        link.href = `${record.url}#${importTocId(target.url)}`;
        link.textContent = `All ${count} chapters`;
        item.append(link);
        list?.append(item);
    }
    // The arrows: the link, or the disabled one at either end
    const previous = contents ? undefined : record.chapters[page.chapterIndex - 1];
    const next = contents ? record.chapters[0] : record.chapters[page.chapterIndex + 1];
    const arrow = (which, target) => {
        const link = doc.querySelector(`[data-local-nav="${which}"]`);
        const none = doc.querySelector(`[data-local-nav="no-${which}"]`);
        if (target && link) {
            link.setAttribute("href", target.url);
            none?.remove();
        }
        else {
            link?.remove();
        }
        doc.querySelector(`[data-local-nav="${which}"]`)?.removeAttribute("data-local-nav");
        doc.querySelector(`[data-local-nav="no-${which}"]`)?.removeAttribute("data-local-nav");
    };
    arrow("prev", previous);
    arrow("next", next);
    // The running head: "Your file", the author and the book
    const head = doc.querySelector(".reader-running-head");
    if (head) {
        head.dataset.chapter = contents ? "Contents" : page.title;
        head.dataset.author = record.author;
        const author = head.querySelector(".reader-running-author");
        if (record.author && author) {
            author.textContent = record.author;
            author.setAttribute("dir", "auto");
        }
        else
            head.querySelectorAll(".reader-running-author, .reader-running-sep").forEach(element => element.remove());
        const book = head.querySelector(".reader-running-book");
        if (book) {
            book.textContent = record.title;
            book.setAttribute("dir", "auto");
        }
    }
    // The Info dialog
    const info = doc.querySelector("[data-local-info]");
    if (info) {
        info.removeAttribute("data-local-info");
        const heading = doc.createElement("h3");
        heading.textContent = record.title;
        const details = doc.createElement("dl");
        details.className = "reader-info-list";
        const row = (term, value) => {
            const dt = doc.createElement("dt");
            dt.textContent = term;
            const dd = doc.createElement("dd");
            dd.textContent = value;
            dd.setAttribute("dir", "auto");
            details.append(dt, dd);
        };
        if (record.author)
            row("Author", record.author);
        if (chapter)
            row("Chapter", `${page.chapterIndex + 1} of ${record.chapters.length}`);
        else
            row("Chapters", String(record.chapters.length));
        row("File", record.fileName);
        row("Opened", new Date(record.imported).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }));
        const note = doc.createElement("p");
        note.textContent = "Opened from a file on this device. It is kept only in this browser and is not published by literature.org. To remove it, use My books.";
        info.append(heading, details, note);
    }
    // The text
    const article = doc.querySelector("body > article");
    if (article) {
        if (record.language)
            article.setAttribute("lang", record.language);
        // Right-to-left text reads from the right; the site around it does not
        // change (and page mode is not offered: reader-mode.ts)
        if (record.direction === "rtl")
            article.setAttribute("dir", "rtl");
        // The contents page is a list, like a book's page on the site, not text
        // to read: no reading mode, bookmarks or paragraph marks
        if (contents)
            article.classList.remove("reader-content");
        const h1 = article.querySelector("h1");
        if (h1)
            h1.textContent = page.title;
        article.append(...page.content.map(node => doc.importNode(node, true)));
    }
    return `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`;
}
// Books with more chapters than this list only some in the chapter
// drop-down: CHAPTER_MENU_SPAN around the chapter showing (from the first on
// the contents page), and a link to them all (partials/breadcrumbs.html)
const CHAPTER_MENU_ALL = 30;
const CHAPTER_MENU_SPAN = 15;
function importMenuWindow(current, count) {
    if (count <= CHAPTER_MENU_ALL)
        return [0, count];
    const from = Math.min(Math.max(0, current - Math.floor(CHAPTER_MENU_SPAN / 2)), count - CHAPTER_MENU_SPAN);
    return [from, from + CHAPTER_MENU_SPAN];
}
// A chapter's entry in the contents page's list: "toc-chapter-012"
function importTocId(url) {
    return `toc-${url.slice(url.lastIndexOf("/") + 1)}`;
}
// The contents page: the note, the book's box (for its reading place,
// reading-progress.ts) and the chapters
function importContents(doc, record) {
    const note = doc.createElement("div");
    note.className = "reader-local-note";
    // The site's words, in a book that may read right to left
    note.setAttribute("dir", "ltr");
    note.setAttribute("lang", "en");
    note.textContent = `Opened from your file ${record.fileName} on ${new Date(record.imported).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}. It is kept only in this browser, and is not part of literature.org.`;
    const tools = doc.createElement("div");
    tools.className = "reader-book-tools";
    tools.hidden = true;
    tools.dataset.local = "true";
    tools.dataset.path = record.url;
    tools.dataset.title = record.title;
    tools.dataset.author = record.author;
    const list = doc.createElement("ul");
    list.className = "reader-list reader-chapter-list";
    for (const chapter of record.chapters) {
        const item = doc.createElement("li");
        item.id = importTocId(chapter.url);
        const link = doc.createElement("a");
        link.className = "reader-bar-item litleft reader-button";
        link.href = chapter.url;
        link.textContent = chapter.title;
        link.setAttribute("dir", "auto");
        item.append(link);
        list.append(item);
    }
    return [note, tools, list];
}
// ── Saving ─────────────────────────────────────────────────────────────
async function importHash(bytes) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return [...digest.subarray(0, 8)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
async function importTemplate() {
    const response = await fetch(LOCAL_TEMPLATE_PATH, { credentials: "same-origin" });
    if (!response.ok)
        throw new ImportError("this needs a connection the first time: please try again online");
    return new DOMParser().parseFromString(await response.text(), "text/html");
}
// A picture's own size, so its page can make room for it before it loads
async function importPictureSize(blob) {
    const url = URL.createObjectURL(blob);
    try {
        const image = new Image();
        image.src = url;
        await image.decode();
        return image.naturalWidth > 0 && image.naturalHeight > 0 ? { width: image.naturalWidth, height: image.naturalHeight } : null;
    }
    catch (_) {
        return null; // not a picture this browser can show; it shows as before
    }
    finally {
        URL.revokeObjectURL(url);
    }
}
// Opens one file: reads it, makes its pages and keeps them. Returns what
// to tell the reader.
async function importFile(file, template) {
    const { book, bytes } = await importRead(file);
    if (book.chapters.length === 0)
        throw new ImportError("it has no text");
    const id = await importHash(bytes);
    const base = `/local/${id}/`;
    const cache = await caches.open(LOCAL_CACHE_NAME);
    const records = await caches.open(LOCAL_BOOKS_CACHE_NAME);
    // (book.json was kept with the pages until 2026-12-01: my-books.ts moves it)
    const existing = await records.match(`${base}book.json`) ?? await cache.match(`${base}book.json`);
    if (existing) {
        const known = await existing.json();
        return `${known.title} is already in My books.`;
    }
    const fallbackTitle = file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || "Untitled";
    const record = {
        id,
        url: base,
        title: importTitleCase(book.title) || fallbackTitle,
        author: book.author,
        language: importLanguage(book.language),
        direction: "ltr",
        format: book.format,
        fileName: file.name,
        imported: new Date().toISOString(),
        chapters: book.chapters.map((chapter, index) => ({
            title: importPageTitle(chapter.title || `Section ${index + 1}`),
            url: `${base}chapter-${String(index + 1).padStart(3, "0")}`,
        })),
        pages: [],
        size: 0,
    };
    record.direction = importDirection(book, record.language);
    const cleaner = new ImportCleaner(book, base);
    const texts = book.chapters.map((chapter, index) => {
        cleaner.chapter = index;
        cleaner.path = chapter.path;
        const fragment = cleaner.clean(chapter.nodes);
        // A heading that repeats the page's title goes: the page has its own
        const first = fragment.querySelector("h2, h3, h4");
        const lead = [...fragment.childNodes].find(node => importSpaces(node.textContent ?? "") || node.nodeName === "IMG");
        if (first && (lead === first || lead?.contains(first)) &&
            importSpaces(first.textContent ?? "").toLowerCase() === record.chapters[index].title.toLowerCase()) {
            if (first.id)
                first.replaceWith(Object.assign(cleaner.doc.createElement("span"), { id: first.id }));
            else
                first.remove();
        }
        return fragment;
    });
    texts.forEach(fragment => cleaner.resolveLinks(fragment, index => record.chapters[index].url));
    const put = async (address, body, type) => {
        const blob = typeof body === "string" ? new Blob([body], { type }) : body;
        await cache.put(address, new Response(blob, { headers: { "Content-Type": type } }));
        record.pages.push(address);
        record.size += blob.size;
    };
    try {
        const sizes = new Map();
        for (const [source, picture] of cleaner.pictures) {
            const type = IMPORT_PICTURE_TYPES[picture.url.split(".").pop()];
            const blob = picture.blob ?? new Blob([await book.zip.read(source)], { type });
            await put(picture.url, blob, type);
            const size = await importPictureSize(blob);
            if (size)
                sizes.set(picture.url, size);
        }
        for (const fragment of texts) {
            fragment.querySelectorAll("img").forEach(image => {
                const size = sizes.get(image.getAttribute("src") ?? "");
                if (!size)
                    return;
                image.setAttribute("width", String(size.width));
                image.setAttribute("height", String(size.height));
            });
        }
        for (const [index, chapter] of record.chapters.entries()) {
            await put(chapter.url, importPage(template, record, { title: chapter.title, chapterIndex: index, content: [...texts[index].childNodes] }), "text/html; charset=utf-8");
        }
        await put(base, importPage(template, record, { title: record.title, chapterIndex: -1, content: importContents(template, record) }), "text/html; charset=utf-8");
        // Last, so a book is only listed once all of it is here
        await records.put(`${base}book.json`, new Response(JSON.stringify(record), { headers: { "Content-Type": "application/json" } }));
    }
    catch (error) {
        await Promise.all(record.pages.map(address => cache.delete(address)));
        if (error.name === "QuotaExceededError")
            throw new ImportError("this browser has no room left to keep it");
        throw error;
    }
    try {
        await navigator.storage?.persist?.();
    }
    catch (_) { /* noop */ }
    return `Opened ${record.title}: ${record.chapters.length} ${record.chapters.length === 1 ? "chapter" : "chapters"}.`;
}
// The shell of the pages, or null after saying why there is none
async function importTemplateFor(files, report) {
    try {
        return await importTemplate();
    }
    catch (error) {
        report(`Could not open ${files.length === 1 ? files[0].name : "the files"}: ${error instanceof ImportError ? error.message : "please try again online"}.`);
        return null;
    }
}
// Opens each file in turn, saying how each went
async function importFiles(files, report, shell) {
    const opened = [];
    if (files.length === 0)
        return opened;
    const template = shell ?? await importTemplateFor(files, report);
    if (!template)
        return opened;
    const messages = [];
    for (const file of files) {
        report(`Opening ${file.name}…`);
        try {
            messages.push(await importFile(file, template));
            opened.push(file.name);
        }
        catch (error) {
            console.error(`Could not open ${file.name}.`, error);
            messages.push(`Could not open ${file.name}: ${error instanceof ImportError ? error.message : "it may be damaged, or not a kind of file this can open (EPUB, MOBI, FB2, HTML or text)"}.`);
        }
    }
    report(messages.join(" "));
    return opened;
}
// Files shared to the installed app, waiting in the inbox (sw.ts)
// They stay there if the files cannot be opened yet (no shell of the pages)
async function importInbox(report) {
    const cache = await caches.open(LOCAL_CACHE_NAME);
    const keys = (await cache.keys()).filter(key => new URL(key.url).pathname.startsWith(LOCAL_INBOX_PATH));
    const files = [];
    for (const key of keys) {
        const response = await cache.match(key);
        if (!response)
            continue;
        const name = decodeURIComponent(response.headers.get("X-File-Name") ?? "shared file");
        files.push(new File([await response.blob()], name, { type: response.headers.get("Content-Type") ?? "" }));
    }
    if (files.length === 0)
        return;
    const template = await importTemplateFor(files, report);
    if (!template)
        return;
    await importFiles(files, report, template);
    await Promise.all(keys.map(key => cache.delete(key)));
}
window.literatureImport = { importFiles, importInbox };

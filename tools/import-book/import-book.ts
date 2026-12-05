#!/usr/bin/env bun
// Import a Project Gutenberg text as a book in the Hugo content tree.
// Run `bun tools/import-book/import-book.ts -h` for usage.

import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { titleCase, toMarkdown } from "./markdown.ts";
import { goRegex, parseLevel, slug, splitBook } from "./split.ts";

const usage = `Usage: import-book.ts [options] URL-or-file

  -c SPEC         chapter separators, '[TEXT][/REGEXP/[FLAGS]]'  (default: Chapter)
  -p SPEC         part separators, same format (default: no parts)
                  flags: t keep the match in the title, n do not infer the number,
                  k drop the rest of the line, p a short next paragraph is title
  -f REGEXP       drop everything before the first match (-skipto is an alias)
  -d REGEXP       drop everything from the first match (default: Gutenberg's end marker)
  -m N            longest title taken from the next paragraph (default 60)
  -bare           chapter titles are just the extracted titles, for poems, fables and essays
  -pre NAME       keep the text before the first chapter as a chapter called NAME
  -t TITLE        book title (default: read from the Gutenberg header)
  -a AUTHOR       author as shown, surname in capitals, e.g. 'Frances HODGSON BURNETT'
  -s URL          source recorded for a local file
  -author-slug S  -book-slug S   override the directory names
  -hugo DIR       Hugo site (default: the repository's hugo/)
  -n              dry run: list the chapters, write nothing
  -force          write into a book directory that already exists
`;

const flagsWithValue = new Set(["c", "p", "f", "skipto", "d", "m", "pre", "t", "a", "s", "author-slug", "book-slug", "hugo"]);
const opt: Record<string, string> = {};
const bool = new Set<string>();
const args = process.argv.slice(2);
const positional: string[] = [];
for (let i = 0; i < args.length; i++) {
  const m = /^--?([\w-]+)$/.exec(args[i]);
  if (!m) { positional.push(args[i]); continue; }
  const name = m[1] === "skipto" ? "f" : m[1];
  if (flagsWithValue.has(m[1])) {
    if (i + 1 >= args.length) fail(`-${m[1]} needs a value`);
    opt[name] = args[++i];
  } else if (["n", "force", "bare", "h", "help"].includes(m[1])) bool.add(m[1]);
  else fail(`unknown option ${args[i]}\n\n${usage}`);
}
if (bool.has("h") || bool.has("help")) { console.log(usage); process.exit(0); }
if (positional.length !== 1) fail(`exactly one source is needed\n\n${usage}`);

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

// ---- read the source ---------------------------------------------------------

const src = positional[0];
let source = opt.s ?? "";
let text: string;
if (/^https?:\/\//.test(src)) {
  const res = await fetch(src);
  if (!res.ok) fail(`fetching ${src}: ${res.status} ${res.statusText}`);
  text = await res.text();
  source ||= src;
} else {
  text = await Bun.file(src).text();
}
text = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");

// ---- title and author from the Gutenberg header --------------------------------

function header(t: string): { title: string; author: string } {
  const head = t.slice(0, 6000);
  let title = /^Title:[ \t]*(.+)$/m.exec(head)?.[1] ?? "";
  let author = /^Author:[ \t]*(.+)$/m.exec(head)?.[1] ?? "";
  if (!title) {
    // "The Project Gutenberg EBook of Title, by Author"
    const m = /^(?:the )?project gutenberg (?:e\w+ of|'s|e\w+,) (.+?),\s+by\s+(.+?),?$/im.exec(head);
    if (m) [, title, author] = m;
  }
  title = title.replace(/\s+/g, " ").trim();
  author = author.replace(/\s+/g, " ").replace(/\(.*?\)|,?\s*\d{4}\??\s*-\s*\d{0,4}/g, "").trim().replace(/,$/, "");
  const parts = author.split(/\s*,\s*/);
  if (parts.length === 2) author = `${parts[1]} ${parts[0]}`; // "Carroll, Lewis"
  else if (parts.length > 2) author = parts[0];
  const words = author.split(" ");
  if (words[0]) words[words.length - 1] = words[words.length - 1].toUpperCase();
  return { title, author: words.join(" ") };
}

const found = header(text);
const title = opt.t ?? found.title;
const author = opt.a ?? found.author;
if (!title || !author) fail(`could not find the title and author in the text: use -t and -a (found ${JSON.stringify(found)})`);

// ---- trim the licence boilerplate, then split -----------------------------------

const start = /^\*\*\* ?START OF (?:THE|THIS) PROJECT GUTENBERG.*$/m.exec(text);
if (start) text = text.slice(start.index + start[0].length);
const discard = opt.d ?? "^.*(?:\\*\\*\\* ?END OF|end of (?:the )?project gutenberg)";
if (discard) {
  const m = goRegex(discard, "i").exec(text);
  if (m) text = text.slice(0, m.index);
}

const { chapters, warnings } = splitBook(text, {
  chapter: parseLevel(opt.c ?? "Chapter", "Chapter"),
  part: opt.p ? parseLevel(opt.p, "Part") : null,
  first: opt.f ? goRegex(opt.f) : null,
  maxTitle: opt.m ? parseInt(opt.m, 10) : 60,
  pre: opt.pre ?? "",
  bare: bool.has("bare"),
});

// ---- where it goes ---------------------------------------------------------------

// "E. M. FORSTER" -> forster-e-m ; "Frances HODGSON BURNETT" -> hodgson-burnett-frances
const words = author.split(/\s+/);
const surname = words.filter((w) => (w === w.toUpperCase() && (w.match(/\p{L}/gu) ?? []).length > 1) || w === words[words.length - 1]);
const authorSlug = opt["author-slug"] ?? slug([...surname, ...words.filter((w) => !surname.includes(w))].join(" ").replace(/\./g, ""));
const bookSlug = opt["book-slug"] ?? slug(title);
const hugo = resolve(opt.hugo ?? join(dirname(fileURLToPath(import.meta.url)), "../../hugo"));
const authorDir = join(hugo, "content/authors", authorSlug);
const bookDir = join(authorDir, bookSlug);
const base = `/authors/${authorSlug}/${bookSlug}`;

console.log(`${title} by ${author}`);
console.log(`  -> ${bookDir}`);
// a book of one untitled piece (a single poem) is called what the book is
if (bool.has("bare") && chapters.length === 1 && /^Chapter \d+$/.test(chapters[0].title)) chapters[0].title = titleCase(title);
for (const c of chapters) console.log(`  ${c.file}.md  ${c.title}  (${c.body.split(/\s+/).length} words)`);
for (const w of warnings) console.warn(`warning: ${w}`);
if (chapters.length === 0) fail("no chapters found: check -c/-p/-f");
if (bool.has("n")) process.exit(0);

if (existsSync(bookDir) && !bool.has("force")) fail(`${bookDir} already exists: use -force to write into it`);
mkdirSync(bookDir, { recursive: true });

const q = (s: string) => JSON.stringify(s); // JSON strings are valid YAML double-quoted scalars
const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");

if (!existsSync(join(authorDir, "_index.md"))) {
  writeFileSync(join(authorDir, "_index.md"), `---\ntitle: ${q(author)}\nparams:\n  lastupdated: ${q(now)}\n---\n`);
  console.log(`created author page for ${author}: add links (params.links) if wanted`);
}

// -hugo only says where this run wrote, so it is not part of the record
const cmdline = ["import-book", ...args.filter((a, i) => a !== "-hugo" && args[i - 1] !== "-hugo")];
writeFileSync(
  join(bookDir, "_index.md"),
  `---\ntitle: ${q(title)}\nbook_author: ${q(author)}\nsource: ${q(source)}\nparams:\n  lastupdated: ${q(now)}\n  cmdline:\n${cmdline.map((a) => `    - ${q(a)}`).join("\n")}\n---\n`,
);
chapters.forEach((c, i) => {
  writeFileSync(
    join(bookDir, `${c.file}.md`),
    `---\ntitle: ${q(c.title)}\nweight: ${i + 1}\nurl: ${q(`${base}/${c.file}.html`)}\n---\n\n${toMarkdown(c.body)}`,
  );
});

const stale = readdirSync(bookDir).filter((f) => f.endsWith(".md") && f !== "_index.md" && !chapters.some((c) => `${c.file}.md` === f));
if (stale.length) console.warn(`warning: not part of this import, left in place: ${stale.join(", ")}`);
console.log(`wrote ${chapters.length} chapters. Next: add an entry to CHANGES.md, and re-run tools/og-cards (the 20k Pages file limit applies).`);

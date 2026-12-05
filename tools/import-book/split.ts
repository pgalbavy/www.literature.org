// Split a Gutenberg text into chapters. This is the splitting logic of the old
// Go `convtext`, kept compatible with the options recorded as `cmdline` in
// the books' _index.md files:
//
//   -c / -p  '[TEXT][/REGEXP/[FLAGS]]'  chapter / part separators
//   flags: t = keep the matched text in the title, n = do not infer the number
//          from it, k = drop the rest of the line (implies n),
//          p = the next paragraph, if short, is part of the title

import { titleCase } from "./markdown.ts";

export interface Level {
  title: string; // "Chapter", "Part", ... used in titles and file names
  sep: RegExp;
  keepMatch: boolean;
  noInfer: boolean;
  skipTitle: boolean;
  titleNextPara: boolean;
}

export interface Chapter {
  file: string; // without extension
  title: string;
  body: string;
  front: boolean; // named with -pre
}

export interface SplitOptions {
  chapter: Level;
  part: Level | null;
  first: RegExp | null; // text before the first match of the top level is dropped
  maxTitle: number;
  pre: string;
  bare: boolean; // titles only, without the "Chapter N - " prefix (poems, fables, essays)
}

export interface SplitResult {
  chapters: Chapter[];
  warnings: string[];
}

// ---- regular expressions -------------------------------------------------

const posix: Record<string, string> = {
  upper: "A-Z", lower: "a-z", alpha: "A-Za-z", digit: "0-9", alnum: "A-Za-z0-9",
  space: "\\s", blank: " \\t", punct: "!-\\/:-@\\[-`{-~", cntrl: "\\x00-\\x1f",
};

// Translate a Go (RE2) pattern, as typed on the old command lines, to JavaScript.
export function goRegex(src: string, extraFlags = ""): RegExp {
  const flags = new Set(["g", "m", ...extraFlags]);
  let s = src.replace(/\(\?([imsU]+)\)/g, (_, f: string) => {
    for (const c of f) if ("ims".includes(c)) flags.add(c);
    return "";
  });
  s = s
    .replace(/\\A/g, "(?<![\\s\\S])")
    .replace(/\\z/g, "(?![\\s\\S])")
    .replace(/\(\?P</g, "(?<")
    .replace(/\[:(\w+):\]/g, (m, n: string) => posix[n] ?? m);
  return new RegExp(s, [...flags].join(""));
}

const caseless = (t: string) =>
  [...t].map((c) => (/\p{L}/u.test(c) ? `[${c.toUpperCase()}${c.toLowerCase()}]` : c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("");

// '[TEXT][/REGEXP/[FLAGS]]'
export function parseLevel(opt: string, defaultText: string): Level {
  const m = /^([^/]*)(?:(\/.*\/)(\w*))?$/s.exec(opt);
  if (!m) throw new Error(`level arguments must look like '[TEXT][/REGEXP/[FLAGS]]': ${opt}`);
  const title = m[1] || defaultText;
  const re = (m[2] ?? "").slice(1, -1);
  const flags = m[3] ?? "";
  const sep = re
    ? goRegex("^(?:" + re + ")")
    : new RegExp(`^(?:${caseless(title)}[ \\t]+([IVXLC]+)|([IVXLC]+)[.\\s]*$)`, "gm");
  return {
    title,
    sep,
    keepMatch: flags.includes("t"),
    noInfer: flags.includes("n") || flags.includes("k"),
    skipTitle: flags.includes("k"),
    titleNextPara: flags.includes("p"),
  };
}

// ---- helpers --------------------------------------------------------------

interface Piece { text: string; match: RegExpExecArray | null } // match = the separator before this piece

function splitOn(text: string, re: RegExp): Piece[] {
  const out: Piece[] = [];
  let last = 0;
  let prev: RegExpExecArray | null = null;
  re.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = re.exec(text)); ) {
    if (m[0] === "") { re.lastIndex++; continue; }
    out.push({ text: text.slice(last, m.index), match: prev });
    last = m.index + m[0].length;
    prev = m;
  }
  out.push({ text: text.slice(last), match: prev });
  return out;
}

const blank = /(?:\r?\n){2,}/g;

// like Go's Split(s, n): at most n pieces, the last holding the remainder
function splitN(text: string, n: number): string[] {
  const out: string[] = [];
  let last = 0;
  blank.lastIndex = 0;
  for (let m: RegExpExecArray | null; out.length < n - 1 && (m = blank.exec(text)); ) {
    out.push(text.slice(last, m.index));
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}

const roman: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
function fromRoman(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const v = roman[s[i]], next = roman[s[i + 1]] ?? 0;
    if (v < next) { n += next - v; i++; } else n += v;
  }
  return n;
}

// "IV. The Garden" -> ["The Garden", 4]; "12 Home" -> ["Home", 12]
export function inferNumber(text: string, fallback: number): [string, number] {
  const m = /^\s*(?:([IVXLCDM]+)(?![\p{L}\d])|(\d+))/u.exec(text);
  if (!m) return [text, fallback];
  return [text.slice(m[0].length), m[1] ? fromRoman(m[1]) : parseInt(m[2], 10)];
}

export const slug = (s: string) =>
  s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/[\s_]+/g, "-");

const pad = (n: number, w: number) => String(n).padStart(w, "0");

// ---- the split ------------------------------------------------------------

function dropBefore(text: string, re: RegExp): string {
  const m = splitOn(text, re);
  if (m.length < 2) throw new Error(`-f pattern ${re} does not match`);
  return text.slice(m[0].text.length);
}

interface Raw { partIndex: number; chapNum: number; title: string; body: string; label: string }

export function splitBook(text: string, o: SplitOptions): SplitResult {
  const warnings: string[] = [];
  const raws: Raw[] = [];
  const { chapter: cl, part: pl } = o;

  // each entry is the text of one part, or all the text when there are no parts
  let parts: { index: number; text: string }[];
  if (pl) {
    if (o.first) text = dropBefore(text, o.first);
    parts = [];
    splitOn(text, pl.sep).forEach((piece, i) => {
      let index = i, t = piece.text;
      const paras = splitN(t, 3);
      if (!pl.noInfer && paras[0].length > 0) index = inferNumber(paras[0], index)[1];
      if (pl.titleNextPara && paras.length > 1 && paras[1].length < o.maxTitle) t = paras[2] ?? "";
      parts.push({ index, text: t });
    });
  } else {
    parts = [{ index: 1, text: o.first ? dropBefore(text, o.first) : text }];
  }

  for (const part of parts) {
    let chapNum = 0;
    splitOn(part.text, cl.sep).forEach((piece, i) => {
      let title = "";
      let t = piece.text;
      if (i > 0) {
        const m = piece.match!;
        if (cl.keepMatch) title = m[0];
        // keep the number the separator matched so it can be inferred below
        t = (m.groups?.roman ?? m[1] ?? m[2] ?? "") + t;
      }
      const paras = splitN(t, 3);
      if (paras.length < 2) {
        if (i > 0) warnings.push(`part ${part.index}: separator ${JSON.stringify(piece.match![0].trim())} has no text after it, skipped`);
        return;
      }
      if (i > 0 && chapNum === 0) chapNum = 1; // 0 is for text before the first separator
      if (!cl.noInfer) [paras[0], chapNum] = inferNumber(paras[0], chapNum);
      if (!cl.skipTitle) title += paras[0];
      let body = paras.slice(1).join("\n\n");
      if (cl.titleNextPara && paras[1].length < o.maxTitle) {
        title += paras[1].replace(/\s+/g, " ").trim();
        body = paras[2] ?? "";
      }
      if (body.trim() === "") { chapNum++; return; }

      title = title.replace(/\s+/g, " ");
      // a poem called "To F----" keeps its dashes and "To M. L. S." its stop
      // footnote marks go; a closing stop goes too, unless it follows an initial ("To M. L. S.")
      title = o.bare ? title.replace(/\s*\[\d+\]/g, "").replace(/^[ _]+|[ _]+$/g, "").replace(/(?<!\b\p{Lu})[.,]$/u, "") : title.replace(/^[ .\-_—:]+|[ .\-_—:]+$/g, "");
      raws.push({ partIndex: part.index, chapNum, title, body, label: "" });
      chapNum++;
    });
  }

  const digits = (n: number) => (n > 99 ? 3 : 2);
  const maxChap = Math.max(0, ...raws.map((r) => r.chapNum));
  const maxPart = Math.max(0, ...raws.map((r) => r.partIndex));
  let pre = o.pre;
  const chapters: Chapter[] = [];
  for (const r of raws) {
    if (pre && (r.chapNum === 0 || (r.chapNum === 1 && r.partIndex === 0))) {
      chapters.push({ file: slug(pre), title: pre, body: r.body, front: true });
      pre = "";
      continue;
    }
    if (r.chapNum === 0) {
      warnings.push(`text before the first ${cl.title.toLowerCase()} in part ${r.partIndex} dropped (use -pre NAME to keep it): ${JSON.stringify(r.body.slice(0, 60))}…`);
      continue;
    }
    let file = `${slug(cl.title)}-${pad(r.chapNum, digits(maxChap))}`;
    let name = `${cl.title} ${r.chapNum}`;
    if (pl) {
      file = `${slug(pl.title)}-${pad(r.partIndex, digits(maxPart))}-${file}`;
      name = `${pl.title} ${r.partIndex} - ${name}`;
    }
    chapters.push({ file, title: r.title ? (o.bare ? titleCase(r.title) : `${name} - ${titleCase(r.title)}`) : name, body: r.body, front: false });
  }
  if (o.bare && !pl) {
    // titled pieces: no gaps in the numbering where a heading had nothing under it
    let n = 0;
    for (const c of chapters) if (!c.front) c.file = `${slug(cl.title)}-${pad(++n, digits(raws.length))}`;
  }
  if (pre) warnings.push(`-pre ${JSON.stringify(pre)}: no front-matter text found`);

  const seen = new Map<string, string>();
  for (const c of chapters) {
    if (seen.has(c.file)) throw new Error(`two chapters would be written to ${c.file}.md ("${seen.get(c.file)}" and "${c.title}"): the separator or number inference is wrong`);
    seen.set(c.file, c.title);
  }
  return { chapters, warnings };
}

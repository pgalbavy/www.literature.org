// Plain Project Gutenberg text -> Markdown for the Hugo chapter files.
//
// Gutenberg text is already close to Markdown: paragraphs are separated by
// blank lines and _underscores_ mark italics, so most of the work is joining
// hard-wrapped lines and keeping stray characters from being read as Markdown.

const blank = /(?:\r?\n){2,}/;
// a line indented by a tab or four spaces marks verse or an indented quotation
const indented = /^(?:\t| {4,})/m;

function indentOf(line: string): number {
  const m = /^[ \t]*/.exec(line)![0];
  return m.replace(/\t/g, "    ").length;
}

// stop a line being read as a heading, list, quote or HTML
function escapeLine(line: string): string {
  line = line.replace(/[\\*<]/g, (c) => (c === "<" ? "&lt;" : "\\" + c));
  return line
    .replace(/^(#{1,6})(\s|$)/, "\\$1$2")
    .replace(/^>/, "&gt;")
    .replace(/^([-+])(\s|$)/, "\\$1$2")
    .replace(/^(\d+)([.)])(\s|$)/, "$1\\$2$3");
}

function verse(para: string): string {
  const lines = para.split(/\r?\n/).filter((l) => l.trim() !== "");
  const base = Math.min(...lines.map(indentOf));
  return lines
    .map((line, i) => {
      const extra = indentOf(line) - base;
      const text = escapeLine(line.trim());
      // a hard break (two trailing spaces) after every line but the last
      return "&nbsp;".repeat(extra) + text + (i < lines.length - 1 ? "  " : "");
    })
    .join("\n");
}

export function toMarkdown(body: string): string {
  const out: string[] = [];
  // pictures are not carried: drop their [Illustration: caption] markers
  body = body.replace(/^[ \t]*\[Illustration[^\]]*\][ \t]*$/gm, "");
  for (const para of body.split(blank)) {
    if (para.trim() === "") continue;
    if (/^\s*-{4,}\s*$/.test(para)) {
      out.push("---");
    } else if (indented.test(para)) {
      out.push(verse(para));
    } else {
      out.push(escapeLine(para.split(/\r?\n/).map((l) => l.trim()).join(" ")));
    }
  }
  return out.join("\n\n") + "\n";
}

// "THE GARDEN OF LIVE FLOWERS" -> "The Garden of Live Flowers"
const small = new Set(["a", "an", "the", "and", "but", "or", "nor", "for", "of", "in", "on", "at", "to", "by", "as", "with", "from", "into", "upon"]);
export function titleCase(s: string): string {
  const words = s.toLowerCase().split(/(\s+|-+)/);
  let first = true;
  return words
    .map((w) => {
      if (w === "") return w;
      if (/^(\s+|-+)$/.test(w)) {
        if (w.includes("-")) first = true; // "Eulalie--A Song"
        return w;
      }
      const keep = !first && small.has(w);
      first = false;
      return keep ? w : w.replace(/^(\P{L}*)(\p{L})/u, (_, p, c) => p + c.toUpperCase());
    })
    .join("");
}

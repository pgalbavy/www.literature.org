import { expect, test } from "bun:test";
import { toMarkdown, titleCase } from "./markdown.ts";
import { inferNumber, parseLevel, splitBook } from "./split.ts";

test("roman and arabic chapter numbers", () => {
  expect(inferNumber("IV. The Garden", 0)).toEqual([". The Garden", 4]);
  expect(inferNumber("12 Home", 0)).toEqual([" Home", 12]);
  expect(inferNumber("Mr. Dim", 7)).toEqual(["Mr. Dim", 7]); // not a numeral
});

test("markdown: joins wrapped lines, keeps verse, escapes", () => {
  expect(toMarkdown("one\ntwo *x*\n\n- not a list")).toBe("one two \\*x\\*\n\n\\- not a list\n");
  expect(toMarkdown("How doth\n    Improve\nAnd pour")).toBe("How doth  \n&nbsp;&nbsp;&nbsp;&nbsp;Improve  \nAnd pour\n");
});

test("title case", () => expect(titleCase("THE END OF THE MIDDLE AGES")).toBe("The End of the Middle Ages"));

test("splits parts and chapters, names the front matter", () => {
  const text = "Preface\n\nwords\n\nPART ONE\n\nCHAPTER I\nFirst\n\nbody one\n\nCHAPTER II\nSecond\n\nbody two\n\nPART TWO\n\nCHAPTER III\nThird\n\nbody three\n";
  const r = splitBook(text, {
    chapter: parseLevel("Chapter", "Chapter"),
    part: parseLevel("Part/(?i)^part (one|two)/", "Part"),
    first: null, maxTitle: 60, pre: "Preface", bare: false,
  });
  expect(r.chapters.map((c) => [c.file, c.title])).toEqual([
    ["preface", "Preface"],
    ["part-01-chapter-01", "Part 1 - Chapter 1 - First"],
    ["part-01-chapter-02", "Part 1 - Chapter 2 - Second"],
    ["part-02-chapter-03", "Part 2 - Chapter 3 - Third"],
  ]);
});

test("bare titles for verse, illustration markers dropped, hyphen title case", () => {
  const text = "_THE RAVEN_\n\n[Illustration: Raven]\n\nOnce upon\n      a midnight\n\n_EULALIE--A SONG_\n\nI dwelt alone\n";
  const r = splitBook(text, {
    chapter: parseLevel("Poem/_[A-Z][A-Z .,'!:-]*_[ \\t]*$/tn", "Poem"),
    part: null, first: null, maxTitle: 60, pre: "", bare: true,
  });
  expect(r.chapters.map((c) => [c.file, c.title])).toEqual([["poem-01", "The Raven"], ["poem-02", "Eulalie--A Song"]]);
  expect(toMarkdown(r.chapters[0].body)).toBe("Once upon  \n&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;a midnight\n");
});

// Canvas summaries become a lesson's key takeaways, cut into sentences (canvas-html.ts). The cut
// once used a RegExp lookbehind, which Safari before 16.4 can't parse: one in a regex literal stops
// the whole chunk from loading, and the Canvas importer runs in the browser, on the tutor and admin
// pages (plan task 4.2.8b). splitSentences now cuts without one, exactly as before.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { convertCanvasHtml, splitSentences } from "@/lib/courses/canvas-html";

const ROOT = resolve(__dirname, "..", "..");
const SRC = join(ROOT, "src");
const CODE_FILE = /\.[cm]?[jt]sx?$/;

// The cut as it was. Node parses lookbehind, and no browser ever loads this file.
const OLD_SPLIT = /(?<=[.!?])\s+/;

// Built from pieces. The scan reads only src/, so nothing in this file counts, OLD_SPLIT included.
const LOOKBEHIND_OPENERS: readonly string[] = ["=", "!"].map((sign) => ["(", "?", "<", sign].join(""));

const NBSP = String.fromCharCode(0xa0);
const LINE_SEPARATOR = String.fromCharCode(0x2028);
const ELLIPSIS = String.fromCharCode(0x2026);
const EM_DASH = String.fromCharCode(0x2014);
const [OPEN_QUOTE, CLOSE_QUOTE, OPEN_SINGLE, CLOSE_SINGLE] = [0x201c, 0x201d, 0x2018, 0x2019].map((code) => String.fromCharCode(code));

const SUMMARIES: readonly string[] = [
  "Plan the lesson first. Record it next! Does it play? It does.",
  "Really?! Yes... And that is the end.",
  "One line.\nThe next line.\n\nAfter a blank line.",
  "Runs of spaces.     Then tabs.\t\tThen a mix. \n \t Done.",
  "no punctuation at all, just words",
  "Punctuation at the very end.",
  "A space after the last mark. ",
  "No space after.Marks stay put!Like this?Yes",
  "It weighs 3.5 kg. The total is 12.75.",
  "   Leading and trailing whitespace.   ",
  `Other spaces.${NBSP}A non-breaking one.\r\nA Windows line end.${LINE_SEPARATOR}A line separator.`,
  ". ! ? Marks alone.",
  "",
  // No cut at other marks, or where a quote or a bracket closes after the mark.
  `Semicolons; colons: an ellipsis${ELLIPSIS} then on, and on.`,
  `He said "stop." Then (an aside.) He left [quietly.] 'Fine.' Done.`,
  `She wrote ${OPEN_QUOTE}yes.${CLOSE_QUOTE} A dash ${EM_DASH} a hyphen - and ${OPEN_SINGLE}no.${CLOSE_SINGLE} The end.`,
];

function listCodeFiles(dir: string): readonly string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listCodeFiles(path);
    return entry.isFile() && CODE_FILE.test(entry.name) ? [path] : [];
  });
}

/**
 * What DOMParser hands convertCanvasHtml for a page that is one Canvas summary callout whose
 * content has no list: only the members that path reads. Jest runs in node, which has no DOMParser.
 */
function summaryCalloutPage(content: string) {
  const cell = (classList: readonly string[], textContent: string) =>
    ({ classList, textContent, firstChild: null, querySelector: () => null, querySelectorAll: () => [] });
  const cells = [cell(["key-content"], "Content"), cell([], content)];
  const row = { querySelectorAll: (selector: string) => (selector === "td" ? cells : []) };
  const table = {
    classList: ["esComponent-callout"],
    querySelector: (selector: string) => (selector === "th" ? { textContent: "Summary" } : null),
    querySelectorAll: (selector: string) => (selector === "tr" ? [row] : []),
    replaceWith: () => undefined,
  };
  return {
    querySelectorAll: (selector: string) => (selector.startsWith("table") ? [table] : []),
    createElement: () => ({ appendChild: () => undefined }),
    body: { childNodes: [] },
  };
}

describe("sentence splitting without lookbehind", () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, "DOMParser");
  });

  it("splits a Canvas summary into sentences exactly as the old lookbehind did", () => {
    for (const summary of SUMMARIES) {
      expect({ summary, sentences: splitSentences(summary) }).toEqual({ summary, sentences: summary.split(OLD_SPLIT) });
    }
  });

  // takeawayLines' own call, reached as the Canvas import reaches it: the text cleaned (the author's
  // "## ... ##" note goes), then cut, and only the sentences over 20 characters kept.
  it("a Canvas summary callout without a list becomes its long sentences", () => {
    const page = summaryCalloutPage("Short one. This sentence is long enough to keep. ## note for authors ## Another long sentence follows here!");
    Object.defineProperty(globalThis, "DOMParser", { configurable: true, value: class { parseFromString() { return page; } } });
    expect(convertCanvasHtml("<p>A Canvas page</p>").takeaways).toEqual(["This sentence is long enough to keep.", "Another long sentence follows here!"]);
  });

  // Every code file under src/, the .js and .jsx ones too: no compiler can lower a lookbehind.
  it("the app's source holds no RegExp lookbehind, which Safari before 16.4 can't parse", () => {
    const files = listCodeFiles(SRC);
    expect(files.length).toBeGreaterThan(300);
    const hits = files.flatMap((file) => {
      const text = readFileSync(file, "utf8");
      return LOOKBEHIND_OPENERS.filter((opener) => text.includes(opener)).map((opener) => `${relative(ROOT, file)}: ${opener}`);
    });
    expect(hits).toEqual([]);
  });
});

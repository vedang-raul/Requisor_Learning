// The high-contrast preference on the video's dark surfaces (plan task 4.2.10a, from 4.2.10's
// review, M4). Under html.a11y-high-contrast, globals.css darkens muted greys for white pages,
// which turned the quieter lines on the player's black cover and on video-embed's zinc-950 YouTube
// cover dark grey on black. Both covers carry the on-dark marker, and a rule keeps the greys inside
// it light. postcss, the parser the build runs globals.css through (postcss.config.mjs), reads the
// file's rules; the contrast ratio and each selector's specificity are worked out here, by WCAG's
// and CSS's own formulas. Nothing here paints CSS: how the covers look with the preference on shows
// only in a browser. Since task 4.2.10b every loading look has the wash and the pill, so the pill's
// check covers every loading render.
import * as React from "react";
import { createElement } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse, type Node as CssNode } from "postcss";
import { renderToStaticMarkup } from "react-dom/server";
import { VideoOverlay, type OverlayView } from "@/components/lesson/uploaded-video/video-overlay";
import { VideoEmbed } from "@/components/lesson/video-embed";

// video-embed's cover starts its status at "loading" and leaves it only in an effect, which a
// server render never runs. This stand-in starts that state at mockPlayerStatus instead, so a test
// can render the error look; every other state starts as React's own would.
let mockPlayerStatus = "loading";
jest.mock("react", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  return { ...actual, useState: (initial: unknown) => actual.useState(initial === "loading" ? mockPlayerStatus : initial) };
});

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

// With LF line endings, so a CRLF checkout of the file (core.autocrlf, or an editor) changes nothing here.
const CSS = readFileSync(join(__dirname, "..", "..", "src", "app", "globals.css"), "utf8").replace(/\r\n/g, "\n");
const HIGH_CONTRAST = "html.a11y-high-contrast";
const MARKER = "on-dark";
// The covers' backgrounds: black, the darkest frame under the player's loading words, and zinc-950
// under its errors and under video-embed's cover.
const BLACK = "#000000";
const ZINC_950 = "#09090b";
// And the lightest, the one that decides the colour: the worst frame under the loading words, a
// white poster or a white paused frame, under every loading look's wash (bg-zinc-950/60) and pill
// (bg-zinc-950/80), which come to #1d1d1f there (video-overlay.tsx, task 4.2.10b). Test 1 checks
// that every loading render, slow or not, still has those two layers.
const DIMMED_PILL_OVER_WHITE = blend(ZINC_950, 0.8, blend(ZINC_950, 0.6, "#ffffff"));
// WCAG's AAA ratio: the high-contrast mode asks for more than AA's 4.5:1.
const AAA = 7;
// The light greys a dark surface uses for its quieter lines; the general rule turns both #3f3f46.
const MUTED_GREYS: readonly string[] = ["text-zinc-300", "text-zinc-400"];

// The general high-contrast rules as they stood before task 4.2.10a, byte for byte. They set the
// high-contrast look of every other page; this task only adds an exception beside them.
const GENERAL_RULES = [
  "html.a11y-high-contrast body { color: #000; }",
  "html.a11y-high-contrast .text-zinc-300,",
  "html.a11y-high-contrast .text-zinc-400 { color: #3f3f46 !important; }",
  "html.a11y-high-contrast .text-zinc-500,",
  "html.a11y-high-contrast .text-zinc-600 { color: #27272a !important; }",
  "html.a11y-high-contrast .text-zinc-700,",
  "html.a11y-high-contrast .text-zinc-800 { color: #09090b !important; }",
  "html.a11y-high-contrast .border-zinc-100,",
  "html.a11y-high-contrast .border-zinc-200,",
  "html.a11y-high-contrast .border-transparent { border-color: #71717a !important; }",
  "html.a11y-high-contrast ::placeholder { color: #52525b !important; opacity: 1; }",
  "html.a11y-high-contrast .glass-card { background: #fff !important; backdrop-filter: none !important; }",
].join("\n");

/** One rule block: its selectors, its declarations, and how many blocks (media queries, layers) enclose it. */
type CssRule = { readonly selectors: readonly string[]; readonly declarations: readonly string[]; readonly depth: number };

/** How many blocks enclose a node: media queries, layers, anything between it and the stylesheet. */
const depthOf = (node: CssNode): number =>
  node.parent === undefined || node.parent.type === "root" ? 0 : 1 + depthOf(node.parent);

/** Every rule block of a stylesheet, in order. postcss splits selectors only at commas outside parentheses and strings. */
function rulesIn(css: string): readonly CssRule[] {
  const rules: CssRule[] = [];
  parse(css).walkRules((rule) => {
    rules.push({
      selectors: rule.selectors,
      // Every statement as written, an @apply as well as a declaration, so none can slip past a check; comments aside.
      declarations: rule.nodes.filter((node) => node.type !== "comment").map((node) => node.toString()),
      depth: depthOf(rule),
    });
  });
  return rules;
}

const IMPORTANT_COLOUR = /^color:\s*(#(?:[0-9a-f]{3}){1,2})\s*!important$/i;
/** The colour a rule sets with !important: against the general rules' !important, only that can win. */
const colourOf = (rule: CssRule): string | undefined =>
  rule.declarations.map((declaration) => IMPORTANT_COLOUR.exec(declaration)?.[1]).find((colour) => colour !== undefined);
// A class name as a pattern of itself: Tailwind names hold ".", "[" and other characters a pattern would read.
const literally = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const names = (selector: string, name: string): boolean => new RegExp(`\\.${literally(name)}(?![\\w-])`).test(selector);
const highContrastRulesIn = (css: string): readonly CssRule[] =>
  rulesIn(css).filter((rule) => rule.selectors.some((selector) => names(selector, "a11y-high-contrast")));
const isDarkSurface = (rule: CssRule): boolean => rule.selectors.some((selector) => names(selector, MARKER));
const GENERAL = highContrastRulesIn(CSS).filter((rule) => !isDarkSurface(rule));
// Every rule that names the marker, with the preference or without: the marker is there only for
// this exception, so a rule that used it to change the covers' usual look is checked too.
const DARK_SURFACE = rulesIn(CSS).filter(isDarkSurface);

/** The general rule that recolours a class's text under the preference, if one does. */
const generalRuleFor = (name: string): CssRule | undefined =>
  GENERAL.find((rule) => rule.selectors.includes(`${HIGH_CONTRAST} .${name}`) && colourOf(rule) !== undefined);

/** Whether a selector applies only inside the marker under the preference: the preference's class, the marker, then its target. */
function insideTheMarker(selector: string): boolean {
  const compounds = selector.trim().split(/\s+/);
  return compounds[0] === HIGH_CONTRAST && compounds.slice(1, -1).includes(`.${MARKER}`);
}

/**
 * Whether a selector picks out a class inside the marker under the preference. Its last compound
 * names the class, alone or with more, such as p.text-zinc-400, so a more specific rule counts too.
 */
const reachesInsideMarker = (selector: string, name: string): boolean =>
  insideTheMarker(selector) && names(selector.trim().split(/\s+/).at(-1) ?? "", name);

/** A selector's specificity: its ids, its classes, then its element names. */
type Specificity = readonly [number, number, number];

const count = (text: string, mark: string): number => text.split(mark).length - 1;

// One compound in the plain form these rules use: an element name, then classes and ids.
const COMPOUND = /^([a-z][a-z0-9]*)?((?:[.#][a-z0-9_-]+)*)$/i;

/**
 * A selector's specificity, for compounds in that plain form joined by spaces. Anything else
 * throws, so a rule rewritten in a form this can't count fails the test rather than being miscounted.
 */
function specificityOf(selector: string): Specificity {
  return selector.trim().split(/\s+/).reduce<Specificity>((total, compound) => {
    const parts = compound === "" ? null : COMPOUND.exec(compound);
    if (parts === null) throw new Error(`can't count the selector part "${compound}"`);
    const [, element, rest] = parts;
    return [total[0] + count(rest, "#"), total[1] + count(rest, "."), total[2] + (element ? 1 : 0)];
  }, [0, 0, 0]);
}

/** Whether a beats b. The first count that differs decides; a tie would leave it to the order in the file. */
function moreSpecific(a: Specificity, b: Specificity): boolean {
  const at = a.findIndex((value, place) => value !== b[place]);
  return at !== -1 && a[at] > b[at];
}

/** A #rgb or #rrggbb colour's red, green and blue, 0 to 255. */
function channelsOf(colour: string): readonly number[] {
  const digits = colour.slice(1);
  const pairs = digits.length === 3
    ? Array.from(digits, (digit) => digit + digit)
    : [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4, 6)];
  return pairs.map((pair) => parseInt(pair, 16));
}

/**
 * A colour laid over another at an opacity, as a browser blends a translucent background: channel
 * by channel, in sRGB, to whole numbers.
 */
function blend(top: string, opacity: number, bottom: string): string {
  const under = channelsOf(bottom);
  const channels = channelsOf(top).map((channel, at) => Math.round(opacity * channel + (1 - opacity) * under[at]));
  return `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

/** WCAG 2's relative luminance. */
function luminanceOf(colour: string): number {
  const [red, green, blue] = channelsOf(colour).map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** WCAG 2's contrast ratio of two colours, from 1 to 21, in either order. */
function contrastOf(first: string, second: string): number {
  const [lighter, darker] = [luminanceOf(first), luminanceOf(second)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

/** One element of a server render: its classes, whether a marked element encloses it, and whether it sits on a light face. */
type Placed = { readonly classes: readonly string[]; readonly insideMarker: boolean; readonly onLight: boolean };

// A tag of a server render. React escapes > inside attribute values and writes an end tag for
// every element but the void ones, which it writes as <x/>, so the tags nest as written.
const TAG = /<(\/?)[a-z][a-z0-9-]*([^>]*?)(\/?)>/gi;
const classesOf = (attributes: string): readonly string[] => /\bclass="([^"]*)"/.exec(attributes)?.[1].split(" ") ?? [];

// A solid light background, such as the P4 button's white face: what sits on it is on no dark
// surface, even inside the marker.
const LIGHT_FACE = /^bg-(?:white|[a-z]+-(?:50|100|200))$/;

/** Each element of a server render, in order. */
function elementsOf(html: string): readonly Placed[] {
  const placed: Placed[] = [];
  // For each element still open, whether it carries the marker and whether it has a light face.
  const open: { readonly marked: boolean; readonly light: boolean }[] = [];
  for (const [, closing, attributes, empty] of html.matchAll(TAG)) {
    if (closing === "/") {
      open.pop();
      continue;
    }
    const classes = classesOf(attributes);
    const light = classes.some((name) => LIGHT_FACE.test(name));
    placed.push({
      classes,
      insideMarker: open.some((element) => element.marked),
      onLight: light || open.some((element) => element.light),
    });
    if (empty !== "/") open.push({ marked: classes.includes(MARKER), light });
  }
  return placed;
}

const ignore = (): void => undefined;
const renderOverlay = (view: OverlayView): string =>
  renderToStaticMarkup(createElement(VideoOverlay, { view, onTryAgain: ignore, onSignIn: ignore }));
// The player's loading look, with the slow line or without: since task 4.2.10b nothing else tells two apart.
const loadingLook = (slow: boolean): OverlayView => ({ kind: "loading", slow });
// The one slow loading look: its pill holds the slow line on the lightest of the covers' backgrounds.
const DIMMED_SLOW: OverlayView = loadingLook(true);
// Every look of the player's cover that shows words, the slow line included.
const OVERLAY_LOOKS: readonly OverlayView[] = [
  DIMMED_SLOW,
  ...(["a", "b", "c", "d"] as const).map((error): OverlayView => ({ kind: "error", error })),
];

/** video-embed with a YouTube id, its cover's status starting at the given look. */
function renderYouTube(status: "loading" | "error"): string {
  mockPlayerStatus = status;
  try {
    return renderToStaticMarkup(createElement(VideoEmbed, { youtubeId: "dQw4w9WgXcQ", title: "Week 1: Welcome" }));
  } finally {
    mockPlayerStatus = "loading";
  }
}

/** Both covers in every look: the player's, and video-embed's while YouTube loads and once it fails. */
const coverLooks = (): readonly string[] => [
  ...OVERLAY_LOOKS.map(renderOverlay),
  ...(["loading", "error"] as const).map(renderYouTube),
];

type Verdict = Readonly<{
  grey: string;
  // Exactly one selector reaches the grey, so no second, more specific one can quietly win.
  reachingSelectors: number;
  important: boolean;
  beatsTheGeneralRule: boolean;
  aaaOnBlack: boolean;
  aaaOnZinc950: boolean;
  aaaOnDimmedPill: boolean;
}>;

/** Every dark-surface selector that reaches a class inside the marker under the preference, with its rule's colour. */
const reachingSelectorsFor = (name: string): readonly { readonly selector: string; readonly colour: string | undefined }[] =>
  DARK_SURFACE.flatMap((rule) =>
    rule.selectors.filter((selector) => reachesInsideMarker(selector, name)).map((selector) => ({ selector, colour: colourOf(rule) })),
  );

/** What the stylesheet does to a grey inside the marker under the preference, as checks that should all hold. */
function verdictFor(grey: string): Verdict {
  const reaching = reachingSelectorsFor(grey);
  const found = reaching.length === 1 ? reaching[0] : undefined;
  const colour = found?.colour;
  return {
    grey,
    reachingSelectors: reaching.length,
    important: colour !== undefined,
    // Both rules are !important, so specificity decides; a tie would leave it to their order in the file.
    beatsTheGeneralRule: found !== undefined && moreSpecific(specificityOf(found.selector), specificityOf(`${HIGH_CONTRAST} .${grey}`)),
    aaaOnBlack: colour !== undefined && contrastOf(colour, BLACK) >= AAA,
    aaaOnZinc950: colour !== undefined && contrastOf(colour, ZINC_950) >= AAA,
    aaaOnDimmedPill: colour !== undefined && contrastOf(colour, DIMMED_PILL_OVER_WHITE) >= AAA,
  };
}

describe("high contrast on the video's dark surfaces", () => {
  it("high contrast keeps text light on the video's dark surfaces", () => {
    const elements = coverLooks().flatMap(elementsOf);
    const recoloured = (classes: readonly string[]): readonly string[] => classes.filter((name) => generalRuleFor(name) !== undefined);
    // Inside the marker, on its dark surface; a light face inside it is checked below.
    const greysInside = elements
      .filter((element) => element.insideMarker && !element.onLight)
      .flatMap((element) => recoloured(element.classes));
    // The grey 4.2.10's review found unreadable, so an empty scan can't pass by mistake.
    expect(greysInside).toContain("text-zinc-400");
    // The rule reaches only what sits inside a marked element, never the marked element's own classes.
    expect(elements.filter((element) => element.classes.includes(MARKER)).flatMap((element) => recoloured(element.classes))).toEqual([]);
    // The rule lightens its greys on a light face inside the marker too, such as the P4 button's,
    // where they would turn light grey on white; so none of them may sit there. The button is
    // found, so this can't pass on an empty scan either.
    const onLightInside = elements.filter((element) => element.insideMarker && element.onLight);
    expect(onLightInside.length).toBeGreaterThan(0);
    expect(onLightInside.flatMap((element) => element.classes.filter((name) => reachingSelectorsFor(name).length > 0))).toEqual([]);
    // DIMMED_PILL_OVER_WHITE is worked out from the loading look's two layers, its cover's and its
    // pill's, which every loading render has, slow or not.
    const layers = [false, true].map((slow) =>
      elementsOf(renderOverlay(loadingLook(slow))).flatMap(({ classes }) => classes.filter((name) => name.startsWith("bg-"))));
    expect(layers).toEqual([["bg-zinc-950/60", "bg-zinc-950/80"], ["bg-zinc-950/60", "bg-zinc-950/80"]]);
    const greys = [...new Set([...MUTED_GREYS, ...greysInside])].sort();
    expect(greys.map(verdictFor)).toEqual(
      greys.map((grey) => ({
        grey, reachingSelectors: 1, important: true, beatsTheGeneralRule: true, aaaOnBlack: true, aaaOnZinc950: true, aaaOnDimmedPill: true,
      })),
    );
  });

  it("the dark-surface rule changes nothing else: only a colour, only inside the marker under the preference, at the top level", () => {
    expect(DARK_SURFACE.length).toBeGreaterThan(0);
    const shapes = DARK_SURFACE.map((rule) => ({
      // No media query or layer limits it.
      depth: rule.depth,
      // Every selector starts from the preference's class and reaches only inside the marker, so the
      // usual look, and the high-contrast look of every other page, stay as they are.
      onlyInsideTheMarker: rule.selectors.every(insideTheMarker),
      onlyAColour: rule.declarations.length === 1 && colourOf(rule) !== undefined,
    }));
    expect(shapes).toEqual(DARK_SURFACE.map(() => ({ depth: 0, onlyInsideTheMarker: true, onlyAColour: true })));
  });

  it("the general high-contrast rules are unchanged", () => {
    // Byte for byte, in one piece, once.
    expect(CSS.split(`\n${GENERAL_RULES}\n`)).toHaveLength(2);
    // And no other rule, in a media query or anywhere else, names the preference without the marker.
    expect(GENERAL).toEqual(rulesIn(GENERAL_RULES));
  });

  // The checks above lean on the helpers below, so each is pinned to known answers and shown able to fail.
  it("reads each rule block, with how many blocks enclose it", () => {
    const css = [
      "@tailwind base;",
      "/* a { b } */",
      // A brace in a string opens and closes nothing, so the rules after it keep their depth.
      '.x::after { content: "}"; }',
      ":root { --x: 1; /* why */ }",
      "@media print { .a, .b:not(.c, .d) { color: red; opacity: 1 } }",
      "@layer components { @media (min-width: 1px) { .e { @apply text-white; } } }",
    ].join("\n");
    expect(rulesIn(css)).toEqual([
      { selectors: [".x::after"], declarations: ['content: "}"'], depth: 0 },
      { selectors: [":root"], declarations: ["--x: 1"], depth: 0 },
      { selectors: [".a", ".b:not(.c, .d)"], declarations: ["color: red", "opacity: 1"], depth: 1 },
      { selectors: [".e"], declarations: ["@apply text-white"], depth: 2 },
    ]);
  });

  it("tells which elements of a render sit inside the marker, and which on a light face", () => {
    const html = [
      '<div class="cover on-dark"><p class="text-zinc-400">Words</p><img class="icon"/>',
      '<button class="bg-white text-zinc-900 hover:bg-zinc-100"><svg class="icon"></svg></button>',
      '<span class="bg-white/10 bg-zinc-950"></span></div><p class="text-zinc-400"></p>',
    ].join("");
    expect(elementsOf(html)).toEqual([
      { classes: ["cover", "on-dark"], insideMarker: false, onLight: false },
      { classes: ["text-zinc-400"], insideMarker: true, onLight: false },
      { classes: ["icon"], insideMarker: true, onLight: false },
      // A light face covers what it holds as well as its own words; a hover colour or a faint tint is none.
      { classes: ["bg-white", "text-zinc-900", "hover:bg-zinc-100"], insideMarker: true, onLight: true },
      { classes: ["icon"], insideMarker: true, onLight: true },
      { classes: ["bg-white/10", "bg-zinc-950"], insideMarker: true, onLight: false },
      { classes: ["text-zinc-400"], insideMarker: false, onLight: false },
    ]);
  });

  it("works out WCAG's contrast ratio", () => {
    expect(contrastOf("#ffffff", BLACK)).toBeCloseTo(21, 10);
    expect(contrastOf("#000", "#fff")).toBeCloseTo(21, 10);
    // The lightest grey that reaches AA's 4.5:1 on white, and the next one up, which falls short.
    expect(contrastOf("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
    expect(contrastOf("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
    // The general rule's grey on the covers, about 2:1: the unreadable text of 4.2.10's review, M4.
    expect(contrastOf("#3f3f46", BLACK)).toBeCloseTo(2.01, 2);
    expect(contrastOf("#3f3f46", ZINC_950)).toBeLessThan(AAA);
    // zinc-400's own grey reaches AAA on black and on zinc-950 but not in the dimmed pill over a
    // white poster, so that background is the one that rules it out.
    const zinc400 = [BLACK, ZINC_950, DIMMED_PILL_OVER_WHITE].map((background) => contrastOf("#a1a1aa", background) >= AAA);
    expect(zinc400).toEqual([true, true, false]);
  });

  it("blends a translucent background over another as a browser does", () => {
    expect(blend(BLACK, 0.5, "#ffffff")).toBe("#808080");
    expect(blend(ZINC_950, 1, "#ffffff")).toBe(ZINC_950);
    expect(blend(ZINC_950, 0, "#ffffff")).toBe("#ffffff");
    // The dimmed look over a white poster: its cover's layer, then its pill's.
    expect(blend(ZINC_950, 0.6, "#ffffff")).toBe("#6b6b6d");
    expect(DIMMED_PILL_OVER_WHITE).toBe("#1d1d1f");
  });

  it("counts specificity as CSS does, and refuses forms it can't count", () => {
    expect(specificityOf("html.a11y-high-contrast .text-zinc-400")).toEqual([0, 2, 1]);
    expect(specificityOf("html.a11y-high-contrast .on-dark .text-zinc-400")).toEqual([0, 3, 1]);
    expect(specificityOf("#player div.cover p")).toEqual([1, 1, 2]);
    expect(moreSpecific([0, 3, 1], [0, 2, 1])).toBe(true);
    expect(moreSpecific([1, 0, 0], [0, 9, 9])).toBe(true);
    // A tie is not enough: the order in the file would decide it.
    expect(moreSpecific([0, 2, 1], [0, 2, 1])).toBe(false);
    expect(moreSpecific([0, 2, 9], [0, 3, 0])).toBe(false);
    for (const selector of [":where(.on-dark) .text-zinc-400", ".on-dark > .text-zinc-400", "html ::placeholder", "[data-dark] p"]) {
      expect(() => specificityOf(selector)).toThrow("can't count");
    }
  });

  it("reaches a grey only inside the marker, and only under the preference", () => {
    expect(reachesInsideMarker("html.a11y-high-contrast .on-dark .text-zinc-400", "text-zinc-400")).toBe(true);
    // A more specific form reaches it too, so a second rule written that way is counted.
    expect(reachesInsideMarker("html.a11y-high-contrast .on-dark p.text-zinc-400", "text-zinc-400")).toBe(true);
    expect(reachesInsideMarker("html.a11y-high-contrast .on-dark .cover .text-zinc-400:hover", "text-zinc-400")).toBe(true);
    expect(reachesInsideMarker("html.a11y-high-contrast .on-dark .text-zinc-4000", "text-zinc-400")).toBe(false);
    // The light-face check asks about every class, and a Tailwind name's "." or "[" is no pattern.
    expect(reachesInsideMarker("html.a11y-high-contrast .on-dark .py-1x5", "py-1.5")).toBe(false);
    expect(reachesInsideMarker("html.a11y-high-contrast .on-dark .rounded-1", "rounded-[10px]")).toBe(false);
    expect(reachesInsideMarker("html.a11y-high-contrast .text-zinc-400", "text-zinc-400")).toBe(false);
    expect(reachesInsideMarker(".on-dark .text-zinc-400", "text-zinc-400")).toBe(false);
    // On the marked element itself, not inside it.
    expect(reachesInsideMarker("html.a11y-high-contrast .on-dark.text-zinc-400", "text-zinc-400")).toBe(false);
    expect(reachesInsideMarker("html.a11y-high-contrast .on-dark .text-zinc-400", "text-zinc-300")).toBe(false);
  });
});

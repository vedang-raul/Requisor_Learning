// The caption languages' settings in the tutor's Captions area (board row FB-LANGS, task D6; the approved caption-languages
// mock, frames L1 to L5, approved by the product owner on 11 Dec, and the design's section 3.7): Spoken in, greyed until
// Part E (U18 a), a box per language with the spoken language's locked and followed by its hint, More languages greyed with
// the tab bar's Coming later chip, the line under the boxes, and the slot under them for the card a change that wasn't saved
// leaves. captionLanguageSettings calls no hook, so these tests draw settings the real rules made and read the elements it
// returns, or write them out as a server does. lesson-captions-languages.test.ts holds where the area draws them, and
// lesson-captions-languages-actions.test.ts what a box's press does there. This file is plain ASCII: Spanish's own name is
// built from its code point.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as React from "react";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { attributesNamed, nodesOf, parsePage, writtenValue } from "./fixtures/page-ast";
import { captionLanguageSettings, type LanguageSettingsActions } from "@/components/tutor/caption-language-settings";
import { emptyCaptionsArea, stepCaptionsArea, type CaptionRow } from "@/lib/captions/captions-area";
import { captionsAreaView, type LanguagesView } from "@/lib/captions/captions-area-view";
import type { CaptionLanguages, CaptionLanguageState, CaptionLanguageTranslation } from "@/lib/uploads/types";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const SOURCE = join(__dirname, "..", "..", "src", "components", "tutor", "caption-language-settings.tsx");
const PAGE = join(__dirname, "..", "..", "src", "app", "app", "tutor", "page.tsx");
/** A local time: 2 pm on 8 Dec 2026, as the area's other tests take. */
const T = new Date(2026, 11, 8, 14, 0, 0).getTime();
const ASSET = "0b9f6c1e-8a1d-4c39-9a51-3f0e2d7c6b5a";
const LENGTH_MS = 2_538_000;

// The settings' words, as L1 draws them, and the line's two sentences (L1 a and c; L3's notes).
const SPOKEN_IN = "Spoken in";
const MAKE_IN = "Make captions in";
const SPOKEN_LOCKED = "Can't be unticked: it's the spoken language.";
const MORE = "More languages";
const LATER = "Coming later";
const FROM_SOUND = "English captions are made from the video's sound.";
const TRANSLATED_FROM = "Spanish captions are translated from the English ones.";
const L3_B = "Learners who open the lesson from now on won't see them. To bring them back, tick Spanish again.";

// English made by Transcribe, and Spanish translated from it by machine (design 3.2's class 1).
const EN_AUTO: CaptionRow = { language: "en", label: "English", cueCount: 642, updatedAt: new Date(T).toISOString(), source: "transcribe", revision: "0123456789abcdef" };
const ES1: CaptionRow = {
  language: "es", label: `Espa${String.fromCharCode(0xf1)}ol`, cueCount: 642, updatedAt: new Date(T).toISOString(), source: "transcribe",
  revision: "00aa11bb22cc33dd", translation: { from: "en", machine: true, stale: false },
};

/** Spanish's entry as the status route words it (design 3.6). */
const entry = (state: CaptionLanguageState): CaptionLanguageTranslation =>
  ({ language: "es", state, due: state === "waiting" || state === "translating", canTryAgain: false, noTries: false });
/** English spoken and ticked, with Spanish ticked by its entry, or English alone (L1 c). */
const languagesWith = (spanish: CaptionLanguageTranslation | null, over: Partial<CaptionLanguages> = {}): CaptionLanguages => ({
  spoken: "en", ticked: spanish === null ? ["en"] : ["en", "es"], fromSound: true, canChangeSpoken: false, translations: spanish === null ? [] : [spanish], ...over,
});
const WAITING = languagesWith(entry("waiting")); // L1 a
const MADE = languagesWith(entry("none")); // L3 a
const ENGLISH_ONLY = languagesWith(null); // L1 c

/** The settings the area shows for a read of these captions and caption languages, as the real rules make them. */
function settingsOf(captionLanguages: CaptionLanguages, captions: readonly CaptionRow[] = [EN_AUTO]): LanguagesView {
  const { state } = stepCaptionsArea(emptyCaptionsArea(), {
    type: "read",
    read: {
      assetId: ASSET, captions, canChangeCaptions: true, autoCaptions: null, captionLengthMs: LENGTH_MS, durationMs: LENGTH_MS, versionBeingMade: false,
      sentAt: T, captionLanguages,
    },
  });
  const view = captionsAreaView(state, T + 20_000);
  if (!("languages" in view) || view.languages === undefined) throw new Error("the area shows no settings");
  return view.languages;
}

type Actions = LanguageSettingsActions & { readonly box: jest.Mock };
const actions = (): Actions => ({ box: jest.fn() });
/** The settings' tree, with stand-in actions, nothing waiting and no card unless the test says so. */
const drawn = (view: LanguagesView, off = false, card: ReactNode = null, on: Actions = actions()): ReactNode => captionLanguageSettings(view, on, off, card);

/** The tree written out in a div, as a server writes it. */
const markupOf = (node: ReactNode): string => renderToStaticMarkup(createElement("div", null, node));
/** The markup's text, tags and React's text separators left out, so lines split across elements read as they show. */
const textOf = (markup: string): string => markup.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
/** The markup with the select's options left out, so the settings read as their lines. */
const withoutOptions = (markup: string): string => markup.replace(/<select[\s\S]*?<\/select>/, "");

/** Every element in the tree, in order; the components inside it aren't expanded. */
function elementsOf(node: ReactNode): readonly ReactElement[] {
  if (Array.isArray(node)) return node.flatMap((child) => elementsOf(child));
  if (!isValidElement(node)) return [];
  const { children } = node.props as { readonly children?: ReactNode };
  return [node, ...elementsOf(children)];
}
type Props = Readonly<Record<string, unknown>>;
const propsOf = (element: ReactElement): Props => element.props as Props;
/** The text an element holds directly or through its children. */
const textIn = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number" ? String(node)
    : Array.isArray(node) ? node.map((child) => textIn(child)).join("")
      : isValidElement(node) ? textIn((node.props as { readonly children?: ReactNode }).children) : "";
const ofType = (node: ReactNode, type: unknown): readonly ReactElement[] => elementsOf(node).filter((element) => element.type === type);
function only(node: ReactNode, type: unknown): ReactElement {
  const found = ofType(node, type);
  if (found.length !== 1) throw new Error(`${found.length} elements of that type, not one`);
  return found[0];
}
const holds = (node: ReactNode, type: unknown): boolean => ofType(node, type).length > 0;
/** An element's own children that are elements. */
function childrenOf(element: ReactElement): readonly ReactElement[] {
  const { children } = element.props as { readonly children?: ReactNode };
  return (Array.isArray(children) ? children : [children]).filter((child): child is ReactElement => isValidElement(child));
}
const classesOf = (element: ReactElement): readonly string[] => String(propsOf(element).className ?? "").split(" ");
/** The element whose id is this. */
function withId(tree: ReactNode, id: unknown): ReactElement {
  const found = elementsOf(tree).filter((element) => propsOf(element).id === id);
  if (typeof id !== "string" || found.length !== 1) throw new Error(`${found.length} elements have the id ${String(id)}`);
  return found[0];
}
/** Each box: the words of its label, and whether it is ticked and off. */
const boxesIn = (tree: ReactNode): readonly unknown[] => ofType(tree, "label").filter((label) => holds(label, "input"))
  .map((label) => [textIn(label), propsOf(only(label, "input")).checked, propsOf(only(label, "input")).disabled]);

describe("the caption languages' settings (board row FB-LANGS, task D6)", () => {
  it("L1 a: Spoken in with English chosen; English's box ticked and locked, with its hint; Spanish's ticked; More languages and its chip; the line", () => {
    const tree = drawn(settingsOf(WAITING));
    expect(textOf(withoutOptions(markupOf(tree)))).toBe(`${SPOKEN_IN} ${MAKE_IN} English ${SPOKEN_LOCKED} Spanish ${MORE} ${LATER} ${FROM_SOUND} ${TRANSLATED_FROM}`);
    const select = only(tree, "select");
    expect([propsOf(select).value, ofType(select, "option").map((option) => [propsOf(option).value, textIn(option)])])
      .toEqual(["en", [["en", "English"], ["es", "Spanish"]]]);
    expect(boxesIn(tree)).toEqual([["English", true, true], ["Spanish", true, false]]);
    expect(ofType(tree, "input").map((box) => propsOf(box).type)).toEqual(["checkbox", "checkbox"]);
    // The locked box's look (mock:518-519): its name in grey, and the box dimmed by its disabled style.
    const [english, spanish] = ofType(tree, "label").filter((label) => holds(label, "input"));
    expect([classesOf(english).includes("text-zinc-500"), classesOf(spanish).includes("text-zinc-500")]).toEqual([true, false]);
    expect(classesOf(only(english, "input"))).toEqual(expect.arrayContaining(["accent-primary", "disabled:opacity-50"]));
  });

  it("L1 c: with only English ticked, Spanish's box is unticked and the line is its first sentence alone", () => {
    const tree = drawn(settingsOf(ENGLISH_ONLY));
    expect(boxesIn(tree)).toEqual([["English", true, true], ["Spanish", false, false]]);
    expect(ofType(tree, "p").map((line) => [textIn(line), propsOf(line).className])).toEqual([[FROM_SOUND, "text-xs text-zinc-500"]]);
  });

  it("the line drops its first sentence when English isn't made from the sound (L3's notes, U22 a), and goes when nothing in it is true (U21 a)", () => {
    expect(ofType(drawn(settingsOf({ ...MADE, fromSound: false })), "p").map((line) => textIn(line))).toEqual([TRANSLATED_FROM]);
    const none = drawn(settingsOf({ ...ENGLISH_ONLY, fromSound: false }));
    expect([ofType(none, "p"), textOf(withoutOptions(markupOf(none)))]).toEqual([[], `${SPOKEN_IN} ${MAKE_IN} English ${SPOKEN_LOCKED} Spanish ${MORE} ${LATER}`]);
  });

  it("Spoken in stays greyed until Part E builds the switch (U18 a), whatever the view says, and nothing on it can change the language", () => {
    const view = settingsOf(WAITING);
    const free: LanguagesView = { ...view, spoken: { ...view.spoken, disabled: false } };
    const selects = [drawn(view), drawn(free)].map((tree) => only(tree, "select"));
    expect(selects.map((select) => [propsOf(select).disabled, propsOf(select).onChange])).toEqual([[true, undefined], [true, undefined]]);
    expect(classesOf(selects[0])).toEqual(expect.arrayContaining(["disabled:bg-zinc-100", "disabled:text-zinc-500"]));
  });

  it("every box waits while a change saves or the page waits, and the spoken language's box always", () => {
    const view = settingsOf(WAITING);
    expect([boxesIn(drawn(view)), boxesIn(drawn(view, true))]).toEqual([
      [["English", true, true], ["Spanish", true, false]],
      [["English", true, true], ["Spanish", true, true]],
    ]);
  });

  it("a box's press hands the area that very box, with its question: L3 b's where its untick removes captions made by machine", () => {
    const on = actions();
    const view = settingsOf(MADE, [EN_AUTO, ES1]);
    const [, spanish] = ofType(drawn(view, false, null, on), "input");
    (propsOf(spanish).onChange as (event: unknown) => void)({ target: { checked: false } });
    expect(on.box.mock.calls.length).toBe(1);
    expect(on.box.mock.calls[0][0]).toBe(view.boxes[1]);
    expect(view.boxes.map((box) => box.question?.message ?? null)).toEqual([null, L3_B]);
  });

  it("the card a change that wasn't saved leaves stands in the slot under the settings, and none leaves nothing there", () => {
    const card = createElement("div", { role: "alert" }, "This video already has captions in 10 languages.");
    const tree = drawn(settingsOf(ENGLISH_ONLY), false, card);
    const [panel, ...under] = childrenOf(tree as ReactElement);
    expect([holds(panel, "select"), under]).toEqual([true, [card]]);
    expect(childrenOf(drawn(settingsOf(ENGLISH_ONLY)) as ReactElement).length).toBe(1);
  });

  it("sits in the Add form's panel (mock:507-509): a zinc box with its rows 12 px apart", () => {
    const [panel] = childrenOf(drawn(settingsOf(WAITING)) as ReactElement);
    expect(propsOf(panel).className).toBe("mt-3 space-y-3 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-3");
  });

  it("wraps on a phone: each row wraps, a label takes the row's width until sm, the boxes wrap level, and every width is on Tailwind's scale (mock:509-516, :647)", () => {
    const tree = drawn(settingsOf(WAITING));
    const labels = ofType(tree, "span").filter((span) => [SPOKEN_IN, MAKE_IN].includes(textIn(span)));
    expect(labels.map((label) => propsOf(label).className)).toEqual(["w-full shrink-0 text-sm font-medium text-zinc-800 sm:w-36", "w-full shrink-0 text-sm font-medium text-zinc-800 sm:w-36"]);
    const rows = elementsOf(tree).filter((element) => childrenOf(element).some((child) => labels.includes(child)));
    expect(rows.map((row) => propsOf(row).className)).toEqual(["flex flex-wrap items-center gap-x-5 gap-y-2", "flex flex-wrap items-center gap-x-5 gap-y-2"]);
    expect(classesOf(only(tree, "select"))).toEqual(expect.arrayContaining(["w-52", "h-10"]));
    const [group] = elementsOf(tree).filter((element) => propsOf(element).role === "group");
    expect(classesOf(group)).toEqual(expect.arrayContaining(["flex", "min-w-0", "flex-1", "basis-80", "flex-wrap", "items-center", "gap-x-5", "gap-y-2"]));
    const classes = [...markupOf(tree).matchAll(/class="([^"]*)"/g)].flatMap(([, value]) => value.split(" "));
    expect(classes.filter((value) => /(^|:)(min-|max-)?w-\[/.test(value))).toEqual([]);
  });

  it("names each control: Spoken in labels its select, Make captions in names the boxes' group, each box its language, and the hint describes the locked box", () => {
    const tree = drawn(settingsOf(WAITING));
    const spokenLabel = ofType(tree, "label").filter((label) => holds(label, "select"));
    expect(spokenLabel.map((label) => textIn(childrenOf(label)[0]))).toEqual([SPOKEN_IN]);
    const [group] = elementsOf(tree).filter((element) => propsOf(element).role === "group");
    expect(textIn(withId(tree, propsOf(group)["aria-labelledby"]))).toBe(MAKE_IN);
    const [english, spanish] = ofType(tree, "input");
    expect([textIn(withId(tree, propsOf(english)["aria-describedby"])), propsOf(spanish)["aria-describedby"]]).toEqual([SPOKEN_LOCKED, undefined]);
    // Each box sits inside the label that names it.
    expect(markupOf(tree)).toMatch(/<label class="[^"]*"><input type="checkbox"[^>]*\/>Spanish<\/label>/);
  });

  it("More languages is greyed text with the tab bar's chip, as the AI video tab has it (mock:643)", () => {
    const page = parsePage(PAGE);
    const soon = nodesOf(page).filter(ts.isJsxElement)
      .filter((element) => element.children.some((child) => ts.isJsxText(child) && child.getText(page).trim() === "Coming soon"));
    const pageChip = soon.flatMap((element) => attributesNamed(element.openingElement, "className", page).map((attribute) => writtenValue(attribute, page)));
    const tree = drawn(settingsOf(WAITING));
    const chip = ofType(tree, "span").filter((span) => textIn(span) === LATER);
    expect(chip.map((span) => `"${String(propsOf(span).className)}"`)).toEqual(pageChip);
    const more = ofType(tree, "span").filter((span) => childrenOf(span).some((child) => chip.includes(child)));
    expect(more.map((span) => [textIn(span), propsOf(span).className])).toEqual([[`${MORE}${LATER}`, "inline-flex items-center gap-1.5 text-sm text-zinc-400"]]);
  });

  it("draws a frozen view, so it changes nothing it is given", () => {
    const freeze = <V,>(value: V): V => {
      if (typeof value === "object" && value !== null) Object.values(value).forEach((inner) => freeze(inner));
      return typeof value === "object" && value !== null ? Object.freeze(value) : value;
    };
    const view = freeze({ ...settingsOf(MADE, [EN_AUTO, ES1]) });
    expect(() => markupOf(drawn(view, true))).not.toThrow();
  });

  it("the component holds no word of its own", () => {
    const source = parsePage(SOURCE);
    const imports = source.statements.filter(ts.isImportDeclaration);
    const outsideImports = (node: ts.Node): boolean => !imports.some((statement) => node.pos >= statement.pos && node.end <= statement.end);
    const nodes = nodesOf(source);
    expect(nodes.filter(ts.isJsxText).map((node) => node.getText(source)).filter((text) => text.trim() !== "")).toEqual([]);
    const pieces = nodes.filter(outsideImports).flatMap((node): string[] => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
      return ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) ? [node.text] : [];
    });
    expect(pieces.length).toBeGreaterThan(0);
    expect(pieces.filter((piece) => /[A-Z]/.test(piece))).toEqual([]);
    const text = readFileSync(SOURCE, "utf8");
    expect([text.includes("dangerouslySetInnerHTML"), /[^\x00-\x7f]/.test(text), text.includes("\r")]).toEqual([false, false, false]);
  });
});

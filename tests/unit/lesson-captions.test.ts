// The tutor's Captions area as it draws (plan task 5.1g; the approved captions mock, frames C1 to C5): what each
// state of 5.1e's rules shows in the ready video's box, in the mock's words. captionsAreaTree calls no hook, so the
// tests draw a view the real rules made and read the elements it returns; LessonCaptions itself is drawn to static
// markup, as a server draws it. lesson-captions-actions.test.ts holds what each press does.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AlertCircle, Captions, CheckCircle2, FileText, Loader2, Lock, Plus, Trash2, Upload } from "lucide-react";
import * as React from "react";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { nodesOf, parsePage } from "./fixtures/page-ast";
import { captionsAreaTree, LessonCaptions, type CaptionsAreaActions, type LessonCaptionsProps } from "@/components/tutor/lesson-captions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CAPTION_LANGUAGES } from "@/lib/captions/caption-languages";
import type { RemoveOutcome, SaveOutcome, SaveRefusal } from "@/lib/captions/caption-requests";
import {
  captionsAreaView, emptyCaptionsArea, stepCaptionsArea,
  type AreaEvent, type AreaRead, type AreaState, type AreaView, type CaptionRow, type ChosenFile, type PickTarget,
} from "@/lib/captions/captions-area";
import type { LiveVideo } from "@/lib/uploads/types";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const DOT = String.fromCharCode(0xb7);
const ELLIPSIS = String.fromCharCode(0x2026);
/** A local time: 2 pm on 8 Dec 2026. */
const T = new Date(2026, 11, 8, 14, 0, 0).getTime();
const ASSET = "0b9f6c1e-8a1d-4c39-9a51-3f0e2d7c6b5a";
const LENGTH_MS = 2_538_000;
const ADD: PickTarget = { mode: "add" };
const SOURCE = join(__dirname, "..", "..", "src", "components", "tutor", "lesson-captions.tsx");
/** The tab's kept note (upload-video-tab.tsx's keptNote), whose look C5 b's note takes. */
const KEPT_NOTE = "mt-3 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2 text-xs text-zinc-800";
/** The tab's two card tones, which the area's cards copy. */
const TONES = {
  red: "rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800",
  amber: "rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900",
} as const;
const GRID = "grid gap-3 sm:grid-cols-2";

const ENGLISH: CaptionRow = { language: "en", label: "English", cueCount: 812, updatedAt: new Date(T).toISOString() };
const SPANISH: CaptionRow = { language: "es-419", label: "Spanish (Latin America)", cueCount: 798, updatedAt: new Date(2026, 11, 3, 9, 0, 0).toISOString() };
// Lines several tests meet (mock:519, :746, :757, :761, :769, :629).
const INTRO = "Learners can turn these on in the video player. Each learner starts with them off.";
const EMPTY_LINE = "No captions yet. Add a .vtt or .srt file, and learners can turn captions on in the video player.";
const BELONGS = "Captions belong to this video. If you replace the video, the new one starts with no captions.";
const ENGLISH_ROW = `English en ${DOT} 812 captions ${DOT} Updated just now`;
const SPANISH_ROW = `Spanish (Latin America) es-419 ${DOT} 798 captions ${DOT} Updated Dec 3`;
const NAME_HINT = "Shown in the video player's captions menu.";
const LONG_NAME = "English (with speaker names and sound effects)";

const read = (over: Partial<AreaRead> = {}): AreaEvent => ({
  type: "read", read: { assetId: ASSET, captions: [ENGLISH, SPANISH], canChangeCaptions: true, captionLengthMs: LENGTH_MS, durationMs: LENGTH_MS, sentAt: T, ...over },
});
const SRT = "1\n00:00:01,000 --> 00:00:04,000\nHello and welcome.\n\n2\n00:00:04,500 --> 00:00:07,250\nSee you next week.\n";
const FILE: ChosenFile = { name: "week-3-supply-chains.srt", sizeBytes: 65_536, text: SRT };
const picked = (target: PickTarget, file: ChosenFile = FILE, browserLanguage: string | null = "en-US"): AreaEvent =>
  ({ type: "picked", target, file, browserLanguage });
const name = (value: string): AreaEvent => ({ type: "name", value });
const SUBMIT: AreaEvent = { type: "submit" };
const REMOVE_EN: AreaEvent = { type: "remove", language: "en" };
const saved = (over: Partial<Extract<SaveOutcome, { readonly kind: "saved" }>> = {}): SaveOutcome =>
  ({ kind: "saved", language: "en", label: "English", cueCount: 812, leftOutAfterEnd: 3, leftOutNoLength: 1, revision: "0123456789abcdef", ...over });
const refused = (reason: SaveRefusal): SaveOutcome => ({ kind: "refused", reason });
const saveAnswered = (outcome: SaveOutcome): AreaEvent => ({ type: "save_answered", id: 1, outcome, at: T });
const removeAnswered = (outcome: RemoveOutcome): AreaEvent => ({ type: "remove_answered", id: 1, outcome, at: T });

/** Steps from the empty area and gives the last state. */
const after = (...events: readonly AreaEvent[]): AreaState => events.reduce((state, event) => stepCaptionsArea(state, event).state, emptyCaptionsArea());
type Shown = Exclude<AreaView, { readonly kind: "none" }>;
/** The view 20 seconds after T, so a row updated at T reads "Updated just now"; a view of nothing fails the test. */
function shown(state: AreaState): Shown {
  const view = captionsAreaView(state, T + 20_000);
  if (view.kind === "none") throw new Error("the area shows nothing");
  return view;
}
const actions = (): CaptionsAreaActions => ({
  pick: jest.fn(), language: jest.fn(), name: jest.fn(), submit: jest.fn(), cancel: jest.fn(), remove: jest.fn(), reload: jest.fn(), edit: jest.fn(),
});
/** The tree the area draws for a view, with stand-in actions, and the page saving only when waiting says so. */
const drawn = (view: Shown, waiting = false): ReactNode => captionsAreaTree(view, actions(), waiting);
/** The tree for the state the events reach. */
const treeAfter = (...events: readonly AreaEvent[]): ReactNode => drawn(shown(after(...events)));

const LIVE: LiveVideo = {
  status: "ready", source: "file", fileName: "week-3-supply-chains.mp4", durationMs: LENGTH_MS, assetId: ASSET, newVersion: null, edited: false, canEdit: true,
  captions: [{ ...ENGLISH, revision: "0123456789abcdef" }, { ...SPANISH, revision: "fedcba9876543210" }], captionLengthMs: LENGTH_MS, canChangeCaptions: true,
};
const areaMarkup = (over: Partial<LessonCaptionsProps> = {}): string => renderToStaticMarkup(createElement(LessonCaptions, {
  lessonId: "intro-course-lesson-1", live: LIVE, readAt: T, now: T + 20_000, waiting: false, confirmRemove: jest.fn(async () => true), onReload: jest.fn(), onEdit: jest.fn(), ...over,
}));

/** The tree written out in a div, as a server writes it. */
const markupOf = (node: ReactNode): string => renderToStaticMarkup(createElement("div", null, node));
/** The markup's text, tags and React's text separators left out, so lines split across elements read as they show. */
const textOf = (markup: string): string => markup.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const textOfNode = (node: ReactNode): string => textOf(markupOf(node));
/** The markup with the Language field's options left out, so a form's text reads as its lines. */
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
const holds = (node: ReactNode, type: unknown): boolean => ofType(node, type).length > 0;
function only(node: ReactNode, type: unknown): ReactElement {
  const found = ofType(node, type);
  if (found.length !== 1) throw new Error(`${found.length} elements of that type, not one`);
  return found[0];
}
const withRole = (node: ReactNode, role: string): readonly ReactElement[] => elementsOf(node).filter((element) => propsOf(element).role === role);
/** An element's own children that are elements. */
function childrenOf(element: ReactElement): readonly ReactElement[] {
  const { children } = element.props as { readonly children?: ReactNode };
  return (Array.isArray(children) ? children : [children]).filter((child): child is ReactElement => isValidElement(child));
}
const classesOf = (element: ReactElement): readonly string[] => String(propsOf(element).className ?? "").split(" ");
/** The one Button whose text is exactly this. */
function buttonNamed(tree: ReactNode, text: string): ReactElement {
  const found = ofType(tree, Button).filter((button) => textIn(button) === text);
  if (found.length !== 1) throw new Error(`${found.length} buttons read ${text}`);
  return found[0];
}
/** The one Button with this accessible name. */
function buttonLabelled(tree: ReactNode, label: string): ReactElement {
  const found = ofType(tree, Button).filter((button) => propsOf(button)["aria-label"] === label);
  if (found.length !== 1) throw new Error(`${found.length} buttons are named ${label}`);
  return found[0];
}
/** A Button's words and look, its variant and size as button.tsx defaults them. */
const lookOf = (button: ReactElement): readonly unknown[] => [textIn(button), propsOf(button).variant ?? "primary", propsOf(button).size ?? "md"];
/** The name field's count, inside the field. */
const countsIn = (tree: ReactNode): readonly ReactElement[] => ofType(tree, "span").filter((span) => classesOf(span).includes("absolute"));
const optionsIn = (tree: ReactNode): readonly unknown[][] =>
  ofType(only(tree, "select"), "option").map((option) => [propsOf(option).value, textIn(option), propsOf(option).disabled === true]);

describe("what the Captions area draws (plan task 5.1g)", () => {
  it("draws nothing at all while the area has nothing to show", () => {
    expect([
      areaMarkup({ readAt: null }),
      areaMarkup({ live: null }),
      areaMarkup({ live: { ...LIVE, captions: null, captionLengthMs: null, canChangeCaptions: null } }),
      // An edit is live: a list with no length.
      areaMarkup({ live: { ...LIVE, captionLengthMs: null } }),
      // A manager who didn't upload the video, and no captions to show.
      areaMarkup({ live: { ...LIVE, captions: [], canChangeCaptions: false } }),
    ]).toEqual(["", "", "", "", ""]);
    // A server render runs no effect, so the read is stepped while rendering: the first paint already lists both files.
    const markup = areaMarkup();
    expect(markup.split("<li ").length - 1).toBe(2);
    expect(textOf(markup)).toContain(`${ENGLISH_ROW} Edit Replace Remove ${SPANISH_ROW} Edit Replace Remove`);
  });

  it("C1: the title, the empty line and Add captions", () => {
    const tree = treeAfter(read({ captions: [] }));
    expect(textOfNode(tree)).toBe(`Captions ${EMPTY_LINE} Add captions`);
    const titles = ofType(tree, "p").filter((line) => textIn(line) === "Captions");
    expect(titles.map((title) => holds(title, Captions))).toEqual([true]);
    const add = buttonNamed(tree, "Add captions");
    expect([lookOf(add), holds(add, Plus)]).toEqual([["Add captions", "outline", "sm"], true]);
  });

  it("C3: one row per language in the list's order, Add another language, the count and the last line", () => {
    const tree = treeAfter(read());
    const markup = markupOf(tree);
    expect(textOf(markup)).toBe([
      `Captions ${INTRO}`, `${ENGLISH_ROW} Edit Replace Remove`, `${SPANISH_ROW} Edit Replace Remove`, "Add another language 2 of 10 languages", BELONGS,
    ].join(" "));
    expect(ofType(tree, "ul").map((list) => ofType(list, "li").length)).toEqual([2]);
    expect([markup.includes('role="alert"'), markup.includes('role="status"')]).toEqual([false, false]);
  });

  it("a row's buttons are Edit, Replace and Remove, named for its language", () => {
    const tree = treeAfter(read());
    const names = [
      "Edit the English captions", "Replace the English captions", "Remove the English captions",
      "Edit the Spanish (Latin America) captions", "Replace the Spanish (Latin America) captions", "Remove the Spanish (Latin America) captions",
    ];
    expect(ofType(tree, Button).filter((button) => propsOf(button)["aria-label"] !== undefined).map((button) => propsOf(button)["aria-label"])).toEqual(names);
    expect(names.map((label) => lookOf(buttonLabelled(tree, label)))).toEqual([
      ["Edit", "outline", "sm"], ["Replace", "outline", "sm"], ["Remove", "ghost", "sm"], ["Edit", "outline", "sm"], ["Replace", "outline", "sm"], ["Remove", "ghost", "sm"],
    ]);
    expect([names[2], names[5]].map((label) => holds(buttonLabelled(tree, label), Trash2))).toEqual([true, true]);
    const groups = ofType(tree, "div").filter((group) => propsOf(group).className === "flex flex-wrap gap-1.5");
    expect(groups.map((group) => ofType(group, Button).map((button) => textIn(button)))).toEqual([["Edit", "Replace", "Remove"], ["Edit", "Replace", "Remove"]]);
    expect(groups.map((group) => propsOf(ofType(group, Button)[0])["aria-label"])).toEqual([names[0], names[3]]);
  });

  it("Edit waits as Replace does, and a locked list has none", () => {
    const offOf = (tree: ReactNode): readonly unknown[] => ["English", "Spanish (Latin America)"]
      .map((language) => [`Edit the ${language} captions`, `Replace the ${language} captions`].map((label) => propsOf(buttonLabelled(tree, label)).disabled));
    expect(offOf(treeAfter(read()))).toEqual([[false, false], [false, false]]);
    expect(offOf(drawn(shown(after(read())), true))).toEqual([[true, true], [true, true]]);
    // A call of the area's own is out: a Remove that has not answered.
    expect(offOf(treeAfter(read(), REMOVE_EN))).toEqual([[true, true], [true, true]]);
    expect(markupOf(treeAfter(read({ canChangeCaptions: false })))).not.toContain("Edit");
    // Edit follows the view's row: one the view gives no Edit draws none, while Replace and Remove stay.
    const list = shown(after(read({ captions: [ENGLISH] })));
    if (list.kind !== "list") throw new Error("the area shows no list");
    const tree = drawn({ ...list, rows: list.rows.map((row) => ({ ...row, edit: null })) });
    expect(ofType(tree, Button).map((button) => textIn(button))).toEqual(["Replace", "Remove", "Add another language"]);
  });

  it("a manager who didn't upload the video sees the rows with no buttons, then the lock line", () => {
    const tree = treeAfter(read({ captions: [ENGLISH], canChangeCaptions: false }));
    const locked = "Only the video's uploader or a university admin can change these captions.";
    expect(textOfNode(tree)).toBe([`Captions ${INTRO}`, ENGLISH_ROW, locked, BELONGS].join(" "));
    expect(elementsOf(tree).flatMap((element) => Object.keys(propsOf(element)).filter((key) => /^on[A-Z]/.test(key)))).toEqual([]);
    expect(ofType(tree, "p").filter((line) => textIn(line) === locked).map((line) => holds(line, Lock))).toEqual([true]);
  });

  it("C2 a: the add form: the file, the language list, the name with its count, and the three hints", () => {
    const tree = treeAfter(read({ captions: [] }), picked(ADD));
    expect(textOf(withoutOptions(markupOf(tree)))).toBe([
      "Captions Add captions week-3-supply-chains.srt 64 KB Choose another file A .vtt or .srt subtitle file, up to 1 MB.",
      "Language Picked from your browser's language. Change it if the file is in another language.",
      `Name learners see 7 / 40 ${NAME_HINT}`,
      "Upload captions Cancel",
    ].join(" "));
    expect(withRole(tree, "group").map((group) => propsOf(group)["aria-label"])).toEqual(["Add captions"]);
    expect([propsOf(only(tree, "select")).value, propsOf(only(tree, Input)).value]).toEqual(["en", "English"]);
    const upload = buttonNamed(tree, "Upload captions");
    expect([lookOf(upload), holds(upload, Upload), lookOf(buttonNamed(tree, "Cancel"))]).toEqual([["Upload captions", "primary", "sm"], true, ["Cancel", "ghost", "sm"]]);
    // C2 a stacks its two fields, under the file's hint.
    expect(elementsOf(tree).filter((element) => propsOf(element).className === GRID)).toEqual([]);
    // Over a list too: no row, no intro, no foot and no last line beside the form (the split's question 7).
    const listed = markupOf(treeAfter(read({ captions: [SPANISH] }), picked(ADD)));
    expect([listed.includes("<ul"), listed.includes(INTRO), listed.includes("of 10 languages"), listed.includes("Add another language"), listed.includes(BELONGS)])
      .toEqual([false, false, false, false, false]);
  });

  it("the language list: every language of the fixed list by name and code, one that has captions greyed out as added, and an empty first choice only while nothing is chosen", () => {
    const all = treeAfter(read({ captions: [] }), picked(ADD));
    expect(optionsIn(all)).toEqual(CAPTION_LANGUAGES.map(({ code, name: language }) => [code, `${language} ${DOT} ${code}`, false]));
    // English has captions, and the browser's language is French.
    const french = treeAfter(read({ captions: [ENGLISH] }), picked(ADD, FILE, "fr-FR"));
    expect(propsOf(only(french, "select")).value).toBe("fr");
    expect(optionsIn(french).filter(([, , off]) => off)).toEqual([["en", `English ${DOT} added`, true]]);
    // The browser's language has captions already: nothing is chosen, with no words, no hint and Upload captions off.
    const taken = treeAfter(read({ captions: [ENGLISH] }), picked(ADD));
    expect([propsOf(only(taken, "select")).value, optionsIn(taken)[0]]).toEqual(["", ["", "", false]]);
    expect(textOfNode(taken)).not.toContain("Picked from your browser's language.");
    expect(propsOf(buttonNamed(taken, "Upload captions")).disabled).toBe(true);
    // Once a language is chosen, the empty choice goes.
    const chosen = treeAfter(read({ captions: [ENGLISH] }), picked(ADD), { type: "language", code: "fr" });
    expect(optionsIn(chosen).map(([code]) => code)).toEqual(CAPTION_LANGUAGES.map(({ code }) => code));
  });

  it("C2 e: a name that can't be used turns the field red, with its line under it", () => {
    const form = [read({ captions: [] }), picked(ADD)];
    const emptied = treeAfter(...form, name(""), SUBMIT);
    const input = only(emptied, Input);
    const describedBy = propsOf(input)["aria-describedby"];
    expect(typeof describedBy).toBe("string");
    expect(countsIn(emptied).map((count) => textIn(count))).toEqual(["0 / 40"]);
    expect(elementsOf(emptied).filter((element) => propsOf(element).id === describedBy).map((line) => textIn(line)))
      .toEqual(["Type the name learners see in the captions menu."]);
    expect([propsOf(input)["aria-invalid"], classesOf(input).includes("border-red-600")]).toEqual([true, true]);
    expect(textOfNode(emptied)).not.toContain(NAME_HINT);
    // Too long: the count turns red and bold as it is typed, and the line comes with a press.
    const long = treeAfter(...form, name(LONG_NAME));
    expect(countsIn(long).map((count) => [textIn(count), classesOf(count).includes("font-semibold"), classesOf(count).includes("text-red-700")]))
      .toEqual([["46 / 40", true, true]]);
    const longInput = only(long, Input);
    expect([propsOf(longInput)["aria-invalid"], propsOf(longInput)["aria-describedby"], classesOf(longInput).includes("border-red-600")]).toEqual([false, undefined, false]);
    expect([textOfNode(long).includes(NAME_HINT), textOfNode(long).includes("Names can be up to")]).toEqual([true, false]);
    const pressed = textOfNode(treeAfter(...form, name(LONG_NAME), SUBMIT));
    expect([pressed.includes("Names can be up to 40 characters. This one has 46."), pressed.includes(NAME_HINT)]).toEqual([true, false]);
    // A name that can be used: the count in grey.
    expect(countsIn(treeAfter(...form)).map((count) => [textIn(count), classesOf(count).includes("text-zinc-500")])).toEqual([["7 / 40", true]]);
  });

  it("C2 c: while the file uploads the fields are off, the button spins and says so, and Cancel and Choose another file are gone", () => {
    const tree = treeAfter(read({ captions: [] }), picked(ADD), SUBMIT);
    expect(textOf(withoutOptions(markupOf(tree))))
      .toBe(`Captions Add captions week-3-supply-chains.srt 64 KB Language Name learners see Uploading${ELLIPSIS} Checking the file and saving it.`);
    expect([propsOf(only(tree, "select")).disabled, propsOf(only(tree, Input)).disabled]).toEqual([true, true]);
    const buttons = ofType(tree, Button);
    expect(buttons.map((button) => [textIn(button), propsOf(button).disabled])).toEqual([[`Uploading${ELLIPSIS}`, true]]);
    expect([holds(buttons[0], Loader2), holds(buttons[0], Upload)]).toEqual([true, false]);
    expect(withRole(tree, "status").map((line) => [line.type, textIn(line)])).toEqual([["span", "Checking the file and saving it."]]);
    expect(countsIn(tree)).toEqual([]);
    const grids = elementsOf(tree).filter((element) => propsOf(element).className === GRID);
    expect(grids.map((grid) => [holds(grid, "select"), holds(grid, Input)])).toEqual([[true, true]]);
  });

  it("C2 d: the replace form keeps the language as text, says what it replaces, and has no hint lines", () => {
    const fixed: ChosenFile = { name: "week-3-supply-chains-fixed.srt", sizeBytes: 67_584, text: SRT };
    const tree = treeAfter(read(), picked({ mode: "replace", language: "en" }, fixed));
    expect(textOfNode(tree)).toBe([
      "Captions Replace the English captions week-3-supply-chains-fixed.srt 66 KB Choose another file Language English en Name learners see 7 / 40",
      "This replaces all 812 English captions, with any changes made to them in the editor. Replace captions Cancel",
    ].join(" "));
    expect(withRole(tree, "group").map((group) => propsOf(group)["aria-label"])).toEqual(["Replace the English captions"]);
    expect(ofType(tree, "select")).toEqual([]);
    expect(elementsOf(tree).filter((element) => propsOf(element).className === GRID).length).toBe(1);
  });

  it("C3's result: the saved line, then each left-out sentence only when its count isn't 0", () => {
    const sent = [read({ captions: [SPANISH] }), picked(ADD), SUBMIT];
    const tree = treeAfter(...sent, saveAnswered(saved()));
    const boxes = withRole(tree, "status");
    expect(boxes.map(textOfNode)).toEqual([
      "English captions saved: 812 captions. 3 were left out because they start after the video ends. 1 was left out because its end time isn't after its start time.",
    ]);
    expect([classesOf(boxes[0]).some((value) => value.includes("emerald")), holds(boxes[0], CheckCircle2)]).toEqual([true, true]);
    expect(ofType(boxes[0], "p").map((line) => [textIn(line), propsOf(line).className ?? null])).toEqual([
      ["English captions saved: 812 captions.", "font-semibold"],
      ["3 were left out because they start after the video ends.", null],
      ["1 was left out because its end time isn't after its start time.", null],
    ]);
    // Above the rows, with the English row shown from the answer, first, before any read lists it.
    const markup = markupOf(tree);
    expect(markup.indexOf('role="status"')).toBeLessThan(markup.indexOf("<ul"));
    expect(textOf(markup)).toContain(`${ENGLISH_ROW} Edit Replace Remove ${SPANISH_ROW} Edit Replace Remove`);
    expect(withRole(treeAfter(...sent, saveAnswered(saved({ leftOutAfterEnd: 0, leftOutNoLength: 0 }))), "status").map(textOfNode))
      .toEqual(["English captions saved: 812 captions."]);
  });

  const CHOOSE = ["Choose another file", "outline", "sm"] as const;
  it.each<readonly [card: string, outcome: SaveOutcome, text: string, tone: keyof typeof TONES, buttons: readonly (readonly string[])[], form: boolean, setup: { readonly durationMs?: number | null; readonly target?: PickTarget }]>([
    ["a", refused("caption_no_cues"), "That file has no captions in it. Use a .vtt or .srt subtitle file. Choose another file", "red", [CHOOSE], false, {}],
    ["b", refused("caption_not_utf8"), "That file isn't UTF-8 text. Save it as UTF-8 and try again. Most subtitle tools offer this when they save or export. Choose another file", "red", [CHOOSE], false, {}],
    ["c", refused("caption_too_large"), "This file's captions come to more than 1 MB. Captions can be up to 1 MB in each language. Check that it's the subtitle file for this video. Choose another file", "red", [CHOOSE], false, {}],
    ["c, the second card", refused("file_too_big"), "This file is too big for captions. Subtitle files are usually well under 1 MB. Check that it's the subtitle file for this video. Choose another file", "red", [CHOOSE], false, {}],
    ["d", refused("caption_too_many_cues"), "This file has more than 20,000 captions. A video can have up to 20,000. Check that it's the subtitle file for this video. Choose another file", "red", [CHOOSE], false, {}],
    ["e", refused("caption_long_text"), "A caption in this file is over 500 characters. Captions can be up to 500 characters each. Shorten it in your subtitle tool, then upload the file again. Choose another file", "red", [CHOOSE], false, {}],
    ["f", refused("caption_none_inside"), "None of this file's captions fall inside the video. The video is 42:18 long. Check that this file is for this video. Choose another file", "red", [CHOOSE], false, {}],
    ["f, the video's length unknown", refused("caption_none_inside"), "None of this file's captions fall inside the video. Check that this file is for this video. Choose another file", "red", [CHOOSE], false, { durationMs: null }],
    ["h", refused("caption_too_many_languages"), "This video already has captions in 10 languages. That's the most it can have. Remove one to add another.", "red", [], false, {}],
    ["i", { kind: "limited", retryAfterMs: null }, "You've tried to change captions 10 times in the last minute. That's the most for one minute. Try again in a minute.", "amber", [], true, {}],
    ["j", refused("captions_off"), "Captions are switched off right now. This file wasn't saved. Try again later.", "amber", [], false, {}],
    ["k", refused("wrong_state"), "The lesson's video changed, so this file wasn't saved. Captions can be added once the lesson's video is ready.", "amber", [], false, {}],
    ["l", refused("caption_not_uploader"), "Only the video's uploader or a university admin can change its captions. This file wasn't saved.", "red", [], false, {}],
    ["m", { kind: "failed" }, "Couldn't save the captions. Check your connection and try again. Try again Choose another file", "red", [["Try again", "primary", "sm"], CHOOSE], true, {}],
    ["n", refused("signed_out"), "You were signed out, so this file wasn't saved. Sign in again in a new tab, then come back and press Upload captions.", "amber", [], true, {}],
    ["n, over a replace form", refused("signed_out"), "You were signed out, so this file wasn't saved. Sign in again in a new tab, then come back and press Replace captions.", "amber", [], true, { target: { mode: "replace", language: "es-419" } }],
    ["o", refused("lesson_gone"), "This lesson is gone, or you can no longer change it. This file wasn't saved. Reload the course to see it as it is now. Reload course", "red", [["Reload course", "primary", "sm"]], false, {}],
  ])("C4: each refusal is its approved card, with its tone and its buttons, above the list or above the form: %s", (card, outcome, text, tone, buttons, form, setup) => {
    const length = setup.durationMs === undefined ? {} : { durationMs: setup.durationMs };
    const tree = treeAfter(read({ captions: [SPANISH], ...length }), picked(setup.target ?? ADD), SUBMIT, saveAnswered(outcome));
    const cards = withRole(tree, "alert");
    expect(cards.map(textOfNode)).toEqual([text]);
    expect(propsOf(cards[0]).className).toBe(TONES[tone]);
    expect(ofType(cards[0], Button).map(lookOf)).toEqual(buttons);
    const markup = markupOf(tree);
    expect(markup.includes('role="group"')).toBe(form);
    const below = markup.indexOf(form ? 'role="group"' : "<ul");
    expect([below > 0, markup.indexOf('role="alert"') < below]).toEqual([true, true]);
    // C4 l draws a lock where every other card draws the alert circle (mock:997).
    expect([holds(cards[0], Lock), holds(cards[0], AlertCircle)]).toEqual(card === "l" ? [true, false] : [false, true]);
  });

  it("C4 h's line stands in for Add another language at 10 languages", () => {
    const ten = ["ar", "de", "en", "es", "fr", "hi", "it", "ja", "ko", "zh-Hans"].map((language): CaptionRow => ({ ...ENGLISH, language, label: `Track ${language}` }));
    const tree = treeAfter(read({ captions: ten }));
    const feet = ofType(tree, "div").filter((foot) => propsOf(foot).className === "mt-3 flex flex-wrap items-center gap-x-3 gap-y-2");
    expect(feet.map(textOfNode)).toEqual(["10 of 10 languages. Remove one to add another."]);
    expect(ofType(tree, Button).filter((button) => textIn(button) === "Add another language")).toEqual([]);
  });

  it("C5 b: after Remove captions the note shows above the rows that are left", () => {
    const tree = treeAfter(read(), REMOVE_EN, removeAnswered({ kind: "removed" }));
    expect(textOfNode(tree)).toBe([
      `Captions ${INTRO}`, "English captions removed.", `${SPANISH_ROW} Edit Replace Remove`, "Add another language 1 of 10 languages", BELONGS,
    ].join(" "));
    expect(withRole(tree, "status").map((note) => [note.type, propsOf(note).className, textIn(note)])).toEqual([["p", KEPT_NOTE, "English captions removed."]]);
  });

  it("a refused Remove's card shows above the list, which stays", () => {
    const removed = (outcome: RemoveOutcome): ReactNode => treeAfter(read(), REMOVE_EN, removeAnswered(outcome));
    const limited = removed({ kind: "limited", retryAfterMs: null });
    const gone = removed({ kind: "refused", reason: "lesson_gone" });
    // A co-tutor's 403 (5.1e's stopgap): l's first line.
    const locked = removed({ kind: "refused", reason: "caption_not_uploader" });
    expect([limited, gone, locked].map((tree) => withRole(tree, "alert").map(textOfNode))).toEqual([
      ["You've tried to change captions 10 times in the last minute. That's the most for one minute. Try again in a minute."],
      ["This lesson is gone, or you can no longer change it. Reload the course to see it as it is now. Reload course"],
      ["Only the video's uploader or a university admin can change its captions."],
    ]);
    expect([limited, gone, locked].map((tree) => {
      const markup = markupOf(tree);
      return [markup.indexOf('role="alert"') < markup.indexOf("<ul"), ofType(tree, "li").length];
    })).toEqual([[true, 2], [true, 2], [true, 2]]);
    // Nothing is out once the answer is in, so every button is back on.
    expect(ofType(limited, Button).map((button) => propsOf(button).disabled)).toEqual([false, false, false, false, false, false, false]);
    // l's lock, in place of the alert circle.
    const [card] = withRole(locked, "alert");
    expect([holds(card, Lock), holds(card, AlertCircle)]).toEqual([true, false]);
  });

  it("names and file names show only as text: one holding markup adds no element", () => {
    const label = "<img src=x onerror=alert(1)>";
    const escaped = "&lt;img src=x onerror=alert(1)&gt;";
    const list = markupOf(treeAfter(read({ captions: [{ language: "tlh", label, cueCount: 5, updatedAt: new Date(T).toISOString() }] })));
    const form = markupOf(treeAfter(read({ captions: [] }), picked(ADD, { name: "<b>notes</b>.srt", sizeBytes: 2048, text: SRT })));
    expect([list.includes("<img"), form.includes("<b>")]).toEqual([false, false]);
    expect([
      list.includes(`<p class="text-sm font-semibold text-zinc-900">${escaped}</p>`),
      list.includes(`aria-label="Replace the ${escaped} captions"`),
      list.includes(`aria-label="Remove the ${escaped} captions"`),
      form.includes(">&lt;b&gt;notes&lt;/b&gt;.srt</span>"),
    ]).toEqual([true, true, true, true]);
  });

  it("wraps at phone width: rows and the file line wrap, and Choose another file is pushed right only from the sm width", () => {
    const list = treeAfter(read());
    const form = treeAfter(read({ captions: [] }), picked(ADD));
    expect(ofType(list, "li").map((row) => classesOf(row).includes("flex-wrap"))).toEqual([true, true]);
    const fileLines = elementsOf(form).filter((element) => childrenOf(element).some((child) => child.type === FileText));
    expect(fileLines.map((line) => classesOf(line).includes("flex-wrap"))).toEqual([true]);
    const choose = classesOf(buttonNamed(form, "Choose another file"));
    expect([choose.includes("sm:ml-auto"), choose.includes("ml-auto")]).toEqual([true, false]);
    const widths = [markupOf(list), markupOf(form)]
      .flatMap((markup) => [...markup.matchAll(/class="([^"]*)"/g)].flatMap(([, value]) => value.split(" ")))
      .filter((value) => /^(min-)?w-\[/.test(value));
    expect(widths).toEqual(["w-[18px]"]);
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
    expect(readFileSync(SOURCE, "utf8")).not.toContain("dangerouslySetInnerHTML");
  });

  it("a card over the empty area sits between the title and the empty line", () => {
    const tree = treeAfter(read({ captions: [] }), picked(ADD), SUBMIT, saveAnswered(refused("caption_no_cues")));
    expect(textOfNode(tree)).toBe(`Captions That file has no captions in it. Use a .vtt or .srt subtitle file. Choose another file ${EMPTY_LINE} Add captions`);
  });

  it("draws only what the view holds: a row whose time doesn't read has no Updated part, and Choose another file needs a target", () => {
    expect(textOfNode(treeAfter(read({ captions: [{ ...ENGLISH, updatedAt: "soon" }] })))).toContain(`English en ${DOT} 812 captions Edit Replace Remove`);
    // No rule makes this card: every card with Choose another file has the file's target. Drawn by hand, it has no button.
    const card = { tone: "red", lock: false, lines: ["That file has no captions in it.", "Use a .vtt or .srt subtitle file."], actions: ["choose"], target: null } as const;
    const [alert] = withRole(drawn({ kind: "empty", card, busy: false }), "alert");
    expect([textOfNode(alert), ofType(alert, Button).length]).toEqual(["That file has no captions in it. Use a .vtt or .srt subtitle file.", 0]);
  });
});

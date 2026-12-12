// What the tutor's Captions area draws for the caption languages (board row FB-LANGS, task D6; the approved caption-languages
// mock, frames L1 to L5, approved by the product owner on 11 Dec, and the design's section 3.7): the settings under the title,
// each translation's line or L5's card after the automatic captions' line or card, a translated row's chip and reminder, and
// L4's stale line with Translate again in the reminder's slot. As lesson-captions.test.ts does, the tests draw views the real
// rules made, stepped as the screen steps them (the languages' events to stepCaptionLanguages), and read the elements
// captionsAreaTree returns. Without the caption languages and the marks the area is today's, which that file's pins show,
// unchanged. caption-language-settings.test.ts holds the settings themselves, and lesson-captions-languages-actions.test.ts
// what each press does. Kept beside lesson-captions.test.ts, which is near the 800-line cap. Plain ASCII: Spanish's own name
// is built from its code point.
import { AlertCircle, CheckCircle2, Clock, Info, Loader2, MicOff, RotateCw } from "lucide-react";
import * as React from "react";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { captionsAreaTree, type CaptionsAreaActions } from "@/components/tutor/lesson-captions";
import { Button } from "@/components/ui/button";
import {
  emptyCaptionsArea, stepCaptionLanguages, stepCaptionsArea,
  type AreaEvent, type AreaRead, type AreaState, type CaptionRow, type ChosenFile, type LanguageEvent, type LanguageStep,
} from "@/lib/captions/captions-area";
import type { SettingsOutcome } from "@/lib/captions/captions-area-languages";
import { captionsAreaView, type AreaView } from "@/lib/captions/captions-area-view";
import type { AutoCaptions, CaptionLanguages, CaptionLanguageState, CaptionLanguageTranslation } from "@/lib/uploads/types";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const DOT = String.fromCharCode(0xb7);
/** A local time: 2 pm on 8 Dec 2026. */
const T = new Date(2026, 11, 8, 14, 0, 0).getTime();
const iso = (time: number): string => new Date(time).toISOString();
const ASSET = "0b9f6c1e-8a1d-4c39-9a51-3f0e2d7c6b5a";
const LENGTH_MS = 2_538_000;
const SPANISH_NAME = `Espa${String.fromCharCode(0xf1)}ol`;
const R1 = "00aa11bb22cc33dd";

// The caption languages' words, under the frame that draws each.
const SPOKEN_LOCKED = "Can't be unticked: it's the spoken language."; // L1
const FROM_SOUND = "English captions are made from the video's sound."; // L1 c
const BOTH = "English captions are made from the video's sound. Spanish captions are translated from the English ones."; // L1 a
const WAITING_LINE = "Spanish captions will be translated once the English captions are made."; // L1 a, L2 a, L5 c
const TRANSLATING_LINE = "Spanish captions are being translated from the English ones."; // L2 b, L4 b
const REMINDER = "Translated by machine from the English captions, so names and terms can be wrong. Check them in the editor."; // L3 a
const TRANSLATED_NOTE = "Spanish captions translated: 642 captions."; // L3 a
const STALE_LINE = "The English captions have changed since these were translated."; // L4 a
const FAILED_TITLE = "Couldn't translate the Spanish captions."; // L5
// The words the mock reuses from the approved captions and automatic-captions mocks.
const INTRO = "Learners can turn these on in the video player. Each learner starts with them off.";
const EMPTY_LINE = "No captions yet. Add a .vtt or .srt file, and learners can turn captions on in the video player.";
const AUTO_BELONGS = "Captions belong to this video. If you replace the video, the new one starts without these captions.";
const MAKING_LINE = "English captions are being made from the video's sound. This can take several minutes.";
const MADE_NOTE = "English captions made automatically: 642 captions.";
const MAKE_FAILED = "Couldn't make the English captions.";
const NO_TRIES = "No tries are left for today. Try again tomorrow, or add your own .vtt or .srt file.";
const NUDGE = "Made from the video's sound, so names and terms can be wrong. Check them in the editor.";
const MOVED = "Captions were moved to match your cuts.";
const EDITED_LINE = `${MOVED} On an edited video, captions can be removed but not uploaded or edited.`;
const EDITED_EMPTY = "Captions can't be uploaded to an edited video.";
const LOCKED = "Only the video's uploader or a university admin can change these captions.";
const TOO_MANY = "This video already has captions in 10 languages. That's the most it can have. Remove one to add another.";

/** The settings' text as a server writes it, the select's options left out, then the line under the boxes. */
const settingsText = (line: string): string => `Spoken in Make captions in English ${SPOKEN_LOCKED} Spanish More languages Coming later ${line}`;
// The looks the lines and cards take (lesson-captions.tsx), and the rows' chip, as A2 drew it.
const MAKING_LOOK = "mt-3 rounded-xl border px-3.5 py-3 text-sm border-primary/20 bg-primary/5 text-zinc-800";
const GREY_LOOK = "mt-3 rounded-xl border px-3.5 py-3 text-sm border-zinc-200 bg-zinc-50 text-zinc-700";
const RED_CARD = "rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800";
const CHIP = "whitespace-nowrap rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-semibold text-zinc-600";
const STALE_LOOK = "flex basis-full flex-wrap items-center gap-1.5 text-xs text-zinc-700";

// The rows as the status route lists them: English made by Transcribe, and English the tutor then saved in the editor (L4 a);
// Spanish by class (design 3.2): translated by machine, and saved from that in the editor; French, the tutor's own.
const EN_AUTO: CaptionRow = { language: "en", label: "English", cueCount: 642, updatedAt: iso(T), source: "transcribe", revision: "0123456789abcdef" };
const EN_OWN: CaptionRow = { ...EN_AUTO, source: "upload" };
const spanish = (machine: boolean, stale: boolean, updatedAt: number): CaptionRow => ({
  language: "es", label: SPANISH_NAME, cueCount: 642, updatedAt: iso(updatedAt), source: machine ? "transcribe" : "upload", revision: R1,
  translation: { from: "en", machine, stale },
});
const ES1 = spanish(true, false, T);
const ES1_STALE = spanish(true, true, new Date(2026, 11, 8, 10, 42).getTime());
const FR: CaptionRow = { language: "fr", label: "French", cueCount: 798, updatedAt: iso(new Date(2026, 11, 3, 9, 0).getTime()), source: "upload", revision: "8899aabbccddeeff" };
const EN_AUTO_ROW = `English Automatic en ${DOT} 642 captions ${DOT} Updated just now Edit Replace Remove ${NUDGE}`;
const FR_ROW = `French fr ${DOT} 798 captions ${DOT} Updated Dec 3`;

/** Spanish's entry as the route words it (design 3.6). */
const entry = (state: CaptionLanguageState, over: Partial<CaptionLanguageTranslation> = {}): CaptionLanguageTranslation =>
  ({ language: "es", state, due: state === "waiting" || state === "translating", canTryAgain: false, noTries: false, ...over });
const languagesWith = (spanishEntry: CaptionLanguageTranslation | null): CaptionLanguages => ({
  spoken: "en", ticked: spanishEntry === null ? ["en"] : ["en", "es"], fromSound: true, canChangeSpoken: false,
  translations: spanishEntry === null ? [] : [spanishEntry],
});
const ENGLISH_ONLY = languagesWith(null); // L1 c
const WAITING = languagesWith(entry("waiting")); // L1 a, L2 a, L5 c
const TRANSLATING = languagesWith(entry("translating")); // L2 b, L4 b
const MADE = languagesWith(entry("none")); // L3 a, L4 a
const FAILED_TRY = languagesWith(entry("failed", { canTryAgain: true })); // L5 a
const FAILED_FINAL = languagesWith(entry("failed", { noTries: true })); // L5 b
const TOO_LONG = languagesWith(entry("failed")); // U3 a

const MAKING: AutoCaptions = { state: "making", language: "en", canTryAgain: false };
const AUTO_MADE: AutoCaptions = { ...MAKING, state: "made" };
const NO_JOB: AutoCaptions = { ...MAKING, state: "none" };
const AUTO_FAILED: AutoCaptions = { state: "failed", language: "en", canTryAgain: true };

const read = (over: Partial<AreaRead> = {}): AreaEvent => ({
  type: "read",
  read: {
    assetId: ASSET, captions: [EN_AUTO], canChangeCaptions: true, autoCaptions: AUTO_MADE, captionLengthMs: LENGTH_MS, durationMs: LENGTH_MS,
    versionBeingMade: false, sentAt: T, captionLanguages: ENGLISH_ONLY, ...over,
  },
});
const FILE: ChosenFile = { name: "captions.vtt", sizeBytes: 2048, text: "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nHola.\n" };
const PICKED: AreaEvent = { type: "picked", target: { mode: "add" }, file: FILE, browserLanguage: "es-ES" };
const TICK_ES: LanguageEvent = { type: "tick", language: "es" };
const TRANSLATE_AGAIN_ES: LanguageEvent = { type: "translate", language: "es", button: "translate_again" };
const settingsAnswered = (outcome: SettingsOutcome): LanguageEvent => ({ type: "settings_answered", id: 1, outcome, at: T + 1000 });

type Event = AreaEvent | LanguageEvent;
const LANGUAGE_EVENTS: ReadonlySet<string> = new Set(["tick", "untick", "translate", "settings_answered", "translate_answered"]);
/** Hands each event to its step, as the screen does: the languages' to stepCaptionLanguages, the area's own to stepCaptionsArea. */
const step = (state: AreaState, event: Event): LanguageStep =>
  (LANGUAGE_EVENTS.has(event.type) ? stepCaptionLanguages(state, event as LanguageEvent) : stepCaptionsArea(state, event as AreaEvent));
const after = (...events: readonly Event[]): AreaState => events.reduce((state, event) => step(state, event).state, emptyCaptionsArea());
type Shown = Exclude<AreaView, { readonly kind: "none" }>;
/** The view 20 seconds after T, so a row updated at T reads "Updated just now"; a view of nothing fails the test. */
function shown(state: AreaState): Shown {
  const view = captionsAreaView(state, T + 20_000);
  if (view.kind === "none") throw new Error("the area shows nothing");
  return view;
}
type Actions = { readonly [K in keyof CaptionsAreaActions]: jest.Mock };
const actions = (): Actions => ({
  pick: jest.fn(), language: jest.fn(), name: jest.fn(), submit: jest.fn(), cancel: jest.fn(), remove: jest.fn(), reload: jest.fn(), edit: jest.fn(),
  tryAgain: jest.fn(), box: jest.fn(), tryTranslation: jest.fn(), translateAgain: jest.fn(),
});
/** The tree the area draws for a view, with stand-in actions, and the page saving only when waiting says so. */
const drawn = (view: Shown, waiting = false, on: Actions = actions()): ReactNode => captionsAreaTree(view, on, waiting);
const treeAfter = (...events: readonly Event[]): ReactNode => drawn(shown(after(...events)));

/** The tree written out in a div, as a server writes it. */
const markupOf = (node: ReactNode): string => renderToStaticMarkup(createElement("div", null, node));
/** The markup's text, tags and React's text separators left out, so lines split across elements read as they show. */
const textOf = (markup: string): string => markup.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
/** The tree's text with the selects' options left out, so the settings read as their lines. */
const textOfNode = (node: ReactNode): string => textOf(markupOf(node).replace(/<select[\s\S]*?<\/select>/g, ""));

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
function buttonNamed(tree: ReactNode, text: string): ReactElement {
  const found = ofType(tree, Button).filter((button) => textIn(button) === text);
  if (found.length !== 1) throw new Error(`${found.length} buttons read ${text}`);
  return found[0];
}
function buttonLabelled(tree: ReactNode, label: string): ReactElement {
  const found = ofType(tree, Button).filter((button) => propsOf(button)["aria-label"] === label);
  if (found.length !== 1) throw new Error(`${found.length} buttons are named ${label}`);
  return found[0];
}
/** A Button's words and look, its variant and size as button.tsx defaults them. */
const lookOf = (button: ReactElement): readonly unknown[] => [textIn(button), propsOf(button).variant ?? "primary", propsOf(button).size ?? "md"];
/** The line under a row's buttons: the row's last child. */
const rowLine = (row: ReactElement): ReactElement => childrenOf(row).slice(-1)[0];
const click = (element: ReactElement): void => (propsOf(element).onClick as () => void)();

describe("what the Captions area draws for the caption languages (board row FB-LANGS, task D6)", () => {
  it("L1 a: the settings under the title, then A1's making line and Spanish's grey waiting line with a clock, over the empty line", () => {
    const tree = treeAfter(read({ captions: [], autoCaptions: MAKING, captionLanguages: WAITING }));
    expect(textOfNode(tree)).toBe(`Captions ${settingsText(BOTH)} ${MAKING_LINE} ${WAITING_LINE} ${EMPTY_LINE} Add captions`);
    const [making, waiting] = withRole(tree, "status");
    expect([propsOf(making).className, holds(making, Loader2)]).toEqual([MAKING_LOOK, true]);
    // The waiting line is grey, as A4's no-speech line is, since nothing is happening yet (L2's notes), with the mock's clock.
    expect([textOfNode(waiting), propsOf(waiting).className, holds(waiting, Clock), holds(waiting, Loader2), holds(waiting, MicOff)])
      .toEqual([WAITING_LINE, GREY_LOOK, true, false, false]);
  });

  it("L2 a: in a list, the settings, the intro, the making line and the waiting line, then the rows (L2's notes: the lines, a note, the rows)", () => {
    expect(textOfNode(treeAfter(read({ captions: [FR], autoCaptions: MAKING, captionLanguages: WAITING })))).toBe([
      `Captions ${settingsText(BOTH)} ${INTRO} ${MAKING_LINE} ${WAITING_LINE}`, `${FR_ROW} Edit Replace Remove`, "Add another language 1 of 10 languages", AUTO_BELONGS,
    ].join(" "));
  });

  it("L2 b: the translating line with A1's spinner, then A2 a's note, then the rows", () => {
    const tree = treeAfter(
      read({ captions: [], autoCaptions: MAKING, captionLanguages: WAITING }), read({ captionLanguages: TRANSLATING, sentAt: T + 5000 }),
    );
    expect(textOfNode(tree)).toBe([
      `Captions ${settingsText(BOTH)} ${INTRO} ${TRANSLATING_LINE} ${MADE_NOTE}`, EN_AUTO_ROW, "Add another language 1 of 10 languages", AUTO_BELONGS,
    ].join(" "));
    const [translating, note] = withRole(tree, "status");
    expect([textOfNode(translating), propsOf(translating).className, classesOf(only(translating, Loader2)).includes("animate-spin")])
      .toEqual([TRANSLATING_LINE, MAKING_LOOK, true]);
    expect([textOfNode(note), holds(note, CheckCircle2)]).toEqual([MADE_NOTE, true]);
  });

  it("L3 a: the Spanish row's Translated chip in the Automatic chip's look, and L3's reminder; the translated note above the rows", () => {
    const tree = treeAfter(read({ captionLanguages: TRANSLATING }), read({ captions: [EN_AUTO, ES1], captionLanguages: MADE, sentAt: T + 5000 }));
    const [, row] = ofType(tree, "li");
    expect(textOfNode(row)).toBe(`${SPANISH_NAME} Translated es ${DOT} 642 captions ${DOT} Updated just now Edit Replace Remove ${REMINDER}`);
    const chips = ofType(tree, "span").filter((span) => ["Automatic", "Translated"].includes(textIn(span)));
    expect(chips.map((chip) => [textIn(chip), propsOf(chip).className])).toEqual([["Automatic", CHIP], ["Translated", CHIP]]);
    expect([holds(rowLine(row), Info), holds(rowLine(row), RotateCw)]).toEqual([true, false]);
    expect(withRole(tree, "status").map(textOfNode)).toEqual([TRANSLATED_NOTE]);
  });

  it("L4 a: once the English changed, L4's line and Translate again take the reminder's place, the button named for Spanish", () => {
    const tree = treeAfter(read({ captions: [EN_OWN, ES1_STALE], captionLanguages: MADE }));
    const [, row] = ofType(tree, "li");
    expect(textOfNode(row)).toBe(`${SPANISH_NAME} Translated es ${DOT} 642 captions ${DOT} Updated 10:42 am Edit Replace Remove ${STALE_LINE} Translate again`);
    const line = rowLine(row);
    expect([line.type, propsOf(line).className, holds(line, RotateCw), holds(line, Info)]).toEqual(["p", STALE_LOOK, true, false]);
    const again = buttonLabelled(tree, "Translate the Spanish captions again");
    expect([lookOf(again), propsOf(again).className, childrenOf(line).includes(again)]).toEqual([["Translate again", "outline", "sm"], "ml-1", true]);
  });

  it("Translate again hands on its language and L4 c's question, asked first only where the tutor saved the translation in the editor", () => {
    const pressed = (row: CaptionRow): readonly unknown[] => {
      const on = actions();
      click(buttonLabelled(drawn(shown(after(read({ captions: [EN_OWN, row], captionLanguages: MADE }))), false, on), "Translate the Spanish captions again"));
      return on.translateAgain.mock.calls;
    };
    expect(pressed(ES1_STALE)).toEqual([["es", null]]);
    expect(pressed(spanish(false, true, T))).toEqual([["es", {
      title: "Translate the Spanish captions again?", message: "This replaces all 642 Spanish captions, with any changes made to them in the editor.",
      confirm: "Translate again", cancel: "Keep the captions", danger: false,
    }]]);
  });

  it("while Spanish reads too long L4's line stays without Translate again, and L5's card is its title alone (U3)", () => {
    const tree = treeAfter(read({ captions: [EN_OWN, ES1_STALE], captionLanguages: TOO_LONG }));
    expect(ofType(tree, Button).filter((button) => textIn(button) === "Translate again")).toEqual([]);
    expect(textOfNode(rowLine(ofType(tree, "li")[1]))).toBe(STALE_LINE);
    expect(withRole(tree, "alert").map(textOfNode)).toEqual([FAILED_TITLE]);
  });

  it("L5 a: L5's red card with Try again above the rows, whose Try again is Spanish's translation's", () => {
    const on = actions();
    const tree = drawn(shown(after(read({ captionLanguages: FAILED_TRY }))), false, on);
    const [card] = withRole(tree, "alert");
    expect([textOfNode(card), propsOf(card).className, holds(card, AlertCircle), ofType(card, Button).map(lookOf)])
      .toEqual([`${FAILED_TITLE} Try again`, RED_CARD, true, [["Try again", "primary", "sm"]]]);
    click(buttonNamed(card, "Try again"));
    // Changed on purpose with the client review's RC-1: Try again hands on the question the card asks first, none here.
    expect([on.tryTranslation.mock.calls, on.tryAgain.mock.calls]).toEqual([[["es", null]], []]);
    const markup = markupOf(tree);
    expect(markup.indexOf('role="alert"')).toBeLessThan(markup.indexOf("<ul"));
  });

  it("L5 a's Try again hands on L4 c's question where it replaces a translation the tutor saved in the editor (RC-1)", () => {
    const pressed = (row: CaptionRow): readonly unknown[] => {
      const on = actions();
      const [card] = withRole(drawn(shown(after(read({ captions: [EN_OWN, row], captionLanguages: FAILED_TRY }))), false, on), "alert");
      click(buttonNamed(card, "Try again"));
      return on.tryTranslation.mock.calls;
    };
    expect(pressed(ES1_STALE)).toEqual([["es", null]]);
    expect(pressed(spanish(false, true, T))).toEqual([["es", {
      title: "Translate the Spanish captions again?", message: "This replaces all 642 Spanish captions, with any changes made to them in the editor.",
      confirm: "Translate again", cancel: "Keep the captions", danger: false,
    }]]);
  });

  it("beside A3's card for English, each card's Try again stays its own: English's job, Spanish's translation", () => {
    const on = actions();
    const tree = drawn(shown(after(read({ captions: [], autoCaptions: AUTO_FAILED, captionLanguages: FAILED_TRY }))), false, on);
    const [english, translation] = withRole(tree, "alert");
    expect([english, translation].map(textOfNode)).toEqual([`${MAKE_FAILED} Try again`, `${FAILED_TITLE} Try again`]);
    click(buttonNamed(english, "Try again"));
    expect([on.tryAgain.mock.calls.length, on.tryTranslation.mock.calls]).toEqual([1, []]);
    click(buttonNamed(translation, "Try again"));
    // Changed on purpose with RC-1: the card's question, none here, goes with its language.
    expect([on.tryAgain.mock.calls.length, on.tryTranslation.mock.calls]).toEqual([1, [["es", null]]]);
  });

  it("L5 b: with no try left, A3 c's line and no button; L5 c: A3's card for English, then Spanish's waiting line, over the empty line", () => {
    const [card] = withRole(treeAfter(read({ captionLanguages: FAILED_FINAL })), "alert");
    expect([textOfNode(card), ofType(card, Button)]).toEqual([`${FAILED_TITLE} ${NO_TRIES}`, []]);
    expect(textOfNode(treeAfter(read({ captions: [], autoCaptions: AUTO_FAILED, captionLanguages: WAITING }))))
      .toBe(`Captions ${settingsText(BOTH)} ${MAKE_FAILED} Try again ${WAITING_LINE} ${EMPTY_LINE} Add captions`);
  });

  it("the card a change that wasn't saved stands under the settings, above the intro and the lines, never in the area's card slot", () => {
    const refused = settingsAnswered({ kind: "refused", reason: "caption_too_many_languages" });
    const list = treeAfter(read(), TICK_ES, refused);
    expect(textOfNode(list)).toBe([`Captions ${settingsText(FROM_SOUND)} ${TOO_MANY} ${INTRO}`, EN_AUTO_ROW, "Add another language 1 of 10 languages", AUTO_BELONGS].join(" "));
    const [card] = withRole(list, "alert");
    expect([propsOf(card).className, holds(card, AlertCircle)]).toEqual([RED_CARD, true]);
    expect(textOfNode(treeAfter(read({ captions: [], autoCaptions: MAKING }), TICK_ES, refused)))
      .toBe(`Captions ${settingsText(FROM_SOUND)} ${TOO_MANY} ${MAKING_LINE} ${EMPTY_LINE} Add captions`);
    // A card with a button keeps it there: the refused Remove's stopgap for a lesson that is gone, with Reload course.
    const on = actions();
    const gone = drawn(shown(after(read(), TICK_ES, settingsAnswered({ kind: "refused", reason: "lesson_gone" }))), false, on);
    const [goneCard] = withRole(gone, "alert");
    expect(textOfNode(gone).startsWith(`Captions ${settingsText(FROM_SOUND)} ${textOfNode(goneCard)} ${INTRO}`)).toBe(true);
    click(buttonNamed(goneCard, "Reload course"));
    expect(on.reload.mock.calls.length).toBe(1);
  });

  it("an edited video: the settings over the intro, the lines and E4's line, the rows with Remove only; with no rows, the settings and the lines over A7 c's line (U6 a)", () => {
    expect(textOfNode(treeAfter(read({ captions: [FR], autoCaptions: MAKING, captionLanguages: WAITING, captionLengthMs: null }))))
      .toBe(`Captions ${settingsText(BOTH)} ${INTRO} ${MAKING_LINE} ${WAITING_LINE} ${EDITED_LINE} ${FR_ROW} Remove ${AUTO_BELONGS}`);
    expect(textOfNode(treeAfter(read({ captions: [], captionLengthMs: null, autoCaptions: NO_JOB, captionLanguages: WAITING }))))
      .toBe(`Captions ${settingsText(BOTH)} ${WAITING_LINE} ${EDITED_EMPTY}`);
    // The card a change left stands under the settings there too.
    expect(textOfNode(treeAfter(read({ captions: [], captionLengthMs: null, autoCaptions: NO_JOB }), TICK_ES,
      settingsAnswered({ kind: "refused", reason: "caption_too_many_languages" })))).toBe(`Captions ${settingsText(FROM_SOUND)} ${TOO_MANY} ${EDITED_EMPTY}`);
  });

  it("a co-tutor sees the translations' lines above the rows, never the settings nor L5's card (A9)", () => {
    const tree = treeAfter(read({ captionLanguages: WAITING, canChangeCaptions: false }));
    expect(textOfNode(tree)).toBe(`Captions ${INTRO} ${WAITING_LINE} English Automatic en ${DOT} 642 captions ${DOT} Updated just now ${LOCKED} ${AUTO_BELONGS}`);
    expect([ofType(tree, "select"), ofType(tree, "input"), ofType(tree, Button)]).toEqual([[], [], []]);
    expect(withRole(treeAfter(read({ captionLanguages: FAILED_TRY, canChangeCaptions: false })), "alert")).toEqual([]);
  });

  it("an open form hides the settings and the lines, as it hides the list (U5 a)", () => {
    const text = textOfNode(treeAfter(read({ captions: [FR], autoCaptions: MAKING, captionLanguages: WAITING }), PICKED));
    expect([text.includes("Spoken in"), text.includes(WAITING_LINE), text.includes(MAKING_LINE)]).toEqual([false, false, false]);
  });

  it("the boxes, Translate again and L5's Try again wait while the page saves and while a call of the area's own is out", () => {
    const stale = read({ captions: [EN_OWN, ES1_STALE], captionLanguages: FAILED_TRY });
    const states = (tree: ReactNode): readonly unknown[] => [
      ofType(tree, "input").map((box) => propsOf(box).disabled),
      [buttonLabelled(tree, "Translate the Spanish captions again"), buttonNamed(tree, "Try again")].map((button) => propsOf(button).disabled),
    ];
    expect([states(treeAfter(stale)), states(drawn(shown(after(stale)), true)), states(treeAfter(stale, TRANSLATE_AGAIN_ES))]).toEqual([
      [[true, false], [false, false]], [[true, true], [true, true]], [[true, true], [true, true]],
    ]);
  });

  it("draws only what the view holds: a stale line on a row with no buttons has no Translate again", () => {
    const list = shown(after(read({ captions: [EN_OWN, ES1_STALE], captionLanguages: MADE })));
    if (list.kind !== "list") throw new Error("the area shows no list");
    const tree = drawn({ kind: "locked", auto: null, rows: list.rows, moved: null, belongs: AUTO_BELONGS });
    expect([textOfNode(rowLine(ofType(tree, "li")[1])), ofType(tree, Button)]).toEqual([STALE_LINE, []]);
  });

  it("holds no width off Tailwind's scale, and draws its lines with keys", () => {
    const errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const markup = [
        read({ captions: [EN_OWN, ES1_STALE], captionLanguages: FAILED_TRY }), read({ captions: [], autoCaptions: AUTO_FAILED, captionLanguages: WAITING }),
        read({ captions: [FR], captionLengthMs: null, autoCaptions: MAKING, captionLanguages: TRANSLATING }),
      ].map((event) => markupOf(treeAfter(event))).join("");
      const classes = [...markup.matchAll(/class="([^"]*)"/g)].flatMap(([, value]) => value.split(" "));
      expect(classes.filter((value) => /(^|:)(min-|max-)?w-\[/.test(value))).toEqual([]);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });
});

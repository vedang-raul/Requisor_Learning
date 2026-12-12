// What the tutor's Captions area shows for the caption languages (board row FB-LANGS, task D4; the approved
// caption-languages mock, frames L1 to L5, approved by the product owner on 11 Dec, and the design's sections 3.2,
// 3.6, 3.7 and 6): the settings under the title, the translations' lines and cards after the automatic captions'
// line or card, a translated row's chip, reminder, stale line and Translate again, the Add form's note, and Remove's
// question. Each frame is written out as a view object, in the mock's words, never read from the modules under
// test, so a changed word fails. States are stepped as the screen will step them (task D6): the languages' events
// go to stepCaptionLanguages and the area's own to stepCaptionsArea. Without the caption languages and the marks
// every view is today's, which the exact pins in captions-area*.test.ts show, unchanged. This file is plain ASCII:
// Spanish's own name is built from its code point.
import type { SaveOutcome } from "@/lib/captions/caption-requests";
import {
  emptyCaptionsArea, stepCaptionLanguages, stepCaptionsArea,
  type AreaEvent, type AreaRead, type AreaState, type CaptionRow, type ChosenFile, type LanguageEvent, type LanguageStep, type PickTarget,
} from "@/lib/captions/captions-area";
import type { SettingsOutcome, TranslateOutcome } from "@/lib/captions/captions-area-languages";
import { captionsAreaView, type AreaView, type FormView, type RowView } from "@/lib/captions/captions-area-view";
import type { AutoCaptions, CaptionLanguages, CaptionLanguageState, CaptionLanguageTranslation } from "@/lib/uploads/types";

/** A local time: 2 pm on 8 Dec 2026, as the area's other tests take. */
const T = new Date(2026, 11, 8, 14, 0, 0).getTime();
const at = (hours: number, minutes = 0, day = 8): number => new Date(2026, 11, day, hours, minutes).getTime();
const iso = (time: number): string => new Date(time).toISOString();
const ASSET = "0b9f6c1e-8a1d-4c39-9a51-3f0e2d7c6b5a";
const LENGTH_MS = 2_538_347;
// Spanish's own name, the name learners see (Q2), its one letter outside ASCII built from its code point.
const SPANISH_NAME = `Espa${String.fromCharCode(0xf1)}ol`;
const R1 = "00aa11bb22cc33dd";
const R2 = "44ee55ff66007788";

// The caption languages' words, under the frame that draws each.
const SPOKEN_LOCKED = "Can't be unticked: it's the spoken language."; // L1
const FROM_SOUND = "English captions are made from the video's sound."; // L1 c
const TRANSLATED_FROM = "Spanish captions are translated from the English ones."; // alone in L3's notes
const BOTH = "English captions are made from the video's sound. Spanish captions are translated from the English ones."; // L1 a
const WAITING_LINE = "Spanish captions will be translated once the English captions are made."; // L1 a, L2 a, L5 c
const TRANSLATING_LINE = "Spanish captions are being translated from the English ones."; // L2 b, L4 b
const SPANISH_FORM_NOTE = "Spanish captions will be translated automatically. Yours will be used instead."; // L2's notes
const TRANSLATED = "Translated"; // L3 a's chip
const REMINDER = "Translated by machine from the English captions, so names and terms can be wrong. Check them in the editor."; // L3 a
const TRANSLATED_NOTE = "Spanish captions translated: 642 captions."; // L3 a
const TICK_AGAIN = "To bring them back, tick Spanish again."; // L3 b
const STALE_LINE = "The English captions have changed since these were translated."; // L4 a
const FAILED_TITLE = "Couldn't translate the Spanish captions."; // L5
// The words the mock reuses from the approved captions and automatic-captions mocks.
const MAKING_LINE = "English captions are being made from the video's sound. This can take several minutes."; // A1
const AUTO_FORM_NOTE = "Automatic English captions are being made. Yours will be used instead."; // A1 c
const MAKE_FAILED = "Couldn't make the English captions."; // A3 a
const NO_TRIES = "No tries are left for today. Try again tomorrow, or add your own .vtt or .srt file."; // A3 c, L5 b
const NO_TRIES_EDITED = "No tries are left for today. Try again tomorrow."; // A3 c on an edited video (S3)
const AUTOMATIC = "Automatic"; // A2's chip
const NUDGE = "Made from the video's sound, so names and terms can be wrong. Check them in the editor."; // A2
const MADE_NOTE = "English captions made automatically: 642 captions."; // A2 a
const AUTO_BELONGS = "Captions belong to this video. If you replace the video, the new one starts without these captions."; // A8 b
const EDITED_EMPTY = "Captions can't be uploaded to an edited video."; // A7 c
const TOO_MANY = ["This video already has captions in 10 languages.", "That's the most it can have. Remove one to add another."]; // C4 h
const CHECK_CONNECTION = ["Check your connection and try again."]; // C4 m's line alone, as a refused Remove's card has it
// Remove's sentences (C5 a; A8 c and d).
const FIRST = "Learners who open the lesson from now on won't see them.";
const AGAIN = "To bring them back, upload the file again.";
const NOT_AGAIN = "Automatic captions won't be made for this video again.";
const NOT_REPLACED = "Automatic captions won't take their place.";

// The rows as the status route lists them: English made by Transcribe, and English the tutor then saved in the editor
// (L4 a); Spanish by class (design 3.2), and the tutor's own; French and Spanish (Latin America), the tutor's own.
const EN_AUTO: CaptionRow = { language: "en", label: "English", cueCount: 642, updatedAt: iso(T), source: "transcribe", revision: "0123456789abcdef" };
const EN_OWN: CaptionRow = { ...EN_AUTO, source: "upload" };
/** Spanish translated by machine: class 1, stored as Transcribe's; class 2 once the tutor saved it in the editor, stored as an upload. */
const spanish = (machine: boolean, stale: boolean, updatedAt: number = T): CaptionRow => ({
  language: "es", label: SPANISH_NAME, cueCount: 642, updatedAt: iso(updatedAt), source: machine ? "transcribe" : "upload", revision: R1,
  translation: { from: "en", machine, stale },
});
const ES1 = spanish(true, false);
const ES2 = spanish(false, false);
// L4: Spanish translated at 10:42, before the English changed.
const ES1_STALE = spanish(true, true, at(10, 42));
const ES2_STALE = spanish(false, true, at(10, 42));
const ES_OWN: CaptionRow = { language: "es", label: "Spanish", cueCount: 700, updatedAt: iso(T), source: "upload", revision: R2 };
const ES_419: CaptionRow = { language: "es-419", label: "Spanish (Latin America)", cueCount: 700, updatedAt: iso(T), source: "upload", revision: R2 };
const FR: CaptionRow = { language: "fr", label: "French", cueCount: 798, updatedAt: iso(at(9, 0, 3)), source: "upload", revision: "8899aabbccddeeff" };

/** Spanish's entry as the route words it (design 3.6): due while it is under way or will start by itself. */
const entry = (state: CaptionLanguageState, over: Partial<CaptionLanguageTranslation> = {}): CaptionLanguageTranslation =>
  ({ language: "es", state, due: state === "waiting" || state === "translating", canTryAgain: false, noTries: false, ...over });
/** English spoken and ticked, with Spanish ticked by its entry, or English alone (L1 c). */
const languages = (spanishEntry: CaptionLanguageTranslation | null, over: Partial<CaptionLanguages> = {}): CaptionLanguages => ({
  spoken: "en", ticked: spanishEntry === null ? ["en"] : ["en", "es"], fromSound: true, canChangeSpoken: false,
  translations: spanishEntry === null ? [] : [spanishEntry], ...over,
});
const ENGLISH_ONLY = languages(null); // L1 c
const WAITING = languages(entry("waiting")); // L1 a, L2 a, L5 c
const TRANSLATING = languages(entry("translating")); // L2 b, L4 b
const MADE = languages(entry("none")); // L3 a, L4 a; a full video and no speech read the same (rules 2 and 6)
const FAILED_TRY = languages(entry("failed", { canTryAgain: true })); // L5 a
const FAILED_FINAL = languages(entry("failed", { noTries: true })); // L5 b, a standing failure
const CAPPED = languages(entry("failed", { noTries: true, due: true })); // L5 b for a due start a cap holds back (rule 4, U2)
const TOO_LONG = languages(entry("failed")); // U3 a

const MAKING: AutoCaptions = { state: "making", language: "en", canTryAgain: false };
const AUTO_MADE: AutoCaptions = { ...MAKING, state: "made" };
const NO_SPEECH: AutoCaptions = { ...MAKING, state: "no_speech" };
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
const ADD: PickTarget = { mode: "add" };
const picked = (browserLanguage: string): AreaEvent => ({ type: "picked", target: ADD, file: FILE, browserLanguage });
const language = (code: string): AreaEvent => ({ type: "language", code });
const SUBMIT: AreaEvent = { type: "submit" };
const removeOf = (code: string): AreaEvent => ({ type: "remove", language: code });
const saveAnswered = (id: number, outcome: SaveOutcome): AreaEvent => ({ type: "save_answered", id, outcome, at: T + 1000 });
const tick = (code: string): LanguageEvent => ({ type: "tick", language: code });
const untick = (code: string): LanguageEvent => ({ type: "untick", language: code });
const TRANSLATE_AGAIN_ES: LanguageEvent = { type: "translate", language: "es", button: "translate_again" };
const settingsAnswered = (id: number, outcome: SettingsOutcome): LanguageEvent => ({ type: "settings_answered", id, outcome, at: T + 1000 });
const translateAnswered = (id: number, outcome: TranslateOutcome): LanguageEvent => ({ type: "translate_answered", id, outcome, at: T + 1000 });

type Event = AreaEvent | LanguageEvent;
const LANGUAGE_EVENTS: ReadonlySet<string> = new Set(["tick", "untick", "translate", "settings_answered", "translate_answered"]);
/** Hands each event to its step, as the screen will: the languages' to stepCaptionLanguages, the area's own to stepCaptionsArea. */
const step = (state: AreaState, event: Event): LanguageStep =>
  (LANGUAGE_EVENTS.has(event.type) ? stepCaptionLanguages(state, event as LanguageEvent) : stepCaptionsArea(state, event as AreaEvent));
const from = (state: AreaState, ...events: readonly Event[]): AreaState => events.reduce((now, event) => step(now, event).state, state);
const after = (...events: readonly Event[]): AreaState => from(emptyCaptionsArea(), ...events);
/** The view 20 seconds after T, so a row updated at T reads "Updated just now". */
const view = (state: AreaState): AreaView => captionsAreaView(state, T + 20_000);
const viewAfter = (over: Partial<AreaRead>): AreaView => view(after(read(over)));

type Shown<K extends AreaView["kind"]> = Extract<AreaView, { readonly kind: K }>;
function shown<K extends AreaView["kind"]>(state: AreaState, kind: K): Shown<K> {
  const drawn = view(state);
  if (drawn.kind !== kind) throw new Error(`the area shows ${drawn.kind}, not ${kind}`);
  return drawn as Shown<K>;
}
const formOf = (state: AreaState): FormView => shown(state, "form").form;
/** The translations' lines and cards a read gives, or the kind of a view that has none. */
const linesOf = (part: CaptionLanguages, captions: readonly CaptionRow[] = [EN_AUTO], over: Partial<AreaRead> = {}): unknown => {
  const drawn = viewAfter({ captions, captionLanguages: part, ...over });
  return "translations" in drawn ? drawn.translations : drawn.kind;
};
/** The Spanish row a read gives. */
const spanishRow = (captions: readonly CaptionRow[], part: CaptionLanguages | undefined, over: Partial<AreaRead> = {}): RowView | undefined => {
  const drawn = viewAfter({ captions, captionLanguages: part, ...over });
  return "rows" in drawn ? drawn.rows.find((row) => row.language === "es") : undefined;
};

/** Freezes a value and everything it holds, so a view that changed its input would throw. */
function frozen<V>(value: V): V {
  if (typeof value !== "object" || value === null) return value;
  Object.values(value).forEach((inner) => frozen(inner));
  return Object.freeze(value);
}

const question = (sentence: string, message: string): Readonly<Record<string, unknown>> =>
  ({ title: `Remove the ${sentence} captions?`, message, confirm: "Remove captions", cancel: "Keep the captions", danger: true });
/** L3 b's question, on a translated row's Remove and on its box's untick. */
const L3_B = question("Spanish", `${FIRST} ${TICK_AGAIN}`);
/** L4 c's question, asked before Translate again replaces a translation the tutor saved in the editor. */
const L4_C = {
  title: "Translate the Spanish captions again?", message: "This replaces all 642 Spanish captions, with any changes made to them in the editor.",
  confirm: "Translate again", cancel: "Keep the captions", danger: false,
};
// L4 a's line in the reminder's place: with Translate again, which asks L4 c's question first on a translation the tutor saved
// in the editor, or with no button while Spanish reads too long (U3).
const TRANSLATE_AGAIN = { label: "Translate again", name: "Translate the Spanish captions again", question: null };
const STALE = { line: STALE_LINE, button: TRANSLATE_AGAIN };
const STALE_ASKS = { line: STALE_LINE, button: { ...TRANSLATE_AGAIN, question: L4_C } };
const STALE_NO_BUTTON = { line: STALE_LINE, button: null };

/** A row as the list draws it (C3): the name learners see in bold, and its sentences and labels by the list's name. */
const rowView = (
  row: CaptionRow, sentence: string, count: string, updated: string, over: Readonly<Record<string, unknown>> = {},
): Readonly<Record<string, unknown>> => ({
  language: row.language, name: row.label, count, updated, chip: null, nudge: null,
  labels: { edit: `Edit the ${sentence} captions`, replace: `Replace the ${sentence} captions`, remove: `Remove the ${sentence} captions` },
  edit: { label: "Edit", name: `Edit the ${sentence} captions` }, question: question(sentence, `${FIRST} ${AGAIN}`), ...over,
});
const EN_AUTO_VIEW = rowView(EN_AUTO, "English", "642 captions", "Updated just now", {
  chip: AUTOMATIC, nudge: NUDGE, question: question("English", `${FIRST} ${NOT_AGAIN}`),
});
// The tutor's own English beside the job that made English: no chip or nudge (A2 b), and A8 d's question.
const EN_OWN_VIEW = rowView(EN_OWN, "English", "642 captions", "Updated just now", { question: question("English", `${FIRST} ${AGAIN} ${NOT_REPLACED}`) });
const FR_VIEW = rowView(FR, "French", "798 captions", "Updated Dec 3");
/** Spanish translated by machine, as L3 a draws it: its chip, the reminder, and L3 b's question. */
const ES1_VIEW = rowView(ES1, "Spanish", "642 captions", "Updated just now", { chip: TRANSLATED, nudge: REMINDER, question: L3_B });
/** Spanish translated at 10:42 (L4), bare but for L3 b's question, and what over adds. */
const esAt1042 = (over: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> =>
  rowView(ES1_STALE, "Spanish", "642 captions", "Updated 10:42 am", { question: L3_B, ...over });

// The settings as L1 draws them: Spoken in, greyed until a tutor may change it (U18 a), the two boxes, the line under them,
// and the card slot under the settings.
const SPOKEN = { value: "en", options: [{ code: "en", name: "English" }, { code: "es", name: "Spanish" }], disabled: true };
const ENGLISH_BOX = { code: "en", name: "English", checked: true, disabled: true, hint: SPOKEN_LOCKED, question: null };
const settings = (line: string | null, spanishTicked = true, asks: unknown = null, card: unknown = null): Readonly<Record<string, unknown>> => ({
  spoken: SPOKEN, boxes: [ENGLISH_BOX, { code: "es", name: "Spanish", checked: spanishTicked, disabled: false, hint: null, question: asks }], line, card,
});

const WAITING_VIEW = { kind: "waiting", language: "es", line: WAITING_LINE };
const TRANSLATING_VIEW = { kind: "translating", language: "es", line: TRANSLATING_LINE };
// L5's card and the question its Try again asks first: L4 c's where it replaces a translation the tutor saved in the editor, else
// null. The key came with the client review's RC-1, so every card pin here gained question: null on purpose.
const l5 = (lines: readonly string[], actions: readonly string[] = [], asks: unknown = null): Readonly<Record<string, unknown>> =>
  ({ kind: "card", language: "es", card: { tone: "red", lock: false, lines, actions, target: null }, question: asks });
const L5_A = l5([FAILED_TITLE], ["try_again"]);
const L5_A_ASKS = l5([FAILED_TITLE], ["try_again"], L4_C);
const L5_B = l5([FAILED_TITLE, NO_TRIES]);
const L5_B_EDITED = l5([FAILED_TITLE, NO_TRIES_EDITED]);
const L5_TITLE = l5([FAILED_TITLE]); // U3 a
const MAKING_VIEW = { kind: "making", line: MAKING_LINE };
const TRY_CARD = { kind: "card", card: { tone: "red", lock: false, lines: [MAKE_FAILED], actions: ["try_again"], target: null } };
const C4_H = { tone: "red", lock: false, lines: TOO_MANY, actions: [], target: null };
const C4_M_LINE = { tone: "red", lock: false, lines: CHECK_CONNECTION, actions: [], target: null };

describe("the frames, as view objects (L1 to L5)", () => {
  it("L1 a: a new video's empty area: the settings, A1's making line, then Spanish's waiting line", () => {
    expect(viewAfter({ captions: [], autoCaptions: MAKING, captionLanguages: WAITING })).toEqual({
      kind: "empty", card: null, auto: MAKING_VIEW, busy: false, languages: settings(BOTH), translations: [WAITING_VIEW],
    });
  });

  it("L1 c: captions first made before translation was switched on: only English ticked, and the line's first sentence alone", () => {
    const list = shown(after(read({ captionLanguages: ENGLISH_ONLY })), "list");
    expect([list.languages, list.translations]).toEqual([settings(FROM_SOUND, false), []]);
  });

  it("L2 a: English being made and Spanish waiting, over the tutor's own French", () => {
    expect(viewAfter({ captions: [FR], autoCaptions: MAKING, captionLanguages: WAITING })).toEqual({
      kind: "list", notice: null, auto: MAKING_VIEW, rows: [FR_VIEW], canAdd: true, countLine: "1 of 10 languages", belongs: AUTO_BELONGS, busy: false,
      languages: settings(BOTH), translations: [WAITING_VIEW],
    });
  });

  it("L2 b: English made and Spanish being translated, under A2 a's note", () => {
    const made = after(read({ captions: [], autoCaptions: MAKING, captionLanguages: WAITING }), read({ captionLanguages: TRANSLATING, sentAt: T + 5000 }));
    expect(view(made)).toEqual({
      kind: "list", notice: { kind: "saved", lines: [MADE_NOTE] }, auto: null, rows: [EN_AUTO_VIEW], canAdd: true, countLine: "1 of 10 languages",
      belongs: AUTO_BELONGS, busy: false, languages: settings(BOTH), translations: [TRANSLATING_VIEW],
    });
  });

  it("L3 a: Spanish just translated: its row has the Translated chip and the reminder, under the note", () => {
    const translated = after(read({ captionLanguages: TRANSLATING }), read({ captions: [EN_AUTO, ES1], captionLanguages: MADE, sentAt: T + 5000 }));
    expect(view(translated)).toEqual({
      kind: "list", notice: { kind: "saved", lines: [TRANSLATED_NOTE] }, auto: null, rows: [EN_AUTO_VIEW, ES1_VIEW], canAdd: true,
      countLine: "2 of 10 languages", belongs: AUTO_BELONGS, busy: false, languages: settings(BOTH, true, L3_B), translations: [],
    });
  });

  it("L3 b: Spanish made by machine, or saved from it in the editor, asks C5 a's question ending tick Spanish again, on Remove and on its box (Q5)", () => {
    expect(L3_B).toEqual({
      title: "Remove the Spanish captions?", message: "Learners who open the lesson from now on won't see them. To bring them back, tick Spanish again.",
      confirm: "Remove captions", cancel: "Keep the captions", danger: true,
    });
    for (const row of [ES1, ES2, ES1_STALE, ES2_STALE]) {
      const list = shown(after(read({ captions: [EN_AUTO, row], captionLanguages: MADE })), "list");
      expect([list.rows[1].question, list.languages?.boxes.map((box) => box.question)]).toEqual([L3_B, [null, L3_B]]);
    }
  });

  it("L4 a: once the English changed, L4's line and Translate again take the reminder's place", () => {
    const list = shown(after(read({ captions: [EN_OWN, ES1_STALE], captionLanguages: MADE })), "list");
    expect([list.rows, list.translations]).toEqual([[EN_OWN_VIEW, esAt1042({ chip: TRANSLATED, stale: STALE })], []]);
  });

  it("L4 b: right after Translate again: the translating line, and the row's chip and reminder, until a read shows the new file", () => {
    const pressed = step(after(read({ captions: [EN_OWN, ES1_STALE], captionLanguages: MADE })), TRANSLATE_AGAIN_ES);
    expect([pressed.call, shown(pressed.state, "list").busy]).toEqual([{ id: 1, kind: "translate", language: "es", revision: R1 }, true]);
    const started = from(pressed.state, translateAnswered(1, { kind: "translating", translation: entry("translating") }));
    expect(view(started)).toEqual({
      kind: "list", notice: null, auto: null, rows: [EN_OWN_VIEW, esAt1042({ chip: TRANSLATED, nudge: REMINDER })], canAdd: true,
      countLine: "2 of 10 languages", belongs: AUTO_BELONGS, busy: false, languages: settings(BOTH, true, L3_B), translations: [TRANSLATING_VIEW],
    });
    // A read that says Spanish is being translated draws the same.
    expect(viewAfter({ captions: [EN_OWN, ES1_STALE], captionLanguages: TRANSLATING })).toEqual(view(started));
  });

  it("L4 c: on a translation the tutor saved in the editor, which has no chip and no reminder, Translate again asks first", () => {
    expect(spanishRow([EN_OWN, ES2_STALE], MADE)).toEqual(esAt1042({ stale: STALE_ASKS }));
  });

  it("L5 a: a translation that failed with a try left: L5's card with Try again, above the list", () => {
    expect(viewAfter({ captionLanguages: FAILED_TRY })).toEqual({
      kind: "list", notice: null, auto: null, rows: [EN_AUTO_VIEW], canAdd: true, countLine: "1 of 10 languages", belongs: AUTO_BELONGS, busy: false,
      languages: settings(BOTH), translations: [L5_A],
    });
  });

  it("L5 b: with no tries left, L5's card says so in A3 c's words", () => {
    expect(viewAfter({ captionLanguages: FAILED_FINAL })).toEqual({
      kind: "list", notice: null, auto: null, rows: [EN_AUTO_VIEW], canAdd: true, countLine: "1 of 10 languages", belongs: AUTO_BELONGS, busy: false,
      languages: settings(BOTH), translations: [L5_B],
    });
  });

  it("L5 c: English couldn't be made: A3's card, then Spanish's waiting line, over the empty area", () => {
    expect(viewAfter({ captions: [], autoCaptions: AUTO_FAILED, captionLanguages: WAITING })).toEqual({
      kind: "empty", card: null, auto: TRY_CARD, busy: false, languages: settings(BOTH), translations: [WAITING_VIEW],
    });
  });
});

describe("the line under the boxes (L1's notes, L3's notes, U21 a, U22 a)", () => {
  it("is both sentences, the first alone with only English ticked, the second alone when English isn't made from the sound, or none", () => {
    const lineOf = (part: CaptionLanguages): unknown => shown(after(read({ captionLanguages: part })), "list").languages?.line;
    // fromSound is false once the automatic English was removed (L3's notes), and after no speech was found (U22 a).
    expect([lineOf(MADE), lineOf(ENGLISH_ONLY), lineOf({ ...MADE, fromSound: false }), lineOf({ ...ENGLISH_ONLY, fromSound: false })])
      .toEqual([BOTH, FROM_SOUND, TRANSLATED_FROM, null]);
  });

  it("a change moves its box at once, while the line and the lines below it change once it is saved (L1's note)", () => {
    const ticking = shown(step(after(read()), tick("es")).state, "list");
    expect([ticking.busy, ticking.languages, ticking.translations]).toEqual([true, settings(FROM_SOUND), []]);
    const ticked = shown(after(read(), tick("es"), settingsAnswered(1, { kind: "saved", captionLanguages: TRANSLATING })), "list");
    expect([ticked.busy, ticked.languages, ticked.translations]).toEqual([false, settings(BOTH), [TRANSLATING_VIEW]]);
    // Spanish unticked while it waits for English.
    const waiting = after(read({ captions: [FR], autoCaptions: MAKING, captionLanguages: WAITING }));
    const unticking = shown(step(waiting, untick("es")).state, "list");
    expect([unticking.languages, unticking.translations]).toEqual([settings(BOTH, false), [WAITING_VIEW]]);
    const unticked = shown(from(waiting, untick("es"), settingsAnswered(1, { kind: "saved", captionLanguages: ENGLISH_ONLY })), "list");
    expect([unticked.languages, unticked.translations]).toEqual([settings(FROM_SOUND, false), []]);
  });
});

describe("the settings (L1; design 3.7)", () => {
  it("show on the empty, list, edited and edited-empty views to those who may change captions; never over an open form (U5 a) nor to a co-tutor (A9)", () => {
    const settingsOf = (drawn: AreaView): unknown => [drawn.kind, "languages" in drawn ? drawn.languages : null];
    expect([
      viewAfter({ captions: [], autoCaptions: MAKING, captionLanguages: WAITING }),
      viewAfter({ captions: [FR], autoCaptions: MAKING, captionLanguages: WAITING }),
      // The settings still work on an edited video (L3's notes).
      viewAfter({ captions: [FR], autoCaptions: MAKING, captionLanguages: WAITING, captionLengthMs: null }),
      viewAfter({ captions: [], autoCaptions: MAKING, captionLanguages: WAITING, captionLengthMs: null }),
    ].map(settingsOf)).toEqual([["empty", settings(BOTH)], ["list", settings(BOTH)], ["edited", settings(BOTH)], ["edited_empty", settings(BOTH)]]);
    expect(Object.keys(view(after(read({ captions: [FR], autoCaptions: MAKING, captionLanguages: WAITING }), picked("de-DE"))))).toEqual(["kind", "card", "form"]);
    const coTutor = viewAfter({ captions: [FR], autoCaptions: MAKING, captionLanguages: WAITING, canChangeCaptions: false });
    expect([coTutor.kind, "languages" in coTutor]).toEqual(["locked", false]);
  });

  it("an edited video with no rows and nothing being made shows the settings, and the waiting line when one applies, over A7 c's line (U6 a)", () => {
    expect(viewAfter({ captions: [], captionLengthMs: null, autoCaptions: NO_JOB, captionLanguages: WAITING })).toEqual({
      kind: "edited_empty", card: null, auto: null, line: EDITED_EMPTY, busy: false, languages: settings(BOTH), translations: [WAITING_VIEW],
    });
    // After no speech Spanish's line goes (L5's notes), and the no-speech line stays out, as on an edited video with no rows today (Q6 a).
    expect(viewAfter({ captions: [], captionLengthMs: null, autoCaptions: NO_SPEECH, captionLanguages: { ...MADE, fromSound: false } })).toEqual({
      kind: "edited_empty", card: null, auto: null, line: EDITED_EMPTY, busy: false, languages: settings(TRANSLATED_FROM), translations: [],
    });
    // Without the caption languages, nothing, as today.
    expect(viewAfter({ captions: [], captionLengthMs: null, autoCaptions: NO_JOB, captionLanguages: undefined })).toEqual({ kind: "none" });
  });

  it("Spoken in is greyed while the spoken language can't be changed (U18 a), and offers English and Spanish (L1 b)", () => {
    expect(shown(after(read()), "list").languages?.spoken).toEqual(SPOKEN);
    expect(shown(after(read({ captionLanguages: { ...ENGLISH_ONLY, canChangeSpoken: true } })), "list").languages?.spoken).toEqual({ ...SPOKEN, disabled: false });
  });

  it("an untick asks L3 b's question first only where it removes captions made by machine (design 3.3)", () => {
    const questions = (captions: readonly CaptionRow[], part: CaptionLanguages): unknown =>
      shown(after(read({ captions, captionLanguages: part })), "list").languages?.boxes.map((box) => box.question);
    expect([
      questions([EN_AUTO, ES1], MADE), questions([EN_AUTO, ES2_STALE], MADE),
      // The tutor's own Spanish is kept by an untick, and with no file there is nothing to remove; an unticked box ticks.
      questions([EN_AUTO, ES_OWN], MADE), questions([EN_AUTO], TRANSLATING), questions([EN_AUTO, ES1], ENGLISH_ONLY),
    ]).toEqual([[null, L3_B], [null, L3_B], [null, null], [null, null], [null, null]]);
  });

  it("a change that isn't saved puts its box back, with its card under the settings, never in the area's card slot", () => {
    const refused = (over: Partial<AreaRead>): AreaState =>
      after(read(over), tick("es"), settingsAnswered(1, { kind: "refused", reason: "caption_too_many_languages" }));
    const list = shown(refused({}), "list");
    expect([list.notice, list.languages]).toEqual([null, settings(FROM_SOUND, false, null, C4_H)]);
    expect(view(refused({ captions: [], autoCaptions: MAKING }))).toEqual({
      kind: "empty", card: null, auto: MAKING_VIEW, busy: false, languages: settings(FROM_SOUND, false, null, C4_H), translations: [],
    });
    const edited = shown(refused({ captionLengthMs: null }), "edited");
    const editedEmpty = shown(refused({ captions: [], autoCaptions: MAKING, captionLengthMs: null }), "edited_empty");
    expect([edited.notice, edited.languages?.card, editedEmpty.card, editedEmpty.languages?.card]).toEqual([null, C4_H, null, C4_H]);
    // A change that fails: C4 m's line alone, as a refused Remove's card has it (L1's note).
    expect(shown(after(read(), tick("es"), settingsAnswered(1, { kind: "failed" })), "list").languages?.card).toEqual(C4_M_LINE);
    // Once a read comes without the caption languages (translation switched off), the settings go, and their card with them.
    const switchedOff = shown(from(refused({}), read({ captionLanguages: undefined, sentAt: T + 5000 })), "list");
    expect([switchedOff.notice, "languages" in switchedOff]).toEqual([null, false]);
    // A card the area's own calls leave stays where it is drawn now, above the list.
    const removeFailed = shown(after(read({ captions: [EN_AUTO, FR] }), removeOf("fr"), { type: "remove_answered", id: 1, outcome: { kind: "failed" }, at: T + 1000 }), "list");
    expect([removeFailed.notice, removeFailed.languages?.card]).toEqual([{ kind: "card", card: C4_M_LINE }, null]);
  });
});

describe("the translations' lines and cards (L1, L2, L5; design 3.6 and 3.7)", () => {
  it("waiting and translating draw their lines, failed draws L5's card as A3's is picked, and none draws nothing", () => {
    expect([WAITING, TRANSLATING, FAILED_TRY, FAILED_FINAL, CAPPED, TOO_LONG, MADE, ENGLISH_ONLY].map((part) => linesOf(part)))
      .toEqual([[WAITING_VIEW], [TRANSLATING_VIEW], [L5_A], [L5_B], [L5_B], [L5_TITLE], [], []]);
  });

  it("each line and card goes once the tutor's own file shows in its language; a translated row keeps them (L2's notes, L4 b, L4's note)", () => {
    expect([WAITING, TRANSLATING, FAILED_TRY, FAILED_FINAL].map((part) => linesOf(part, [EN_AUTO, ES_OWN]))).toEqual([[], [], [], []]);
    // Changed on purpose with RC-1: beside a translation the tutor saved in the editor, L5 a's Try again asks L4 c's question first.
    expect([linesOf(TRANSLATING, [EN_AUTO, ES1_STALE]), linesOf(FAILED_TRY, [EN_AUTO, ES2_STALE])]).toEqual([[TRANSLATING_VIEW], [L5_A_ASKS]]);
    // Spanish (Latin America) is another language (U12 a): Spanish's line stays.
    expect(linesOf(TRANSLATING, [EN_AUTO, ES_419])).toEqual([TRANSLATING_VIEW]);
    // The tutor's own Spanish saved from the Add form while Spanish waits: the line goes with the answer, as English's does (A5).
    const form = after(read({ captions: [FR], autoCaptions: MAKING, captionLanguages: WAITING }), picked("es-ES"));
    const own: SaveOutcome = { kind: "saved", language: "es", label: "Spanish", cueCount: 812, leftOutAfterEnd: 0, leftOutNoLength: 0, revision: R2 };
    expect(shown(from(form, SUBMIT, saveAnswered(1, own)), "list").translations).toEqual([]);
  });

  it("L5 b for a due start a cap holds back (U2); on an edited video A3 c's line in S3's form, and Try again where no file is replaced", () => {
    const edited = { captionLengthMs: null };
    expect([FAILED_FINAL, CAPPED, FAILED_TRY, TOO_LONG].map((part) => linesOf(part, [EN_AUTO], edited))).toEqual([[L5_B_EDITED], [L5_B_EDITED], [L5_A], [L5_TITLE]]);
  });

  // The client review's RC-1: after a failed Translate again, L5 a's Try again sends the row's own request (D3), which replaces a
  // translation the tutor saved in the editor just as Translate again does, so it asks L4 c's question first too (L4's notes:
  // nothing overwrites the tutor's own fixes without asking).
  it("L5 a's Try again asks L4 c's question first where it replaces a translation saved in the editor, and nowhere else", () => {
    expect([linesOf(FAILED_TRY, [EN_OWN, ES2_STALE]), linesOf(FAILED_TRY, [EN_OWN, ES1_STALE]), linesOf(FAILED_TRY)]).toEqual([[L5_A_ASKS], [L5_A], [L5_A]]);
    // A card with no Try again asks nothing: L5 b's, the title alone, and a failed Translate again's on an edited video (U7 a).
    expect([FAILED_FINAL, TOO_LONG].map((part) => linesOf(part, [EN_OWN, ES2_STALE]))).toEqual([[L5_B], [L5_TITLE]]);
    expect(linesOf(FAILED_TRY, [EN_OWN, ES2_STALE], { captionLengthMs: null })).toEqual([L5_TITLE]);
  });

  it("on an edited video a failed Translate again's card is its title alone, since a translated row there has Remove only (U7 a)", () => {
    expect([FAILED_TRY, FAILED_FINAL, TOO_LONG].map((part) => linesOf(part, [EN_AUTO, ES1_STALE], { captionLengthMs: null })))
      .toEqual([[L5_TITLE], [L5_TITLE], [L5_TITLE]]);
  });

  it("L5's card is for whoever may change captions, the uploader and the admins alike, and a co-tutor sees the lines alone (L5's notes, A9)", () => {
    // The server says who may change captions: canChangeCaptions is true for a university admin as for the uploader.
    expect(linesOf(FAILED_TRY)).toEqual([L5_A]);
    const coTutor = { canChangeCaptions: false };
    expect([WAITING, TRANSLATING, FAILED_TRY, FAILED_FINAL, TOO_LONG].map((part) => linesOf(part, [EN_AUTO], coTutor)))
      .toEqual([[WAITING_VIEW], [TRANSLATING_VIEW], [], [], []]);
    expect(viewAfter({ captionLanguages: WAITING, canChangeCaptions: false })).toEqual({
      kind: "locked", auto: null, rows: [{ ...EN_AUTO_VIEW, nudge: null, edit: null }], moved: null, belongs: AUTO_BELONGS, translations: [WAITING_VIEW],
    });
    // With no rows a co-tutor sees nothing, as today (A9).
    expect(viewAfter({ captions: [], autoCaptions: MAKING, captionLanguages: WAITING, canChangeCaptions: false })).toEqual({ kind: "none" });
  });
});

describe("a translated row (design 3.2; L3, L4)", () => {
  const marksOf = (captions: readonly CaptionRow[], over: Partial<AreaRead> = {}): unknown => {
    const drawn = viewAfter({ captions, captionLanguages: MADE, ...over });
    return "rows" in drawn ? drawn.rows.map((row) => [row.chip, row.nudge]) : drawn.kind;
  };

  it("a machine translation's chip is Translated, read from its mark before its source; one saved in the editor has no chip and no reminder", () => {
    expect([marksOf([EN_AUTO, ES1]), marksOf([EN_AUTO, ES2]), marksOf([EN_AUTO, ES_OWN])]).toEqual([
      [[AUTOMATIC, NUDGE], [TRANSLATED, REMINDER]], [[AUTOMATIC, NUDGE], [null, null]], [[AUTOMATIC, NUDGE], [null, null]],
    ]);
  });

  it("the reminder shows only where Edit does: not on an edited video, nor to a co-tutor, while the chip stays (L3's notes, A9)", () => {
    expect([marksOf([EN_AUTO, ES1], { captionLengthMs: null }), marksOf([EN_AUTO, ES1], { canChangeCaptions: false })])
      .toEqual([[[AUTOMATIC, null], [TRANSLATED, null]], [[AUTOMATIC, null], [TRANSLATED, null]]]);
  });

  it("while Spanish reads too long, Translate again is hidden and L4's line stays (U3); with no tries left, and beside L5 a's card, it stays (U4 a)", () => {
    expect(spanishRow([EN_OWN, ES1_STALE], TOO_LONG)).toEqual(esAt1042({ chip: TRANSLATED, stale: STALE_NO_BUTTON }));
    expect([FAILED_FINAL, FAILED_TRY].map((part) => spanishRow([EN_OWN, ES1_STALE], part)?.stale)).toEqual([STALE, STALE]);
  });

  it("during Translate again a machine translation keeps its chip and reminder (L4 b), and one saved in the editor is bare, under the translating line", () => {
    expect(spanishRow([EN_OWN, ES1_STALE], TRANSLATING)).toEqual(esAt1042({ chip: TRANSLATED, nudge: REMINDER }));
    expect([spanishRow([EN_OWN, ES2_STALE], TRANSLATING), linesOf(TRANSLATING, [EN_OWN, ES2_STALE])]).toEqual([esAt1042({}), [TRANSLATING_VIEW]]);
  });

  it("an edited video's translated row has no stale line and no Translate again, its rows having Remove only (U7 a)", () => {
    expect(spanishRow([EN_OWN, ES1_STALE], MADE, { captionLengthMs: null })).toEqual(esAt1042({ chip: TRANSLATED, edit: null }));
  });

  it("while translation is off (marks with no caption languages), a translation keeps its chip and reminder, has no Translate again, and Remove asks C5 a's first sentence alone (U1)", () => {
    expect([spanishRow([EN_OWN, ES1_STALE], undefined), spanishRow([EN_OWN, ES2_STALE], undefined)]).toEqual([
      esAt1042({ chip: TRANSLATED, nudge: REMINDER, question: question("Spanish", FIRST) }), esAt1042({ question: question("Spanish", FIRST) }),
    ]);
    const drawn = viewAfter({ captions: [EN_OWN, ES1_STALE], captionLanguages: undefined });
    expect(["languages" in drawn, "translations" in drawn]).toEqual([false, false]);
  });

  it("while the caption languages show, Remove ends tick Spanish again for a translation, keeps C5 a's question for the tutor's own Spanish and A8 c's for Transcribe's English", () => {
    const messages = (captions: readonly CaptionRow[], over: Partial<AreaRead> = {}): unknown => {
      const drawn = viewAfter({ captions, captionLanguages: MADE, ...over });
      return "rows" in drawn ? drawn.rows.map((row) => row.question.message) : drawn.kind;
    };
    expect([messages([EN_AUTO, ES1]), messages([EN_AUTO, ES2]), messages([EN_AUTO, ES_OWN])]).toEqual([
      [`${FIRST} ${NOT_AGAIN}`, `${FIRST} ${TICK_AGAIN}`], [`${FIRST} ${NOT_AGAIN}`, `${FIRST} ${TICK_AGAIN}`], [`${FIRST} ${NOT_AGAIN}`, `${FIRST} ${AGAIN}`],
    ]);
    // On an edited video too, where the settings still work and nothing can be uploaded (A7 b).
    expect([messages([EN_AUTO, ES1], { captionLengthMs: null }), messages([EN_AUTO, ES_OWN], { captionLengthMs: null })]).toEqual([
      [`${FIRST} ${NOT_AGAIN}`, `${FIRST} ${TICK_AGAIN}`], [`${FIRST} ${NOT_AGAIN}`, FIRST],
    ]);
  });
});

describe("the Add form's note (L2's notes, by A1 c's rule)", () => {
  const noteFor = (part: CaptionLanguages | undefined, over: Partial<AreaRead> = {}): string | null =>
    formOf(after(read({ captions: [FR], captionLanguages: part, ...over }), picked("es-ES"))).note;

  it("says Spanish will be translated and the tutor's own file used instead while Spanish is due: waiting, translating, or held back by a cap (U2)", () => {
    expect([noteFor(WAITING, { autoCaptions: MAKING }), noteFor(TRANSLATING), noteFor(CAPPED)]).toEqual([SPANISH_FORM_NOTE, SPANISH_FORM_NOTE, SPANISH_FORM_NOTE]);
  });

  it("and never otherwise: a failure that isn't due, with no tries left or a try left, too long, a full video or made, or with no caption languages", () => {
    expect([FAILED_FINAL, FAILED_TRY, TOO_LONG, MADE, undefined].map((part) => noteFor(part))).toEqual([null, null, null, null, null]);
  });

  it("A1 c's note stays English's while English is being made; another language has none, and the waiting form drops either (C2 c)", () => {
    const making = after(read({ captions: [FR], autoCaptions: MAKING, captionLanguages: WAITING }), picked("en-US"));
    expect([formOf(making).note, formOf(from(making, language("es"))).note, formOf(from(making, language("de"))).note])
      .toEqual([AUTO_FORM_NOTE, SPANISH_FORM_NOTE, null]);
    expect([formOf(from(making, SUBMIT)).note, formOf(from(making, language("es"), SUBMIT)).note]).toEqual([null, null]);
  });
});

describe("without the caption languages", () => {
  it("no caption languages and no marks: no view and no row gains a key, so each is today's (the exact pins in captions-area*.test.ts)", () => {
    const drawn = [
      viewAfter({ captions: [], autoCaptions: MAKING, captionLanguages: undefined }),
      viewAfter({ captions: [EN_AUTO, FR], captionLanguages: undefined }),
      viewAfter({ captions: [EN_AUTO, FR], captionLanguages: undefined, captionLengthMs: null }),
      viewAfter({ captions: [], autoCaptions: MAKING, captionLanguages: undefined, captionLengthMs: null }),
      viewAfter({ captions: [EN_AUTO, FR], captionLanguages: undefined, canChangeCaptions: false }),
    ];
    expect(drawn.map((one) => one.kind)).toEqual(["empty", "list", "edited", "edited_empty", "locked"]);
    const keys = drawn.flatMap((one) => [...Object.keys(one), ...("rows" in one ? one.rows.flatMap((row) => Object.keys(row)) : [])]);
    expect(keys.filter((key) => ["languages", "translations", "stale"].includes(key))).toEqual([]);
  });

  it("the view changes nothing it is given: a frozen state with the caption languages, marks, answers and a card under the settings draws", () => {
    const states = [
      after(read({ captions: [EN_OWN, ES2_STALE], captionLanguages: MADE })),
      after(read({ captions: [EN_OWN, ES1_STALE], captionLanguages: MADE }), TRANSLATE_AGAIN_ES, translateAnswered(1, { kind: "translating", translation: entry("translating") })),
      after(read(), tick("es"), settingsAnswered(1, { kind: "refused", reason: "caption_too_many_languages" })),
      after(read({ captions: [FR], captionLanguages: CAPPED }), picked("es-ES")),
    ];
    expect(states.map((state) => captionsAreaView(frozen(state), T).kind)).toEqual(["list", "list", "list", "form"]);
  });
});

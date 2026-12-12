// The caption languages' rules in the tutor's Captions area (board row FB-LANGS, task D3; the approved
// caption-languages mock, frames L1 to L5, and the design's sections 3.6 and 3.7): what a tick, an
// untick and a press of Try again or Translate again send, what each answer leaves, the languages the
// area shows meanwhile, and the note when a read shows a translated row arrive. Stepped event by event
// with no screen, as captions-area.test.ts steps the area's own: the languages' events go to
// stepCaptionLanguages and the area's to stepCaptionsArea, as the screen will hand them on (task D6). How
// each state is drawn is task D4's, so a card here is its key; only the translated note is read through
// the view, whose one new branch it is. The rows and the parts are the status route's shapes (design 3.6).
import {
  emptyCaptionsArea, shownLanguages, stepCaptionLanguages, stepCaptionsArea,
  type AreaEvent, type AreaRead, type AreaState, type CaptionRow, type ChosenFile, type LanguageEvent, type LanguageStep,
} from "@/lib/captions/captions-area";
import {
  arrivedCueCount, readsTooLong, readsTranslating, settingsPlace, shownLanguagesOf, tickedWith, translateAsks, translatePlace, translatePress, untickPress,
  untickRemoves,
  type LanguageAnswer, type SettingsOutcome, type SettingsRefusal, type TranslateButton, type TranslateOutcome, type TranslateRefusal,
} from "@/lib/captions/captions-area-languages";
import { captionsAreaView } from "@/lib/captions/captions-area-view";
import type { AutoCaptions, CaptionLanguages, CaptionLanguageState, CaptionLanguageTranslation } from "@/lib/uploads/types";

/** A local time: 2 pm on 8 Dec 2026, as the area's other tests take. */
const T = new Date(2026, 11, 8, 14, 0, 0).getTime();
const ASSET = "0b9f6c1e-8a1d-4c39-9a51-3f0e2d7c6b5a";
const OTHER_ASSET = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const LENGTH_MS = 2_538_347;
// Spanish's own name, its one letter outside ASCII built from its code, so this file stays ASCII.
const SPANISH_NAME = `Espa${String.fromCharCode(0xf1)}ol`;
const R1 = "00aa11bb22cc33dd";
const R2 = "44ee55ff66007788";
const UPDATED = new Date(T).toISOString();
const AUTO_MADE: AutoCaptions = { state: "made", language: "en", canTryAgain: false };
const AUTO_FAILED: AutoCaptions = { state: "failed", language: "en", canTryAgain: true };

// The rows: automatic English, Spanish by class (design 3.2), the tutor's own Spanish, and French.
const EN: CaptionRow = { language: "en", label: "English", cueCount: 642, updatedAt: UPDATED, source: "transcribe", revision: "0123456789abcdef" };
const spanish = (machine: boolean, stale: boolean, revision: string = R1): CaptionRow => ({
  language: "es", label: SPANISH_NAME, cueCount: 642, updatedAt: UPDATED, source: "transcribe", revision, translation: { from: "en", machine, stale },
});
/** Class 1, the machine's own; stale once the English changed (L4 a). Class 2: the tutor saved it in the editor. */
const ES1 = spanish(true, false);
const ES1_STALE = spanish(true, true);
const ES2_STALE = spanish(false, true);
const ES_OWN: CaptionRow = { language: "es", label: "Spanish", cueCount: 700, updatedAt: UPDATED, source: "upload", revision: R2 };
const FR: CaptionRow = { language: "fr", label: "French", cueCount: 640, updatedAt: UPDATED, source: "upload", revision: "8899aabbccddeeff" };

/** Spanish's entry, as the route words it (design 3.6): due while it is under way or still to come by itself. */
const entry = (state: CaptionLanguageState, over: Partial<CaptionLanguageTranslation> = {}): CaptionLanguageTranslation =>
  ({ language: "es", state, due: state === "waiting" || state === "translating", canTryAgain: false, noTries: false, ...over });
/** English spoken, with Spanish's entry, or with English alone ticked (L1 c). */
const languages = (spanishEntry: CaptionLanguageTranslation | null, over: Partial<CaptionLanguages> = {}): CaptionLanguages => ({
  spoken: "en", ticked: spanishEntry === null ? ["en"] : ["en", "es"], fromSound: true, canChangeSpoken: false,
  translations: spanishEntry === null ? [] : [spanishEntry], ...over,
});
const ENGLISH_ONLY = languages(null);
const WAITING = languages(entry("waiting")); // L1 a, L2 a
const TRANSLATING = languages(entry("translating")); // L2 b
const MADE = languages(entry("none")); // L3 a
const FAILED_TRY = languages(entry("failed", { canTryAgain: true })); // L5 a
const FAILED_FINAL = languages(entry("failed", { noTries: true })); // L5 b
const TOO_LONG = languages(entry("failed")); // U3 a

const read = (over: Partial<AreaRead> = {}): AreaEvent => ({
  type: "read",
  read: {
    assetId: ASSET, captions: [EN], canChangeCaptions: true, autoCaptions: AUTO_MADE, captionLengthMs: LENGTH_MS, durationMs: LENGTH_MS,
    versionBeingMade: false, sentAt: T, captionLanguages: ENGLISH_ONLY, ...over,
  },
});
const FILE: ChosenFile = { name: "spanish.vtt", sizeBytes: 2048, text: "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nHola.\n" };
const PICKED: AreaEvent = { type: "picked", target: { mode: "add" }, file: FILE, browserLanguage: "fr-FR" };
const removeOf = (language: string): AreaEvent => ({ type: "remove", language });
const removed = (id: number, at: number = T + 1000): AreaEvent => ({ type: "remove_answered", id, outcome: { kind: "removed" }, at });

const tick = (language: string): LanguageEvent => ({ type: "tick", language });
const untick = (language: string): LanguageEvent => ({ type: "untick", language });
const translate = (language: string, button: TranslateButton): LanguageEvent => ({ type: "translate", language, button });
const TRY_AGAIN_ES = translate("es", "try_again");
const TRANSLATE_AGAIN_ES = translate("es", "translate_again");
const settingsAnswered = (id: number, outcome: SettingsOutcome, at: number = T + 1000): LanguageEvent => ({ type: "settings_answered", id, outcome, at });
const translateAnswered = (id: number, outcome: TranslateOutcome, at: number = T + 1000): LanguageEvent => ({ type: "translate_answered", id, outcome, at });
const saved = (captionLanguages: CaptionLanguages): SettingsOutcome => ({ kind: "saved", captionLanguages });
const STARTED: TranslateOutcome = { kind: "translating", translation: entry("translating") };

type Event = AreaEvent | LanguageEvent;
const LANGUAGE_EVENTS: ReadonlySet<string> = new Set(["tick", "untick", "translate", "settings_answered", "translate_answered"]);
/** Hands each event to its step, as the screen will: the languages' to stepCaptionLanguages, the area's own to stepCaptionsArea. */
const step = (state: AreaState, event: Event): LanguageStep =>
  (LANGUAGE_EVENTS.has(event.type) ? stepCaptionLanguages(state, event as LanguageEvent) : stepCaptionsArea(state, event as AreaEvent));
const from = (state: AreaState, ...events: readonly Event[]): AreaState => events.reduce((now, event) => step(now, event).state, state);
const after = (...events: readonly Event[]): AreaState => from(emptyCaptionsArea(), ...events);
/** What a step that changes nothing hands back: the very state it was given, and no call. */
const unchangedBy = (state: AreaState, ...events: readonly Event[]): readonly boolean[] =>
  events.map((event) => { const next = step(state, event); return next.state === state && next.call === null; });
const allTrue = (count: number): readonly boolean[] => Array.from({ length: count }, () => true);
const ticksOf = (state: AreaState): readonly string[] | undefined => shownLanguages(state)?.ticked;
const spanishOf = (state: AreaState): CaptionLanguageTranslation | undefined => shownLanguages(state)?.translations.find((one) => one.language === "es");
/** A card the state holds: above the list, as the area's cards are, or under the settings. */
const cardOf = (card: string, under?: "settings"): Readonly<Record<string, unknown>> =>
  ({ kind: "card", card, target: null, again: null, ...(under === undefined ? {} : { under }) });
const NOTE = { kind: "translated", cueCount: 642 };

/** Freezes a value and everything it holds, so a step that changed its input would throw. */
function frozen<V>(value: V): V {
  if (typeof value !== "object" || value === null) return value;
  Object.values(value).forEach((inner) => frozen(inner));
  return Object.freeze(value);
}

describe("the rules, one by one", () => {
  it("a tick asks for the ticked languages in the list's order, and only for an automatic language that isn't ticked", () => {
    expect(tickedWith(ENGLISH_ONLY, "es")).toEqual(["en", "es"]);
    // Spanish spoken, as a later round will allow (Part E): English joins in the list's order all the same.
    expect(tickedWith(languages(null, { spoken: "es", ticked: ["es"] }), "en")).toEqual(["en", "es"]);
    const refused = ["en", "fr", "es-419", "EN", "constructor", ""].map((code) => tickedWith(ENGLISH_ONLY, code));
    expect([...refused, tickedWith(WAITING, "es")]).toEqual([null, null, null, null, null, null, null]);
  });

  it("an untick sends the settings change, or Remove for captions made by machine or saved from them (L3 b), and never for the spoken language", () => {
    const settings = { kind: "settings", languages: ["en"] };
    expect([untickPress(WAITING, [EN], "es"), untickPress(MADE, [EN, ES_OWN], "es")]).toEqual([settings, settings]);
    expect([untickPress(MADE, [EN, ES1], "es"), untickPress(MADE, [EN, ES2_STALE], "es")]).toEqual([{ kind: "remove" }, { kind: "remove" }]);
    // The spoken language's box can't be unticked (L1), and a language that isn't ticked has nothing to untick.
    expect([untickPress(MADE, [EN, ES1], "en"), untickPress(ENGLISH_ONLY, [EN], "es"), untickPress(MADE, [EN, FR], "fr")]).toEqual([null, null, null]);
  });

  it("L3 b's question goes before an untick that removes; L4 c's before Translate again on a translation the tutor saved in the editor", () => {
    expect([untickRemoves([EN, ES1], "es"), untickRemoves([EN, ES2_STALE], "es"), untickRemoves([EN, ES_OWN], "es"), untickRemoves([EN], "es"), untickRemoves([EN, ES1], "fr")])
      .toEqual([true, true, false, false, false]);
    expect([translateAsks([EN, ES2_STALE], "es"), translateAsks([EN, ES1_STALE], "es"), translateAsks([EN, ES_OWN], "es"), translateAsks([EN], "es")])
      .toEqual([true, false, false, false]);
  });

  it("a language reads too long when L5's card is its title alone (rule 3, U3 a)", () => {
    const entries = [entry("failed"), entry("failed", { canTryAgain: true }), entry("failed", { noTries: true }), entry("none"), entry("waiting"), entry("translating")];
    expect(entries.map(readsTooLong)).toEqual([true, false, false, false, false, false]);
  });

  it("a language reads translating while its entry says so, and a file the tutor saves in it then is used instead (U11 a)", () => {
    expect([TRANSLATING, WAITING, MADE, FAILED_TRY, FAILED_FINAL, TOO_LONG, ENGLISH_ONLY].map((part) => readsTranslating(part, "es")))
      .toEqual([true, false, false, false, false, false, false]);
    // Only the language whose entry it is, and nothing with no caption languages.
    expect([readsTranslating(TRANSLATING, "en"), readsTranslating(TRANSLATING, "fr"), readsTranslating(null, "es")]).toEqual([false, false, false]);
  });

  it("Try again sends {} with no file (L5 a), and after a failed Translate again the row's own request, which an edited video never takes", () => {
    expect(translatePress(FAILED_TRY, [EN], "es", "try_again", false)).toEqual({ revision: null });
    // With no file an edited video takes it, as English's Try again (A3); a Translate again it never takes (U7 a).
    expect(translatePress(FAILED_TRY, [EN], "es", "try_again", true)).toEqual({ revision: null });
    expect([translatePress(FAILED_TRY, [EN, ES1_STALE], "es", "try_again", false), translatePress(FAILED_TRY, [EN, ES2_STALE], "es", "try_again", false)])
      .toEqual([{ revision: R1 }, { revision: R1 }]);
    const refused = [
      translatePress(FAILED_TRY, [EN, ES1_STALE], "es", "try_again", true),
      // Only L5 a's card offers it: not L5 b's, nor the title alone, nor a made, waiting or translating language.
      ...[FAILED_FINAL, TOO_LONG, MADE, WAITING, TRANSLATING].map((part) => translatePress(part, [EN], "es", "try_again", false)),
      // Beside the tutor's own file, and for a row whose revision didn't come, no request names a file to replace.
      translatePress(FAILED_TRY, [EN, ES_OWN], "es", "try_again", false),
      translatePress(FAILED_TRY, [EN, { ...ES1_STALE, revision: undefined }], "es", "try_again", false),
    ];
    expect(refused).toEqual(refused.map(() => null));
  });

  it("Translate again sends a stale translated row's revision: hidden while too long (U3), kept with no tries left (U4 a), never on an edited video (U7 a)", () => {
    for (const row of [ES1_STALE, ES2_STALE]) {
      expect([MADE, FAILED_FINAL, FAILED_TRY].map((part) => translatePress(part, [EN, row], "es", "translate_again", false)))
        .toEqual([{ revision: R1 }, { revision: R1 }, { revision: R1 }]);
    }
    const refused = [
      translatePress(MADE, [EN, ES1], "es", "translate_again", false), // the English hasn't changed
      translatePress(TOO_LONG, [EN, ES1_STALE], "es", "translate_again", false), // too long: the button is hidden (U3)
      translatePress(TRANSLATING, [EN, ES1_STALE], "es", "translate_again", false), // under way (L4 b)
      translatePress(MADE, [EN, ES1_STALE], "es", "translate_again", true), // an edited video (U7 a)
      translatePress(MADE, [EN, ES_OWN], "es", "translate_again", false), // the tutor's own: never (design 3.2)
      translatePress(MADE, [EN], "es", "translate_again", false), // no row
      translatePress(MADE, [EN, ES1_STALE, FR], "fr", "translate_again", false), // not a language the part translates
      translatePress(MADE, [EN, ES1_STALE], "en", "translate_again", false), // the spoken language
    ];
    expect(refused).toEqual(refused.map(() => null));
  });

  it("a settings change's answer: the part it saved, a card under the settings, or none (design 3.7)", () => {
    expect(settingsPlace(saved(WAITING))).toEqual({ part: WAITING });
    const cards: ReadonlyArray<readonly [SettingsRefusal, string | null]> = [
      ["caption_too_many_languages", "caption_too_many_languages"], // C4 h
      ["stale", null], // U8 a
      ["wrong_state", null], // as a refused Remove shows none
      // The refused Remove's stopgaps for 403, 404 and 503.
      ["caption_not_uploader", "remove_not_uploader"], ["lesson_gone", "remove_lesson_gone"], ["captions_off", "remove_off"],
      ["signed_out", "settings_signed_out"], // U9 a
      // Anything else: the refused Remove's line alone, C4 m's (L1's note).
      ["translation_off", "remove_failed"], ["auto_captions_off", "remove_failed"],
    ];
    expect(cards).toHaveLength(9);
    expect(cards.map(([reason]) => settingsPlace({ kind: "refused", reason }))).toEqual(cards.map(([, card]) => ({ card })));
    expect([settingsPlace({ kind: "limited", retryAfterMs: 42_000 }), settingsPlace({ kind: "failed" }), settingsPlace({ kind: "aborted" })])
      .toEqual([{ card: "limited" }, { card: "remove_failed" }, { card: null }]);
  });

  it("a translate press's answer: L5's card changed until a newer read, a card under it, or none (design 3.7)", () => {
    const failed = entry("failed", { canTryAgain: true });
    const made = entry("none");
    expect(translatePlace(STARTED, "try_again", failed)).toEqual({ entry: entry("translating") });
    // The caps: L5 b's card, A3 c's line (U4 a). Too long: the title alone, which hides Translate again (U3).
    expect(translatePlace({ kind: "refused", reason: "translation_limit" }, "translate_again", made)).toEqual({ entry: { ...made, state: "failed", noTries: true } });
    expect(translatePlace({ kind: "refused", reason: "translation_refused" }, "translate_again", made)).toEqual({ entry: { ...made, state: "failed" } });
    expect(translatePlace({ kind: "refused", reason: "translation_refused" }, "try_again", failed)).toEqual({ entry: { ...failed, canTryAgain: false } });
    // A press that can't start now loses its button, as A3's notes have it: L5 a keeps its title alone, a made row is as it was.
    for (const reason of ["translation_active", "translation_exists", "translation_off", "auto_captions_off"] as const) {
      expect(translatePlace({ kind: "refused", reason }, "try_again", failed)).toEqual({ entry: { ...failed, canTryAgain: false } });
      expect(translatePlace({ kind: "refused", reason }, "translate_again", made)).toEqual({ entry: made });
    }
    // With no entry to change, as when a read took Spanish away while the press was out: nothing.
    expect(translatePlace({ kind: "refused", reason: "translation_limit" }, "try_again", undefined)).toEqual({ entry: null });
    // Under L5's card, A3 f's cards as for English, and C4 h's for a full video; none where the video or the row changed.
    const cards: ReadonlyArray<readonly [TranslateRefusal, string | null]> = [
      ["caption_not_uploader", "remove_not_uploader"], ["lesson_gone", "remove_lesson_gone"], ["captions_off", "remove_off"],
      ["caption_too_many_languages", "caption_too_many_languages"], ["stale", null], ["wrong_state", null], ["caption_edited_video", null],
    ];
    expect(cards.map(([reason]) => translatePlace({ kind: "refused", reason }, "try_again", failed))).toEqual(cards.map(([, card]) => ({ card })));
    // Signed out: C4 n's second line naming the button pressed.
    const signedOut: TranslateOutcome = { kind: "refused", reason: "signed_out" };
    expect([translatePlace(signedOut, "try_again", failed), translatePlace(signedOut, "translate_again", made)])
      .toEqual([{ card: "auto_signed_out" }, { card: "translate_signed_out" }]);
    expect([translatePlace({ kind: "limited", retryAfterMs: null }, "try_again", failed), translatePlace({ kind: "failed" }, "translate_again", made)])
      .toEqual([{ card: "limited" }, { card: "remove_failed" }]);
    expect(translatePlace({ kind: "aborted" }, "try_again", failed)).toEqual({ card: null });
  });

  it("the part shown is the read's with each answer applied in the order it came, then the ticks of a call that is out", () => {
    const untickedEs: LanguageAnswer = { kind: "untick", language: "es", at: T };
    const tickedEs: LanguageAnswer = { kind: "settings", part: TRANSLATING, at: T + 1 };
    expect([shownLanguagesOf(null, [], null), shownLanguagesOf(WAITING, [], null)]).toEqual([null, WAITING]);
    // A settings answer stands in for the part, a translate answer for its language's entry, and Remove's untick takes its language out.
    expect(shownLanguagesOf(ENGLISH_ONLY, [tickedEs], null)).toEqual(TRANSLATING);
    expect(shownLanguagesOf(FAILED_TRY, [{ kind: "translation", entry: entry("translating"), at: T }], null)).toEqual(TRANSLATING);
    expect(shownLanguagesOf(MADE, [untickedEs], null)).toEqual(ENGLISH_ONLY);
    // In the order they came: unticked then ticked again is ticked; ticked then unticked is not.
    expect([shownLanguagesOf(MADE, [untickedEs, tickedEs], null), shownLanguagesOf(MADE, [tickedEs, untickedEs], null)]).toEqual([TRANSLATING, ENGLISH_ONLY]);
    // Remove never unticks the spoken language, nor one that isn't ticked; a translate answer for a language the part lacks changes nothing.
    const untickOf = (language: string): LanguageAnswer => ({ kind: "untick", language, at: T });
    expect([shownLanguagesOf(MADE, [untickOf("en")], null), shownLanguagesOf(MADE, [untickOf("fr")], null)]).toEqual([MADE, MADE]);
    expect(shownLanguagesOf(ENGLISH_ONLY, [{ kind: "translation", entry: entry("translating"), at: T }], null)).toEqual(ENGLISH_ONLY);
    // A translate answer takes only its own language's place, as a part with more targets (FB-LANGS-MORE) would show.
    const other = entry("none", { language: "en" });
    expect(shownLanguagesOf(languages(entry("failed", { canTryAgain: true }), { translations: [entry("failed", { canTryAgain: true }), other] }), [
      { kind: "translation", entry: entry("translating"), at: T },
    ], null)?.translations).toEqual([entry("translating"), other]);
    // With no part, only a settings answer brings one.
    const noneEntry: LanguageAnswer = { kind: "translation", entry: entry("none"), at: T };
    expect([shownLanguagesOf(null, [untickedEs], null), shownLanguagesOf(null, [noneEntry], null), shownLanguagesOf(null, [tickedEs], null)])
      .toEqual([null, null, TRANSLATING]);
    // While a settings change saves, its ticks show, with the entries of the languages still ticked; while Remove is out, its untick.
    expect(shownLanguagesOf(MADE, [], { ticked: ["en"] })).toEqual(ENGLISH_ONLY);
    expect(shownLanguagesOf(ENGLISH_ONLY, [], { ticked: ["en", "es"] })).toEqual({ ...ENGLISH_ONLY, ticked: ["en", "es"] });
    expect([shownLanguagesOf(MADE, [], { unticks: "es" }), shownLanguagesOf(null, [], { ticked: ["en"] })]).toEqual([ENGLISH_ONLY, null]);
  });

  it("a translated row arrives when its language read translating and a new file of the machine's own shows, its translation over", () => {
    const seen = (part: CaptionLanguages | null, ...rows: readonly CaptionRow[]) => ({ part, rows });
    expect(arrivedCueCount(seen(TRANSLATING, EN), seen(MADE, EN, ES1))).toBe(642);
    // Translate again: a new file in the row's place (L4 b). And with no part after the read, as when translation went off meanwhile.
    expect(arrivedCueCount(seen(TRANSLATING, EN, ES1_STALE), seen(MADE, EN, spanish(true, false, R2)))).toBe(642);
    expect(arrivedCueCount(seen(TRANSLATING, EN), seen(null, EN, ES1))).toBe(642);
    const none = [
      arrivedCueCount(seen(WAITING, EN), seen(MADE, EN, ES1)), // not being translated before
      arrivedCueCount(seen(null, EN), seen(MADE, EN, ES1)), // no part before
      arrivedCueCount(seen(TRANSLATING, EN), seen(TRANSLATING, EN, ES1)), // still being translated
      arrivedCueCount(seen(TRANSLATING, EN), seen(MADE, EN, spanish(false, false))), // the tutor's save in the editor
      arrivedCueCount(seen(TRANSLATING, EN), seen(MADE, EN, ES_OWN)), // the tutor's own file, used instead (L2's note)
      arrivedCueCount(seen(TRANSLATING, EN, ES1_STALE), seen(MADE, EN, ES1_STALE)), // the same file: a Translate again put off (rule 6)
      arrivedCueCount(seen(TRANSLATING, EN), seen(MADE, EN)), // nothing arrived
    ];
    expect(none).toEqual(none.map(() => null));
  });
});

describe("ticking and unticking (L1, L3 b)", () => {
  it("a tick hands back one settings call and shows the box ticked while it saves; the answered part stands until a read sent after the answer", () => {
    const asked = step(after(read()), tick("es"));
    expect([asked.call, asked.state.out, ticksOf(asked.state)]).toEqual([
      { id: 1, kind: "settings", spokenLanguage: "en", languages: ["en", "es"] }, { id: 1, kind: "settings", ticked: ["en", "es"] }, ["en", "es"],
    ]);
    const answered = from(asked.state, settingsAnswered(1, saved(TRANSLATING)));
    expect([answered.out, answered.notice, shownLanguages(answered)]).toEqual([null, null, TRANSLATING]);
    // A read sent before the answer, or in its own millisecond, leaves it; one sent after shows the read's own part.
    expect(shownLanguages(from(answered, read({ sentAt: T + 1000 })))).toEqual(TRANSLATING);
    const later = from(answered, read({ sentAt: T + 1001, captionLanguages: WAITING }));
    expect([shownLanguages(later), Object.hasOwn(later, "answers")]).toEqual([WAITING, false]);
    // A read that can't list the captions keeps the last list, and the answer with it.
    const unlisted = read({ sentAt: T + 5000, captions: null, canChangeCaptions: null, captionLengthMs: null, captionLanguages: undefined });
    expect(shownLanguages(from(answered, unlisted))).toEqual(TRANSLATING);
  });

  it("an untick of a language with no file, or with the tutor's own file, hands back the settings call (design 3.3)", () => {
    for (const captions of [[EN], [EN, ES_OWN]]) {
      const asked = step(after(read({ captions, captionLanguages: WAITING })), untick("es"));
      expect([asked.call, ticksOf(asked.state)]).toEqual([{ id: 1, kind: "settings", spokenLanguage: "en", languages: ["en"] }, ["en"]]);
    }
  });

  it("an untick of Spanish made by machine, or saved from it in the editor, hands back Remove (L3 b), and Spanish shows unticked until a read sent after the answer", () => {
    for (const row of [ES1, ES2_STALE]) {
      const asked = step(after(read({ captions: [EN, row], captionLanguages: MADE })), untick("es"));
      expect([asked.call, ticksOf(asked.state)]).toEqual([{ id: 1, kind: "remove", language: "es" }, ["en"]]);
      const gone = from(asked.state, removed(1));
      expect([ticksOf(gone), gone.notice]).toEqual([["en"], { kind: "removed", name: "Spanish" }]);
      expect(ticksOf(from(gone, read({ captions: [EN, row], captionLanguages: MADE, sentAt: T + 1000 })))).toEqual(["en"]);
      // Once a read sent after the answer shows the server's own part, that stands.
      expect(ticksOf(from(gone, read({ captions: [EN], captionLanguages: MADE, sentAt: T + 1001 })))).toEqual(["en", "es"]);
    }
  });

  it("the row's own Remove unticks its language as the server does, never the spoken one's, and a refused one puts the box back with its card", () => {
    expect(ticksOf(after(read({ captions: [EN, ES_OWN], captionLanguages: MADE }), removeOf("es")))).toEqual(["en"]);
    expect(ticksOf(after(read({ captions: [EN, ES_OWN], captionLanguages: MADE }), removeOf("es"), removed(1)))).toEqual(["en"]);
    expect(ticksOf(after(read({ captions: [EN, ES1], captionLanguages: MADE }), removeOf("en"), removed(1)))).toEqual(["en", "es"]);
    // A refused removal leaves the box ticked, under the refused Remove's own card above the list.
    const refusal: AreaEvent = { type: "remove_answered", id: 1, outcome: { kind: "refused", reason: "signed_out" }, at: T + 1000 };
    const signedOut = after(read({ captions: [EN, ES1], captionLanguages: MADE }), untick("es"), refusal);
    expect([ticksOf(signedOut), signedOut.notice]).toEqual([["en", "es"], cardOf("remove_signed_out")]);
  });

  it("answers show in the order they came: unticked by Remove and ticked again is ticked", () => {
    const unticked = after(read({ captions: [EN, ES1], captionLanguages: MADE }), untick("es"), removed(1));
    const ticked = from(unticked, tick("es"), settingsAnswered(2, saved(TRANSLATING), T + 2000));
    expect([ticksOf(unticked), ticksOf(ticked), spanishOf(ticked)]).toEqual([["en"], ["en", "es"], entry("translating")]);
  });

  it.each<readonly [label: string, outcome: SettingsOutcome, notice: unknown]>([
    ["10 languages: C4 h's card", { kind: "refused", reason: "caption_too_many_languages" }, cardOf("caption_too_many_languages", "settings")],
    ["out of date: no card (U8 a)", { kind: "refused", reason: "stale" }, null],
    ["the video changed: no card", { kind: "refused", reason: "wrong_state" }, null],
    ["the limit: C4 i's card", { kind: "limited", retryAfterMs: 42_000 }, cardOf("limited", "settings")],
    ["a co-tutor", { kind: "refused", reason: "caption_not_uploader" }, cardOf("remove_not_uploader", "settings")],
    ["the lesson gone", { kind: "refused", reason: "lesson_gone" }, cardOf("remove_lesson_gone", "settings")],
    ["captions off", { kind: "refused", reason: "captions_off" }, cardOf("remove_off", "settings")],
    ["signed out: U9 a's card", { kind: "refused", reason: "signed_out" }, cardOf("settings_signed_out", "settings")],
    ["a failed call: C4 m's line alone", { kind: "failed" }, cardOf("remove_failed", "settings")],
    ["translation off: C4 m's line alone", { kind: "refused", reason: "translation_off" }, cardOf("remove_failed", "settings")],
    ["an aborted call: nothing", { kind: "aborted" }, null],
  ])("a settings change that isn't saved puts the box back: %s", (_label, outcome, notice) => {
    const answered = after(read(), tick("es"), settingsAnswered(1, outcome));
    expect([answered.out, ticksOf(answered), answered.notice, Object.hasOwn(answered, "answers")]).toEqual([null, ["en"], notice, false]);
  });

  it("the card under the settings goes with the next press, as the area's cards do", () => {
    const refused = after(read(), tick("es"), settingsAnswered(1, { kind: "refused", reason: "caption_too_many_languages" }));
    expect([from(refused, tick("es")).notice, from(refused, PICKED).notice]).toEqual([null, null]);
  });
});

describe("Try again and Translate again (L4, L5)", () => {
  it("L5 a's Try again hands back one translate call with no revision, which sends {}; the row's Translate again sends its revision", () => {
    const pressed = step(after(read({ captionLanguages: FAILED_TRY })), TRY_AGAIN_ES);
    expect([pressed.call, pressed.state.out]).toEqual([
      { id: 1, kind: "translate", language: "es", revision: null }, { id: 1, kind: "translate", language: "es", button: "try_again" },
    ]);
    expect(step(after(read({ captions: [EN, ES1_STALE], captionLanguages: MADE })), TRANSLATE_AGAIN_ES).call).toEqual({ id: 1, kind: "translate", language: "es", revision: R1 });
    // After a failed Translate again, Try again sends the row's own request (D3).
    expect(step(after(read({ captions: [EN, ES2_STALE], captionLanguages: FAILED_TRY })), TRY_AGAIN_ES).call).toEqual({ id: 1, kind: "translate", language: "es", revision: R1 });
    // A press takes away the card the press before left, as English's Try again does.
    const again = step(from(pressed.state, translateAnswered(1, { kind: "failed" })), TRY_AGAIN_ES);
    expect([again.call, again.state.notice]).toEqual([{ id: 2, kind: "translate", language: "es", revision: null }, null]);
  });

  it("202 shows Spanish being translated, from the answer, until a read sent after it (L2 b, L4 b)", () => {
    const started = after(read({ captionLanguages: FAILED_TRY }), TRY_AGAIN_ES, translateAnswered(1, STARTED));
    expect([started.out, spanishOf(started), started.notice]).toEqual([null, entry("translating"), null]);
    expect(spanishOf(from(started, read({ captionLanguages: FAILED_TRY, sentAt: T + 1000 })))).toEqual(entry("translating"));
    expect(spanishOf(from(started, read({ captionLanguages: FAILED_TRY, sentAt: T + 1001 })))).toEqual(entry("failed", { canTryAgain: true }));
  });

  it("translation_limit shows L5 b's card; translation_refused its title alone, with Translate again hidden; each until a newer read (U3, U4 a)", () => {
    const stale = after(read({ captions: [EN, ES1_STALE], captionLanguages: MADE }));
    const capped = from(stale, TRANSLATE_AGAIN_ES, translateAnswered(1, { kind: "refused", reason: "translation_limit" }));
    expect([spanishOf(capped), capped.notice]).toEqual([entry("failed", { noTries: true }), null]);
    // U4 a: the button stays with no tries left.
    expect(step(capped, TRANSLATE_AGAIN_ES).call).toEqual({ id: 2, kind: "translate", language: "es", revision: R1 });
    const tooLong = from(stale, TRANSLATE_AGAIN_ES, translateAnswered(1, { kind: "refused", reason: "translation_refused" }));
    expect([spanishOf(tooLong), tooLong.notice, unchangedBy(tooLong, TRANSLATE_AGAIN_ES)]).toEqual([entry("failed"), null, [true]]);
    expect(spanishOf(from(tooLong, read({ captions: [EN, ES1_STALE], captionLanguages: MADE, sentAt: T + 1001 })))).toEqual(entry("none"));
  });

  it.each(["translation_active", "translation_exists", "translation_off", "auto_captions_off"] as const)(
    "a refusal that says the press can't start now takes L5 a's button away, with no card of its own: %s",
    (reason) => {
      const refused = after(read({ captionLanguages: FAILED_TRY }), TRY_AGAIN_ES, translateAnswered(1, { kind: "refused", reason }));
      expect([spanishOf(refused), refused.notice, unchangedBy(refused, TRY_AGAIN_ES)]).toEqual([entry("failed"), null, [true]]);
    },
  );

  it.each<readonly [label: string, outcome: TranslateOutcome, button: TranslateButton, card: string | null]>([
    ["signed out on Try again", { kind: "refused", reason: "signed_out" }, "try_again", "auto_signed_out"],
    ["signed out on Translate again", { kind: "refused", reason: "signed_out" }, "translate_again", "translate_signed_out"],
    ["a co-tutor", { kind: "refused", reason: "caption_not_uploader" }, "try_again", "remove_not_uploader"],
    ["the lesson gone", { kind: "refused", reason: "lesson_gone" }, "translate_again", "remove_lesson_gone"],
    ["captions off", { kind: "refused", reason: "captions_off" }, "try_again", "remove_off"],
    ["the limit", { kind: "limited", retryAfterMs: 42_000 }, "translate_again", "limited"],
    ["a failed call", { kind: "failed" }, "try_again", "remove_failed"],
    ["10 languages: C4 h's card", { kind: "refused", reason: "caption_too_many_languages" }, "try_again", "caption_too_many_languages"],
    ["out of date", { kind: "refused", reason: "stale" }, "translate_again", null],
    ["the video changed", { kind: "refused", reason: "wrong_state" }, "try_again", null],
    ["an edit went live", { kind: "refused", reason: "caption_edited_video" }, "translate_again", null],
    ["an aborted call", { kind: "aborted" }, "try_again", null],
  ])("every other answer leaves L5's card or the row as they were, with a card under it or none: %s", (_label, outcome, button, card) => {
    const over = button === "try_again" ? { captionLanguages: FAILED_TRY } : { captions: [EN, ES1_STALE], captionLanguages: MADE };
    const answered = after(read(over), translate("es", button), translateAnswered(1, outcome));
    const before = (over.captionLanguages as CaptionLanguages).translations[0];
    expect([answered.out, answered.notice, spanishOf(answered), Object.hasOwn(answered, "answers")]).toEqual([null, card === null ? null : cardOf(card), before, false]);
  });

  it("a refusal that came after a read took Spanish away leaves nothing to change", () => {
    const pressed = after(read({ captionLanguages: FAILED_TRY }), TRY_AGAIN_ES);
    for (const away of [read({ captionLanguages: ENGLISH_ONLY, sentAt: T + 500 }), read({ captionLanguages: undefined, sentAt: T + 500 })]) {
      const refused = from(pressed, away, translateAnswered(1, { kind: "refused", reason: "translation_limit" }));
      expect([refused.out, Object.hasOwn(refused, "answers")]).toEqual([null, false]);
    }
  });
});

describe("who may press, and when", () => {
  // Each press goes for the video's uploader on the list it is pressed on.
  const PRESSES: ReadonlyArray<readonly [over: Partial<AreaRead>, press: LanguageEvent]> = [
    [{ captionLanguages: ENGLISH_ONLY }, tick("es")],
    [{ captionLanguages: WAITING }, untick("es")],
    [{ captionLanguages: FAILED_TRY }, TRY_AGAIN_ES],
    [{ captions: [EN, ES1_STALE], captionLanguages: MADE }, TRANSLATE_AGAIN_ES],
  ];

  it("a co-tutor, a list without the lock flag, a new version being made, an open form, and no languages part: no press goes (design 3.7, A9)", () => {
    expect(PRESSES.map(([over, press]) => step(after(read(over)), press).call !== null)).toEqual([true, true, true, true]);
    const blocked = PRESSES.flatMap(([over, press]) => [
      ...unchangedBy(after(read({ ...over, canChangeCaptions: false })), press),
      ...unchangedBy(after(read({ ...over, canChangeCaptions: null })), press),
      ...unchangedBy(after(read({ ...over, versionBeingMade: true })), press),
      ...unchangedBy(after(read(over), PICKED), press),
      ...unchangedBy(after(read({ ...over, captionLanguages: undefined })), press),
    ]);
    expect(blocked).toEqual(allTrue(20));
    expect(unchangedBy(emptyCaptionsArea(), ...PRESSES.map(([, press]) => press))).toEqual(allTrue(4));
  });

  it("on an edited video the settings and Try again with no file still go, and Translate again doesn't (U6 a, U7 a)", () => {
    expect(step(after(read({ captionLengthMs: null })), tick("es")).call).toEqual({ id: 1, kind: "settings", spokenLanguage: "en", languages: ["en", "es"] });
    expect(step(after(read({ captionLengthMs: null, captionLanguages: FAILED_TRY })), TRY_AGAIN_ES).call).toEqual({ id: 1, kind: "translate", language: "es", revision: null });
    expect(unchangedBy(after(read({ captionLengthMs: null, captions: [EN, ES1_STALE], captionLanguages: MADE })), TRANSLATE_AGAIN_ES)).toEqual([true]);
    // A form kept from before the edit went live blocks nothing there, as for Remove.
    expect(step(after(read(), PICKED, read({ captionLengthMs: null, sentAt: T + 5000 })), tick("es")).call).not.toBeNull();
  });

  it("one call at a time, the area's three and these two together", () => {
    const settingsOut = after(read({ captions: [EN, FR] }), tick("es"));
    const translateOut = after(read({ captions: [EN, ES1_STALE, FR], captionLanguages: MADE }), TRANSLATE_AGAIN_ES);
    const removeOut = after(read({ captions: [EN, FR], captionLanguages: WAITING }), removeOf("fr"));
    const autoOut = after(read({ captions: [FR], autoCaptions: AUTO_FAILED, captionLanguages: WAITING }), { type: "try_again" });
    const saveOut = after(read({ captionLanguages: WAITING }), PICKED, { type: "submit" });
    expect([settingsOut, translateOut, removeOut, autoOut, saveOut].map((state) => state.out?.kind)).toEqual(["settings", "translate", "remove", "auto", "save"]);
    // Each press here would go with no call out.
    expect([
      ...unchangedBy(settingsOut, untick("es"), removeOf("fr"), PICKED),
      ...unchangedBy(translateOut, untick("es"), TRANSLATE_AGAIN_ES, removeOf("fr"), PICKED),
      ...unchangedBy(removeOut, untick("es"), removeOf("en")),
      ...unchangedBy(autoOut, untick("es"), { type: "try_again" }),
      ...unchangedBy(saveOut, untick("es")),
    ]).toEqual(allTrue(12));
    // While a call other than a settings change or a removal is out, the ticks are the part's own.
    expect([shownLanguages(translateOut), shownLanguages(autoOut), shownLanguages(saveOut)]).toEqual([MADE, WAITING, WAITING]);
  });

  it("an answer for a call that is no longer out changes nothing, and another video drops the answers", () => {
    const ticking = after(read(), tick("es"));
    const translating = after(read({ captionLanguages: FAILED_TRY }), TRY_AGAIN_ES);
    const answered = from(ticking, settingsAnswered(1, saved(TRANSLATING)));
    expect([
      ...unchangedBy(ticking, settingsAnswered(2, saved(TRANSLATING)), translateAnswered(1, STARTED), removed(1)),
      ...unchangedBy(translating, translateAnswered(2, STARTED), settingsAnswered(1, saved(TRANSLATING))),
      ...unchangedBy(answered, settingsAnswered(1, saved(TRANSLATING))),
      ...unchangedBy(after(read()), settingsAnswered(1, saved(TRANSLATING)), translateAnswered(1, STARTED)),
    ]).toEqual(allTrue(8));
    const other = from(answered, read({ assetId: OTHER_ASSET, sentAt: T + 5000 }));
    expect([Object.hasOwn(other, "answers"), shownLanguages(other)]).toEqual([false, ENGLISH_ONLY]);
  });
});

describe("the note when a read shows a translated row arrive (L3 a, by A2 a's rule)", () => {
  const translating = after(read({ captionLanguages: TRANSLATING }));
  const arrive = (over: Partial<AreaRead> = {}): AreaEvent => read({ captions: [EN, ES1], captionLanguages: MADE, sentAt: T + 5000, ...over });

  it("Spanish captions translated: N captions., drawn as a result note, until the tutor's next action", () => {
    const arrived = from(translating, arrive());
    expect(arrived.notice).toEqual(NOTE);
    const drawn = captionsAreaView(arrived, T);
    expect(drawn.kind === "list" ? drawn.notice : drawn.kind).toEqual({ kind: "saved", lines: ["Spanish captions translated: 642 captions."] });
    expect(from(arrived, arrive({ sentAt: T + 10_000 })).notice).toEqual(NOTE);
    expect(from(arrived, untick("es")).notice).toBeNull();
  });

  it("after Translate again too, when the row's file is a new one (L4 b)", () => {
    const again = after(read({ captions: [EN, ES1_STALE], captionLanguages: MADE }), TRANSLATE_AGAIN_ES, translateAnswered(1, STARTED));
    expect(from(again, arrive({ captions: [EN, spanish(true, false, R2)] })).notice).toEqual(NOTE);
  });

  it("no note when nothing of the machine's own arrived, or when the area never saw it being translated", () => {
    const reads = [
      arrive({ captionLanguages: TRANSLATING }), // still being translated
      arrive({ captions: [EN, ES_OWN] }), // the tutor's own file was used instead (L2's note)
      arrive({ captions: [EN], captionLanguages: FAILED_FINAL }), // a cap refused the start at the lock (U2)
    ];
    expect(reads.map((event) => from(translating, event).notice)).toEqual([null, null, null]);
    expect(after(arrive()).notice).toBeNull();
    // A Translate again put off with its English gone keeps its old file (rule 6).
    const deferred = after(read({ captions: [EN, ES1_STALE], captionLanguages: MADE }), TRANSLATE_AGAIN_ES, translateAnswered(1, STARTED));
    expect(from(deferred, arrive({ captions: [ES1_STALE] })).notice).toBeNull();
    // A first read that couldn't list the captions knew of nothing being translated.
    expect(after(read({ captions: null, canChangeCaptions: null, captionLengthMs: null, captionLanguages: TRANSLATING }), arrive()).notice).toBeNull();
  });

  it("not over an open form or a card that stands, while a removal's note gives way to it (A2 a, R5)", () => {
    expect(from(translating, PICKED, arrive()).notice).toBeNull();
    const withFrench = after(read({ captions: [EN, FR], captionLanguages: TRANSLATING }), removeOf("fr"));
    const refused = from(withFrench, { type: "remove_answered", id: 1, outcome: { kind: "refused", reason: "signed_out" }, at: T + 1000 });
    expect(from(refused, arrive({ captions: [EN, ES1, FR] })).notice).toEqual(cardOf("remove_signed_out"));
    const settingsCard = from(translating, untick("es"), settingsAnswered(1, { kind: "limited", retryAfterMs: null }));
    expect(from(settingsCard, arrive()).notice).toEqual(cardOf("limited", "settings"));
    expect(from(withFrench, removed(1), arrive()).notice).toEqual(NOTE);
  });

  it("English made and Spanish arrived in one read: the newer note, Spanish's, shows (U10 a)", () => {
    const making = after(read({ captions: [], autoCaptions: { state: "making", language: "en", canTryAgain: false }, captionLanguages: TRANSLATING }));
    expect(from(making, arrive({ autoCaptions: AUTO_MADE })).notice).toEqual(NOTE);
  });
});

// U11 (a), approved with the design (12 Dec): A5 a's line goes under the saved note when the tutor's own file lands in a
// language being translated, as it does for English while English is being made: theirs is used (L2's notes).
describe("a file of the tutor's own saved while its language is being translated (U11 a)", () => {
  const INSTEAD = "These are used instead of the automatic captions being made."; // A5 a
  const MAKING: AutoCaptions = { state: "making", language: "en", canTryAgain: false };
  const savedAs = (id: number, language: string): AreaEvent => ({
    type: "save_answered", id, at: T + 1000, outcome: { kind: "saved", language, label: "Mine", cueCount: 700, leftOutAfterEnd: 0, leftOutNoLength: 0, revision: R2 },
  });
  /** The tutor's file added in the language through the Add form, from a read, and the save's answer. */
  const added = (over: Partial<AreaRead>, language: string): AreaState => after(read(over), PICKED, { type: "language", code: language }, { type: "submit" }, savedAs(1, language));
  const noteOf = (state: AreaState): unknown => {
    const drawn = captionsAreaView(state, T + 20_000);
    return drawn.kind === "list" ? drawn.notice : drawn.kind;
  };
  const note = (...lines: readonly string[]) => ({ kind: "saved", lines });

  it("Spanish saved while Spanish reads translating says it is used instead, as English's note does while English is being made", () => {
    expect(noteOf(added({ captionLanguages: TRANSLATING }, "es"))).toEqual(note("Spanish captions saved: 700 captions.", INSTEAD));
  });

  it("so does a Replace of Spanish while Translate again runs, read translating from the press's answer (L4 b)", () => {
    const again = after(read({ captions: [EN, ES1_STALE], captionLanguages: MADE }), TRANSLATE_AGAIN_ES, translateAnswered(1, STARTED));
    const replace: AreaEvent = { type: "picked", target: { mode: "replace", language: "es" }, file: FILE, browserLanguage: null };
    expect(noteOf(from(again, replace, { type: "submit" }, savedAs(2, "es")))).toEqual(note("Spanish captions saved: 700 captions.", INSTEAD));
  });

  it("no line while Spanish only waits, since nothing is being made yet, nor for another language, nor once it is made or failed", () => {
    expect(noteOf(added({ captions: [], autoCaptions: MAKING, captionLanguages: WAITING }, "es"))).toEqual(note("Spanish captions saved: 700 captions."));
    expect(noteOf(added({ captionLanguages: TRANSLATING }, "fr"))).toEqual(note("French captions saved: 700 captions."));
    for (const captionLanguages of [MADE, FAILED_TRY, FAILED_FINAL, TOO_LONG]) {
      expect(noteOf(added({ captionLanguages }, "es"))).toEqual(note("Spanish captions saved: 700 captions."));
    }
  });

  it("with no caption languages the note is today's exactly", () => {
    const today = added({ captionLanguages: undefined }, "es");
    expect([today.notice, noteOf(today)]).toEqual([
      { kind: "saved", name: "Spanish", cueCount: 700, afterEnd: 0, noLength: 0, instead: false }, note("Spanish captions saved: 700 captions."),
    ]);
  });

  it("English's case is unchanged: its file saved while English is being made says so, with or without the caption languages", () => {
    for (const captionLanguages of [WAITING, undefined]) {
      expect(noteOf(added({ captions: [], autoCaptions: MAKING, captionLanguages }, "en"))).toEqual(note("English captions saved: 700 captions.", INSTEAD));
    }
  });
});

describe("the step's inputs", () => {
  it("no step changes the state or the event it was given", () => {
    const settingsReasons: readonly SettingsRefusal[] = [
      "caption_too_many_languages", "stale", "wrong_state", "translation_off", "auto_captions_off", "captions_off", "caption_not_uploader", "signed_out", "lesson_gone",
    ];
    const translateReasons: readonly TranslateRefusal[] = [
      "stale", "wrong_state", "caption_edited_video", "caption_too_many_languages", "translation_active", "translation_limit", "translation_exists",
      "translation_refused", "translation_off", "auto_captions_off", "captions_off", "caption_not_uploader", "signed_out", "lesson_gone",
    ];
    const others = [{ kind: "aborted" }, { kind: "failed" }, { kind: "limited", retryAfterMs: 1000 }] as const;
    const settings: readonly SettingsOutcome[] = [saved(TRANSLATING), ...others, ...settingsReasons.map((reason): SettingsOutcome => ({ kind: "refused", reason }))];
    const translations: readonly TranslateOutcome[] = [STARTED, ...others, ...translateReasons.map((reason): TranslateOutcome => ({ kind: "refused", reason }))];
    const scripts: readonly (readonly Event[])[] = [
      ...settings.map((outcome) => [read(), tick("es"), read({ sentAt: T + 500 }), settingsAnswered(1, outcome), read({ captionLanguages: WAITING, sentAt: T + 9000 })]),
      ...translations.map((outcome) => [
        read({ captions: [EN, ES1_STALE], captionLanguages: FAILED_TRY }), TRY_AGAIN_ES, translateAnswered(1, outcome), TRANSLATE_AGAIN_ES,
        translateAnswered(2, outcome, T + 2000), read({ captions: [EN, spanish(true, false, R2)], captionLanguages: MADE, sentAt: T + 9000 }),
      ]),
      [
        read({ captions: [EN, ES1], captionLanguages: MADE }), untick("es"), removed(1), tick("es"), settingsAnswered(2, saved(TRANSLATING), T + 2000),
        read({ captions: [EN, ES1], sentAt: T + 9000 }),
      ],
      [read({ captionLanguages: TRANSLATING }), read({ captions: [EN, ES1], captionLanguages: MADE, sentAt: T + 5000 }), untick("es"), read({ assetId: OTHER_ASSET })],
    ];
    const run = (events: readonly Event[]): AreaState => events.reduce((state, event) => {
      const next = step(frozen(state), frozen(event)).state;
      captionsAreaView(frozen(next), T + 20_000);
      shownLanguages(frozen(next));
      return next;
    }, emptyCaptionsArea());
    expect(scripts).toHaveLength(33);
    // A write to a frozen input throws here, so a script that runs through changed nothing it was given.
    expect(scripts.map((events) => { run(events); return events.length; })).toEqual(scripts.map((events) => events.length));
  });
});

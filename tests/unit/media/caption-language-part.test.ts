// The caption languages as the status read and a settings change answer them (FB-LANGS C2, design 3.6): each ticked
// language but the spoken one with its state and the part's flags, `due`, canTryAgain and noTries, from
// caption-language-state.ts's state order; fromSound; and a translated file's mark. One case per rule of 3.6's
// order and one per overlap, each showing that the earlier rule wins, with the build-brief items of 12 Dec addressed
// to C2. The wire key `due` is not the settings table's due list: it says the translation is under way or starts by
// itself, so it is true for a running attempt, which is off the list, and false for a listed language that reads
// none or too long. The browser's own reader (D2) reads every body here, so a key renamed on either side fails.
// caption-language-state.test.ts pins the states and the step's decision; lesson-status-translations.test.ts the route.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { AutoLanguage } from "@/lib/media/auto-languages";
import type { CaptionJobStatus } from "@/lib/server/media/caption-jobs";
import {
  captionLanguagesBody, isFromSound, translationBody, translationMarkBody, translationPlan, type CaptionLanguagesBody, type HeldFile,
  type LanguageFacts, type LanguageState, type StateRule, type TranslationBody, type TranslationState,
} from "@/lib/server/media/caption-language-state";
import type { TranslationMark } from "@/lib/server/media/caption-lineage";
import { DEFAULT_CAPTION_SETTINGS, MADE_BEFORE_SETTINGS } from "@/lib/server/media/caption-settings";
import { readCaptionLanguages } from "@/lib/uploads/lesson-status";
import { NEWER_SOURCE, SAVED_FILE, SOURCE_FILE, SPANISH_FILE, TUTOR_FILE } from "./fixtures/caption-translation";
import {
  attempt, ENGLISH, entry, FAILED, FAILED_AGAIN, factsOf, LIVE, NINE_HELD, settingsOf, SPANISH, STOPPED, STOPPED_AGAIN, TIMED_OUT_AGAIN, TOO_LONG,
  TUTOR_SPANISH, withSpanish,
} from "./fixtures/language-facts";

const ES: AutoLanguage = "es";
const FULL_NO_SPANISH: readonly HeldFile[] = Object.freeze([ENGLISH, ...NINE_HELD]);
const ONE_REMOVED: readonly HeldFile[] = FULL_NO_SPANISH.slice(0, -1);
// Ten languages and no English: a full video whose English was removed (mock:646's own case).
const TEN_NO_ENGLISH: readonly HeldFile[] = Object.freeze([...NINE_HELD, Object.freeze({ language: "fr-CA", fileId: TUTOR_FILE })]);
const NO_ENGLISH: readonly HeldFile[] = Object.freeze([]);
// English since an editor save or a Replace: another file than the one translated.
const NEW_ENGLISH: HeldFile = Object.freeze({ language: "en", fileId: NEWER_SOURCE });
const OFF_DUE = settingsOf({ due: [] });

const wire = (state: TranslationState, due: boolean, canTryAgain = false, noTries = false): TranslationBody =>
  ({ language: ES, state, due, canTryAgain, noTries });
/** Rule 1: under way. */
const TRANSLATING = wire("translating", true);
/** Rule 6: waiting for English, then it starts by itself. */
const WAITING = wire("waiting", true);
/** No line and no card: full (rule 2), no source and not due (rule 6), or made (rule 7). */
const NONE = wire("none", false);
/** Failed with neither flag: U3's card with its title alone (rule 3). */
const TITLE_ONLY = wire("failed", false);
/** Rule 5 with room: L5 a's Try again. */
const L5_A = wire("failed", false, true, false);
/** Rule 5 with no room: L5 b, and nothing starts by itself. */
const L5_B = wire("failed", false, false, true);
/** Rule 4: L5 b on a due start a cap holds back, which starts by itself once room frees. */
const L5_B_DUE = wire("failed", true, false, true);

const bodyOf = (facts: LanguageFacts, canChangeCaptions = true): CaptionLanguagesBody => captionLanguagesBody(translationPlan(facts), canChangeCaptions);
const spanishOf = (facts: LanguageFacts, canChangeCaptions = true): TranslationBody => {
  const [spanish] = bodyOf(facts, canChangeCaptions).translations;
  return spanish;
};
/** The data the next read holds: this read's, as its decision leaves it, with the changes. */
const nextRead = (facts: LanguageFacts, changes: Partial<LanguageFacts>): LanguageFacts => ({ ...translationPlan(facts).facts, ...changes });
/** A stopped run of Spanish, off due as any start leaves it, with its tries today. */
const stopped = (changes: Partial<LanguageFacts> = {}, attemptsToday = 1, newest = STOPPED): LanguageFacts =>
  withSpanish(newest, { settings: OFF_DUE, ...changes }, { attemptsToday });
/** Spanish's tries today changed, the rest as it was. */
const withTries = (facts: LanguageFacts, attemptsToday: number): LanguageFacts =>
  ({ ...facts, translations: facts.translations.map((spanish) => ({ ...spanish, attemptsToday })) });

describe("translationBody: a state's flags by its rule", () => {
  const state = (shown: TranslationState, rule: StateRule, room: boolean): LanguageState => ({ language: ES, state: shown, rule, room });

  it.each<readonly [string, LanguageState, boolean, TranslationBody]>([
    ["rule 1, translating: under way", state("translating", "translating", true), true, TRANSLATING],
    ["rule 2, full: nothing", state("none", "full", true), true, NONE],
    ["rule 3, too long: the title alone, though no room is left either", state("failed", "too_long", false), true, TITLE_ONLY],
    ["rule 4, a due start a cap holds back: L5 b, and it starts by itself once room frees", state("failed", "held_by_cap", false), true, L5_B_DUE],
    ["rule 5 with room: L5 a's Try again", state("failed", "standing_failure", true), true, L5_A],
    ["rule 5 with room, for a caller who may not change captions: no Try again", state("failed", "standing_failure", true), false, TITLE_ONLY],
    ["rule 5 with no room: L5 b, not due", state("failed", "standing_failure", false), true, L5_B],
    ["rule 5 with no room, for a caller who may not change captions: still no tries", state("failed", "standing_failure", false), false, L5_B],
    ["rule 6, waiting for English: due", state("waiting", "no_source", true), true, WAITING],
    ["rule 6, none", state("none", "no_source", true), true, NONE],
    ["rule 7, the catch-all", state("none", "catch_all", true), true, NONE],
  ])("%s", (_label, shown, canChangeCaptions, expected) => {
    expect(translationBody(shown, canChangeCaptions)).toEqual(expected);
    expect(Object.isFrozen(translationBody(shown, canChangeCaptions))).toBe(true);
  });
});

describe("the state order with the part's flags (3.6), one case per rule and per overlap", () => {
  it.each<readonly [string, LanguageFacts]>([
    ["a starting attempt with a live lease", withSpanish(LIVE, { settings: OFF_DUE })],
    ["a live lease on a full video", withSpanish(LIVE, { settings: OFF_DUE, held: FULL_NO_SPANISH })],
    ["a live lease with a failed attempt before it today", withSpanish(LIVE, { settings: OFF_DUE }, { attemptsToday: 2 })],
    ["a live lease with English since grown too long (brief item: rule 1 first)", withSpanish(LIVE, { settings: OFF_DUE, count: 600_000 })],
    ["an expired one the step restarts", stopped()],
    ["a start in flight from an earlier answer", factsOf({ inFlight: [ES] })],
    ["a start in flight that this read's data would refuse: 3 tries used", factsOf({ inFlight: [ES], translations: [entry(FAILED, { attemptsToday: 3 })] })],
    ["a restart in flight", stopped({ inFlight: [ES] })],
    ["a due language with a source that only the backoff holds back, no row written yet and no count", factsOf({ backoff: true })],
    ["the same with a count cached and room", factsOf({ backoff: true, count: 1_000, daySum: 0 })],
    ["a deferred Translate again so held, its row showing", withSpanish(TIMED_OUT_AGAIN, { held: [ENGLISH, SPANISH], backoff: true })],
    ["a due language the step starts right after this answer", factsOf()],
  ])("1, translating: %s", (_label, facts) => {
    expect(spanishOf(facts)).toEqual(TRANSLATING);
  });

  it.each<readonly [string, LanguageFacts]>([
    ["a standing failure", withSpanish(FAILED, { settings: OFF_DUE, held: FULL_NO_SPANISH })],
    ["a due language with a source", factsOf({ held: FULL_NO_SPANISH })],
    ["a too-long source", factsOf({ held: FULL_NO_SPANISH, count: 600_000 })],
    ["a due language with no English: no waiting line (brief item: rule 2 before rule 6, mock:646)", factsOf({ held: TEN_NO_ENGLISH })],
  ])("2, full, on a video with 10 languages: %s reads none", (_label, facts) => {
    expect(spanishOf(facts)).toEqual(NONE);
  });

  it("2, full: a stopped run holding no file reads none, back on due, and translating once a language is removed", () => {
    const facts = stopped({ held: FULL_NO_SPANISH });
    expect(translationPlan(facts).decision.actions).toEqual([{ kind: "defer", language: ES, attemptId: STOPPED.id }]);
    expect(spanishOf(facts)).toEqual(NONE);
    // Back on the settings table's due list, though the wire's due is false: nothing shows on a full video.
    expect(translationPlan(facts).facts.settings.due).toEqual(["es"]);
    expect(spanishOf(nextRead(facts, { held: ONE_REMOVED }))).toEqual(TRANSLATING);
  });

  it.each<readonly [string, LanguageFacts]>([
    ["a due language whose cached count is over 500,000", factsOf({ count: 500_001, daySum: 0 })],
    ["the same with the 3 tries used", factsOf({ count: 500_001, translations: [entry(FAILED, { attemptsToday: 3 })] })],
    ["a failed too_long attempt from the same English", withSpanish(TOO_LONG, { settings: OFF_DUE })],
    ["the same with the 3 tries used", withSpanish(TOO_LONG, { settings: OFF_DUE }, { attemptsToday: 3 })],
    ["a stopped run English since grew too long for (brief item: rule 1's neighbour)", stopped({ count: 600_000 })],
    ["a stopped run too long and with no try left (too long before the caps)", stopped({ count: 500_001 }, 3)],
  ])("3, too long: %s gives failed with neither flag, never L5 b", (_label, facts) => {
    expect(spanishOf(facts)).toEqual(TITLE_ONLY);
  });

  it("3, too long, beside it: a too_long attempt from an older English file, the source since changed, reads by rule 5 with Try again", () => {
    const older = attempt({ ...TOO_LONG, sourceFileId: TUTOR_FILE });
    expect(spanishOf(withSpanish(older, { settings: OFF_DUE }, { fromSource: null }))).toEqual(L5_A);
  });

  it("2 before 3: a stopped run English grew too long for, on a full video, is only ended and reads none", () => {
    const facts = stopped({ count: 600_000, held: FULL_NO_SPANISH });
    expect(translationPlan(facts).decision.actions).toEqual([{ kind: "end", language: ES, attemptId: STOPPED.id }]);
    expect(translationPlan(facts).facts.settings.due).toEqual([]);
    expect(spanishOf(facts)).toEqual(NONE);
  });

  it.each<readonly [string, LanguageFacts]>([
    ["the 3 tries used", factsOf({ translations: [entry(FAILED, { attemptsToday: 3 })] })],
    ["the day's characters, by a count at most 500,000", factsOf({ count: 1_001, daySum: 499_000 })],
    ["the day's characters inside a backoff (the caps come first)", factsOf({ count: 1_001, daySum: 499_000, backoff: true })],
    ["the 3 tries inside a backoff", factsOf({ backoff: true, translations: [entry(FAILED, { attemptsToday: 3 })] })],
    // The checker's case: a failed attempt with tries left, an untick and a tick (back on due), then the day's characters.
    ["a failed attempt with tries left, ticked again, then the day's characters", withSpanish(FAILED, { count: 2_000, daySum: 499_000 })],
  ])("4, due with a source and a cap: %s gives failed with noTries, due, and no Try again", (_label, facts) => {
    expect(spanishOf(facts)).toEqual(L5_B_DUE);
  });

  it.each<readonly [string, LanguageFacts, TranslationBody]>([
    ["with room: L5 a's Try again", withSpanish(FAILED, { settings: OFF_DUE }), L5_A],
    ["output_refused with tries left keeps Try again (L5's note)", withSpanish(attempt({ ...FAILED, errorCode: "output_refused" }), { settings: OFF_DUE }), L5_A],
    ["with the 3 tries used: L5 b", withSpanish(FAILED, { settings: OFF_DUE }, { attemptsToday: 3 }), L5_B],
    ["with the day's characters short: L5 b", withSpanish(FAILED, { settings: OFF_DUE, count: 2_000, daySum: 499_000 }), L5_B],
    ["a failed Translate again of the file the language holds keeps its card", withSpanish(FAILED_AGAIN, { settings: OFF_DUE, held: [ENGLISH, SPANISH] }), L5_A],
    ["a stopped run with no try left: ended, L5 b, not due", stopped({}, 3), L5_B],
    ["a stopped run with no try left whose source is in a backoff (the caps come first)", stopped({ backoff: true }, 3), L5_B],
  ])("5, a standing failure %s", (_label, facts, expected) => {
    expect(spanishOf(facts)).toEqual(expected);
  });

  it("5, a standing failure, for a caller who may not change captions: the card's facts with no Try again", () => {
    expect(spanishOf(withSpanish(FAILED, { settings: OFF_DUE }), false)).toEqual(TITLE_ONLY);
    expect(spanishOf(withSpanish(FAILED, { settings: OFF_DUE }, { attemptsToday: 3 }), false)).toEqual(L5_B);
  });

  it("6, no source: a due language with no file waits", () => {
    expect(spanishOf(factsOf({ held: NO_ENGLISH }))).toEqual(WAITING);
  });

  it("6, no source: a stopped run whose English is gone is deferred and waits, then translates once English is back", () => {
    const facts = stopped({ held: NO_ENGLISH });
    expect(translationPlan(facts).decision.actions).toEqual([{ kind: "defer", language: ES, attemptId: STOPPED.id }]);
    expect(spanishOf(facts)).toEqual(WAITING);
    expect(spanishOf(nextRead(facts, { held: [ENGLISH] }))).toEqual(TRANSLATING);
  });

  it("6, no source: a deferred Translate again whose English is gone reads none, its row showing, then translates once English is back", () => {
    const facts = stopped({ held: [SPANISH] }, 1, STOPPED_AGAIN);
    expect(spanishOf(facts)).toEqual(NONE);
    expect(translationPlan(facts).facts.settings.due).toEqual(["es"]);
    expect(spanishOf(nextRead(facts, { held: [ENGLISH, SPANISH] }))).toEqual(TRANSLATING);
  });

  it("6, no source: a standing failure whose English was removed reads none, then L5 a's Try again once English is back", () => {
    expect(spanishOf(withSpanish(FAILED, { settings: OFF_DUE, held: NO_ENGLISH }))).toEqual(NONE);
    expect(spanishOf(withSpanish(FAILED, { settings: OFF_DUE, held: [ENGLISH] }))).toEqual(L5_A);
  });

  it.each<readonly [string, LanguageFacts]>([
    ["made", withSpanish(attempt(), { settings: OFF_DUE, held: [ENGLISH, SPANISH] })],
    ["the third check's traced combination: ticked, no file, not due, no failure, no run, a source, room under 10", factsOf({ settings: OFF_DUE })],
    ["a stopped run whose language now holds the tutor's own file (C1's brief item): ended, and made", stopped({ held: [ENGLISH, TUTOR_SPANISH] })],
    ["a due language that holds the tutor's own file, taken off due by the step", factsOf({ held: [ENGLISH, TUTOR_SPANISH] })],
  ])("7, the catch-all: %s reads none with neither flag", (_label, facts) => {
    expect(spanishOf(facts)).toEqual(NONE);
  });
});

describe("the build-brief items of 12 Dec addressed to C2", () => {
  it("(1) rule 6 in its fixed order: after no speech a default-due Spanish holding no file reads none, not due, with no line", () => {
    const facts = factsOf({ held: NO_ENGLISH, jobStatus: "no_speech" });
    expect(facts.settings.due).toEqual(["es"]);
    expect(spanishOf(facts)).toEqual(NONE);
  });

  it("(2) a due Spanish with no file, no English and 3 tries used waits (rule 6), not L5 b; once English is back, L5 b (rule 4)", () => {
    const used = { translations: [entry(FAILED, { attemptsToday: 3 })] };
    expect(spanishOf(factsOf({ ...used, held: NO_ENGLISH }))).toEqual(WAITING);
    expect(spanishOf(factsOf({ ...used, held: [ENGLISH] }))).toEqual(L5_B_DUE);
  });

  it("(3) a stopped run on a full video with a try left is deferred: none while full, translating once a language is removed", () => {
    const facts = stopped({ held: FULL_NO_SPANISH }, 2);
    expect(translationPlan(facts).decision.actions).toEqual([{ kind: "defer", language: ES, attemptId: STOPPED.id }]);
    expect([spanishOf(facts), translationPlan(facts).facts.settings.due]).toEqual([NONE, ["es"]]);
    expect(spanishOf(nextRead(facts, { held: ONE_REMOVED }))).toEqual(TRANSLATING);
  });

  it("(3) its twin with 3 tries used is only ended, off due, none while full; once a language is removed L5 b, then L5 a once a try frees", () => {
    const twin = stopped({ held: FULL_NO_SPANISH }, 3);
    expect(translationPlan(twin).decision).toEqual({ actions: [{ kind: "end", language: ES, attemptId: STOPPED.id }], holds: { es: "caps" } });
    expect([spanishOf(twin), translationPlan(twin).facts.settings.due]).toEqual([NONE, []]);
    const removed = nextRead(twin, { held: ONE_REMOVED });
    expect(translationPlan(removed).decision.actions).toEqual([]);
    expect(spanishOf(removed)).toEqual(L5_B);
    expect(spanishOf(withTries(removed, 2))).toEqual(L5_A);
  });

  it("C1's pair 'too long before the caps', by its state: too long wins, the title alone, never L5 b", () => {
    expect(spanishOf(factsOf({ count: 500_001, translations: [entry(FAILED, { attemptsToday: 3 })] }))).toEqual(TITLE_ONLY);
    expect(spanishOf(stopped({ count: 500_001 }, 3))).toEqual(TITLE_ONLY);
  });

  it("C1's pair 'a full video before the source gone', by its state: none, with no waiting line, back on due for a stopped run", () => {
    expect(spanishOf(factsOf({ held: TEN_NO_ENGLISH }))).toEqual(NONE);
    const facts = stopped({ held: TEN_NO_ENGLISH });
    expect(translationPlan(facts).decision.holds).toEqual({ es: "full" });
    expect([spanishOf(facts), translationPlan(facts).facts.settings.due]).toEqual([NONE, ["es"]]);
  });

  it("the precedence's other pair by its state: the caps before a full video (only ended) and before English gone (no line, no card)", () => {
    expect(spanishOf(stopped({ held: FULL_NO_SPANISH }, 3))).toEqual(NONE);
    const gone = stopped({ held: NO_ENGLISH }, 3);
    expect(translationPlan(gone).decision.holds).toEqual({ es: "caps" });
    expect([spanishOf(gone), translationPlan(gone).facts.settings.due]).toEqual([NONE, []]);
    expect(spanishOf(nextRead(gone, { held: [ENGLISH] }))).toEqual(L5_B);
  });

  it("a start the read allows but a locked check refuses: translating in that answer, and what refused it on the next (U2)", () => {
    expect(spanishOf(factsOf())).toEqual(TRANSLATING);
    // The day's characters, once the start counted the source: the next read has the count and sums the day.
    expect(spanishOf(factsOf({ count: 1_200, daySum: 499_000 }))).toEqual(L5_B_DUE);
    // A language added meanwhile: the video is full.
    expect(spanishOf(factsOf({ held: FULL_NO_SPANISH }))).toEqual(NONE);
  });
});

describe("fromSound: whether captions in the spoken language come from the video's sound (3.6, U21, U22)", () => {
  it.each<readonly [string, CaptionJobStatus | null, readonly HeldFile[], boolean, boolean]>([
    ["no English file before the first job", null, NO_ENGLISH, false, true],
    ["while the job starts", "starting", NO_ENGLISH, false, true],
    ["while it is submitted", "submitted", NO_ENGLISH, false, true],
    ["after it failed", "failed", NO_ENGLISH, false, true],
    ["after a complete job, while its file stays", "complete", [ENGLISH], false, true],
    ["after a complete job and an editor save", "complete", [NEW_ENGLISH], false, true],
    ["after a skipped job: the tutor's own English came first", "skipped", [ENGLISH], false, false],
    ["after a held job", "held", [ENGLISH], false, false],
    ["after no speech (U22 (a))", "no_speech", NO_ENGLISH, false, false],
    ["after no speech, with the tutor's own English", "no_speech", [ENGLISH], false, false],
    ["after the automatic English was removed", "complete", NO_ENGLISH, true, false],
    ["after a removal made before spoken_removed was recorded", "complete", NO_ENGLISH, false, false],
    ["after it was removed and the tutor's own added (spoken_removed)", "complete", [ENGLISH], true, false],
    ["with the tutor's own English and no job row yet (its full-length copy pending)", null, [ENGLISH], false, false],
    ["with the tutor's own English beside a failed newest job", "failed", [ENGLISH], false, false],
    ["with the tutor's own English beside a starting job", "starting", [ENGLISH], false, false],
    ["with the tutor's own English beside a submitted job", "submitted", [ENGLISH], false, false],
  ])("%s", (_label, jobStatus, held, spokenRemoved, expected) => {
    const facts = factsOf({ jobStatus, held, settings: settingsOf({ spokenRemoved }) });
    expect(isFromSound(facts)).toBe(expected);
    expect(bodyOf(facts).fromSound).toBe(expected);
  });
});

describe("a translated file's mark (3.2)", () => {
  const mark = (changes: Partial<TranslationMark> = {}): TranslationMark => Object.freeze({ language: ES, from: "en", sourceFileId: SOURCE_FILE, machine: true, ...changes });
  const SAVED: HeldFile = Object.freeze({ language: "es", fileId: SAVED_FILE });

  it.each<readonly [string, TranslationMark, readonly HeldFile[], unknown]>([
    ["class 1, the translation's own file, with English unchanged", mark(), [ENGLISH, SPANISH], { from: "en", machine: true, stale: false }],
    ["class 2, a file the tutor saved from it in the editor", mark({ machine: false }), [ENGLISH, SAVED], { from: "en", machine: false, stale: false }],
    ["class 1 is stale once English holds another file", mark(), [NEW_ENGLISH, SPANISH], { from: "en", machine: true, stale: true }],
    ["class 2 is stale once English holds another file", mark({ machine: false }), [NEW_ENGLISH, SAVED], { from: "en", machine: false, stale: true }],
    ["never stale with no English file: Translate again waits for one (L3's note)", mark(), [SPANISH], { from: "en", machine: true, stale: false }],
  ])("%s", (_label, given, held, expected) => {
    const body = translationMarkBody(given, held);
    expect(body).toEqual(expected);
    expect(Object.isFrozen(body)).toBe(true);
  });
});

describe("the caption languages part (3.6)", () => {
  it("names the spoken language, the ticked ones, fromSound, a spoken language that can't change until Part E, and each translation", () => {
    expect(bodyOf(factsOf())).toEqual({ spoken: "en", ticked: ["en", "es"], fromSound: true, canChangeSpoken: false, translations: [TRANSLATING] });
  });

  it("reads a video with no job row and no settings row as the defaults: English and Spanish ticked, Spanish waiting", () => {
    expect(bodyOf(factsOf({ settings: DEFAULT_CAPTION_SETTINGS, held: NO_ENGLISH, jobStatus: null }))).toEqual({
      spoken: "en", ticked: ["en", "es"], fromSound: true, canChangeSpoken: false, translations: [WAITING],
    });
  });

  it("reads a video with job rows and no settings row as English alone, with no translation", () => {
    expect(bodyOf(factsOf({ settings: MADE_BEFORE_SETTINGS }))).toEqual({
      spoken: "en", ticked: ["en"], fromSound: true, canChangeSpoken: false, translations: [],
    });
  });

  it("is frozen through and through, and never changes the data it is given", () => {
    const facts = stopped({ held: FULL_NO_SPANISH }, 3);
    const copy = JSON.stringify(facts);
    const body = bodyOf(facts);
    expect([Object.isFrozen(body), Object.isFrozen(body.ticked), Object.isFrozen(body.translations), Object.isFrozen(body.translations[0])])
      .toEqual([true, true, true, true]);
    expect(JSON.stringify(facts)).toBe(copy);
  });

  it.each<readonly [string, LanguageFacts]>([
    ["translating", factsOf()],
    ["waiting", factsOf({ held: NO_ENGLISH })],
    ["L5 a", withSpanish(FAILED, { settings: OFF_DUE })],
    ["L5 b on a due start", factsOf({ translations: [entry(FAILED, { attemptsToday: 3 })] })],
    ["too long", withSpanish(TOO_LONG, { settings: OFF_DUE })],
    ["English alone", factsOf({ settings: MADE_BEFORE_SETTINGS })],
  ])("is read by the browser's reader (D2) as it was sent, so a key renamed on either side fails: %s", (_label, facts) => {
    const sent = JSON.parse(JSON.stringify(bodyOf(facts))) as unknown;
    expect(readCaptionLanguages(sent)).toStrictEqual(sent);
  });
});

// The caption languages' state order (FB-LANGS C1, design 3.4 and 3.6), one pure function of a read's data in two
// stages (brief item 5 of 12 Dec): first the step's decision by 3.4's precedence, then each language's state by
// 3.6's order on the data as that decision leaves it. Every stopped-run case asserts the decision, then the state.
// The precedence checks too long, the caps, a full video, the source gone and the backoff in that order, and the
// first that refuses decides, with no S3 read; for a stopped run, another file comes first. The state order puts a
// full video second. C2 adds the part's flags, `due`, fromSound and the marks: their rule-by-rule cases are in
// caption-language-part.test.ts; the check over every combination below covers the flags too.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { join } from "node:path";
import type { AutoLanguage } from "@/lib/media/auto-languages";
import {
  captionLanguagesBody, decidedFacts, languageStates, stepDecision, translationPlan, type Hold, type LanguageFacts, type LanguageState,
  type StepAction, type StepDecision,
} from "@/lib/server/media/caption-language-state";
import type { CaptionJobStatus } from "@/lib/server/media/caption-jobs";
import type { TranslationRecord } from "@/lib/server/media/caption-translations";
import { OLD_ATTEMPT, SPANISH_FILE, TUTOR_FILE } from "./fixtures/caption-translation";
import {
  attempt, ENGLISH, entry, FAILED, FAILED_AGAIN, factsOf, LIVE, NINE_HELD, settingsOf, SPANISH, STOPPED, STOPPED_AGAIN, TIMED_OUT_AGAIN, TOO_LONG,
  TUTOR_SPANISH, withSpanish,
} from "./fixtures/language-facts";
import { loadsFrom, SRC } from "./fixtures/module-graph";

const ES: AutoLanguage = "es";
const FULL_NO_SPANISH = Object.freeze([ENGLISH, ...NINE_HELD]);
const FULL_WITH_SPANISH = Object.freeze([ENGLISH, SPANISH, ...NINE_HELD.slice(1)]);
const NO_ENGLISH = Object.freeze([]);
const START: readonly StepAction[] = [{ kind: "start", language: ES }];
const ON_DUE = settingsOf();
const OFF_DUE = settingsOf({ due: [] });

const stateOf = (facts: LanguageFacts): LanguageState => {
  const [state] = translationPlan(facts).states;
  return state;
};
const decisionOf = (facts: LanguageFacts): StepDecision => translationPlan(facts).decision;
const ended = (id = STOPPED.id): readonly StepAction[] => [{ kind: "end", language: ES, attemptId: id }];
const deferred = (id = STOPPED.id): readonly StepAction[] => [{ kind: "defer", language: ES, attemptId: id }];
const expectState = (facts: LanguageFacts, state: string, rule: string): void => {
  expect(stateOf(facts)).toMatchObject({ language: "es", state, rule });
};

describe("a due language with no file: started right after the answer, and translating", () => {
  it("starts it when the source exists and nothing holds it back", () => {
    const facts = factsOf();
    expect(decisionOf(facts)).toEqual({ actions: START, holds: {} });
    expectState(facts, "translating", "translating");
  });

  it("starts it with a count cached and room under the day's characters, to the last character", () => {
    const facts = factsOf({ count: 1_000, daySum: 499_000 });
    expect(decisionOf(facts).actions).toEqual(START);
    expectState(facts, "translating", "translating");
  });

  it("starts a deferred Translate again of the file the language holds, which its row shows (3.4, Deferred restarts)", () => {
    const facts = withSpanish(TIMED_OUT_AGAIN, { held: [ENGLISH, SPANISH] });
    expect(decisionOf(facts).actions).toEqual(START);
    expectState(facts, "translating", "translating");
  });

  it("starts nothing for a ticked language that isn't due: the traced combination reads none (rule 7)", () => {
    const facts = factsOf({ settings: OFF_DUE });
    expect(decisionOf(facts)).toEqual({ actions: [], holds: {} });
    expect(stateOf(facts)).toEqual({ language: "es", state: "none", rule: "catch_all", room: true });
  });

  it("looks at no language but the ticked ones other than the spoken one", () => {
    const facts = factsOf({ settings: settingsOf({ languages: ["en"], due: [] }) });
    expect(translationPlan(facts)).toMatchObject({ decision: { actions: [], holds: {} }, states: [] });
  });
});

describe("a due language that holds another file: taken off due with no S3 read, and made", () => {
  it.each([
    ["the tutor's own file", TUTOR_SPANISH, null],
    ["a file a finished translation made", SPANISH, attempt()],
    ["a file whose newest attempt was a Translate again of another file, ended timed_out", TUTOR_SPANISH, TIMED_OUT_AGAIN],
  ])("%s", (_label, held, newest) => {
    const facts = newest === null ? factsOf({ held: [ENGLISH, held] }) : withSpanish(newest, { held: [ENGLISH, held] });
    const plan = translationPlan(facts);
    expect(plan.decision).toEqual({ actions: [{ kind: "drop", language: ES, fileId: held.fileId }], holds: {} });
    expect(plan.facts.settings.due).toEqual([]);
    expect(plan.states).toEqual([{ language: "es", state: "none", rule: "catch_all", room: true }]);
  });

  it("is dropped with no English, a full video, no try left and a backoff too: nothing else is checked", () => {
    const facts = factsOf({ held: [TUTOR_SPANISH, ...NINE_HELD], translations: [entry(FAILED, { attemptsToday: 3 })], backoff: true });
    expect(decisionOf(facts).actions).toEqual([{ kind: "drop", language: ES, fileId: TUTOR_FILE }]);
  });

  it("drops a due language that holds a file a failed Translate again tried to replace, which then reads by rule 5", () => {
    const facts = withSpanish(FAILED_AGAIN, { held: [ENGLISH, SPANISH] });
    const plan = translationPlan(facts);
    expect(plan.decision.actions).toEqual([{ kind: "drop", language: ES, fileId: SPANISH_FILE }]);
    expect(plan.states[0]).toMatchObject({ state: "failed", rule: "standing_failure" });
  });
});

describe("the precedence for a due start: each check decides with no S3 read, the first that refuses first", () => {
  it.each<readonly [string, Partial<LanguageFacts>, Hold, string, string]>([
    ["too long, by the cached count over 500,000 on its own", { count: 500_001, daySum: 0 }, "too_long", "failed", "too_long"],
    ["too long, by the count and with 3 tries used (too long first, never L5 b)", { count: 500_001, translations: [entry(FAILED, { attemptsToday: 3 })] }, "too_long", "failed", "too_long"],
    ["3 tries used today", { translations: [entry(FAILED, { attemptsToday: 3 })] }, "caps", "failed", "held_by_cap"],
    ["the day's characters by the cached count", { count: 1_001, daySum: 499_000 }, "caps", "failed", "held_by_cap"],
    ["the caps inside a backoff (the caps come first)", { count: 1_001, daySum: 499_000, backoff: true }, "caps", "failed", "held_by_cap"],
    ["a full video, the language holding no file", { held: FULL_NO_SPANISH }, "full", "none", "full"],
    ["a full video and 3 tries used (the caps first, but nothing shows on a full video)", { held: FULL_NO_SPANISH, translations: [entry(FAILED, { attemptsToday: 3 })] }, "caps", "none", "full"],
    ["the source gone", { held: NO_ENGLISH }, "source_gone", "waiting", "no_source"],
    ["the source gone on a full video", { held: NINE_HELD.concat([{ language: "fr-CA", fileId: TUTOR_FILE }]) }, "full", "none", "full"],
    ["the source in a backoff, no count cached", { backoff: true }, "backoff", "translating", "translating"],
    ["the source in a backoff, a count cached with room", { backoff: true, count: 1_000, daySum: 0 }, "backoff", "translating", "translating"],
  ])("%s", (_label, changes, hold, state, rule) => {
    const facts = factsOf(changes);
    expect(decisionOf(facts)).toEqual({ actions: [], holds: { es: hold } });
    expectState(facts, state, rule);
    expect(translationPlan(facts).facts.settings.due).toEqual(["es"]);
  });

  it("reads too long from the persisted too_long row from this same English file, though no count is cached (after a restart)", () => {
    const facts = withSpanish(TOO_LONG, { settings: ON_DUE });
    expect(decisionOf(facts)).toEqual({ actions: [], holds: { es: "too_long" } });
    expectState(facts, "failed", "too_long");
  });

  it("doesn't read a too_long row from an older English file as this one's: it starts", () => {
    const older = attempt({ ...TOO_LONG, sourceFileId: TUTOR_FILE });
    const facts = factsOf({ translations: [entry(older, { fromSource: null })] });
    expect(decisionOf(facts).actions).toEqual(START);
  });

  it("with no English and 3 tries used, Spanish waits (rule 6), not L5 b; once English is back it is L5 b (rule 4)", () => {
    const used = { translations: [entry(FAILED, { attemptsToday: 3 })] };
    expect(decisionOf(factsOf({ ...used, held: NO_ENGLISH })).holds).toEqual({ es: "caps" });
    expectState(factsOf({ ...used, held: NO_ENGLISH }), "waiting", "no_source");
    expectState(factsOf(used), "failed", "held_by_cap");
  });

  it("with no English after no speech, a due Spanish reads none, with no line (rule 6 (i))", () => {
    expectState(factsOf({ held: NO_ENGLISH, jobStatus: "no_speech" }), "none", "no_source");
  });

  it("starts again by itself once what held it clears: a language removed, English back, the backoff over", () => {
    expect(decisionOf(factsOf({ held: FULL_NO_SPANISH.slice(0, -1) })).actions).toEqual(START);
    expect(decisionOf(factsOf({ held: [ENGLISH] })).actions).toEqual(START);
    expect(decisionOf(factsOf({ backoff: false })).actions).toEqual(START);
  });
});

describe("a run in progress: nothing more is scheduled for it, and it reads translating (rule 1)", () => {
  it.each<readonly [string, Partial<LanguageFacts>]>([
    ["alone", {}],
    ["on a full video", { held: FULL_NO_SPANISH }],
    ["with English since grown too long", { count: 600_000 }],
    ["with 3 tries used", {}],
    ["with English gone", { held: NO_ENGLISH }],
  ])("a live lease: %s", (_label, changes) => {
    const facts = withSpanish(LIVE, { settings: OFF_DUE, ...changes }, { attemptsToday: 3 });
    expect(decisionOf(facts)).toEqual({ actions: [], holds: {} });
    expectState(facts, "translating", "translating");
  });

  it.each<readonly [string, LanguageFacts]>([
    ["a due start", factsOf({ inFlight: [ES] })],
    ["a start this read would refuse for 3 tries", factsOf({ inFlight: [ES], translations: [entry(FAILED, { attemptsToday: 3 })] })],
    ["a start whose language now holds the tutor's own file", factsOf({ inFlight: [ES], held: [ENGLISH, TUTOR_SPANISH] })],
    ["a start on a video now full", factsOf({ inFlight: [ES], held: FULL_NO_SPANISH })],
    ["a stopped run's restart", withSpanish(STOPPED, { inFlight: [ES], settings: OFF_DUE })],
  ])("in flight from an earlier answer, whatever this read's data says: %s", (_label, facts) => {
    expect(decisionOf(facts)).toEqual({ actions: [], holds: {} });
    expectState(facts, "translating", "translating");
  });
});

describe("a stopped run: the decision, then the state on the data as it leaves it (brief item 5)", () => {
  const stopped = (changes: Partial<LanguageFacts> = {}, newest: TranslationRecord = STOPPED, attemptsToday = 1): LanguageFacts =>
    withSpanish(newest, { settings: OFF_DUE, ...changes }, { attemptsToday });

  it("restarts it when nothing holds it back, and it reads translating", () => {
    const facts = stopped();
    expect(decisionOf(facts)).toEqual({ actions: [{ kind: "restart", language: ES, attemptId: STOPPED.id }], holds: {} });
    expectState(facts, "translating", "translating");
  });

  it("restarts a stopped Translate again of the file the language still holds", () => {
    const facts = stopped({ held: [ENGLISH, SPANISH] }, STOPPED_AGAIN);
    expect(decisionOf(facts).actions).toEqual([{ kind: "restart", language: ES, attemptId: STOPPED_AGAIN.id }]);
    expectState(facts, "translating", "translating");
  });

  it("restarts under the cap once its own reservation is lowered to what it sent: 300,000 crashed after 100,000 needs 400,000", () => {
    const crashed = attempt({ ...STOPPED, charCount: 300_000, sentChars: 100_000 });
    const facts = stopped({ count: 300_000, daySum: 300_000 }, crashed);
    expect(decisionOf(facts).actions).toEqual([{ kind: "restart", language: ES, attemptId: crashed.id }]);
  });

  describe("only ended, and off due (endStoppedTranslation)", () => {
    it("another file first: the tutor's own, saved while the run was stopped, reads as made, with no S3 read", () => {
      const facts = stopped({ held: [ENGLISH, TUTOR_SPANISH], backoff: true, count: 600_000 }, STOPPED, 3);
      const plan = translationPlan(facts);
      expect(plan.decision).toEqual({ actions: ended(), holds: {} });
      expect(plan.facts.settings.due).toEqual([]);
      expect(plan.facts.translations[0].newest).toMatchObject({ status: "failed", errorCode: "timed_out", charCount: 400, leaseExpired: false });
      expect(plan.states).toEqual([{ language: "es", state: "none", rule: "catch_all", room: false }]);
    });

    it("another file for a Translate again: the language holds a file other than the one it replaces", () => {
      const facts = stopped({ held: [ENGLISH, TUTOR_SPANISH] }, STOPPED_AGAIN);
      expect(decisionOf(facts)).toEqual({ actions: ended(), holds: {} });
      expectState(facts, "none", "catch_all");
    });

    it("too long: reads U3's title-only card (rule 3)", () => {
      const facts = stopped({ count: 500_001 });
      expect(decisionOf(facts)).toEqual({ actions: ended(), holds: { es: "too_long" } });
      expectState(facts, "failed", "too_long");
      expect(translationPlan(facts).facts.settings.due).toEqual([]);
    });

    it("3 tries used: reads L5 b (rule 5, no room)", () => {
      const facts = stopped({}, STOPPED, 3);
      expect(decisionOf(facts)).toEqual({ actions: ended(), holds: { es: "caps" } });
      expect(stateOf(facts)).toEqual({ language: "es", state: "failed", rule: "standing_failure", room: false });
    });

    it("the day's characters, with its own reservation lowered first: reads L5 b (rule 5, no room)", () => {
      const facts = stopped({ count: 1_200, daySum: 500_000 });
      expect(decisionOf(facts)).toEqual({ actions: ended(), holds: { es: "caps" } });
      expect(stateOf(facts)).toEqual({ language: "es", state: "failed", rule: "standing_failure", room: false });
      expect(translationPlan(facts).facts.daySum).toBe(499_200);
    });

    it("a stopped run of a language that is no longer ticked, which no state shows", () => {
      const facts = stopped({ settings: settingsOf({ languages: ["en"], due: [] }) });
      expect(translationPlan(facts)).toMatchObject({ decision: { actions: ended(), holds: {} }, states: [] });
    });
  });

  describe("deferred: ended and back on due, so it starts again by itself (deferRestart)", () => {
    it("a full video: reads none (rule 2) until a language is removed", () => {
      const facts = stopped({ held: FULL_NO_SPANISH });
      const plan = translationPlan(facts);
      expect(plan.decision).toEqual({ actions: deferred(), holds: { es: "full" } });
      expect(plan.facts.settings.due).toEqual(["es"]);
      expect(plan.states[0]).toMatchObject({ state: "none", rule: "full" });
      expect(decisionOf({ ...plan.facts, held: FULL_NO_SPANISH.slice(0, -1) }).actions).toEqual(START);
    });

    it("English gone: waits (rule 6) until English is back", () => {
      const facts = stopped({ held: NO_ENGLISH });
      const plan = translationPlan(facts);
      expect(plan.decision).toEqual({ actions: deferred(), holds: { es: "source_gone" } });
      expect(plan.states[0]).toMatchObject({ state: "waiting", rule: "no_source" });
      expect(decisionOf({ ...plan.facts, held: [ENGLISH] }).actions).toEqual(START);
    });

    it("English gone for a Translate again: its row shows and it reads none (rule 6), then starts as that Translate again", () => {
      const facts = stopped({ held: [SPANISH] }, STOPPED_AGAIN);
      const plan = translationPlan(facts);
      expect(plan.decision).toEqual({ actions: deferred(), holds: { es: "source_gone" } });
      expect(plan.states[0]).toMatchObject({ state: "none", rule: "no_source" });
      expect(decisionOf({ ...plan.facts, held: [ENGLISH, SPANISH] }).actions).toEqual(START);
    });

    it("the source in a backoff: reads translating (rule 1), then starts once the backoff is over", () => {
      const facts = stopped({ backoff: true });
      const plan = translationPlan(facts);
      expect(plan.decision).toEqual({ actions: deferred(), holds: { es: "backoff" } });
      expect(plan.states[0]).toMatchObject({ state: "translating", rule: "translating" });
      expect(decisionOf({ ...plan.facts, backoff: false }).actions).toEqual(START);
    });
  });
});

describe("the line between ending a stopped run and deferring it (brief item 4)", () => {
  const stopped = (changes: Partial<LanguageFacts>, attemptsToday = 1): LanguageFacts =>
    withSpanish(STOPPED, { settings: OFF_DUE, ...changes }, { attemptsToday });

  it("the caps before a full video: no try left is only ended and stays off due; with a try left it is deferred", () => {
    const capped = translationPlan(stopped({ held: FULL_NO_SPANISH }, 3));
    expect(capped.decision).toEqual({ actions: ended(), holds: { es: "caps" } });
    expect(capped.facts.settings.due).toEqual([]);
    expect(capped.states[0]).toMatchObject({ state: "none", rule: "full" });
    const freed = translationPlan({ ...capped.facts, held: FULL_NO_SPANISH.slice(0, -1) });
    expect(freed.decision.actions).toEqual([]);
    expect(freed.states[0]).toMatchObject({ state: "failed", rule: "standing_failure", room: false });
    const roomy = translationPlan(stopped({ held: FULL_NO_SPANISH }));
    expect(roomy.decision).toEqual({ actions: deferred(), holds: { es: "full" } });
    expect(roomy.facts.settings.due).toEqual(["es"]);
  });

  it.each<readonly [string, Partial<LanguageFacts>, number, Hold]>([
    ["too long before a full video", { count: 500_001, held: FULL_NO_SPANISH }, 1, "too_long"],
    ["too long before a backoff", { count: 500_001, backoff: true }, 1, "too_long"],
    ["the caps before a backoff: no try left with its source in a backoff", { backoff: true }, 3, "caps"],
    ["the caps before English gone", { held: NO_ENGLISH }, 3, "caps"],
    ["the day's characters before a backoff", { count: 1_200, daySum: 500_000, backoff: true }, 1, "caps"],
  ])("%s: only ended, off due", (_label, changes, attemptsToday, hold) => {
    const plan = translationPlan(stopped(changes, attemptsToday));
    expect(plan.decision).toEqual({ actions: ended(), holds: { es: hold } });
    expect(plan.facts.settings.due).toEqual([]);
  });

  it("decides the same either way where the order changes nothing: too long before the caps, a full video before English gone", () => {
    expect(decisionOf(stopped({ count: 500_001 }, 3))).toEqual({ actions: ended(), holds: { es: "too_long" } });
    expect(decisionOf(stopped({ held: NINE_HELD.concat([{ language: "fr-CA", fileId: TUTOR_FILE }]) }))).toEqual({ actions: deferred(), holds: { es: "full" } });
  });
});

describe("the state order past the precedence", () => {
  it.each<readonly [string, LanguageFacts, string, string, boolean]>([
    ["a standing failure with room: L5 a's Try again (rule 5)", withSpanish(FAILED, { settings: OFF_DUE }), "failed", "standing_failure", true],
    ["an output_refused failure keeps Try again while tries are left", withSpanish(attempt({ ...FAILED, errorCode: "output_refused" }), { settings: OFF_DUE }), "failed", "standing_failure", true],
    ["a standing failure with 3 tries used: L5 b (rule 5)", withSpanish(FAILED, { settings: OFF_DUE }, { attemptsToday: 3 }), "failed", "standing_failure", false],
    ["a standing failure the day's characters stop", withSpanish(FAILED, { settings: OFF_DUE, count: 2_000, daySum: 499_000 }), "failed", "standing_failure", false],
    ["a failed Translate again of the file the language holds keeps its card", withSpanish(FAILED_AGAIN, { settings: OFF_DUE, held: [ENGLISH, SPANISH] }), "failed", "standing_failure", true],
    ["a failed attempt from an older English file, the source since changed: Try again (rule 5)", withSpanish(attempt({ ...TOO_LONG, sourceFileId: TUTOR_FILE }), { settings: OFF_DUE }, { fromSource: null }), "failed", "standing_failure", true],
    ["a too_long failure from this English: U3's title-only card (rule 3)", withSpanish(TOO_LONG, { settings: OFF_DUE }), "failed", "too_long", true],
    ["a standing failure on a full video: nothing (rule 2)", withSpanish(FAILED, { settings: OFF_DUE, held: FULL_NO_SPANISH }), "none", "full", true],
    ["a standing failure whose English was then removed: none (rule 6)", withSpanish(FAILED, { settings: OFF_DUE, held: NO_ENGLISH }), "none", "no_source", true],
    ["a failure beside a file the language holds is no standing failure: made", withSpanish(FAILED, { settings: OFF_DUE, held: [ENGLISH, TUTOR_SPANISH] }), "none", "catch_all", true],
    ["made: none (rule 7)", withSpanish(attempt(), { settings: OFF_DUE, held: [ENGLISH, SPANISH] }), "none", "catch_all", true],
    ["a held attempt with no file, not due: none (rule 7)", withSpanish(attempt({ ...FAILED, status: "held", errorCode: null }), { settings: OFF_DUE }), "none", "catch_all", true],
    ["no English, not due, no failure: none (rule 6)", factsOf({ settings: OFF_DUE, held: NO_ENGLISH }), "none", "no_source", true],
    ["a full video with the language holding a file reads by the rest: made", factsOf({ settings: OFF_DUE, held: FULL_WITH_SPANISH }), "none", "catch_all", true],
  ])("%s", (_label, facts, state, rule, room) => {
    expect(translationPlan(facts).decision).toEqual({ actions: [], holds: {} });
    expect(stateOf(facts)).toEqual({ language: "es", state, rule, room });
  });
});

describe("the stages one by one", () => {
  it("decidedFacts gives the facts back unchanged when the decision changes nothing", () => {
    const facts = factsOf();
    expect(decidedFacts(facts, stepDecision(facts))).toBe(facts);
  });

  it("decidedFacts applies an end to the newest attempt and its fromSource twin, and lowers the day's sum by what it never sent", () => {
    const facts = withSpanish(STOPPED, { settings: OFF_DUE, count: 1_200, daySum: 1_200 }, { attemptsToday: 3 });
    const decided = decidedFacts(facts, stepDecision(facts));
    expect(decided.translations[0].newest).toEqual({ ...STOPPED, status: "failed", errorCode: "timed_out", charCount: 400, leaseExpired: false });
    expect(decided.translations[0].fromSource).toBe(decided.translations[0].newest);
    expect(decided.daySum).toBe(400);
    expect(Object.isFrozen(decided) && Object.isFrozen(decided.settings) && Object.isFrozen(decided.translations[0])).toBe(true);
  });

  it("decidedFacts leaves an unread day's sum unread", () => {
    const facts = withSpanish(STOPPED, { settings: OFF_DUE }, { attemptsToday: 3 });
    expect(decidedFacts(facts, stepDecision(facts)).daySum).toBeNull();
  });

  it("decidedFacts keeps a fromSource that is another attempt as it was", () => {
    const older = attempt({ ...FAILED, id: OLD_ATTEMPT });
    const facts = withSpanish(STOPPED, { settings: OFF_DUE }, { attemptsToday: 3, fromSource: older });
    expect(decidedFacts(facts, stepDecision(facts)).translations[0].fromSource).toBe(older);
  });

  it("languageStates reads the decision it is given: a start scheduled reads translating", () => {
    const facts = factsOf({ settings: OFF_DUE });
    expect(languageStates(facts, { actions: START, holds: {} })[0].state).toBe("translating");
    expect(languageStates(facts, { actions: [], holds: {} })[0].state).toBe("none");
  });

  it("never changes the facts it is given", () => {
    const facts = withSpanish(STOPPED, { settings: OFF_DUE, held: FULL_NO_SPANISH, count: 10, daySum: 20 });
    const copy = JSON.stringify(facts);
    translationPlan(facts);
    expect(JSON.stringify(facts)).toBe(copy);
  });
});

// Every combination of the data the order reads, built so each is one a read could hold: a count and a
// fromSource only with a source. The one rule (3.6 rule 1) is checked against the decision for each, and the
// decision against the precedence's own outcome, so the line and what happens next can't drift apart.
describe("every combination of the data", () => {
  type Spanish = { readonly file: "none" | "own" | "made"; readonly newest: TranslationRecord | null; readonly attemptsToday: number };
  const NEWEST: readonly (TranslationRecord | null)[] = [
    null, LIVE, STOPPED, STOPPED_AGAIN, FAILED, FAILED_AGAIN, TIMED_OUT_AGAIN, TOO_LONG, attempt(), attempt({ ...FAILED, status: "held", errorCode: null }),
  ];
  const FILES: Readonly<Record<Spanish["file"], readonly typeof ENGLISH[]>> = { none: [], own: [TUTOR_SPANISH], made: [SPANISH] };
  const JOBS: readonly CaptionJobStatus[] = ["complete", "no_speech"];

  function* combinations(): Generator<LanguageFacts> {
    for (const file of ["none", "own", "made"] as const) for (const newest of NEWEST) for (const attemptsToday of [0, 3])
      for (const due of [true, false]) for (const source of [true, false]) for (const count of source ? [null, 1_000, 600_000] : [null])
        for (const daySum of count === null ? [null] : [0, 499_500]) for (const full of [true, false]) for (const backoff of source ? [true, false] : [false])
          for (const inFlight of [true, false]) for (const jobStatus of JOBS) {
            const others = full ? NINE_HELD.slice(file === "none" ? 0 : 1) : [];
            const held = [...(source ? [ENGLISH] : []), ...FILES[file], ...others];
            const translations = newest === null ? [] : [entry(newest, { attemptsToday: Math.max(attemptsToday, 1), fromSource: source ? newest : null })];
            yield factsOf({
              settings: settingsOf({ due: due ? ["es"] : [] }), held, translations, jobStatus, count, daySum, backoff, inFlight: inFlight ? [ES] : [],
            });
          }
  }

  const all = [...combinations()];

  it("covers thousands of reads", () => {
    expect(all.length).toBeGreaterThan(10_000);
  });

  it("gives each ticked language a state, at most one start or restart, and a state translating exactly by the one rule", () => {
    const wrong: string[] = [];
    for (const facts of all) {
      const plan = translationPlan(facts);
      const newest = facts.translations[0]?.newest ?? null;
      const launches = plan.decision.actions.filter((action) => action.kind === "start" || action.kind === "restart");
      const live = newest?.status === "starting" && !newest.leaseExpired;
      const inFlight = facts.inFlight.includes(ES);
      const file = facts.held.find((held) => held.language === "es")?.fileId ?? null;
      const dueToStart = plan.facts.settings.due.includes(ES) && (file === null || (plan.facts.translations[0]?.newest.errorCode === "timed_out"
        && plan.facts.translations[0]?.newest.replacesFileId === file));
      const oneRule = live || inFlight || launches.length > 0 || (dueToStart && plan.decision.holds.es === "backoff");
      const quiet = (live || inFlight) && plan.decision.actions.length > 0;
      if (plan.states.length !== 1 || launches.length > 1 || (plan.states[0].state === "translating") !== oneRule || quiet) {
        wrong.push(JSON.stringify({ facts, plan }));
      }
    }
    expect(wrong.slice(0, 3)).toEqual([]);
  });

  it("ends or defers only a stopped run, drops due only for a due language that holds another file, and launches only past every check", () => {
    const wrong: string[] = [];
    for (const facts of all) {
      const { decision } = translationPlan(facts);
      const newest = facts.translations[0]?.newest ?? null;
      const stopped = newest?.status === "starting" && newest.leaseExpired;
      for (const action of decision.actions) {
        const fits = action.kind === "drop" ? facts.settings.due.includes(ES) && !stopped
          : action.kind === "start" ? !stopped && decision.holds.es === undefined
            : action.kind === "restart" ? stopped && decision.holds.es === undefined
              : stopped && (action.kind === "end" ? decision.holds.es !== "full" && decision.holds.es !== "source_gone" && decision.holds.es !== "backoff"
                : decision.holds.es === "full" || decision.holds.es === "source_gone" || decision.holds.es === "backoff");
        if (!fits) wrong.push(JSON.stringify({ facts, decision }));
      }
    }
    expect(wrong.slice(0, 3)).toEqual([]);
  });

  // C2: `due` is true exactly in rules 1 and 4 and in rule 6's waiting, and then something is under way or on the
  // settings' due list to start by itself; Try again and no tries are never both true, and both are false outside
  // rules 4 and 5; Try again needs room and a caller who may change captions, and no tries is exactly the lack of room.
  it("gives each language the part's flags by one rule, for a caller who may change captions and one who may not (C2)", () => {
    const wrong: string[] = [];
    for (const facts of all) {
      const plan = translationPlan(facts);
      const [state] = plan.states;
      const newest = facts.translations[0]?.newest ?? null;
      const underWay = (newest?.status === "starting" && !newest.leaseExpired) || facts.inFlight.includes(ES)
        || plan.decision.actions.some((action) => action.kind === "start" || action.kind === "restart") || plan.facts.settings.due.includes(ES);
      for (const canChangeCaptions of [true, false]) {
        const [body] = captionLanguagesBody(plan, canChangeCaptions).translations;
        const due = body.state === "translating" || body.state === "waiting" || state.rule === "held_by_cap";
        const capRule = state.rule === "held_by_cap" || state.rule === "standing_failure";
        const flagsFit = state.rule === "held_by_cap" ? !body.canTryAgain && body.noTries
          : state.rule === "standing_failure" ? body.canTryAgain === (state.room && canChangeCaptions) && body.noTries === !state.room
            : !body.canTryAgain && !body.noTries;
        if (body.state !== state.state || body.due !== due || (body.due && !underWay) || (body.canTryAgain && body.noTries) || !flagsFit
          || (!capRule && (body.canTryAgain || body.noTries))) {
          wrong.push(JSON.stringify({ facts, state, body, canChangeCaptions }));
        }
      }
    }
    expect(wrong.slice(0, 3)).toEqual([]);
  });
});

describe("what the module loads", () => {
  it("is pure: no AWS SDK package, no clients, no Next.js and no clock or log of its own", () => {
    const { files, packages } = loadsFrom(join(SRC, "lib", "server", "media", "caption-language-state.ts"));
    expect(packages.filter((name) => /^(?:@aws-sdk\/|@smithy\/|next)/.test(name))).toEqual([]);
    expect(files.map((file) => file.split(/[\\/]/).pop())).not.toEqual(expect.arrayContaining(["clients.ts"]));
    expect(files.map((file) => file.split(/[\\/]/).pop())).not.toEqual(expect.arrayContaining(["translate-client.ts"]));
  });
});

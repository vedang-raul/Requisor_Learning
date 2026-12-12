// The caption languages' state order (FB-LANGS design 3.4 and 3.6), as one pure function of a read's data in two
// stages, so the line the tutor sees and what the translation step does next come from one place (decision 29).
// First, the step's decision by 3.4's precedence, for each ticked language but the spoken one: a start or a
// restart, a stopped run's end (back on due or only ended), or a due language taken off due. Second, each such
// language's state by 3.6's order, on the data as that decision leaves it, an ended or deferred attempt applied.
// The two orders differ on purpose. The precedence checks the caps before a full video, since a cap would still
// refuse once a language is removed, so a stopped run it refuses has failed and is only ended, while a full video
// only defers one. The state order puts a full video second, since nothing shows there whatever else holds (L1's
// note, mock:646). The status read and a settings change build their part from these states (task C2): each
// language's flags, `due` among them, whether the spoken language's captions come from the video's sound, and a
// translated file's mark. No clock, no database read, no AWS call and no log here.
import { AUTO_LANGUAGES, type AutoLanguage } from "@/lib/media/auto-languages";
import type { CaptionJobStatus } from "./caption-jobs";
import type { TranslationMark } from "./caption-lineage";
import type { CaptionSettings } from "./caption-settings";
import { TRANSLATION_CHARS_PER_DAY, TRANSLATIONS_PER_LANGUAGE_PER_DAY, type LanguageTranslations, type TranslationRecord } from "./caption-translations";
import { CAPTION_LANGUAGES_MAX } from "./fields";

/** A caption file the video holds: its language and its file id. */
export type HeldFile = { readonly language: string; readonly fileId: string };

/** What a read holds of a video's caption languages, the step's memory in this process included (design 3.4). */
export type LanguageFacts = {
  /** The video's settings: its row, or the reading effectiveSettings gives a video with none. */
  readonly settings: CaptionSettings;
  /** The video's caption files, in every language. */
  readonly held: readonly HeldFile[];
  /** Each language's newest attempt, with today's count and the newest attempt from the spoken language's current file. */
  readonly translations: readonly LanguageTranslations[];
  /** The status of the video's newest caption job, which is in its spoken language; null with none. */
  readonly jobStatus: CaptionJobStatus | null;
  /** The source's characters, cached by its file id; null until a read of that file counted them. */
  readonly count: number | null;
  /** The characters reserved in the last 24 hours, summed without a lock; null when not read. */
  readonly daySum: number | null;
  /** A read of the source's file id failed about a minute ago or less. */
  readonly backoff: boolean;
  /** Languages whose start or restart an earlier answer scheduled and that has not committed, been refused or failed yet. */
  readonly inFlight: readonly AutoLanguage[];
};

/** The precedence's checks (3.4), in order: the first that refuses a start or a restart decides. */
export type Hold = "too_long" | "caps" | "full" | "source_gone" | "backoff";

/**
 * What the step does for one language right after the answer: start a due language; restart a stopped run;
 * end a stopped run (endStoppedTranslation, off due) or defer it (deferRestart, back on due); or take a due
 * language that holds another file off due (dropDue), with no S3 read.
 */
export type StepAction =
  | { readonly kind: "start"; readonly language: AutoLanguage }
  | { readonly kind: "restart" | "end" | "defer"; readonly language: AutoLanguage; readonly attemptId: string }
  | { readonly kind: "drop"; readonly language: AutoLanguage; readonly fileId: string };

/** The step's decision: what it does, and for each language the precedence held back, which check decided. */
export type StepDecision = { readonly actions: readonly StepAction[]; readonly holds: Readonly<Partial<Record<AutoLanguage, Hold>>> };

/** A translation language's state, as the Captions area draws it (3.7). */
export type TranslationState = "translating" | "none" | "failed" | "waiting";

/**
 * Which rule of 3.6's order gave the state: 1 translating; 2 full; 3 too long; 4 a due start held back by a cap;
 * 5 a standing failure; 6 no source; 7 the catch-all, made among it.
 */
export type StateRule = "translating" | "full" | "too_long" | "held_by_cap" | "standing_failure" | "no_source" | "catch_all";

/** One language's state, its rule, and whether a try is left today with room under the day's characters by the cached count. */
export type LanguageState = { readonly language: AutoLanguage; readonly state: TranslationState; readonly rule: StateRule; readonly room: boolean };

/** Both stages for one read: the decision, the data as it leaves it, and the states. */
export type TranslationPlan = { readonly decision: StepDecision; readonly facts: LanguageFacts; readonly states: readonly LanguageState[] };

/**
 * One ticked language but the spoken one, as the status read and a settings change answer it (3.6). `due`: the
 * translation is under way or will start by itself (rules 1 and 4, and rule 6's waiting); it is not the settings
 * table's due list, so it is true for a running attempt, which is off that list, and false for a listed language
 * that reads none or too long. canTryAgain and noTries pick L5's card, and are never both true.
 */
export type TranslationBody = {
  readonly language: AutoLanguage;
  readonly state: TranslationState;
  readonly due: boolean;
  readonly canTryAgain: boolean;
  readonly noTries: boolean;
};

/**
 * The caption part's languages (3.6), answered only while translation is on: the spoken language, the ticked ones
 * (the spoken one among them), whether captions in the spoken language come from the video's sound, whether the
 * tutor may change the spoken language, and each other ticked language's translation.
 */
export type CaptionLanguagesBody = {
  readonly spoken: AutoLanguage;
  readonly ticked: readonly AutoLanguage[];
  readonly fromSound: boolean;
  readonly canChangeSpoken: boolean;
  readonly translations: readonly TranslationBody[];
};

/**
 * A translated file's mark (3.2), classes 1 and 2: the language it was translated from; whether the file is still the
 * machine's own (false once the tutor saved it in the editor); and whether that language now holds another file.
 */
export type TranslationMarkBody = { readonly from: AutoLanguage; readonly machine: boolean; readonly stale: boolean };

type Entry = LanguageTranslations | null;

// A stopped run refused by one of these has failed and is only ended; by any other, a passing condition, deferred.
const ENDING_HOLDS: readonly Hold[] = ["too_long", "caps"];

// No captions will be made from the sound after these (U22): a skipped job (the tutor's own file came first), a held
// one (its result wasn't used) or no speech found.
const NOT_FROM_SOUND: readonly CaptionJobStatus[] = ["skipped", "held", "no_speech"];

// "Spoken in" stays greyed on English until Part E, lectures spoken in Spanish, is built (U18 (a)).
const CAN_CHANGE_SPOKEN = false;

const fileIn = (held: readonly HeldFile[], language: string): string | null => held.find((file) => file.language === language)?.fileId ?? null;
const sourceOf = (facts: LanguageFacts): string | null => fileIn(facts.held, facts.settings.spokenLanguage);
const entryOf = (facts: LanguageFacts, language: AutoLanguage): Entry => facts.translations.find((entry) => entry.language === language) ?? null;
const targetsOf = (settings: CaptionSettings): readonly AutoLanguage[] => settings.languages.filter((language) => language !== settings.spokenLanguage);
const isLive = (newest: TranslationRecord | null): boolean => newest !== null && newest.status === "starting" && !newest.leaseExpired;
const isStopped = (newest: TranslationRecord | null): newest is TranslationRecord => newest !== null && newest.status === "starting" && newest.leaseExpired;

// A deferred Translate again (3.4): the newest attempt, ended timed_out, was replacing exactly the file the language holds.
const replacesHeld = (newest: TranslationRecord | null, file: string | null): boolean =>
  file !== null && newest !== null && newest.status === "failed" && newest.errorCode === "timed_out" && newest.replacesFileId === file;

// Due to start (3.6): on due, holding no file or exactly the file a deferred Translate again replaces.
const isDueToStart = (facts: LanguageFacts, language: AutoLanguage, newest: TranslationRecord | null, file: string | null): boolean =>
  facts.settings.due.includes(language) && (file === null || replacesHeld(newest, file));

// Too long (rule 3): the newest attempt from the source's own file id failed too_long, a row that persists, or the
// source's cached count is over the day's characters on its own. Never without a source.
function isTooLong(facts: LanguageFacts, entry: Entry): boolean {
  if (sourceOf(facts) === null) return false;
  const fromSource = entry?.fromSource ?? null;
  const refused = fromSource !== null && fromSource.status === "failed" && fromSource.errorCode === "too_long";
  return refused || (facts.count !== null && facts.count > TRANSLATION_CHARS_PER_DAY);
}

// A try left today and, by the cached count, room under the day's characters; no count cached counts as room. A
// stopped run's restart ends it first, lowering its reservation to what it sent, in the same transaction, so what it
// never sent is free again for the restart (3.4, Lease and restart).
function hasRoom(facts: LanguageFacts, entry: Entry, stopped: TranslationRecord | null): boolean {
  if ((entry?.attemptsToday ?? 0) >= TRANSLATIONS_PER_LANGUAGE_PER_DAY) return false;
  if (facts.count === null || facts.daySum === null) return true;
  const freed = stopped === null ? 0 : stopped.charCount - stopped.sentChars;
  return facts.daySum - freed + facts.count <= TRANSLATION_CHARS_PER_DAY;
}

// 3.4's precedence: too long, the caps, the video full, the source gone, the backoff. The first two are the
// translation's own refusals; the last three are passing conditions. The caps keep a due start due, shown as L5 b
// (rule 4) once English exists; with no English, rule 6 shows it instead (the waiting line while it holds no file),
// since rule 4 needs a source (brief item 2 of 12 Dec).
function holdOf(facts: LanguageFacts, entry: Entry, file: string | null, stopped: TranslationRecord | null): Hold | null {
  if (isTooLong(facts, entry)) return "too_long";
  if (!hasRoom(facts, entry, stopped)) return "caps";
  if (file === null && facts.held.length >= CAPTION_LANGUAGES_MAX) return "full";
  if (sourceOf(facts) === null) return "source_gone";
  return facts.backoff ? "backoff" : null;
}

type Decided = { readonly action: StepAction | null; readonly hold: Hold | null };

// A stopped run: another file first, so the tutor's own file, saved while the run was stopped, is used (L2's note,
// mock:710); then the precedence, whose own refusals only end the run and whose passing conditions defer it.
function stoppedRun(facts: LanguageFacts, language: AutoLanguage, entry: Entry, stopped: TranslationRecord, file: string | null): Decided {
  const attemptId = stopped.id;
  if (file !== stopped.replacesFileId) return { action: { kind: "end", language, attemptId }, hold: null };
  const hold = holdOf(facts, entry, file, stopped);
  if (hold === null) return { action: { kind: "restart", language, attemptId }, hold };
  return { action: { kind: ENDING_HOLDS.includes(hold) ? "end" : "defer", language, attemptId }, hold };
}

function decidedFor(facts: LanguageFacts, language: AutoLanguage): Decided {
  const entry = entryOf(facts, language);
  const newest = entry?.newest ?? null;
  // In flight or running: nothing more for it from this read, whatever its data says.
  if (facts.inFlight.includes(language) || isLive(newest)) return { action: null, hold: null };
  const file = fileIn(facts.held, language);
  if (isStopped(newest)) return stoppedRun(facts, language, entry, newest, file);
  if (!facts.settings.due.includes(language)) return { action: null, hold: null };
  // Any other file: the tutor's own is used, so the language comes off due, with no S3 read.
  if (!isDueToStart(facts, language, newest, file)) return { action: { kind: "drop", language, fileId: file as string }, hold: null };
  const hold = holdOf(facts, entry, file, null);
  return { action: hold === null ? { kind: "start", language } : null, hold };
}

/**
 * Stage one: what the step does right after the answer (3.4), from the read's data alone. Only a ticked language
 * other than the spoken one starts, at most one start or restart each; a stopped run of any other language is
 * only ended. With two automatic languages there is one such language, so at most one start or restart per read.
 */
export function stepDecision(facts: LanguageFacts): StepDecision {
  const targets = targetsOf(facts.settings);
  const actions: StepAction[] = facts.translations
    .filter((entry) => !targets.includes(entry.language) && !facts.inFlight.includes(entry.language) && isStopped(entry.newest))
    .map((entry) => ({ kind: "end", language: entry.language, attemptId: entry.newest.id }));
  const holds: Partial<Record<AutoLanguage, Hold>> = {};
  for (const language of targets) {
    const { action, hold } = decidedFor(facts, language);
    if (action !== null) actions.push(action);
    if (hold !== null) holds[language] = hold;
  }
  return Object.freeze({ actions: Object.freeze(actions.map((action) => Object.freeze(action))), holds: Object.freeze(holds) });
}

// A stopped run's end, as the compare-and-set on its expired lease writes it: failed timed_out, its reservation
// lowered to what it sent.
const timedOut = (stopped: TranslationRecord): TranslationRecord =>
  Object.freeze({ ...stopped, status: "failed", errorCode: "timed_out", charCount: stopped.sentChars, leaseExpired: false });

/** The read's data as the decision leaves it: each end and deferral written, each deferral and drop on or off due. */
export function decidedFacts(facts: LanguageFacts, decision: StepDecision): LanguageFacts {
  const changes = decision.actions.filter((action) => action.kind === "end" || action.kind === "defer" || action.kind === "drop");
  if (changes.length === 0) return facts;
  const due = new Set(facts.settings.due);
  const ended = new Map<AutoLanguage, TranslationRecord>();
  let freed = 0;
  for (const action of changes) {
    if (action.kind === "drop") {
      due.delete(action.language);
      continue;
    }
    const stopped = (entryOf(facts, action.language) as LanguageTranslations).newest;
    ended.set(action.language, timedOut(stopped));
    freed += stopped.charCount - stopped.sentChars;
    if (action.kind === "defer") due.add(action.language);
  }
  const translations = facts.translations.map((entry) => {
    const end = ended.get(entry.language);
    if (end === undefined) return entry;
    return Object.freeze({ ...entry, newest: end, fromSource: entry.fromSource?.id === end.id ? end : entry.fromSource });
  });
  const settings = Object.freeze({ ...facts.settings, due: Object.freeze(AUTO_LANGUAGES.filter((language) => due.has(language))) });
  const daySum = facts.daySum === null ? null : facts.daySum - freed;
  return Object.freeze({ ...facts, settings, translations: Object.freeze(translations), daySum });
}

function stateFor(facts: LanguageFacts, decision: StepDecision, language: AutoLanguage): LanguageState {
  const entry = entryOf(facts, language);
  const newest = entry?.newest ?? null;
  const file = fileIn(facts.held, language);
  const source = sourceOf(facts);
  const due = isDueToStart(facts, language, newest, file);
  const room = hasRoom(facts, entry, null);
  const of = (state: TranslationState, rule: StateRule): LanguageState => Object.freeze({ language, state, rule, room });
  const launched = decision.actions.some((action) => (action.kind === "start" || action.kind === "restart") && action.language === language);
  // 1. Under way: running or starting, scheduled or in flight, or a due start only the backoff holds back.
  if (facts.inFlight.includes(language) || isLive(newest) || launched || (due && decision.holds[language] === "backoff")) {
    return of("translating", "translating");
  }
  // 2. Full: nothing can be added, so nothing shows.
  if (file === null && facts.held.length >= CAPTION_LANGUAGES_MAX) return of("none", "full");
  const standing = newest !== null && newest.status === "failed" && (file === null || newest.replacesFileId === file);
  // 3. Too long, before the caps: no try tomorrow passes either.
  if ((due || standing) && isTooLong(facts, entry)) return of("failed", "too_long");
  // 4. A due start a cap holds back, which starts by itself once room frees.
  if (due && source !== null && !room) return of("failed", "held_by_cap");
  // 5. A standing failure, with a source.
  if (standing && source !== null) return of("failed", "standing_failure");
  // 6. No source: none after no speech; waiting while due with no file; otherwise none.
  if (source === null) return of(facts.jobStatus !== "no_speech" && due && file === null ? "waiting" : "none", "no_source");
  // 7. Anything else, made among it.
  return of("none", "catch_all");
}

/** Stage two: each ticked language's state but the spoken one's, by 3.6's order, on the data the decision leaves. */
export function languageStates(facts: LanguageFacts, decision: StepDecision): readonly LanguageState[] {
  return Object.freeze(targetsOf(facts.settings).map((language) => stateFor(facts, decision, language)));
}

/** Both stages for one read: the step's decision, the data as it leaves it, and each language's state on that data. */
export function translationPlan(facts: LanguageFacts): TranslationPlan {
  const decision = stepDecision(facts);
  const decided = decidedFacts(facts, decision);
  return Object.freeze({ decision, facts: decided, states: languageStates(decided, decision) });
}

/**
 * A language's state as the part answers it (3.6): `due` in rules 1 and 4 and in rule 6's waiting; Try again in
 * rule 5 with room, for a caller who may change captions (L5 a, an output_refused included); no tries in rule 4, and
 * in rule 5 without room (L5 b: A3 c's line is true for either cap). Both false otherwise, too long among them (U3).
 */
export function translationBody(shown: LanguageState, canChangeCaptions: boolean): TranslationBody {
  const { language, state, rule, room } = shown;
  return Object.freeze({
    language,
    state,
    due: rule === "translating" || rule === "held_by_cap" || state === "waiting",
    canTryAgain: rule === "standing_failure" && room && canChangeCaptions,
    noTries: rule === "held_by_cap" || (rule === "standing_failure" && !room),
  });
}

/**
 * Whether captions in the spoken language come from the video's sound (3.6): false after its newest job ended skipped,
 * held or no_speech (U22); after a complete one, once the language has no file or spoken_removed is set; and when it
 * holds a file beside no job, a failed job or a running one, which can only be the tutor's own, since an automatic file
 * comes only from a complete job (caption-jobs.ts's skipped row and held finish; Try again is refused while the language
 * has a file). True otherwise: no file before the first job, while it runs and after it failed, and after a complete
 * job while its file stays, an editor save included. The line under the boxes drops its first sentence when false.
 */
export function isFromSound({ settings, held, jobStatus }: LanguageFacts): boolean {
  if (jobStatus !== null && NOT_FROM_SOUND.includes(jobStatus)) return false;
  const spoken = fileIn(held, settings.spokenLanguage);
  if (jobStatus === "complete") return spoken !== null && !settings.spokenRemoved;
  return spoken === null;
}

/**
 * The caption languages as the part answers them (3.6), from a read's states and its data as the step's decision
 * leaves them (translationPlan's, or the step's view), so the lines show what the step does next (decision 29).
 */
export function captionLanguagesBody(
  { facts, states }: Pick<TranslationPlan, "facts" | "states">, canChangeCaptions: boolean,
): CaptionLanguagesBody {
  return Object.freeze({
    spoken: facts.settings.spokenLanguage,
    ticked: Object.freeze([...facts.settings.languages]),
    fromSound: isFromSound(facts),
    canChangeSpoken: CAN_CHANGE_SPOKEN,
    translations: Object.freeze(states.map((shown) => translationBody(shown, canChangeCaptions))),
  });
}

/**
 * A translated file's mark (3.2), for classes 1 and 2: stale while the language it was translated from holds a file
 * other than its source; never with no file there, since Translate again waits for one (L3's note). That language is
 * the spoken one: a translation is made from the spoken language, and Part E's switch removes the machine-made
 * captions in the language it makes spoken (U16), so no mark is ever on a file in the spoken language.
 */
export function translationMarkBody(mark: TranslationMark, held: readonly HeldFile[]): TranslationMarkBody {
  const source = fileIn(held, mark.from);
  return Object.freeze({ from: mark.from, machine: mark.machine, stale: source !== null && source !== mark.sourceFileId });
}

// The translation step (FB-LANGS design 3.4 and 3.6), run by the lesson status read and by a saved settings change
// while translation is on. It decides from what the request holds, by caption-language-state.ts's precedence,
// before the answer: the caption files, the settings, each language's newest attempt with today's count and its
// lease, the newest attempt from the source's file, this process's count of that file, its backoff and the marks
// of starts in flight. It then hands everything it decided to after(), as L2's note has it ("run by the same
// 5-second read after its answer is sent", mock:712): a stopped run's end or deferral, a due language taken off
// due, and at most one start or restart, which reads the source, counts it, creates or restarts the attempt in
// its locked transaction, and runs it. So no answer waits for S3 or a locked transaction. A start or restart is
// marked in flight before the answer, and its settle clears the mark, so a tab's next read doesn't send a second
// GET while the first hangs. Any start that fails from its source read on writes nothing and backs that file off
// about a minute. The POST's Try again and Translate again start with startTranslation inside their own request,
// whatever the backoff says, and run with afterResponse.
import { AUTO_LANGUAGES, isAutoLanguage, type AutoLanguage } from "@/lib/media/auto-languages";
import { readCaptionCues } from "@/lib/media/caption-cues";
import { readCaptionFile } from "@/lib/media/captions";
import { TRANSLATE_BATCH_BYTES, translationBatches, translationChars } from "@/lib/media/caption-translation";
import { isAssetStatus } from "@/lib/media/state";
import type { AssetStatus, MediaConfig } from "@/lib/media/types";
import { afterResponse } from "./after-response";
import { CAPTION_JOB_STATUSES, type CaptionJobStatus } from "./caption-jobs";
import { translationPlan, type HeldFile, type LanguageFacts, type LanguageState, type StepAction } from "./caption-language-state";
import { captionSettingsFor, effectiveSettings, type CaptionSettings } from "./caption-settings";
import { backOff, cachedCount, inBackoff, isInFlight, keepCount, markInFlight, settleInFlight } from "./caption-translate-cache";
import { runTranslation, type PreparedSource, type Runnable } from "./caption-translate-run";
import {
  createTranslation, daySum, deferRestart, dropDue, endStoppedTranslation, latestTranslations, restartTranslation, type LanguageTranslations,
  type TranslationRefusal,
} from "./caption-translations";
import { s3Sender } from "./clients";
import { checked, isCaptionLanguage, positiveOf, uuidOf, uuidOrNull } from "./fields";
import { errorNameOf } from "./route-gates";
import { getMediaSettings } from "./settings";

/** What the status read or a settings change holds of the live video when the step runs. */
export type StepVideo = {
  readonly assetId: string;
  readonly status: AssetStatus;
  readonly currentRenderId: string | null;
  /** The video's caption files, as listCaptions gives them. */
  readonly captions: readonly HeldFile[];
  /** The status of its newest caption job (latestCaptionJob), null with none: every job is in its spoken language. */
  readonly jobStatus: CaptionJobStatus | null;
};

/** The step's answer to its read: the data as its decision leaves it, and each translation language's state. */
export type StepView = { readonly facts: LanguageFacts; readonly states: readonly LanguageState[] };

/** A start inside a POST, or the step's own start of a due language (startedBy null). */
export type StartRequest = {
  readonly assetId: string;
  readonly language: AutoLanguage;
  /** The spoken language's file, read as the source. */
  readonly sourceFileId: string;
  readonly startedBy: number | null;
  /** Translate again's file; null for Try again and the step's own start. */
  readonly replacesFileId: string | null;
};

/** What a start did: created the attempt, ready to run with its source, or createTranslation's refusal. */
export type StartOutcome = { readonly kind: "created"; readonly run: Runnable } | TranslationRefusal;

/** The source caption file the database names isn't in the bucket: a start from it fails and backs it off. */
export class SourceMissingError extends Error {
  constructor() {
    super("The source caption file is not in the bucket");
    this.name = "SourceMissingError";
  }
}

type Launch = { readonly action: StepAction; readonly token: number };
// What a start or restart left for after its mark settled: the attempt to run, or a stopped run to defer.
type Launched = { readonly run: Runnable | null; readonly defer: string | null };

const NOTHING: Launched = Object.freeze({ run: null, defer: null });
const JOB_STATUS_RULE = "must be a caption job status or null";
const CAPTIONS_RULE = "must be a list of caption files, each a language tag and a file id";

function settingsOf(): MediaConfig {
  const settings = getMediaSettings();
  if (settings === null) throw new Error("The translation step needs the media settings");
  return settings.media;
}

const fileIn = (held: readonly HeldFile[], language: string): string | null => held.find((file) => file.language === language)?.fileId ?? null;
const isLaunch = (action: StepAction): boolean => action.kind === "start" || action.kind === "restart";

function checkedCaptions(value: unknown): readonly HeldFile[] {
  if (!Array.isArray(value)) throw new TypeError(`video.captions ${CAPTIONS_RULE}`);
  return Object.freeze(value.map((entry: unknown) => {
    const file = (typeof entry === "object" && entry !== null ? entry : {}) as Readonly<Record<string, unknown>>;
    if (!isCaptionLanguage(file.language)) throw new TypeError(`video.captions ${CAPTIONS_RULE}`);
    return Object.freeze({ language: file.language, fileId: uuidOf("video.captions", file.fileId) });
  }));
}

function checkedVideo(value: unknown): StepVideo {
  if (typeof value !== "object" || value === null) throw new TypeError("video must be the live video the step reads");
  const video = value as Readonly<Record<string, unknown>>;
  const jobStatus = video.jobStatus === null ? null
    : checked("video.jobStatus", video.jobStatus, (given): given is CaptionJobStatus => (CAPTION_JOB_STATUSES as readonly unknown[]).includes(given), JOB_STATUS_RULE);
  return Object.freeze({
    assetId: uuidOf("video.assetId", video.assetId),
    status: checked("video.status", video.status, isAssetStatus, "must be an asset status"),
    currentRenderId: uuidOrNull("video.currentRenderId", video.currentRenderId),
    captions: checkedCaptions(video.captions),
    jobStatus,
  });
}

// The day's sum is read only for a language whose room the order reads: due, stopped, or failed.
function needsRoom(settings: CaptionSettings, translations: readonly LanguageTranslations[], language: AutoLanguage): boolean {
  const newest = translations.find((entry) => entry.language === language)?.newest;
  return settings.due.includes(language) || newest?.status === "failed" || (newest?.status === "starting" && newest.leaseExpired);
}

// What the read holds that the caption part doesn't: the settings, the translations and, when a language needs
// its room and the source's count is cached, the day's characters, all unlocked; then this process's memory.
async function readFacts(video: StepVideo): Promise<LanguageFacts> {
  const stored = await captionSettingsFor(video.assetId);
  const settings = effectiveSettings(stored, { hasJobs: video.jobStatus !== null, translateOn: true });
  const source = fileIn(video.captions, settings.spokenLanguage);
  const translations = await latestTranslations(video.assetId, source);
  const count = source === null ? null : cachedCount(source);
  const targets = settings.languages.filter((language) => language !== settings.spokenLanguage);
  const sum = count !== null && targets.some((language) => needsRoom(settings, translations, language)) ? await daySum() : null;
  return Object.freeze({
    settings,
    held: video.captions,
    translations,
    jobStatus: video.jobStatus,
    count,
    daySum: sum,
    backoff: source !== null && inBackoff(source),
    inFlight: Object.freeze(AUTO_LANGUAGES.filter((language) => isInFlight(video.assetId, language))),
  });
}

// The source as a start reads it, once: the ranged GET, the cues, the batches and their characters, the count kept
// for later reads. Any failure throws, for the caller to back the file off.
async function preparedSource(cfg: MediaConfig, assetId: string, sourceFileId: string): Promise<PreparedSource> {
  const read = await readCaptionFile(cfg, s3Sender(), assetId, sourceFileId);
  if (read.kind === "missing") throw new SourceMissingError();
  const cues = readCaptionCues(read.text);
  const batches = translationBatches(cues, TRANSLATE_BATCH_BYTES);
  const chars = translationChars(batches);
  keepCount(sourceFileId, chars);
  return Object.freeze({ cues, batches, chars });
}

function checkedRequest(value: unknown): StartRequest {
  if (typeof value !== "object" || value === null) throw new TypeError("request must name the attempt to start");
  const request = value as Readonly<Record<string, unknown>>;
  return Object.freeze({
    assetId: uuidOf("request.assetId", request.assetId),
    language: checked("request.language", request.language, isAutoLanguage, "must be an automatic caption language, such as es"),
    sourceFileId: uuidOf("request.sourceFileId", request.sourceFileId),
    startedBy: request.startedBy === null ? null : positiveOf("request.startedBy", request.startedBy),
    replacesFileId: uuidOrNull("request.replacesFileId", request.replacesFileId),
  });
}

/**
 * Starts an attempt from its source (design 3.4): reads the spoken language's file once, whatever the backoff says
 * (a tutor's press is their own), counts its characters and keeps the count, then createTranslation's locked
 * checks create the attempt or refuse it. Any failure from the read on backs the source file off about a minute and
 * throws. The caller runs a created attempt with runTranslation after its answer. Called only while translation is on.
 */
export async function startTranslation(input: StartRequest): Promise<StartOutcome> {
  const request = checkedRequest(input);
  const cfg = settingsOf();
  try {
    const prepared = await preparedSource(cfg, request.assetId, request.sourceFileId);
    const start = await createTranslation({ ...request, charCount: prepared.chars });
    if (start.kind !== "created") return start;
    return Object.freeze({ kind: "created", run: Object.freeze({ translation: start.translation, prepared }) });
  } catch (error) {
    backOff(request.sourceFileId);
    throw error;
  }
}

function failed(step: "start" | "restart", error: unknown): void {
  console.error(JSON.stringify({ event: "media_translate_failed", step, error: errorNameOf(error) }));
}

// The step's start of a due language: the attempt to run, or nothing when it was refused or failed (logged).
async function started(assetId: string, source: string, language: AutoLanguage): Promise<Launched> {
  try {
    const outcome = await startTranslation({ assetId, language, sourceFileId: source, startedBy: null, replacesFileId: null });
    return outcome.kind === "created" ? { run: outcome.run, defer: null } : NOTHING;
  } catch (error) {
    failed("start", error);
    return NOTHING;
  }
}

// A stopped run's restart. Its source read or anything after it failing backs the file off, and the stopped run
// is then deferred, back on due, so it starts again by itself once the backoff is over (3.4, Deferred restarts).
async function restarted(cfg: MediaConfig, assetId: string, source: string, attemptId: string): Promise<Launched> {
  try {
    const prepared = await preparedSource(cfg, assetId, source);
    const outcome = await restartTranslation({ id: attemptId, sourceFileId: source, charCount: prepared.chars });
    return outcome.kind === "restarted" ? { run: { translation: outcome.translation, prepared }, defer: null } : NOTHING;
  } catch (error) {
    backOff(source);
    failed("restart", error);
    return { run: null, defer: attemptId };
  }
}

// The writes the read's data decided, with no S3 read: a stopped run's end or deferral, a due language off due.
async function written(assetId: string, action: StepAction): Promise<void> {
  if (action.kind === "end") await endStoppedTranslation(action.attemptId);
  if (action.kind === "defer") await deferRestart(action.attemptId);
  if (action.kind === "drop") await dropDue(assetId, action.language, action.fileId);
}

// Everything the step decided, after the answer. A launch's mark settles once its start or restart has committed,
// been refused or failed, its source backed off by then, and before any deferral or run that follows it.
async function stepTask(cfg: MediaConfig, assetId: string, source: string | null, actions: readonly StepAction[], launches: readonly Launch[]): Promise<void> {
  const launched: Launched[] = [];
  try {
    for (const action of actions) await written(assetId, action);
    for (const { action } of launches) {
      // A launch passed the precedence, so the source exists.
      const from = source as string;
      launched.push(action.kind === "restart" ? await restarted(cfg, assetId, from, action.attemptId) : await started(assetId, from, action.language));
    }
  } finally {
    for (const { action, token } of launches) settleInFlight(assetId, action.language, token);
  }
  for (const { run, defer } of launched) {
    if (defer !== null) await deferRestart(defer);
    if (run !== null) await runTranslation(run);
  }
}

/**
 * The translation step for one read of a ready live video on a current render (design 3.4 and 3.6): reads the
 * settings and translations, decides by the precedence, marks a start or restart in flight, and schedules all its
 * work with after(), so the answer waits for nothing. Gives each ticked language's state but the spoken one's,
 * and the data as the decision leaves it; null while translation is off or captions aren't automatic, for a video
 * that isn't ready on a current render, with nothing read. Throws on a bad video or a damaged row.
 */
export async function translationStep(input: StepVideo): Promise<StepView | null> {
  const settings = getMediaSettings();
  if (settings === null || settings.media.captions !== "auto" || !settings.media.translateCaptions) return null;
  const video = checkedVideo(input);
  if (video.status !== "ready" || video.currentRenderId === null) return null;
  const facts = await readFacts(video);
  const plan = translationPlan(facts);
  const { actions } = plan.decision;
  if (actions.length > 0) {
    // Marked before the answer, so a read that comes while this one's start is in flight schedules nothing more.
    const launches = actions.filter(isLaunch).map((action) => ({ action, token: markInFlight(video.assetId, action.language) }));
    const source = fileIn(facts.held, facts.settings.spokenLanguage);
    afterResponse(() => stepTask(settings.media, video.assetId, source, actions, launches));
  }
  return Object.freeze({ facts: plan.facts, states: plan.states });
}

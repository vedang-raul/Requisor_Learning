// POST /api/media/lessons/<lessonId>/captions/<language>/translate/ (board row FB-LANGS, task C3; design 3.4, 3.6 and
// 7.2): Try again, exactly {}, after a failed translation into a language that holds no file (L5 a), and Translate
// again, exactly { revision }, on a translated row whose English has changed since (L4), as JSON, which no cross-site
// form can send. Its checks follow the settings PUT's order, the path's language among them; then, from the video's
// own data and before any S3 read, the language must be ticked and not the spoken one, English must be there to
// translate from, and the body must press what it may: {} only after a failed newest attempt while the language holds
// no file; { revision } only on a stale row a translation made or the tutor saved from one, whose revision it names,
// never on an edited video (U7 a) or the tutor's own file, so the same English is never paid for twice. What
// createTranslation's locked checks would refuse is refused there too, as far as the read can tell: a translation
// running, a source too long for one day's characters (U3), a new language on a full video, the 3 tries and the day's
// characters. Each of those refusals writes nothing, schedules nothing and sends nothing to AWS. A press that passes
// is the tutor's own, so it reads the source whatever its backoff says and neither sets nor waits for the step's
// in-flight mark; createTranslation's checks then start it or refuse it by the same codes, and a started translation
// answers 202 and runs after the answer. A failure from the source's read on backs that file off about a minute.
import { type AutoLanguage, isAutoLanguage } from "@/lib/media/auto-languages";
import { requireAccess } from "@/lib/server/access";
import { afterResponse } from "@/lib/server/media/after-response";
import { canManageAsset, canManageLessonMedia } from "@/lib/server/media/authorization";
import { latestCaptionJob } from "@/lib/server/media/caption-jobs";
import { type HeldFile, translationBody, translationMarkBody, type TranslationBody } from "@/lib/server/media/caption-language-state";
import { translationMarks } from "@/lib/server/media/caption-lineage";
import { listCaptions } from "@/lib/server/media/caption-records";
import { type CaptionSettings, captionSettingsFor, effectiveSettings } from "@/lib/server/media/caption-settings";
import { cachedCount } from "@/lib/server/media/caption-translate-cache";
import { runTranslation } from "@/lib/server/media/caption-translate-run";
import { startTranslation, type StartOutcome, type StartRequest } from "@/lib/server/media/caption-translate-step";
import {
  daySum, latestTranslations, TRANSLATION_CHARS_PER_DAY, TRANSLATIONS_PER_LANGUAGE_PER_DAY, type LanguageTranslations, type TranslationRefusal,
} from "@/lib/server/media/caption-translations";
import { CAPTION_LANGUAGES_MAX, isCaptionLanguage, isLessonId } from "@/lib/server/media/fields";
import { getLiveMedia, type LiveMedia } from "@/lib/server/media/lesson-media";
import { captionVersion } from "@/lib/server/media/playback-links";
import {
  NO_STORE, awsFailure, devGuardRefusal, jsonBodyOrRefusal, rateLimitRefusal, refusal, routeFailure, settingsOrRefusal, whoOf,
  type MediaRoute, type RefusalExtra,
} from "@/lib/server/media/route-gates";
import { createRateLimiter } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

const ROUTE: MediaRoute = "caption_translate";
// The caption PUT's and DELETE's own scope, so a press shares one count per person with them and Try again (C4 i's words).
const writeLimiter = createRateLimiter(10, 60_000, "media:caption-write");
// { revision } is 29 bytes; this leaves room for whitespace and nothing more.
const BODY_MAX_BYTES = 1024;
// A revision as captionVersion writes it (playback-links.ts): 16 lowercase hex characters.
const REVISION = /^[0-9a-f]{16}$/;

// The codes the Captions area acts on: it shows its own words by the code (design 3.7).
const CAPTIONS_OFF = { code: "captions_off" } as const;
const AUTO_OFF = { code: "auto_captions_off" } as const;
const TRANSLATION_OFF = { code: "translation_off" } as const;
const WRONG_STATE = { code: "wrong_state" } as const;
const NOT_UPLOADER = { code: "caption_not_uploader" } as const;
const EXISTS = { code: "translation_exists" } as const;
const STALE_CODE = { code: "stale" } as const;
const EDITED_VIDEO = { code: "caption_edited_video" } as const;
const ACTIVE = { code: "translation_active" } as const;
const REFUSED = { code: "translation_refused" } as const;
const TOO_MANY_LANGUAGES = { code: "caption_too_many_languages" } as const;
const LIMIT = { code: "translation_limit" } as const;

// API messages that no screen shows.
const INVALID_LESSON = "Invalid lesson id.";
const INVALID_LANGUAGE = "Invalid language.";
const OFF = "Captions are switched off.";
const AUTO_SWITCHED_OFF = "Automatic captions are switched off.";
const TRANSLATION_SWITCHED_OFF = "Translated captions are switched off.";
// The same answer whether the lesson is missing or the caller may not manage it, so neither leaks.
const NO_SUCH_LESSON = "No such lesson.";
const NOT_A_PRESS = "The request must be an empty JSON object, or one with exactly a revision.";
const NOT_READY = "Captions can be translated once the lesson's video is ready.";
const NOT_THE_UPLOADER = "Only the video's uploader or a university admin can change its captions.";
const NOT_TRANSLATED = "Captions in this language aren't translated for this video.";
const NO_SOURCE = "This video has no captions in its spoken language to translate from.";
const OWN_CAPTIONS = "These captions are the tutor's own, which are never translated over.";
const STALE = "These captions were changed somewhere else. Reload them, then try again.";
const EDITED = "An edited video's captions can't be translated again yet.";
const BEING_TRANSLATED = "These captions are being translated.";
const TOO_LONG = "These captions are too long to translate in one day.";
const TOO_MANY = `A video can have captions in at most ${CAPTION_LANGUAGES_MAX} languages.`;
const NOT_TODAY = "These captions can't be translated again today.";

// createTranslation's refusals of a press, by the codes the area acts on: one record, so the compiler insists every kind
// has its answer. not_due never comes for a press, which skips the due test; a source or a file that changed under the
// lock means the press's view was out of date.
const START_REFUSALS: Readonly<Record<TranslationRefusal["kind"], readonly [string, RefusalExtra]>> = {
  not_ready: [NOT_READY, WRONG_STATE], not_ticked: [NOT_TRANSLATED, EXISTS], source_gone: [NO_SOURCE, EXISTS], not_due: [STALE, STALE_CODE],
  source_changed: [STALE, STALE_CODE], file_changed: [STALE, STALE_CODE], active: [BEING_TRANSLATED, ACTIVE], too_long: [TOO_LONG, REFUSED],
  too_many: [TOO_MANY, TOO_MANY_LANGUAGES], tries: [NOT_TODAY, LIMIT], characters: [NOT_TODAY, LIMIT],
};

type Params = Promise<{ lessonId: string; language: string }>;

/** What a checked press starts from: the spoken language's file, and Translate again's file to replace (null for Try again). */
type Press = { readonly sourceFileId: string; readonly replacesFileId: string | null };

export async function POST(request: Request, { params }: { params: Params }): Promise<Response> {
  try {
    return await translate(request, params);
  } catch (error) {
    return routeFailure(ROUTE, error);
  }
}

// In order: the dev guard, a tutor's or admin's session, the lesson id, the language, the settings, the captions switch,
// its auto mode and translation's switch, who may manage the lesson, the rate limit, the body, the live video and who
// may manage it (design 7.2); the body is read only after the limit.
async function translate(request: Request, params: Params): Promise<Response> {
  const guard = devGuardRefusal(request, ROUTE);
  if (guard !== null) return guard;
  const access = await requireAccess("tutor");
  if (access instanceof Response) return access;
  const { lessonId, language } = await params;
  if (!isLessonId(lessonId)) return refusal(400, INVALID_LESSON);
  if (!isCaptionLanguage(language) || !isAutoLanguage(language)) return refusal(400, INVALID_LANGUAGE);
  const settings = settingsOrRefusal(ROUTE);
  if (settings instanceof Response) return settings;
  if (settings.media.captions === "off") return refusal(503, OFF, CAPTIONS_OFF);
  if (settings.media.captions !== "auto") return refusal(409, AUTO_SWITCHED_OFF, AUTO_OFF);
  if (!settings.media.translateCaptions) return refusal(409, TRANSLATION_SWITCHED_OFF, TRANSLATION_OFF);
  const who = whoOf(access);
  if (!(await canManageLessonMedia(who, lessonId))) return refusal(404, NO_SUCH_LESSON);
  const limited = await rateLimitRefusal(writeLimiter, access.userId);
  if (limited !== null) return limited;
  const sent = await jsonBodyOrRefusal(request, BODY_MAX_BYTES, ROUTE);
  if (sent instanceof Response) return sent;
  const revision = revisionOf(sent.body);
  if (revision === undefined) return refusal(400, NOT_A_PRESS);
  const live = await getLiveMedia(lessonId);
  if (live === null) return refusal(409, NOT_READY, WRONG_STATE);
  // canManageAsset is the caption PUT's check: a course's other managers can see the video, so the 403 tells them nothing new.
  if (!(await canManageAsset(who, live.assetId))) return refusal(403, NOT_THE_UPLOADER, NOT_UPLOADER);
  const press = await checkedPress(live, language, revision);
  if (press instanceof Response) return press;
  return startPress({ assetId: live.assetId, language, ...press, startedBy: access.userId });
}

// Exactly {} (null), or exactly { revision } in captionVersion's form (the revision); undefined for anything else. JSON's
// {"__proto__":{}} makes an own key, so it is refused like any other.
function revisionOf(body: unknown): string | null | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
  const keys = Object.keys(body);
  if (keys.length === 0) return null;
  const { revision } = body as Readonly<Record<string, unknown>>;
  return keys.length === 1 && typeof revision === "string" && REVISION.test(revision) ? revision : undefined;
}

// The video's settings as the status read reads them: its row, or with none the defaults while it has no caption job
// (translation is on: the gates checked), else English alone (design 3.3).
async function videoSettings(assetId: string): Promise<CaptionSettings> {
  const stored = await captionSettingsFor(assetId);
  if (stored !== null) return stored;
  return effectiveSettings(null, { hasJobs: (await latestCaptionJob(assetId)) !== null, translateOn: true });
}

const fileIn = (held: readonly HeldFile[], language: string): string | null => held.find((file) => file.language === language)?.fileId ?? null;
const staleRefusal = (): Response => refusal(409, STALE, STALE_CODE);

// What the press may do, from the video's own data and before any S3 read (design 7.2): the language ticked and not the
// spoken one, English there to translate from, the body's own rule, then what createTranslation would refuse.
async function checkedPress(live: LiveMedia, language: AutoLanguage, revision: string | null): Promise<Press | Response> {
  const settings = await videoSettings(live.assetId);
  if (language === settings.spokenLanguage || !settings.languages.includes(language)) return refusal(409, NOT_TRANSLATED, EXISTS);
  const held: readonly HeldFile[] = (await listCaptions(live.assetId)).map((file) => ({ language: file.language, fileId: file.fileId }));
  const source = fileIn(held, settings.spokenLanguage);
  if (source === null) return refusal(409, NO_SOURCE, EXISTS);
  const current = fileIn(held, language);
  // Try again takes a language that holds no file; Translate again, a row it may replace.
  const row = revision === null ? (current === null ? null : staleRefusal()) : await rowRefusal(live, held, current, revision);
  if (row !== null) return row;
  const translations = await latestTranslations(live.assetId, source);
  const entry = translations.find((one) => one.language === language);
  // A press follows an attempt the view showed: Try again a failed newest one (L5 a), an output_refused among them while
  // tries are left; Translate again the translation that made its row. A read that finds none means the view was out of date.
  if (entry === undefined || (revision === null && entry.newest.status !== "failed")) return staleRefusal();
  const capped = await capRefusal(entry, held, current, source);
  return capped ?? { sourceFileId: source, replacesFileId: revision === null ? null : current };
}

// Translate again's row (design 3.2 and 7.2): never on an edited video, whose rows have Remove only (U7 a); a file a
// translation made or the tutor saved from one in the editor, never the tutor's own; the revision the view read; and
// stale, English holding another file than the one it was translated from.
async function rowRefusal(live: LiveMedia, held: readonly HeldFile[], current: string | null, revision: string): Promise<Response | null> {
  if (live.edited) return refusal(409, EDITED, EDITED_VIDEO);
  if (current === null) return staleRefusal();
  const mark = (await translationMarks(live.assetId)).get(current);
  if (mark === undefined) return refusal(409, OWN_CAPTIONS, EXISTS);
  if (captionVersion(current, live.renderId) !== revision || !translationMarkBody(mark, held).stale) return staleRefusal();
  return null;
}

// What createTranslation's locked checks would refuse, in their order, as far as the read can tell before the source's
// GET (design 3.4): a translation running; the source too long for one day's characters, by the newest attempt from this
// English or the source's cached count (U3); a new language on a full video; the language's 3 tries in 24 hours; the
// day's characters by the cached count. createTranslation checks each again under the lock once the source is read.
async function capRefusal(entry: LanguageTranslations, held: readonly HeldFile[], current: string | null, source: string): Promise<Response | null> {
  if (entry.newest.status === "starting") return refusal(409, BEING_TRANSLATED, ACTIVE);
  const count = cachedCount(source);
  const refusedBefore = entry.fromSource?.status === "failed" && entry.fromSource.errorCode === "too_long";
  if (refusedBefore || (count !== null && count > TRANSLATION_CHARS_PER_DAY)) return refusal(409, TOO_LONG, REFUSED);
  if (current === null && held.length >= CAPTION_LANGUAGES_MAX) return refusal(409, TOO_MANY, TOO_MANY_LANGUAGES);
  if (entry.attemptsToday >= TRANSLATIONS_PER_LANGUAGE_PER_DAY) return refusal(409, NOT_TODAY, LIMIT);
  if (count !== null && (await daySum()) + count > TRANSLATION_CHARS_PER_DAY) return refusal(409, NOT_TODAY, LIMIT);
  return null;
}

// An S3 error, as the SDK throws it, carries its reply's $metadata (route-gates.ts reads its status from there).
const isS3Error = (error: unknown): boolean => error instanceof Error && "$metadata" in error;

// The source read once, inside the request, then createTranslation's locked checks. startTranslation backs the source
// off before it throws. S3 failing answers 502, logged by the error's name and S3's status; anything else (the source
// missing from the bucket, a file that isn't text, a database fault) is thrown on, to the generic 500.
async function startedOrFailure(request: StartRequest): Promise<StartOutcome | Response> {
  try {
    return await startTranslation(request);
  } catch (error) {
    if (isS3Error(error)) return awsFailure(ROUTE, error);
    throw error;
  }
}

// The language as the next read shows it once its run is under way: translating, for a caller who may change captions.
const translating = (language: AutoLanguage): TranslationBody => translationBody({ language, state: "translating", rule: "translating", room: true }, true);

// A started translation runs after the answer, which waits for no Translate request; a refusal under the lock answers by
// its code, with nothing scheduled.
async function startPress(request: StartRequest): Promise<Response> {
  const started = await startedOrFailure(request);
  if (started instanceof Response) return started;
  if (started.kind !== "created") {
    const [message, extra] = START_REFUSALS[started.kind];
    return refusal(409, message, extra);
  }
  const { run } = started;
  afterResponse(() => runTranslation(run));
  return Response.json({ translation: translating(request.language) }, { status: 202, headers: { "Cache-Control": NO_STORE } });
}

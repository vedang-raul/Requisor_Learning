// The browser's two calls for the caption languages (board row FB-LANGS, task D5; design 3.6, 7.1 and 7.2): a settings
// change's PUT to /api/media/lessons/<lessonId>/caption-settings/, and Try again's or Translate again's POST to
// /api/media/lessons/<lessonId>/captions/<language>/translate/, and what each answer means. They have the shape of
// lesson-captions.tsx's LanguageRequests, which the tutor page hands the Captions area, and their answers are
// captions-area-languages.ts's SettingsOutcome and TranslateOutcome, whose parts the status reader's own functions read
// (task D2). As caption-requests.ts's calls, with its helpers: nothing here throws, fetch comes in as an argument and is
// called as a plain function, a request is sent with the session cookie, never from a cache and never following a
// redirect, on a signal of its own under a time limit, and an answer is read by its status and, on that status, by the
// route's own code, never by its sentence. A path or a body the server's own rules would refuse is never asked for and
// reads as failed. The routes enforce every permission and limit; this module only reads what they answered.
import { captionPath, codeOn, jsonOf, ownField, underLimit } from "@/lib/captions/caption-requests";
import type { SettingsOutcome, SettingsRefusal, TranslateOutcome, TranslateRefusal } from "@/lib/captions/captions-area-languages";
import { isAutoLanguage } from "@/lib/media/auto-languages";
import { retryAfterMsOf, type FetchFn } from "@/lib/media/upload-answers";
import { readCaptionLanguages, readLanguageTranslation, statusPath } from "@/lib/uploads/lesson-status";

/** A settings change as the area asks for it: the spoken language and the ticked languages, the PUT's body exactly. */
export type CaptionSettingsChange = { readonly spokenLanguage: string; readonly languages: readonly string[] };

const FAILED = Object.freeze({ kind: "failed" } as const);
// A revision as the status route lists a row's and the translate route takes it: 16 lowercase hex characters.
const REVISION = /^[0-9a-f]{16}$/;

// Each route's codes, on the one status each comes with (route-gates.ts's RefusalCode, as the two routes answer them).
// A code is read only on its own status, so a 500 that says "stale" is still a failure.
const SETTINGS_CODES: ReadonlyMap<number, readonly SettingsRefusal[]> = new Map<number, readonly SettingsRefusal[]>([
  [403, ["caption_not_uploader"]],
  [409, ["caption_too_many_languages", "stale", "wrong_state", "translation_off", "auto_captions_off"]],
  [503, ["captions_off"]],
]);
const TRANSLATE_CODES: ReadonlyMap<number, readonly TranslateRefusal[]> = new Map<number, readonly TranslateRefusal[]>([
  [403, ["caption_not_uploader"]],
  [409, [
    "stale", "wrong_state", "caption_edited_video", "caption_too_many_languages", "translation_active", "translation_limit", "translation_exists",
    "translation_refused", "translation_off", "auto_captions_off",
  ]],
  [503, ["captions_off"]],
]);

/** Any answer but the call's success: a refusal, the limit, or failed. */
type OtherAnswer<R extends string> =
  | { readonly kind: "refused"; readonly reason: R }
  | { readonly kind: "limited"; readonly retryAfterMs: number | null }
  | typeof FAILED;

/**
 * Any answer but the call's success, as caption-requests.ts reads Try again's: a 429 is the limit, with its wait; a 401
 * and a 404 are read by the status alone; a 403, a 409 and a 503 by the route's own code; any other 403 is the role
 * check's or the pending gate's, so the person can no longer change the lesson; any other answer is failed.
 */
function otherAnswerOf<R extends string>(
  codes: ReadonlyMap<number, readonly R[]>, status: number, body: unknown, retryAfter: string | null,
): OtherAnswer<R | "signed_out" | "lesson_gone"> {
  if (status === 429) return { kind: "limited", retryAfterMs: retryAfterMsOf(retryAfter) };
  if (status === 401) return { kind: "refused", reason: "signed_out" };
  if (status === 404) return { kind: "refused", reason: "lesson_gone" };
  const reason = codeOn(codes, status, body);
  if (reason !== undefined) return { kind: "refused", reason };
  return status === 403 ? { kind: "refused", reason: "lesson_gone" } : FAILED;
}

/** The settings route's path for the lesson, with the app's trailing slash; statusPath refuses an id that wouldn't stay one segment. */
export function captionSettingsPath(lessonId: string): string {
  return `${statusPath(lessonId)}caption-settings/`;
}

/**
 * The translate route's path: the caption route's for the language, then translate/. Only a language the route takes
 * becomes a path segment, an automatic one (en or es); any other is refused with a TypeError.
 */
export function captionTranslatePath(lessonId: string, language: string): string {
  if (!isAutoLanguage(language)) throw new TypeError("language must be an automatic caption language, en or es");
  return `${captionPath(lessonId, language)}translate/`;
}

/**
 * A settings change's body: exactly { spokenLanguage, languages } as JSON, whatever else the change holds. Only one the
 * route's own rule takes (design 7.1), an automatic spoken language and different automatic languages holding it; any
 * other is refused with a TypeError.
 */
export function settingsBody(change: CaptionSettingsChange): string {
  const { spokenLanguage, languages } = change;
  const taken = isAutoLanguage(spokenLanguage) && Array.isArray(languages) && languages.every(isAutoLanguage)
    && new Set(languages).size === languages.length && languages.includes(spokenLanguage);
  if (!taken) throw new TypeError("change must name an automatic spoken language and different automatic languages holding it");
  return JSON.stringify({ spokenLanguage, languages });
}

/** A press's body: {} for Try again, { revision } for Translate again, the revision in the form the status route lists it. */
export function translateBody(revision: string | null): string {
  if (revision === null) return "{}";
  if (typeof revision !== "string" || !REVISION.test(revision)) throw new TypeError("revision must be 16 lowercase hex characters, as the status route lists it");
  return JSON.stringify({ revision });
}

/** What a settings change's answer means: a 200 is saved, with the caption languages it answered when they read as the status route's do. */
export function settingsAnswerOf(status: number, body: unknown, retryAfter: string | null): SettingsOutcome {
  if (status !== 200) return otherAnswerOf(SETTINGS_CODES, status, body, retryAfter);
  const captionLanguages = readCaptionLanguages(ownField(body, "captionLanguages"));
  return captionLanguages === null ? FAILED : { kind: "saved", captionLanguages };
}

/**
 * What a press's answer means: a 202 is the translation started, with the language's entry the route answered, when it
 * reads as the status route's entries do, for the language asked, being translated.
 */
export function translateAnswerOf(status: number, body: unknown, retryAfter: string | null, language: string): TranslateOutcome {
  if (status !== 202) return otherAnswerOf(TRANSLATE_CODES, status, body, retryAfter);
  const translation = readLanguageTranslation(ownField(body, "translation"));
  if (translation === null || translation.language !== language || translation.state !== "translating") return FAILED;
  return { kind: "translating", translation };
}

/**
 * Ticks or unticks a caption language: one PUT of the change as JSON. The path and the body are built inside the call,
 * so one they refuse is never asked for and reads as failed. A change the time limit gave up on may still have been saved.
 */
export function requestCaptionSettings(
  lessonId: string, change: CaptionSettingsChange, signal: AbortSignal, fetchFn: FetchFn, limitMs: number,
): Promise<SettingsOutcome> {
  return underLimit(limitMs, signal, async (own) => {
    const response = await fetchFn(captionSettingsPath(lessonId), {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: settingsBody(change), cache: "no-store", credentials: "same-origin",
      redirect: "error", signal: own,
    });
    return settingsAnswerOf(response.status, await jsonOf(response), response.headers.get("Retry-After"));
  });
}

/**
 * Try again (revision null, which sends {}) or Translate again (the row's revision): one POST to the language's translate
 * path, with the same options. The route reads the source and starts the translation before it answers; the run itself
 * goes on after the answer, so the area shows it being translated until a newer read.
 */
export function requestCaptionTranslation(
  lessonId: string, language: string, revision: string | null, signal: AbortSignal, fetchFn: FetchFn, limitMs: number,
): Promise<TranslateOutcome> {
  return underLimit(limitMs, signal, async (own) => {
    const response = await fetchFn(captionTranslatePath(lessonId, language), {
      method: "POST", headers: { "Content-Type": "application/json" }, body: translateBody(revision), cache: "no-store", credentials: "same-origin",
      redirect: "error", signal: own,
    });
    return translateAnswerOf(response.status, await jsonOf(response), response.headers.get("Retry-After"), language);
  });
}

/** The two calls as the tutor page hands them to the Captions area, in the shape of lesson-captions.tsx's LanguageRequests. */
export const CAPTION_LANGUAGE_REQUESTS = Object.freeze({ settings: requestCaptionSettings, translate: requestCaptionTranslation });

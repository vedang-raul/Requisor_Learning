// PUT /api/media/lessons/<lessonId>/caption-settings/ (board row FB-LANGS, task C3; design 3.3, 3.6 and 7.1): a tutor who
// may change the live video's captions ticks or unticks a caption language. It takes exactly { spokenLanguage, languages }
// as JSON, which no cross-site form can send; Part E adds the switch of the spoken language, so until then another one is
// refused. Its checks follow Try again's order, with translation's own switch after the captions' (design 7.1). The
// change is one transaction (caption-settings-change.ts): a tick of a language that holds no file puts it on due; an
// untick takes it off the ticks and off due, ends its running translation and keeps a tutor's own file; a tick past 10
// languages, and an untick of captions made by machine, which only Remove takes after its question, are refused. Each
// refusal writes nothing, schedules nothing and sends nothing to AWS. A saved change answers 200 with the caption
// languages as the status read answers them, built by the state order from the data the change committed: the
// translation step decides before the answer and schedules what it decided with after(), so a tick with English there
// answers translating and the step starts it right after (L1's note, mock:645), and no answer waits for S3.
import { type AutoLanguage, isAutoLanguage } from "@/lib/media/auto-languages";
import { requireAccess } from "@/lib/server/access";
import { canManageAsset, canManageLessonMedia } from "@/lib/server/media/authorization";
import { latestCaptionJob } from "@/lib/server/media/caption-jobs";
import { captionLanguagesBody, type CaptionLanguagesBody } from "@/lib/server/media/caption-language-state";
import { listCaptions } from "@/lib/server/media/caption-records";
import { changeSettings } from "@/lib/server/media/caption-settings-change";
import { translationStep } from "@/lib/server/media/caption-translate-step";
import { CAPTION_LANGUAGES_MAX, isLessonId } from "@/lib/server/media/fields";
import { getLiveMedia, type LiveMedia } from "@/lib/server/media/lesson-media";
import {
  NO_STORE, devGuardRefusal, jsonBodyOrRefusal, rateLimitRefusal, refusal, routeFailure, settingsOrRefusal, whoOf, type MediaRoute,
} from "@/lib/server/media/route-gates";
import { createRateLimiter } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

const ROUTE: MediaRoute = "caption_settings";
// The caption PUT's and DELETE's own scope, so a change shares one count per person with them and Try again (C4 i's words).
const writeLimiter = createRateLimiter(10, 60_000, "media:caption-write");
// { spokenLanguage, languages } with two languages is about 50 bytes; this leaves room for whitespace and nothing more.
const BODY_MAX_BYTES = 1024;

// The codes the Captions area acts on: it shows its own words by the code (design 3.7).
const CAPTIONS_OFF = { code: "captions_off" } as const;
const AUTO_OFF = { code: "auto_captions_off" } as const;
const TRANSLATION_OFF = { code: "translation_off" } as const;
const WRONG_STATE = { code: "wrong_state" } as const;
const NOT_UPLOADER = { code: "caption_not_uploader" } as const;
const TOO_MANY_LANGUAGES = { code: "caption_too_many_languages" } as const;
const STALE_CODE = { code: "stale" } as const;

// API messages that no screen shows.
const INVALID_LESSON = "Invalid lesson id.";
const OFF = "Captions are switched off.";
const AUTO_SWITCHED_OFF = "Automatic captions are switched off.";
const TRANSLATION_SWITCHED_OFF = "Translated captions are switched off.";
// The same answer whether the lesson is missing or the caller may not manage it, so neither leaks.
const NO_SUCH_LESSON = "No such lesson.";
const NOT_A_SETTINGS_BODY = "The request must be a JSON object with exactly a spokenLanguage and a list of languages holding it.";
const NOT_READY = "Caption languages can be changed once the lesson's video is ready.";
const NOT_THE_UPLOADER = "Only the video's uploader or a university admin can change its captions.";
const SPOKEN_FIXED = "The spoken language can't be changed yet.";
const TOO_MANY = `A video can have captions in at most ${CAPTION_LANGUAGES_MAX} languages.`;
const MADE_BY_MACHINE = "These captions were changed somewhere else. Reload them, then change the languages again.";

type Params = Promise<{ lessonId: string }>;

/** A PUT's body once checked: an automatic spoken language, and different automatic languages holding it. */
type SettingsBody = { readonly spokenLanguage: AutoLanguage; readonly languages: readonly AutoLanguage[] };

export async function PUT(request: Request, { params }: { params: Params }): Promise<Response> {
  try {
    return await changeLanguages(request, params);
  } catch (error) {
    return routeFailure(ROUTE, error);
  }
}

// In order: the dev guard, a tutor's or admin's session, the lesson id, the settings, the captions switch, its auto mode
// and translation's switch, who may manage the lesson, the rate limit, the body, the live video and who may manage it,
// as Try again has them (design 7.1); the body is read only after the limit.
async function changeLanguages(request: Request, params: Params): Promise<Response> {
  const guard = devGuardRefusal(request, ROUTE);
  if (guard !== null) return guard;
  const access = await requireAccess("tutor");
  if (access instanceof Response) return access;
  const { lessonId } = await params;
  if (!isLessonId(lessonId)) return refusal(400, INVALID_LESSON);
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
  const body = settingsBodyOf(sent.body);
  if (body === null) return refusal(400, NOT_A_SETTINGS_BODY);
  const live = await getLiveMedia(lessonId);
  if (live === null) return refusal(409, NOT_READY, WRONG_STATE);
  // canManageAsset is the caption PUT's check: a course's other managers can see the video, so the 403 tells them nothing new.
  if (!(await canManageAsset(who, live.assetId))) return refusal(403, NOT_THE_UPLOADER, NOT_UPLOADER);
  return saveChange(live, body, access.userId);
}

// Exactly the own keys spokenLanguage and languages: JSON's {"__proto__":{}} makes an own key, so it is refused like any
// other, and so is Part E's removesAutomatic until Part E. The spoken language an automatic one; the languages different
// automatic ones holding it, so at most as many as there are (design 7.1). Null for anything else.
function settingsBodyOf(body: unknown): SettingsBody | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const keys = Object.keys(body);
  if (keys.length !== 2 || !keys.includes("spokenLanguage") || !keys.includes("languages")) return null;
  const { spokenLanguage, languages } = body as Readonly<Record<string, unknown>>;
  if (!isAutoLanguage(spokenLanguage) || !Array.isArray(languages) || !languages.every(isAutoLanguage)) return null;
  return new Set(languages).size === languages.length && languages.includes(spokenLanguage) ? { spokenLanguage, languages } : null;
}

// The change in its transaction, then, once it has committed, the caption languages as the status read answers them.
async function saveChange(live: LiveMedia, body: SettingsBody, userId: number): Promise<Response> {
  const changed = await changeSettings({ assetId: live.assetId, spokenLanguage: body.spokenLanguage, languages: body.languages, userId });
  switch (changed.kind) {
    case "saved":
      return Response.json({ captionLanguages: await committedLanguages(live) }, { headers: { "Cache-Control": NO_STORE } });
    case "not_ready":
      return refusal(409, NOT_READY, WRONG_STATE);
    case "spoken":
      return refusal(400, SPOKEN_FIXED);
    case "too_many":
      return refusal(409, TOO_MANY, TOO_MANY_LANGUAGES);
    default:
      // machine_made: the view that sent it was out of date, since such a row's untick goes as Remove (design 3.3, U8).
      return refusal(409, MADE_BY_MACHINE, STALE_CODE);
  }
}

// The step for the committed change, from the data the status read builds it from (design 3.6): it decides by the
// precedence and the state order and schedules what it decided with after(), nothing for a language whose start is
// in flight. The caller may change the captions: canManageAsset has passed. A damaged settings or translation row
// throws, for the route's generic 500; the change stands, and the next status read shows how things are.
async function committedLanguages(live: LiveMedia): Promise<CaptionLanguagesBody> {
  const records = await listCaptions(live.assetId);
  const job = await latestCaptionJob(live.assetId);
  const view = await translationStep({
    assetId: live.assetId, status: "ready", currentRenderId: live.renderId,
    captions: records.map(({ language, fileId }) => ({ language, fileId })), jobStatus: job?.status ?? null,
  });
  // The step reads nothing only while translation is off, captions aren't automatic, or the video isn't ready on a
  // current render; this route checked the first two and getLiveMedia the last, so null is a fault.
  if (view === null) throw new Error("The translation step read nothing for a ready video while translation is on");
  return captionLanguagesBody(view, true);
}

// POST /api/media/lessons/<lessonId>/auto-captions/ (plan task 5.3b): Try again on a lesson's live
// video whose automatic captions failed, or the first job for one that has none. It makes one job
// row and calls no AWS; the next status read starts it. Its checks follow the caption PUT's order,
// and it takes exactly {} as JSON, which no cross-site form can send. A video whose newest job is
// running or has ended any other way than failed is refused, so a removed automatic caption is not
// made again (Q10 (a)); a skipped row, left when the tutor's own English was there first, is refused
// the same way. An edited live video is not refused: the job reads the full-length copy, so its
// captions are in the original's time and are re-timed on read like any other file (5.3c).
import { requireAccess } from "@/lib/server/access";
import { canManageAsset, canManageLessonMedia } from "@/lib/server/media/authorization";
import { createCaptionJob, latestCaptionJob } from "@/lib/server/media/caption-jobs";
import { autoCaptionsBody } from "@/lib/server/media/caption-reconcile";
import { isLessonId } from "@/lib/server/media/fields";
import { getLiveMedia } from "@/lib/server/media/lesson-media";
import {
  NO_STORE, devGuardRefusal, jsonBodyOrRefusal, rateLimitRefusal, refusal, routeFailure, settingsOrRefusal, whoOf, type MediaRoute,
} from "@/lib/server/media/route-gates";
import { createRateLimiter } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

const ROUTE: MediaRoute = "auto_captions";
// The caption PUT's and DELETE's own scope, so the three share one count per person.
const writeLimiter = createRateLimiter(10, 60_000, "media:caption-write");
// {} is two bytes; this leaves room for whitespace and nothing more.
const BODY_MAX_BYTES = 1024;

// The codes the Captions area acts on: a screen shows its own words by the code.
const CAPTIONS_OFF = { code: "captions_off" } as const;
const AUTO_OFF = { code: "auto_captions_off" } as const;
const ACTIVE = { code: "auto_captions_active" } as const;
const LIMIT = { code: "auto_captions_limit" } as const;
const EXISTS = { code: "auto_captions_exists" } as const;
const NOT_UPLOADER = { code: "caption_not_uploader" } as const;
const WRONG_STATE = { code: "wrong_state" } as const;

// API messages that no screen shows.
const INVALID_LESSON = "Invalid lesson id.";
const OFF = "Captions are switched off.";
const AUTO_SWITCHED_OFF = "Automatic captions are switched off.";
// The same answer whether the lesson is missing or the caller may not manage it, so neither leaks.
const NO_SUCH_LESSON = "No such lesson.";
const NOT_EMPTY = "The request must be an empty JSON object.";
const NOT_READY = "Automatic captions can be made once the lesson's video is ready.";
const NOT_THE_UPLOADER = "Only the video's uploader or a university admin can change its captions.";
const MAKING = "Automatic captions are being made for this video.";
const ALREADY = "This video already has English captions, or had its automatic captions made.";
const NOT_TODAY = "Automatic captions can't be tried again for this video today.";

type Params = Promise<{ lessonId: string }>;

export async function POST(request: Request, { params }: { params: Params }): Promise<Response> {
  try {
    return await tryAgain(request, params);
  } catch (error) {
    return routeFailure(ROUTE, error);
  }
}

// In order: the dev guard, a tutor's or admin's session, the lesson id, the settings, the captions
// switch and its auto mode, who may manage the lesson, the rate limit, the body, the live video and
// who may manage it, as the caption PUT has them; the body is read only after the limit.
async function tryAgain(request: Request, params: Params): Promise<Response> {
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
  const who = whoOf(access);
  if (!(await canManageLessonMedia(who, lessonId))) return refusal(404, NO_SUCH_LESSON);
  const limited = await rateLimitRefusal(writeLimiter, access.userId);
  if (limited !== null) return limited;
  const sent = await jsonBodyOrRefusal(request, BODY_MAX_BYTES, ROUTE);
  if (sent instanceof Response) return sent;
  if (!isEmptyBody(sent.body)) return refusal(400, NOT_EMPTY);
  const live = await getLiveMedia(lessonId);
  if (live === null) return refusal(409, NOT_READY, WRONG_STATE);
  // canManageAsset is the caption PUT's check: a course's other managers can see the video, so the 403 tells them nothing new.
  if (!(await canManageAsset(who, live.assetId))) return refusal(403, NOT_THE_UPLOADER, NOT_UPLOADER);
  return startJob(live.assetId, access.userId, settings.media.translateCaptions);
}

// Exactly {}: JSON's {"__proto__":{}} makes an own key, so it is refused like any other key.
function isEmptyBody(body: unknown): boolean {
  return typeof body === "object" && body !== null && !Array.isArray(body) && Object.keys(body).length === 0;
}

// The newest job first, so a running one, or one that ended any way but failed, is refused with no
// write. createCaptionJob checks again under the asset's lock, and its refusals answer the same. It
// also tells a video's first job from Try again there, for translation's switch (FB-LANGS C5): a first
// job comes with the video's caption languages' defaults while translation is on.
async function startJob(assetId: string, userId: number, translateOn: boolean): Promise<Response> {
  const latest = await latestCaptionJob(assetId);
  if (latest !== null && (latest.status === "starting" || latest.status === "submitted")) return refusal(409, MAKING, ACTIVE);
  if (latest !== null && latest.status !== "failed") return refusal(409, ALREADY, EXISTS);
  const made = await createCaptionJob({ assetId, startedBy: userId, writeDefaults: translateOn });
  switch (made.kind) {
    case "created":
      // canManageAsset has just passed, and a made job is starting, so no caption list is needed:
      // the answer is making, with no Try again.
      return Response.json({ autoCaptions: autoCaptionsBody(made.job, true, []) }, { status: 202, headers: { "Cache-Control": NO_STORE } });
    case "active":
      return refusal(409, MAKING, ACTIVE);
    case "has_captions":
      return refusal(409, ALREADY, EXISTS);
    case "limit":
      return refusal(409, NOT_TODAY, LIMIT);
    default:
      // not_ready or no_copy: the video is no longer ready, or has no full-length copy to read.
      return refusal(409, NOT_READY, WRONG_STATE);
  }
}

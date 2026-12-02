// POST /api/media/assets/<assetId>/renders/ (build 2.6c; plan task 2.6; pre-flight C44 and C45): the
// retry of a failed first transcode, for whoever may manage the video and still upload for its
// lesson. The body is an empty JSON object. One transaction (render-retry.ts) checks the lesson's
// media row and the asset under their locks, counts the asset's renders against the daily quota,
// and takes the asset back to processing with a new render, its own content key and a render row;
// the render's job starts once that has committed (P15). The edit render of a live video isn't
// built yet, so a live video answers 409 edit_not_available.
import { randomUUID } from "node:crypto";
import { newContentKey, wrapContentKey } from "@/lib/media/content-keys";
import { isUuid } from "@/lib/media/keys";
import { requireAccess, type RequestAccess } from "@/lib/server/access";
import { canManageAsset, canUploadForLesson } from "@/lib/server/media/authorization";
import { startRenderJob, type RenderJobOutcome } from "@/lib/server/media/render-jobs";
import { renderLessonOf, retryRender, type RetryRefusal } from "@/lib/server/media/render-retry";
import { RENDER_ERROR_MESSAGES } from "@/lib/server/media/repository";
import {
  NO_STORE, devGuardRefusal, jsonBodyOrRefusal, rateLimitRefusal, refusal, routeFailure, settingsOrRefusal, whoOf, type RefusalCode,
} from "@/lib/server/media/route-gates";
import type { MediaSettings } from "@/lib/server/media/settings";
import { createRateLimiter, rateLimitResponse } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

const ROUTE = "renders";
// A tutor retries a failed video once, and again after a double click or a lost answer.
const limiter = createRateLimiter(10, 60_000, "media:renders");
// The body is {}: 8 KiB, as the other media routes allow, is room enough.
const BODY_MAX_BYTES = 8192;
// The same answer whether the video is missing or the caller may not manage it, so neither leaks.
const NO_SUCH_VIDEO = "No such video.";

type Params = Promise<{ assetId: string }>;

// A record, so the compiler insists that every refusal has its answer; each 409 carries a fixed code.
const REFUSALS: Readonly<Record<RetryRefusal, readonly [error: string, code: RefusalCode]>> = {
  live: ["Editing a live video isn't available yet.", "edit_not_available"],
  not_pending: ["This video was replaced or removed from its lesson.", "not_pending"],
  render_in_progress: ["This video is already being processed.", "render_in_progress"],
  not_retryable: ["Only a video that failed to process can be tried again.", "not_retryable"],
};

export async function POST(request: Request, { params }: { params: Params }): Promise<Response> {
  try {
    return await retryStep(request, params);
  } catch (error) {
    return routeFailure(ROUTE, error);
  }
}

const answer = (body: Readonly<Record<string, unknown>>): Response => Response.json(body, { headers: { "Cache-Control": NO_STORE } });

function refused(reason: RetryRefusal): Response {
  const [error, code] = REFUSALS[reason];
  return refusal(409, error, { code });
}

// failed when CreateJob refused the job; otherwise the render follows its job, or another call
// owns it, and the status checks report what comes next.
const jobAnswer = (outcome: RenderJobOutcome): Response =>
  answer(outcome === "failed" ? { status: "failed", error: RENDER_ERROR_MESSAGES.create_job_failed } : { status: "processing" });

/** Null for the empty JSON object a retry takes, or the refusal to answer; any key, even __proto__, is refused. */
async function emptyBodyRefusal(request: Request): Promise<Response | null> {
  const sent = await jsonBodyOrRefusal(request, BODY_MAX_BYTES, ROUTE);
  if (sent instanceof Response) return sent;
  const { body } = sent;
  const empty = typeof body === "object" && body !== null && !Array.isArray(body) && Object.keys(body).length === 0;
  return empty ? null : refusal(400, "The request must be an empty JSON object.");
}

/**
 * The new render's id and content key, the key wrapped for that id alone (decision 18), the
 * transaction, then the render's job once it has committed (P15). The plain key never reaches
 * the database. The daily quota answers as the app's limiter does, with the wait until a render
 * is free.
 */
async function startRetry(settings: MediaSettings, access: RequestAccess, assetId: string): Promise<Response> {
  const renderId = randomUUID();
  const contentKey = newContentKey();
  const contentKeyWrapped = wrapContentKey(contentKey, settings.wrapSecrets, renderId);
  const result = await retryRender(assetId, { renderId, contentKeyWrapped, userId: access.userId });
  if (!result.ok) return result.refused === "quota" ? rateLimitResponse(result.retryAfterMs, { json: true }) : refused(result.refused);
  return jobAnswer(await startRenderJob(settings.media, { assetId, renderId, sourceKey: result.sourceKey, contentKey }, ROUTE));
}

// In order: the dev guard, a tutor's or admin's session, the path's id, the settings, the body,
// canManageAsset, the rate limit, the lesson that waits for the video, and whether the caller may
// still upload for it, since the render goes live there. That last refusal is the 403 the parts and
// complete routes give: the caller may manage the video, so it tells them nothing they can't see.
// A live video is refused only after that, so only the lesson's managers learn it is live.
async function retryStep(request: Request, params: Params): Promise<Response> {
  const guard = devGuardRefusal(request, ROUTE);
  if (guard !== null) return guard;
  const access = await requireAccess("tutor");
  if (access instanceof Response) return access;
  const { assetId } = await params;
  if (!isUuid(assetId)) return refusal(400, "Invalid video id.");
  const settings = settingsOrRefusal(ROUTE);
  if (settings instanceof Response) return settings;
  const badBody = await emptyBodyRefusal(request);
  if (badBody !== null) return badBody;
  const who = whoOf(access);
  if (!(await canManageAsset(who, assetId))) return refusal(404, NO_SUCH_VIDEO);
  const limited = await rateLimitRefusal(limiter, access.userId);
  if (limited !== null) return limited;
  const lesson = await renderLessonOf(assetId);
  if (lesson === null) return refused("not_pending");
  if (!(await canUploadForLesson(who, lesson.lessonId))) return refusal(403, "You can no longer upload for this lesson.");
  return lesson.live ? refused("live") : startRetry(settings, access, assetId);
}

// POST /api/media/assets/<assetId>/renders/ (build 2.6c; plan task 2.6; pre-flight C44 and C45; E1):
// a new render of a video, for whoever may manage it and still upload for its lesson. An empty JSON
// object is the retry of a failed first transcode (render-retry.ts), which takes the asset back to
// processing. Exactly { kept: [...] } is an edit of the lesson's live video (render-edit.ts), which
// leaves the asset ready on its current render. Either way one transaction checks the lesson's
// media row and the asset under their locks, counts the asset's renders against the daily quota,
// and makes a queued render with its own content key and a render row; the render's job starts
// once that has committed (P15), an edit's from the original, clipped to its kept spans. {} on a
// live video answers 409 not_retryable, and kept parts for a pending upload 409 edit_not_available.
import { randomUUID } from "node:crypto";
import { CLIP_FRAMES_PER_SECOND, keptFrameCount, normalizeKeptSpans, readKeptSpans, type KeptSpan } from "@/lib/media/clips";
import { newContentKey, wrapContentKey } from "@/lib/media/content-keys";
import { isUuid } from "@/lib/media/keys";
import { LECTURE_V1_CLIP_MARGIN_SECONDS } from "@/lib/media/profiles/lecture-v1";
import type { MediaConfig } from "@/lib/media/types";
import { requireAccess, type RequestAccess } from "@/lib/server/access";
import { canManageAsset, canUploadForLesson } from "@/lib/server/media/authorization";
import { editRender, type EditRefusal } from "@/lib/server/media/render-edit";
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
// A tutor retries a failed video or applies an edit once, and again after a double click or a lost answer.
const limiter = createRateLimiter(10, 60_000, "media:renders");
// 1,000 kept spans are about 37 KB as JSON; 64 KiB holds them, as repository.ts holds a cut list to 64 KiB.
const BODY_MAX_BYTES = 64 * 1024;
// The same answer whether the video is missing or the caller may not manage it, so neither leaks.
const NO_SUCH_VIDEO = "No such video.";
const NOT_A_RENDER_BODY = "The request must be an empty JSON object, or the kept parts of the video.";
const BAD_SPANS = "The kept parts must be up to 1,000 time ranges in whole milliseconds, in order, each at least 0.2 seconds long.";
const TOO_LONG = "The edited video would be longer than the allowed length.";
// The body's bound at the cap and the transaction's at the first version's length answer alike. A
// live video runs past the cap and its margin only once the cap is lowered after it went live; no
// job may read past the cap then either, so the edit is still refused, if in words that miss why.
const PAST_END = "The kept parts run past the end of the video.";
const NOT_RETRYABLE = "Only a video that failed to process can be tried again.";

type Params = Promise<{ assetId: string }>;

/** What the body asks for: the retry, or an edit with its kept spans normalized. */
type RenderBody = { readonly kind: "retry" } | { readonly kind: "edit"; readonly kept: readonly KeptSpan[] };

/** The 409s, by reason; the edit's past_end is a 400 with no code. */
type Conflict = RetryRefusal | Exclude<EditRefusal, "past_end">;

// A record, so the compiler insists that every refusal has its answer; each 409 carries a fixed code.
// {} asks for a retry, so a live video, which hasn't failed, answers as any such video does.
const REFUSALS: Readonly<Record<Conflict, readonly [error: string, code: RefusalCode]>> = {
  live: [NOT_RETRYABLE, "not_retryable"],
  not_pending: ["This video was replaced or removed from its lesson.", "not_pending"],
  render_in_progress: ["This video is already being processed.", "render_in_progress"],
  not_retryable: [NOT_RETRYABLE, "not_retryable"],
  not_live: ["Only a lesson's live video can be edited.", "edit_not_available"],
  not_ready: ["This video can't be edited right now.", "edit_not_available"],
};

const RETRY: RenderBody = Object.freeze({ kind: "retry" });

export async function POST(request: Request, { params }: { params: Params }): Promise<Response> {
  try {
    return await renderStep(request, params);
  } catch (error) {
    return routeFailure(ROUTE, error);
  }
}

const answer = (body: Readonly<Record<string, unknown>>): Response => Response.json(body, { headers: { "Cache-Control": NO_STORE } });

function refused(reason: Conflict): Response {
  const [error, code] = REFUSALS[reason];
  return refusal(409, error, { code });
}

// failed when CreateJob refused the job; otherwise the render follows its job, or another call
// owns it, and the status checks report what comes next.
const jobAnswer = (outcome: RenderJobOutcome): Response =>
  answer(outcome === "failed" ? { status: "failed", error: RENDER_ERROR_MESSAGES.create_job_failed } : { status: "processing" });

// Decision 2's rules: the spans the core's readKeptSpans takes, then, normalized, at most the cap's
// frames and a last end no further past the cap than the job's clip margin, as lecture-v1 holds a job.
function keptOrRefusal(value: unknown, cfg: MediaConfig): RenderBody | Response {
  const spans = readKeptSpans(value);
  if (spans === null) return refusal(400, BAD_SPANS);
  const kept = normalizeKeptSpans(spans);
  if (keptFrameCount(kept) > cfg.maxDurationSeconds * CLIP_FRAMES_PER_SECOND) return refusal(400, TOO_LONG);
  if (kept[kept.length - 1].endMs > (cfg.maxDurationSeconds + LECTURE_V1_CLIP_MARGIN_SECONDS) * 1000) return refusal(400, PAST_END);
  return { kind: "edit", kept };
}

/** The retry for {}, the edit for exactly { kept }, or the refusal to answer; any other key, even __proto__, is refused. */
async function renderBodyOrRefusal(request: Request, cfg: MediaConfig): Promise<RenderBody | Response> {
  const sent = await jsonBodyOrRefusal(request, BODY_MAX_BYTES, ROUTE);
  if (sent instanceof Response) return sent;
  const { body } = sent;
  if (typeof body !== "object" || body === null || Array.isArray(body)) return refusal(400, NOT_A_RENDER_BODY);
  const keys = Object.keys(body);
  if (keys.length === 0) return RETRY;
  return keys.length === 1 && keys[0] === "kept" ? keptOrRefusal((body as { readonly kept: unknown }).kept, cfg) : refusal(400, NOT_A_RENDER_BODY);
}

// A new render's id and content key, the key wrapped for that id alone (decision 18). The plain key
// goes only to the job, never to the database.
function newRenderKey(settings: MediaSettings): { readonly renderId: string; readonly contentKey: Buffer; readonly contentKeyWrapped: Buffer } {
  const renderId = randomUUID();
  const contentKey = newContentKey();
  return { renderId, contentKey, contentKeyWrapped: wrapContentKey(contentKey, settings.wrapSecrets, renderId) };
}

/**
 * The new render, the transaction, then the render's job once it has committed (P15). The daily
 * quota answers as the app's limiter does, with the wait until a render is free.
 */
async function startRetry(settings: MediaSettings, access: RequestAccess, assetId: string): Promise<Response> {
  const { renderId, contentKey, contentKeyWrapped } = newRenderKey(settings);
  const result = await retryRender(assetId, { renderId, contentKeyWrapped, userId: access.userId });
  if (!result.ok) return result.refused === "quota" ? rateLimitResponse(result.retryAfterMs, { json: true }) : refused(result.refused);
  return jobAnswer(await startRenderJob(settings.media, { assetId, renderId, sourceKey: result.sourceKey, contentKey }, ROUTE));
}

/** startRetry's steps for an edit: its job reads the original and renders the kept spans the render stores. */
async function startEdit(settings: MediaSettings, access: RequestAccess, assetId: string, kept: readonly KeptSpan[]): Promise<Response> {
  const { renderId, contentKey, contentKeyWrapped } = newRenderKey(settings);
  const result = await editRender(assetId, { renderId, contentKeyWrapped, userId: access.userId, kept });
  if (!result.ok) {
    if (result.refused === "quota") return rateLimitResponse(result.retryAfterMs, { json: true });
    return result.refused === "past_end" ? refusal(400, PAST_END) : refused(result.refused);
  }
  return jobAnswer(await startRenderJob(settings.media, { assetId, renderId, sourceKey: result.sourceKey, contentKey, kept }, ROUTE));
}

// In order: the dev guard, a tutor's or admin's session, the path's id, the settings, the body and
// its pure checks, canManageAsset, the rate limit, the lesson that has the video, and whether the
// caller may still upload for it, since the render goes live there. That last refusal is the 403
// the parts and complete routes give: the caller may manage the video, so it tells them nothing
// they can't see. Whether the video is live or pending decides only after that, so only the
// lesson's managers learn which it is.
async function renderStep(request: Request, params: Params): Promise<Response> {
  const guard = devGuardRefusal(request, ROUTE);
  if (guard !== null) return guard;
  const access = await requireAccess("tutor");
  if (access instanceof Response) return access;
  const { assetId } = await params;
  if (!isUuid(assetId)) return refusal(400, "Invalid video id.");
  const settings = settingsOrRefusal(ROUTE);
  if (settings instanceof Response) return settings;
  const body = await renderBodyOrRefusal(request, settings.media);
  if (body instanceof Response) return body;
  const who = whoOf(access);
  if (!(await canManageAsset(who, assetId))) return refusal(404, NO_SUCH_VIDEO);
  const limited = await rateLimitRefusal(limiter, access.userId);
  if (limited !== null) return limited;
  const lesson = await renderLessonOf(assetId);
  if (lesson === null) return refused("not_pending");
  if (!(await canUploadForLesson(who, lesson.lessonId))) return refusal(403, "You can no longer upload for this lesson.");
  if (body.kind === "retry") return lesson.live ? refused("live") : startRetry(settings, access, assetId);
  return lesson.live ? startEdit(settings, access, assetId, body.kept) : refused("not_live");
}

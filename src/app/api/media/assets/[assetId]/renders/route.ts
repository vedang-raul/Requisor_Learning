// POST /api/media/assets/<assetId>/renders/ (build 2.6c; plan task 2.6; pre-flight C44 and C45; E1;
// E2a; PTb): a new render of a video, for whoever may manage it and still upload for its lesson. An
// empty JSON object is the retry of a failed first transcode (render-retry.ts), which takes the asset
// back to processing. Exactly { kept: [...] }, or { kept, editor } with the editor's own state, is an
// edit of the lesson's live video (render-edit.ts), which leaves the asset ready on its current
// render. The state is stored beside the kept parts for a reopened editor; one that readEditorState
// refuses is dropped with a warn line, never a 400. Either way one transaction checks the lesson's
// media row and the asset under their locks, counts the asset's renders against the daily limit,
// and makes a queued render with its own content key and a render row; the render's job starts
// once that has committed (P15), an edit's from the original, clipped to its kept spans. {} on a
// live video whose newest render is a failed edit is Try again: that version made again from the
// kept spans and the state it stored. {} on any other live video answers 409 not_retryable, and
// kept parts for a pending upload 409 edit_not_available.
import { randomUUID } from "node:crypto";
import { CLIP_FRAMES_PER_SECOND, keptFrameCount, normalizeKeptSpans, readKeptSpans, type KeptSpan } from "@/lib/media/clips";
import { newContentKey, wrapContentKey } from "@/lib/media/content-keys";
import { readEditorState, type EditorState } from "@/lib/media/editor-state";
import { isUuid } from "@/lib/media/keys";
import { LECTURE_V1_CLIP_MARGIN_SECONDS } from "@/lib/media/profiles/lecture-v1";
import type { MediaConfig } from "@/lib/media/types";
import { requireAccess, type RequestAccess } from "@/lib/server/access";
import { canManageAsset, canUploadForLesson } from "@/lib/server/media/authorization";
import { VERSIONS_PER_DAY, editRender, failedVersionOf, type EditRefusal } from "@/lib/server/media/render-edit";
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
// The browser's largest edit, 100 kept parts beside a 1,000-span editor's state, is about 44 KB.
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
// The daily limit's answer: a 429 with a code, so the browser can tell it from the limiter's "too many requests".
// refusal() answers no 429 and this code is no RefusalCode, so the route builds it. No screen shows the sentence.
const VERSION_LIMIT = `This video has had ${VERSIONS_PER_DAY} new versions in the last 24 hours.`;
const VERSION_LIMIT_CODE = "version_limit";

type Params = Promise<{ assetId: string }>;

/**
 * What the body asks for: the retry, or an edit with its kept spans normalized and the editor's state
 * as readEditorState read it. dropped is true when the body sent a state that readEditorState refused.
 */
type RenderBody =
  | { readonly kind: "retry" }
  | { readonly kind: "edit"; readonly kept: readonly KeptSpan[]; readonly editor: EditorState | null; readonly dropped: boolean };

/** The 409s, by reason; the edit's past_end is a 400 with no code. */
type Conflict = RetryRefusal | Exclude<EditRefusal, "past_end">;

// A record, so the compiler insists that every refusal has its answer; each 409 carries a fixed code.
// {} asks for a retry, so a live video with no failed version, which hasn't failed, answers as any
// such video does, and so does a Try again whose version is no longer the newest failed one.
const REFUSALS: Readonly<Record<Conflict, readonly [error: string, code: RefusalCode]>> = {
  live: [NOT_RETRYABLE, "not_retryable"],
  not_pending: ["This video was replaced or removed from its lesson.", "not_pending"],
  render_in_progress: ["This video is already being processed.", "render_in_progress"],
  not_retryable: [NOT_RETRYABLE, "not_retryable"],
  not_live: ["Only a lesson's live video can be edited.", "edit_not_available"],
  not_ready: ["This video can't be edited right now.", "edit_not_available"],
  not_failed: [NOT_RETRYABLE, "not_retryable"],
};

const RETRY: RenderBody = Object.freeze({ kind: "retry" });

function versionLimit(retryAfterMs: number): Response {
  return Response.json(
    { error: VERSION_LIMIT, code: VERSION_LIMIT_CODE },
    { status: 429, headers: { "Retry-After": String(Math.ceil(retryAfterMs / 1000)), "Cache-Control": NO_STORE } },
  );
}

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

// The cap's two bounds on normalized spans: at most the cap's frames, and a last end no further past
// the cap than the job's clip margin, as lecture-v1 holds a job. Null when both hold.
function capRefusal(kept: readonly KeptSpan[], cfg: MediaConfig): Response | null {
  if (keptFrameCount(kept) > cfg.maxDurationSeconds * CLIP_FRAMES_PER_SECOND) return refusal(400, TOO_LONG);
  if (kept[kept.length - 1].endMs > (cfg.maxDurationSeconds + LECTURE_V1_CLIP_MARGIN_SECONDS) * 1000) return refusal(400, PAST_END);
  return null;
}

// Decision 2's rules: the spans the core's readKeptSpans takes, then, normalized, the cap's bounds.
function keptOrRefusal(value: unknown, cfg: MediaConfig): readonly KeptSpan[] | Response {
  const spans = readKeptSpans(value);
  if (spans === null) return refusal(400, BAD_SPANS);
  const kept = normalizeKeptSpans(spans);
  return capRefusal(kept, cfg) ?? kept;
}

// An edit's keys: kept alone, or kept and editor in either order. A third key, even __proto__, makes none.
const isEditKeys = (keys: readonly string[]): boolean =>
  keys.length === 1 ? keys[0] === "kept" : keys.length === 2 && keys.includes("kept") && keys.includes("editor");

/**
 * The retry for {}, the edit for exactly { kept } or { kept, editor }, or the refusal to answer; any
 * other key, even __proto__, is refused. Only the kept parts can refuse an edit: a state that
 * readEditorState refuses has no words of its own to answer with, so it is dropped (PTb decision 3).
 */
async function renderBodyOrRefusal(request: Request, cfg: MediaConfig): Promise<RenderBody | Response> {
  const sent = await jsonBodyOrRefusal(request, BODY_MAX_BYTES, ROUTE);
  if (sent instanceof Response) return sent;
  const { body } = sent;
  if (typeof body !== "object" || body === null || Array.isArray(body)) return refusal(400, NOT_A_RENDER_BODY);
  const keys = Object.keys(body);
  if (keys.length === 0) return RETRY;
  if (!isEditKeys(keys)) return refusal(400, NOT_A_RENDER_BODY);
  const fields = body as { readonly kept: unknown; readonly editor?: unknown };
  const kept = keptOrRefusal(fields.kept, cfg);
  if (kept instanceof Response) return kept;
  const hasEditor = keys.length === 2;
  const editor = hasEditor ? readEditorState(fields.editor) : null;
  return Object.freeze({ kind: "edit", kept, editor, dropped: hasEditor && editor === null });
}

// A new render's id and content key, the key wrapped for that id alone (decision 18). The plain key
// goes only to the job, never to the database.
function newRenderKey(settings: MediaSettings): { readonly renderId: string; readonly contentKey: Buffer; readonly contentKeyWrapped: Buffer } {
  const renderId = randomUUID();
  const contentKey = newContentKey();
  return { renderId, contentKey, contentKeyWrapped: wrapContentKey(contentKey, settings.wrapSecrets, renderId) };
}

/**
 * The new render, the transaction, then the render's job once it has committed (P15). The retry's
 * daily count, every render of the asset, answers as the app's limiter does, with the wait until a
 * render is free. A trimmed take's failed first version is made again from the span it stored, which
 * the transaction holds to today's cap, and its job clips to it (the TK design's T7).
 */
async function startRetry(settings: MediaSettings, access: RequestAccess, assetId: string): Promise<Response> {
  const { renderId, contentKey, contentKeyWrapped } = newRenderKey(settings);
  const capSeconds = settings.media.maxDurationSeconds;
  const result = await retryRender(assetId, { renderId, contentKeyWrapped, userId: access.userId, capSeconds });
  if (!result.ok) return result.refused === "quota" ? rateLimitResponse(result.retryAfterMs, { json: true }) : refused(result.refused);
  const job = { assetId, renderId, sourceKey: result.sourceKey, contentKey };
  return jobAnswer(await startRenderJob(settings.media, result.kept === null ? job : { ...job, kept: [result.kept] }, ROUTE));
}

/**
 * startRetry's steps for an edit: its job reads the original and renders the kept spans the render
 * stores, beside the editor's state when there is one, which no job reads. againOf is Try again's
 * failed render, which the transaction checks is still the newest.
 */
async function startEdit(
  settings: MediaSettings, access: RequestAccess, assetId: string, kept: readonly KeptSpan[], editor: EditorState | null, againOf?: string,
): Promise<Response> {
  const { renderId, contentKey, contentKeyWrapped } = newRenderKey(settings);
  const result = await editRender(assetId, { renderId, contentKeyWrapped, userId: access.userId, kept, editor, againOf });
  if (!result.ok) {
    if (result.refused === "quota") return versionLimit(result.retryAfterMs);
    return result.refused === "past_end" ? refusal(400, PAST_END) : refused(result.refused);
  }
  return jobAnswer(await startRenderJob(settings.media, { assetId, renderId, sourceKey: result.sourceKey, contentKey, kept }, ROUTE));
}

/**
 * Try again on a live video's failed new version (frame E4, editor.html:583): the kept spans that version stored,
 * held to today's cap as a body's are, since the job is built from them after the COMMIT; then startEdit's steps,
 * which make the version only while that render is still the asset's newest and still failed. The state it stored
 * goes with it as failedVersionOf read it, with no log line: this request did not damage one it reads as none. Any
 * other live video hasn't failed, and answers as before.
 */
async function startAgain(settings: MediaSettings, access: RequestAccess, assetId: string): Promise<Response> {
  const failed = await failedVersionOf(assetId);
  if (failed === null) return refused("live");
  return capRefusal(failed.kept, settings.media) ?? startEdit(settings, access, assetId, failed.kept, failed.editor, failed.renderId);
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
  if (body.kind === "retry") return lesson.live ? startAgain(settings, access, assetId) : startRetry(settings, access, assetId);
  if (!lesson.live) return refused("not_live");
  // Past the route's gates, so a stranger, or a request those gates refuse, writes no line (decision 3).
  // editRender's own refusals, such as a render in progress or the daily limit, come after it. The line
  // names the event and the route, never the state.
  if (body.dropped) console.warn(JSON.stringify({ event: "media_editor_state_dropped", route: ROUTE }));
  return startEdit(settings, access, assetId, body.kept, body.editor);
}

// GET /api/media/lessons/<lessonId>/ (build 2.6b; plan task 2.6; pre-flight C41 to C43; E1's E3):
// the lesson's video as its managers see it, and the server's index of it for every browser: the
// lesson's titles, its live video with any new version an edit is making, and its pending upload.
// Dev gets no job events, so a read also brings one render up to date when the reader marks it due
// (2.6a): the pending upload's newest render, else the live video's new version. It reads again
// when that changed something. A reconcile that fails is logged by the error's name and the stored
// state is answered, so polling goes on while AWS is down.
import { requireAccess } from "@/lib/server/access";
import { canManageLessonMedia } from "@/lib/server/media/authorization";
import { isLessonId } from "@/lib/server/media/fields";
import {
  getLessonMediaState, type LessonMediaState, type LiveVideoState, type PendingUploadState,
} from "@/lib/server/media/lesson-media";
import { reconcileRender, type ReconcileTarget } from "@/lib/server/media/reconcile";
import { RENDER_ERROR_MESSAGES, type RenderErrorCode } from "@/lib/server/media/repository";
import {
  NO_STORE, devGuardRefusal, errorNameOf, rateLimitRefusal, refusal, routeFailure, settingsOrRefusal, whoOf,
} from "@/lib/server/media/route-gates";
import { createRateLimiter } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

const ROUTE = "lesson_status";
// The uploads provider polls every 5 seconds or slower (plan 3.2); 120 a minute leaves room for a few tabs.
const limiter = createRateLimiter(120, 60_000, "media:lesson-status");
// The same answer whether the lesson is missing or the caller may not manage it, so neither leaks.
const NO_SUCH_LESSON = "No such lesson.";

type Params = Promise<{ lessonId: string }>;

/** The pending upload as the browser sees it: the reader's server-only fields are left out (C42). */
type PendingBody = Pick<
  PendingUploadState, "assetId" | "status" | "renderStatus" | "source" | "fileName" | "sizeBytes" | "uploadedBytes" | "createdAt" | "expired"
> & { readonly error: string | null; readonly mine: boolean };

/** The live video as the browser sees it: never the new version's render, its job, the due flags or the original (C42). */
type LiveBody = Pick<LiveVideoState, "status" | "source" | "fileName" | "durationMs" | "assetId" | "newVersion">;

type StatusBody = {
  readonly lesson: LessonMediaState["lesson"];
  readonly live: LiveBody | null;
  readonly pending: PendingBody | null;
};

export async function GET(request: Request, { params }: { params: Params }): Promise<Response> {
  try {
    return await readStatus(request, params);
  } catch (error) {
    return routeFailure(ROUTE, error);
  }
}

async function readStatus(request: Request, params: Params): Promise<Response> {
  const guard = devGuardRefusal(request, ROUTE);
  if (guard !== null) return guard;
  const access = await requireAccess("tutor");
  if (access instanceof Response) return access;
  const { lessonId } = await params;
  if (!isLessonId(lessonId)) return refusal(400, "Invalid lesson id.");
  const settings = settingsOrRefusal(ROUTE);
  if (settings instanceof Response) return settings;
  if (!(await canManageLessonMedia(whoOf(access), lessonId))) return refusal(404, NO_SUCH_LESSON);
  const limited = await rateLimitRefusal(limiter, access.userId);
  if (limited !== null) return limited;
  const state = await currentState(lessonId);
  if (state === null) return refusal(404, NO_SUCH_LESSON);
  return Response.json(statusBody(state, access.userId), { headers: { "Cache-Control": NO_STORE } });
}

/** The stored state, read again after the reconcile moved a render on. */
async function currentState(lessonId: string): Promise<LessonMediaState | null> {
  const stored = await getLessonMediaState(lessonId);
  // At most one check, so one GetJob, per read: the pending upload's render first.
  const due = stored === null ? null : (dueRender(stored.pending) ?? dueLiveRender(stored.live));
  if (due === null) return stored;
  return (await reconciled(due)) ? getLessonMediaState(lessonId) : stored;
}

type Candidate = Pick<PendingUploadState, "assetId" | "renderId" | "renderStatus" | "jobId" | "claimable" | "queuedTooLong" | "sourceKey">;

/** A render the reader marks due for a check (C41): queued 10 minutes with no job id, or submitted with its claim free. */
function dueTarget({ assetId, renderId, renderStatus: status, jobId, claimable, queuedTooLong, sourceKey }: Candidate): ReconcileTarget | null {
  if (renderId === null) return null;
  if ((status === "queued" && queuedTooLong) || (status === "submitted" && claimable)) {
    return { assetId, renderId, status, jobId, claimable, queuedTooLong, sourceKey };
  }
  return null;
}

/** The pending upload's newest render, when due. */
const dueRender = (pending: PendingUploadState | null): ReconcileTarget | null => (pending === null ? null : dueTarget(pending));

/** The live video's new version, when due (E3); never its current render, nor a render that isn't an edit. */
function dueLiveRender(live: LiveVideoState | null): ReconcileTarget | null {
  if (live === null || live.newVersion === null) return null;
  return dueTarget({ ...live, renderStatus: live.newVersion.renderStatus });
}

// Whether the reconcile changed anything. Any error it throws is logged by its name alone, since
// AWS's text can name buckets, keys and ARNs, and the read goes on with the stored state.
async function reconciled(target: ReconcileTarget): Promise<boolean> {
  try {
    return (await reconcileRender(target)).changed;
  } catch (error) {
    console.error(JSON.stringify({ event: "media_reconcile_failed", route: ROUTE, error: errorNameOf(error) }));
    return false;
  }
}

// Own keys only, so a stored code such as "constructor" finds no message.
const isErrorCode = (code: string | null): code is RenderErrorCode => code !== null && Object.hasOwn(RENDER_ERROR_MESSAGES, code);

// Each field named, so nothing the reader adds later reaches the browser by accident.
function statusBody(state: LessonMediaState, userId: number): StatusBody {
  const { lesson, live, pending } = state;
  return {
    lesson: { title: lesson.title, courseTitle: lesson.courseTitle },
    live: live === null ? null : liveBody(live),
    pending: pending === null ? null : pendingBody(pending, userId),
  };
}

// No error text for an edit: the browser words a failed new version itself.
function liveBody(live: LiveVideoState): LiveBody {
  const { status, source, fileName, durationMs, assetId, newVersion } = live;
  return {
    status, source, fileName, durationMs, assetId,
    newVersion: newVersion === null ? null : { renderStatus: newVersion.renderStatus, keptMs: newVersion.keptMs, createdAt: newVersion.createdAt },
  };
}

function pendingBody(pending: PendingUploadState, userId: number): PendingBody {
  const { assetId, status, renderStatus, errorCode, source, fileName, sizeBytes, uploadedBytes, createdAt, expired, ownerUserId } = pending;
  return {
    assetId, status, renderStatus, error: isErrorCode(errorCode) ? RENDER_ERROR_MESSAGES[errorCode] : null, source, fileName, sizeBytes,
    uploadedBytes, createdAt, expired, mine: ownerUserId === userId,
  };
}

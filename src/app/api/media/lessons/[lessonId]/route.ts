// GET /api/media/lessons/<lessonId>/ (build 2.6b; plan task 2.6; pre-flight C41 to C43; E1's E3;
// task 5.2s): the lesson's video as its managers see it, and the server's index of it for every
// browser: the lesson's titles, its live video with any new version an edit is making and its
// captions, and its pending upload. Dev gets no job events, so a read also brings one render up to
// date when the reader marks it due (2.6a): the pending upload's newest render, else the live
// video's new version. It reads again when that changed something. A reconcile that fails is
// logged by the error's name and the stored state is answered, so polling goes on while AWS is
// down. Then, from the state answered, a ready live video's caption files are listed, each with
// the revision the caption editor's PUT sends back, with the length an upload is cut at. Both are
// null while captions are off, for a video that isn't ready or has no current render, and when the
// list fails, which is logged the same way, so a damaged caption row never stops the polling
// either. The length alone is null while an edit is live, since the PUT takes no upload then. The
// live part also says whether learners see an edited version and whether this caller may edit the
// video (E2a): canManageAsset, the renders route's and the caption PUT's own rule, in one read for
// any live video, once any reconcile is done and before the list. Whether this caller may change
// the captions (task 5.1f) is that same answer, null with the list. With captions auto, a read
// first brings the live video's automatic captions one step on (caption-reconcile.ts, task 5.3b),
// logged by the error's name when that fails. The caption part says how they stand, and each entry
// its source. A take the recorder trimmed goes live on an edit with no full-length copy (the TK
// design's T10): once any reconcile is done, and before the caption step, which hears the copy, a
// read queues the copy and sends its job (copy-jobs.ts), logged by the error's name when that fails;
// a later read follows the copy as it follows a new version, and every read says whether Edit video
// waits for it (editWaits).
import type { RenderStatus } from "@/lib/media/types";
import { requireAccess } from "@/lib/server/access";
import { canManageAsset, canManageLessonMedia } from "@/lib/server/media/authorization";
import { latestCaptionJob } from "@/lib/server/media/caption-jobs";
import { listCaptions, type CaptionSource } from "@/lib/server/media/caption-records";
import { autoCaptionsBody, reconcileCaptions, type AutoCaptionsBody } from "@/lib/server/media/caption-reconcile";
import { captionBoundMs } from "@/lib/server/media/caption-text";
import { startCopy } from "@/lib/server/media/copy-jobs";
import { isLessonId } from "@/lib/server/media/fields";
import {
  getLessonMediaState, type LessonMediaState, type LiveVideoState, type PendingUploadState,
} from "@/lib/server/media/lesson-media";
import { captionVersion } from "@/lib/server/media/playback-links";
import { reconcileRender, type ReconcileTarget } from "@/lib/server/media/reconcile";
import { RENDER_ERROR_MESSAGES, type RenderErrorCode } from "@/lib/server/media/repository";
import {
  NO_STORE, devGuardRefusal, errorNameOf, rateLimitRefusal, refusal, routeFailure, settingsOrRefusal, whoOf,
} from "@/lib/server/media/route-gates";
import type { MediaSettings } from "@/lib/server/media/settings";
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

/** One of the live video's caption files as its managers see it (5.2s): never its file id or uploader. Its source, upload or transcribe, since task 5.3b. */
type CaptionEntry = {
  readonly language: string;
  readonly label: string;
  readonly cueCount: number;
  readonly updatedAt: string;
  /**
   * captionVersion of the file and the current render, as the learner's track carries it: what the
   * editor's PUT sends back. The caption GET answers the same value, for the file it serves, in
   * X-Caption-Revision: the editor takes it from there, with the text, and keeps it until its own
   * save's 200 answers the next. It never takes one from this list at another moment, since a save
   * made between the two reads would then be overwritten with no 409.
   */
  readonly revision: string;
  /** Where the file came from: a tutor's upload, or automatic captions; an upload or an editor save makes it the tutor's (Q5). */
  readonly source: CaptionSource;
};

/**
 * The live video's caption files, in language order, the length in ms an upload is cut at
 * (captionBoundMs, as the PUT has it), null on an edit's render, where the PUT takes none, and
 * whether this caller may change the captions. All three are null while captions are off, for a
 * video that isn't ready or has no current render, and when the list fails. An empty list is a
 * captions area with none in it. Captions don't switch off while the server runs (getMediaSettings
 * keeps the settings it first reads), so a null after a list for the same live assetId, still
 * ready, means only that this read couldn't list them: the browser keeps the last list and any
 * open editor. With captions auto it also says how the automatic captions stand (task 5.3b).
 */
type CaptionPart = {
  readonly captions: readonly CaptionEntry[] | null;
  readonly captionLengthMs: number | null;
  /**
   * Whether this caller may change the live video's captions: the caption PUT's and DELETE's own
   * rule, canManageAsset, so a lesson's manager who didn't upload the video gets false and a screen
   * can draw the list without its buttons (the captions mock's Q7). A permission, not a state: it
   * is true for the uploader of an edited video too, whose PUT is still refused. Null exactly when
   * captions is.
   */
  readonly canChangeCaptions: boolean | null;
  /**
   * The newest automatic-captions job as the Captions area reads it (5.3d). Null when captions is
   * not auto, when captions is null, and when the job read fails, which costs only this part.
   */
  readonly autoCaptions: AutoCaptionsBody | null;
};

/**
 * The live video as the browser sees it: never the new version's render, its job, the due flags or
 * the original (C42). edited: whether learners see an edit. canEdit: whether this caller may edit
 * the video, the renders route's own check, so a page offers Edit video only to someone that route
 * will not answer 404. editWaits: whether Edit video waits for the full-length copy the editor
 * plays, which a take the recorder trimmed gets only after it goes live (the TK design's T10): the
 * video is ready on a current render with no complete transcode. It stays true while a copy that
 * can't be made waits for its next try (the owner's answer 2a); the copy itself is never answered.
 */
type LiveBody = Pick<LiveVideoState, "status" | "source" | "fileName" | "durationMs" | "assetId" | "newVersion" | "edited">
  & { readonly canEdit: boolean; readonly editWaits: boolean } & CaptionPart;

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
  const who = whoOf(access);
  if (!(await canManageLessonMedia(who, lessonId))) return refusal(404, NO_SUCH_LESSON);
  const limited = await rateLimitRefusal(limiter, access.userId);
  if (limited !== null) return limited;
  const state = await currentState(lessonId);
  if (state === null) return refusal(404, NO_SUCH_LESSON);
  await copyStep(settings, state.live);
  await autoCaptionStep(settings, state.live);
  // One read, about the live video this read answers. Not caught: canManageAsset answers false for
  // a missing, deleted or damaged asset row, so only a database fault can fail it, and that gets the
  // route's generic 500 as the lesson check's does.
  const canEdit = state.live !== null && (await canManageAsset(who, state.live.assetId));
  const captions = await captionPart(settings, state.live, canEdit);
  return Response.json(statusBody(state, access.userId, canEdit, captions), { headers: { "Cache-Control": NO_STORE } });
}

/** The stored state, read again after the reconcile moved a render on. */
async function currentState(lessonId: string): Promise<LessonMediaState | null> {
  const stored = await getLessonMediaState(lessonId);
  // At most one check, so one GetJob, per read: the pending upload's render first. With captions
  // auto, at most one Start or GetTranscriptionJob too, in autoCaptionStep.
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

/**
 * The live video's new version, when due (E3), else its full-length copy (the TK design's T10), whose
 * ingest picks no poster; never its current render. Both are its newest render, so only one is set.
 */
function dueLiveRender(live: LiveVideoState | null): ReconcileTarget | null {
  if (live === null) return null;
  if (live.newVersion !== null) return dueTarget({ ...live, renderStatus: live.newVersion.renderStatus });
  if (live.copyStatus === null) return null;
  const copy = dueTarget({ ...live, renderStatus: live.copyStatus });
  return copy === null ? null : { ...copy, copy: true };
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

/** A ready live video on a current render with no complete transcode: a trimmed take without its full-length copy. */
const lacksCopy = (live: LiveVideoState): boolean => live.status === "ready" && live.currentRenderId !== null && !live.hasCopy;

const isMaking = (status: RenderStatus | null): boolean => status === "queued" || status === "submitted";

// A trimmed take's full-length copy (the TK design's T10), once the render reconcile is done, so the read that made
// the trimmed version live queues it, and before automatic captions, which hear the copy. Only while the video lacks
// its copy and its newest render, a new version or a copy, is neither queued nor submitted; copy-render.ts asks the
// rest again under the lesson's and the asset's locks, and refuses while a failed copy waits for its next try. Any
// error is logged by its name alone, as AWS's text can name buckets, keys and ARNs, and the read goes on.
async function copyStep(settings: MediaSettings, live: LiveVideoState | null): Promise<void> {
  if (live === null || !lacksCopy(live) || isMaking(live.newVersion?.renderStatus ?? null) || isMaking(live.copyStatus)) return;
  try {
    await startCopy(settings, live.assetId);
  } catch (error) {
    console.error(JSON.stringify({ event: "media_copy_failed", route: ROUTE, error: errorNameOf(error) }));
  }
}

// Automatic captions (task 5.3b), once the render reconcile is done, so a read that made a video live starts
// its job. Only with captions auto, for a ready live video on a current render; otherwise no job statement
// runs. Any error is logged by its name alone, as AWS's text can name buckets, keys and ARNs, and the read goes on.
async function autoCaptionStep(settings: MediaSettings, live: LiveVideoState | null): Promise<void> {
  if (settings.media.captions !== "auto" || live === null || live.status !== "ready" || live.currentRenderId === null) return;
  try {
    await reconcileCaptions({ assetId: live.assetId, status: live.status, currentRenderId: live.currentRenderId });
  } catch (error) {
    console.error(JSON.stringify({ event: "media_caption_job_failed", route: ROUTE, error: errorNameOf(error) }));
  }
}

const NO_CAPTION_PART: CaptionPart = Object.freeze({ captions: null, captionLengthMs: null, canChangeCaptions: null, autoCaptions: null });

// The live video's caption part (5.2s; 5.1f), once any reconcile is done: only for a ready video
// with a current render while captions are on, and otherwise no query runs. Each revision is built
// from the current render, the one the PUT builds it from through getLiveMedia, never the newest
// render, which is an edit's while one renders. The length comes from the same column and the
// same function as the PUT's bound. canEdit is the caller's canManageAsset, read once already.
async function captionPart(settings: MediaSettings, live: LiveVideoState | null, canEdit: boolean): Promise<CaptionPart> {
  if (settings.media.captions === "off" || live === null || live.status !== "ready" || live.currentRenderId === null) return NO_CAPTION_PART;
  const captions = await captionEntries(live.assetId, live.currentRenderId);
  if (captions === null) return NO_CAPTION_PART;
  return {
    captions,
    captionLengthMs: live.edited ? null : captionBoundMs(live.durationMs),
    canChangeCaptions: canEdit,
    autoCaptions: settings.media.captions === "auto" ? await autoCaptionsFor(live.assetId, canEdit, captions) : null,
  };
}

// The newest automatic-captions job as the Captions area reads it, in its own try: a damaged job row costs
// the automatic part, never the list, and is logged by the error's name alone. The list's languages tell
// Try again apart from a video whose English is already there, which the POST would refuse.
async function autoCaptionsFor(assetId: string, canChangeCaptions: boolean, captions: readonly CaptionEntry[]): Promise<AutoCaptionsBody | null> {
  try {
    return autoCaptionsBody(await latestCaptionJob(assetId), canChangeCaptions, captions.map((entry) => entry.language));
  } catch (error) {
    console.error(JSON.stringify({ event: "media_caption_job_read_failed", route: ROUTE, error: errorNameOf(error) }));
    return null;
  }
}

// The live video's caption files, or null when the list fails, as a damaged row makes it: logged
// by the error's name alone, with no id.
async function captionEntries(assetId: string, renderId: string): Promise<readonly CaptionEntry[] | null> {
  try {
    const records = await listCaptions(assetId);
    return records.map(({ language, label, cueCount, updatedAt, fileId, source }) => ({
      language, label, cueCount, updatedAt, revision: captionVersion(fileId, renderId), source,
    }));
  } catch (error) {
    console.error(JSON.stringify({ event: "media_captions_list_failed", route: ROUTE, error: errorNameOf(error) }));
    return null;
  }
}

// Own keys only, so a stored code such as "constructor" finds no message.
const isErrorCode = (code: string | null): code is RenderErrorCode => code !== null && Object.hasOwn(RENDER_ERROR_MESSAGES, code);

// Each field named, so nothing the reader adds later reaches the browser by accident.
function statusBody(state: LessonMediaState, userId: number, canEdit: boolean, captions: CaptionPart): StatusBody {
  const { lesson, live, pending } = state;
  return {
    lesson: { title: lesson.title, courseTitle: lesson.courseTitle },
    live: live === null ? null : liveBody(live, canEdit, captions),
    pending: pending === null ? null : pendingBody(pending, userId),
  };
}

// No error text for an edit: the browser words a failed new version itself.
function liveBody(live: LiveVideoState, canEdit: boolean, { captions, captionLengthMs, canChangeCaptions, autoCaptions }: CaptionPart): LiveBody {
  const { status, source, fileName, durationMs, assetId, newVersion, edited } = live;
  return {
    status, source, fileName, durationMs, assetId,
    newVersion: newVersion === null ? null : { renderStatus: newVersion.renderStatus, keptMs: newVersion.keptMs, createdAt: newVersion.createdAt },
    edited, canEdit, editWaits: lacksCopy(live), captions, captionLengthMs, canChangeCaptions, autoCaptions,
  };
}

function pendingBody(pending: PendingUploadState, userId: number): PendingBody {
  const { assetId, status, renderStatus, errorCode, source, fileName, sizeBytes, uploadedBytes, createdAt, expired, ownerUserId } = pending;
  return {
    assetId, status, renderStatus, error: isErrorCode(errorCode) ? RENDER_ERROR_MESSAGES[errorCode] : null, source, fileName, sizeBytes,
    uploadedBytes, createdAt, expired, mine: ownerUserId === userId,
  };
}

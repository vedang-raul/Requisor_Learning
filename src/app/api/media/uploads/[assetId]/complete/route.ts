// POST /api/media/uploads/<assetId>/complete/ (plan task 2.5; build 2.5b; pre-flight C27, C29, C31
// and C32), for the upload's owner alone. An open upload's last reports are recorded, then S3
// completes it with the server's stored parts once ListParts agrees and they add up to the declared
// size, and its first 64 bytes must show the declared container. One transaction then takes it to
// processing with a new render, whose job starts after the COMMIT: no AWS call runs inside a
// transaction (P15). A call for an upload already past S3 picks up where the last one stopped.
// A recording's trim (the TK design's T6) is held to its rules right after the gate, before any
// write or S3 call, and makes that render an edit of the trim's one kept span; a call that finds
// the upload processing leaves the render it stored as it is.
import { randomUUID } from "node:crypto";
import type { KeptSpan } from "@/lib/media/clips";
import { newContentKey, unwrapContentKey, wrapContentKey } from "@/lib/media/content-keys";
import { matchesDeclared } from "@/lib/media/sniff";
import { isWholeTake, takeKeptSpan } from "@/lib/media/take-trim";
import type { AssetStatus } from "@/lib/media/types";
import { UploadAbortError, completeUpload, deleteOriginal, sniffContainer, type PartsCheck, type UploadRules } from "@/lib/media/uploads";
import { s3Sender } from "@/lib/server/media/clients";
import { startRenderJob, type RenderJobInput, type RenderJobOutcome } from "@/lib/server/media/render-jobs";
import { latestRender } from "@/lib/server/media/render-records";
import { RENDER_ERROR_MESSAGES, listStoredParts, transitionAsset, type AssetRow } from "@/lib/server/media/repository";
import { NO_STORE, awsFailure, errorNameOf, refusal, routeFailure } from "@/lib/server/media/route-gates";
import { replacedRefusal, uploadStepGate, type UploadStep } from "@/lib/server/media/upload-gate";
import { beginProcessing, recordReports, type ProcessingStart, type ProcessingStarted } from "@/lib/server/media/upload-progress";
import { planOf, reportsOnPlan, uploadOf } from "@/lib/server/media/upload-reports";
import { NO_SUCH_UPLOAD } from "@/lib/server/media/upload-steps";
import { createRateLimiter } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

const ROUTE = "upload_complete";
// A tab completes an upload once, and again when an answer is lost; thirty a minute leaves room for that.
const limiter = createRateLimiter(30, 60_000, "media:upload-complete");
const OPEN: readonly AssetStatus[] = ["awaiting_upload", "uploading"];
// After these nothing reads the asset's original (C31); null is an asset the lock no longer finds.
const ENDED: ReadonlySet<AssetStatus | null> = new Set<AssetStatus | null>([null, "deleting", "deleted", "rejected"]);
// The trim's two 400s, past its shape (upload-reports.ts reads that): neither names a bound or an internal.
const NOT_A_RECORDING = "Only a recording can be trimmed before it uploads.";
const TRIM_PAST_CAP = "The trimmed part must fit within the allowed length.";

type Params = Promise<{ assetId: string }>;

export async function POST(request: Request, { params }: { params: Params }): Promise<Response> {
  try {
    return await completeStep(request, params);
  } catch (error) {
    return routeFailure(ROUTE, error);
  }
}

const answer = (body: Readonly<Record<string, unknown>>): Response => Response.json(body, { headers: { "Cache-Control": NO_STORE } });

// failed when CreateJob refused the job; otherwise the render follows its job, or another call
// owns it, and the status checks report what comes next.
const jobAnswer = (outcome: RenderJobOutcome): Response =>
  answer(outcome === "failed" ? { status: "failed", error: RENDER_ERROR_MESSAGES.create_job_failed } : { status: "processing" });

// A render's job input: the asset's original, clipped to the render's kept spans when it has them (E1, the TK design's T6).
function jobInput(asset: AssetRow, renderId: string, contentKey: Uint8Array, kept: readonly KeptSpan[] | null): RenderJobInput {
  const input = { assetId: asset.id, renderId, sourceKey: asset.sourceKey, contentKey };
  return kept === null ? input : { ...input, kept };
}

// C31: S3 completed the upload, but a cancel, a replace or a rejection ended the asset first, so
// nothing will read the original. It is deleted, best effort: a failed delete is logged by the
// asset's id and the error's name for someone to clean up, and the answer stands.
async function orphanedOriginal(step: UploadStep): Promise<Response> {
  const { settings, asset } = step;
  try {
    await deleteOriginal(settings.media, s3Sender(), asset.sourceKey);
  } catch (error) {
    console.error(JSON.stringify({ event: "media_delete_failed", route: ROUTE, assetId: asset.id, error: errorNameOf(error) }));
  }
  return replacedRefusal();
}

// The lesson stopped waiting for the upload after the gate read its link: a replace or a DELETE
// unlinked it, or a course save took the lesson away (C34). An upload S3 just completed ends as
// C31 ends one, unless another call ended it first; one already uploaded is left as the gate
// leaves it.
async function notPending(step: UploadStep, completed: boolean): Promise<Response> {
  if (!completed) return replacedRefusal();
  const moved = await transitionAsset(step.asset.id, "aborted_or_stale");
  return moved.ok ? orphanedOriginal(step) : replacedRefusal();
}

type NotStarted = Exclude<ProcessingStarted, { readonly ok: true }>;

/** The answer when the transaction found the upload moved on, or no longer its lesson's pending one. */
async function processingRefused(step: UploadStep, started: NotStarted, completed: boolean): Promise<Response> {
  if ("refused" in started) return notPending(step, completed);
  return ENDED.has(started.status) ? orphanedOriginal(step) : answer({ status: started.status });
}

/**
 * One transaction takes the upload to processing with a new render (C32), its content key wrapped
 * for the render's own id (decision 18); the render's job starts after the COMMIT (P15).
 * completedBy is null for an upload already uploaded, which gets no second upload_complete row.
 * kept is a trimmed take's span: the render stores it as the take's edit, and its job clips to it.
 */
async function startProcessing(step: UploadStep, completedBy: ProcessingStart["completedBy"], kept: KeptSpan | null): Promise<Response> {
  const { settings, asset, lessonId } = step;
  const renderId = randomUUID();
  const contentKey = newContentKey();
  const contentKeyWrapped = wrapContentKey(contentKey, settings.wrapSecrets, renderId);
  const started = await beginProcessing({ assetId: asset.id, renderId, contentKeyWrapped, lessonId, completedBy, kept });
  if (!started.ok) return processingRefused(step, started, completedBy !== null);
  return jobAnswer(await startRenderJob(settings.media, jobInput(asset, renderId, contentKey, kept === null ? null : [kept]), ROUTE));
}

/**
 * An upload already processing: its queued render's CreateJob is sent again only while MediaConvert
 * would answer with the first job (latestRender's resendable), so a resend never starts a second
 * paid job. It clips to what the render stored, a trimmed take's span, never this call's trim (T7).
 * Any other render is left to the status checks.
 */
async function resumeProcessing(step: UploadStep): Promise<Response> {
  const { settings, asset } = step;
  const latest = await latestRender(asset.id);
  if (latest === null || !latest.resendable) return answer({ status: "processing" });
  const contentKey = unwrapContentKey(latest.contentKeyWrapped, settings.wrapSecrets, latest.renderId);
  return jobAnswer(await startRenderJob(settings.media, jobInput(asset, latest.renderId, contentKey, latest.kept), ROUTE));
}

/**
 * An upload past S3: uploaded goes on to processing with the trim's span, processing may resend its job for the
 * render it stored, whatever this call's trim, and any other status is answered as it is.
 */
async function afterUpload(step: UploadStep, status: AssetStatus, kept: KeptSpan | null): Promise<Response> {
  if (status === "uploaded") return startProcessing(step, null, kept);
  if (status === "processing") return resumeProcessing(step);
  return answer({ status });
}

/** Rejects the upload for the reason its parts or its first bytes gave (state.ts:50); 409 replaced when another call moved it first. */
async function rejectUpload(step: UploadStep, reason: string): Promise<Response> {
  const moved = await transitionAsset(step.asset.id, "cap_violated_or_wrong_file_type");
  return moved.ok ? answer({ status: moved.status, reason }) : replacedRefusal();
}

/** S3 holds neither the upload nor its object: a cancel, a replace or the 3-day lifecycle rule ended it. */
async function uploadGone(assetId: string): Promise<Response> {
  const moved = await transitionAsset(assetId, "aborted_or_stale");
  if (!moved.ok) return replacedRefusal();
  return refusal(409, "This upload is no longer in storage. Start it again.", { code: "upload_gone" });
}

// The check refused the parts and the abort after it failed: the reason stands, so the upload is
// still rejected, and S3's lifecycle rule ends it after 3 days. completeUpload answers NoSuchUpload
// only once HeadObject finds no object of the expected size either.
async function completeFailure(assetId: string, error: unknown): Promise<PartsCheck | Response> {
  if (error instanceof UploadAbortError) {
    console.error(JSON.stringify({ event: "media_abort_failed", route: ROUTE, assetId, error: errorNameOf(error.cause) }));
    return Object.freeze({ ok: false, reason: error.reason });
  }
  if (errorNameOf(error) === "NoSuchUpload") return uploadGone(assetId);
  return awsFailure(ROUTE, error);
}

/** S3's Complete with the server's stored parts (C29), or the answer when S3 failed or no longer holds the upload. */
async function completeParts(step: UploadStep, rules: UploadRules, sizeBytes: number): Promise<PartsCheck | Response> {
  const { settings, asset } = step;
  const stored = await listStoredParts(asset.id);
  const upload = uploadOf(asset);
  try {
    return await completeUpload(settings.media, s3Sender(), upload, stored, rules, sizeBytes);
  } catch (error) {
    return completeFailure(asset.id, error);
  }
}

/**
 * Null when the original's first bytes show its declared container. Otherwise it is deleted (K4b),
 * then the upload rejected. A failed read or delete answers 502 and leaves the upload uploading, so
 * the tab can call complete again: ListParts then answers NoSuchUpload, and HeadObject confirms.
 */
async function sniffRefusal(step: UploadStep): Promise<Response | null> {
  const { settings, asset } = step;
  try {
    const detected = await sniffContainer(settings.media, s3Sender(), asset.sourceKey);
    if (matchesDeclared(asset.container, detected)) return null;
    await deleteOriginal(settings.media, s3Sender(), asset.sourceKey);
  } catch (error) {
    return awsFailure(ROUTE, error);
  }
  return rejectUpload(step, "wrong_file_type");
}

/** An open upload: its last reports under the lock, S3's Complete, the sniff, then processing with the trim's span. */
async function finishUpload(step: UploadStep, kept: KeptSpan | null): Promise<Response> {
  const { settings, asset, body, access } = step;
  const { rules, plan, sizeBytes } = planOf(settings.media, asset);
  const reports = reportsOnPlan(body.reports, plan);
  if (reports === null) return refusal(400, "A part report doesn't match the upload's parts.");
  const recorded = await recordReports(asset.id, reports);
  // Another call moved the upload on after the gate read it: answer as for the status it found.
  if (!recorded.ok) return recorded.status === null ? refusal(404, NO_SUCH_UPLOAD) : afterUpload(step, recorded.status, kept);
  const completed = await completeParts(step, rules, sizeBytes);
  if (completed instanceof Response) return completed;
  if (!completed.ok) return rejectUpload(step, completed.reason);
  return (await sniffRefusal(step)) ?? startProcessing(step, { userId: access.userId }, kept);
}

/**
 * The trim's rules past its shape (the TK design's section 8, item 1), right after the gate, so before recordReports,
 * S3's Complete or any write: a trim only on a recording, the whole take as no trim, and one span within the cap's two
 * bounds, which the job built after the COMMIT then can't refuse. The span the first version keeps, null for none, or
 * the 400 to answer. A file never sends a trim, so even a whole-take one is refused there.
 */
function takeSpanOrRefusal(step: UploadStep): KeptSpan | null | Response {
  const { trim } = step.body;
  if (trim === null) return null;
  if (step.asset.source !== "recording") return refusal(400, NOT_A_RECORDING);
  if (isWholeTake(trim)) return null;
  return takeKeptSpan(trim, step.settings.media.maxDurationSeconds) ?? refusal(400, TRIM_PAST_CAP);
}

async function completeStep(request: Request, params: Params): Promise<Response> {
  const gate = await uploadStepGate(request, params, ROUTE, limiter);
  if (gate instanceof Response) return gate;
  const kept = takeSpanOrRefusal(gate);
  if (kept instanceof Response) return kept;
  return OPEN.includes(gate.asset.status) ? finishUpload(gate, kept) : afterUpload(gate, gate.asset.status, kept);
}

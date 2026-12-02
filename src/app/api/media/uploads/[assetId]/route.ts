// GET and DELETE /api/media/uploads/<assetId>/ (plan task 2.5; build 2.5a; pre-flight C18, C21, C23
// and C25), for the upload's owner alone. GET answers the parts the server recorded while the asset
// is still its lesson's pending upload, so a tab can resume; it makes no AWS call and opens no
// transaction. DELETE cancels the upload in any state but live: one transaction unlinks it, moves
// it on and records the delete, then the abort runs after the commit (P15). It is safe to repeat.
import { uploadRules } from "@/lib/media/uploads";
import { discardPendingUpload, pendingLessonOf } from "@/lib/server/media/lesson-uploads";
import { getAsset, listStoredParts } from "@/lib/server/media/repository";
import { NO_STORE, refusal, routeFailure } from "@/lib/server/media/route-gates";
import { ABORT_DISCARDED, NO_SUCH_UPLOAD, abortAfter, abortableOf, ownedUploadGate } from "@/lib/server/media/upload-steps";
import { createRateLimiter } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

const READ = "upload_read";
const CANCEL = "upload_delete";
// A tab reads its upload when it resumes and cancels it once; thirty a minute leaves room for reloads.
const readLimiter = createRateLimiter(30, 60_000, "media:upload-read");
const cancelLimiter = createRateLimiter(30, 60_000, "media:upload-delete");

type Params = Promise<{ assetId: string }>;

export async function GET(request: Request, { params }: { params: Params }): Promise<Response> {
  try {
    return await readUpload(request, params);
  } catch (error) {
    return routeFailure(READ, error);
  }
}

export async function DELETE(request: Request, { params }: { params: Params }): Promise<Response> {
  try {
    return await cancelUpload(request, params);
  } catch (error) {
    return routeFailure(CANCEL, error);
  }
}

async function readUpload(request: Request, params: Params): Promise<Response> {
  const gate = await ownedUploadGate(request, params, READ, readLimiter);
  if (gate instanceof Response) return gate;
  const { settings, assetId } = gate;
  // Only the lesson's pending upload may resume: any other was replaced, cancelled or went live.
  if ((await pendingLessonOf(assetId)) === null) return refusal(409, "This upload was replaced or cancelled.", { code: "replaced" });
  const asset = await getAsset(assetId);
  if (asset === null) return refusal(404, NO_SUCH_UPLOAD);
  // POST records the declared size of every upload, so a missing one is a fault.
  if (asset.sourceBytes === null) throw new Error("the upload has no declared size");
  const rules = uploadRules(settings.media, asset.source);
  const parts = await listStoredParts(assetId);
  const body = {
    assetId, status: asset.status, source: asset.source, sizeBytes: asset.sourceBytes, partSize: rules.partSize, maxParts: rules.maxParts,
    partCount: Math.ceil(asset.sourceBytes / rules.partSize),
    parts: parts.map(({ partNumber, etag, size }) => ({ partNumber, etag, size })),
  };
  return Response.json(body, { headers: { "Cache-Control": NO_STORE } });
}

async function cancelUpload(request: Request, params: Params): Promise<Response> {
  const gate = await ownedUploadGate(request, params, CANCEL, cancelLimiter);
  if (gate instanceof Response) return gate;
  const { access, settings, assetId } = gate;
  const result = await discardPendingUpload({ userId: access.userId }, assetId);
  if (!result.ok) {
    if (result.refused === "not_found") return refusal(404, NO_SUCH_UPLOAD);
    return refusal(409, "This video is live on a lesson and can't be cancelled.", { code: "live" });
  }
  const upload = abortableOf(result.discarded, ABORT_DISCARDED);
  if (upload !== null) await abortAfter(settings.media, upload, CANCEL, assetId);
  return Response.json({ status: result.statusAfter }, { headers: { "Cache-Control": NO_STORE } });
}

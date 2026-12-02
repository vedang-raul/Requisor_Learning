// POST /api/media/uploads/<assetId>/parts/ (plan task 2.5; build 2.5b; pre-flight C28 and C33), for
// the upload's owner alone. It records the browser's part reports, then signs URLs for the parts it
// wants next, each for its planned length (K5e). Reports and wanted parts are held to the plan before
// any write. Parts past the first 8 are signed only once ListParts, run after the reports'
// transaction (P15), shows the upload keeps the rules; one that broke them is rejected, then aborted.
// An upload started 3 days ago or more is ended instead.
import type { MediaConfig } from "@/lib/media/types";
import { checkOpenParts, listParts, signPartUrls, type PartRecord, type UploadRef, type UploadRules } from "@/lib/media/uploads";
import { presignS3, s3Sender } from "@/lib/server/media/clients";
import { transitionAsset, type AssetRow } from "@/lib/server/media/repository";
import { NO_STORE, awsFailure, refusal, routeFailure } from "@/lib/server/media/route-gates";
import { abortEnded, replacedRefusal, uploadStepGate } from "@/lib/server/media/upload-gate";
import { expireUpload, recordReports } from "@/lib/server/media/upload-progress";
import { planOf, reportsOnPlan, uploadOf, wantedOnPlan } from "@/lib/server/media/upload-reports";
import { abortAfter } from "@/lib/server/media/upload-steps";
import { createRateLimiter } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

const ROUTE = "upload_parts";
// A tab reports and asks for up to 8 parts a call; 120 a minute leaves room for a fast connection.
const limiter = createRateLimiter(120, 60_000, "media:upload-parts");
// Parts a call may have signed before ListParts is due (ARCHITECTURE.md 8.1).
const UNCHECKED_PARTS = 8;

type Params = Promise<{ assetId: string }>;

export async function POST(request: Request, { params }: { params: Params }): Promise<Response> {
  try {
    return await signParts(request, params);
  } catch (error) {
    return routeFailure(ROUTE, error);
  }
}

const answer = (body: Readonly<Record<string, unknown>>): Response => Response.json(body, { headers: { "Cache-Control": NO_STORE } });

async function listedOrFailure(cfg: MediaConfig, upload: UploadRef): Promise<readonly PartRecord[] | Response> {
  try {
    return await listParts(cfg, s3Sender(), upload);
  } catch (error) {
    return awsFailure(ROUTE, error);
  }
}

/** Null while the parts S3 holds keep the open-upload rules (C33); otherwise the answer, once the upload is rejected and aborted. */
async function openPartsRefusal(cfg: MediaConfig, asset: AssetRow, rules: UploadRules): Promise<Response | null> {
  const upload = uploadOf(asset);
  const listed = await listedOrFailure(cfg, upload);
  if (listed instanceof Response) return listed;
  const check = checkOpenParts(listed, rules);
  if (check.ok) return null;
  const moved = await transitionAsset(asset.id, "cap_violated_or_wrong_file_type");
  // Aborted whoever moved the upload: parts that broke the rules must never be completed.
  await abortAfter(cfg, upload, ROUTE, asset.id);
  if (!moved.ok) return replacedRefusal();
  return refusal(409, "The upload broke the upload rules and was stopped.", { code: "rejected", reason: check.reason });
}

async function signParts(request: Request, params: Params): Promise<Response> {
  const gate = await uploadStepGate(request, params, ROUTE, limiter);
  if (gate instanceof Response) return gate;
  const { settings, asset, body } = gate;
  const cfg = settings.media;
  if (await expireUpload(asset.id)) {
    await abortEnded(cfg, asset, "deleting", ROUTE);
    return refusal(409, "This upload was started 3 days ago or more. Start it again.", { code: "expired" });
  }
  const { rules, plan } = planOf(cfg, asset);
  const reports = reportsOnPlan(body.reports, plan);
  if (reports === null) return refusal(400, "A part report doesn't match the upload's parts.");
  const wanted = wantedOnPlan(body.want, plan);
  if (wanted === null) return refusal(400, "The parts asked for don't match the upload's parts.");
  const recorded = await recordReports(asset.id, reports);
  if (!recorded.ok) return refusal(409, "This upload is no longer taking parts.", { code: "wrong_state" });
  if (wanted.some((part) => part.partNumber > UNCHECKED_PARTS)) {
    const refused = await openPartsRefusal(cfg, asset, rules);
    if (refused !== null) return refused;
  }
  // signPartUrls signs 1 to 8 parts, so a call with nothing left to ask for gets an empty list.
  if (wanted.length === 0) return answer({ parts: [] });
  return answer({ parts: await signPartUrls(cfg, presignS3(), uploadOf(asset), wanted, rules) });
}

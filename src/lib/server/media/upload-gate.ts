// The gate in front of POST .../parts/ and .../complete/ (build 2.5b; plan task 2.5; pre-flight C18,
// C28 and C34), and how either call ends an upload. The dev guard, the session and role, the path's
// id, the settings and the body's shape come before any statement. Then the owner-only check, the
// route's rate limit, whether the upload is still its lesson's pending one, and whether its owner
// may still upload for the lesson. Either of the last two refusals ends an open upload: it moves to
// deleting, and only once that move has run is it aborted (P15).
import { isUuid } from "@/lib/media/keys";
import { SETTINGS_RULE } from "@/lib/media/rules";
import { ASSET_TRANSITIONS, isAssetStatus } from "@/lib/media/state";
import type { AssetStatus, MediaConfig } from "@/lib/media/types";
import { requireAccess, type RequestAccess } from "@/lib/server/access";
import { canUploadForLesson } from "./authorization";
import { pendingLessonOf } from "./lesson-uploads";
import { getAsset, transitionAsset, type AssetRow } from "./repository";
import {
  devGuardRefusal, jsonBodyOrRefusal, rateLimitRefusal, refusal, settingsOrRefusal, whoOf, type MediaRoute, type ScopedLimiter,
} from "./route-gates";
import type { MediaSettings } from "./settings";
import { readStepBody, type StepBody, type StepKind } from "./upload-reports";
import { ABORT_DISCARDED, NO_SUCH_UPLOAD, abortAfter, abortableOf } from "./upload-steps";

/** The two routes behind this gate. */
export type StepRoute = Extract<MediaRoute, "upload_parts" | "upload_complete">;

/** What the gate hands a route once the caller may go on with the upload. */
export type UploadStep = {
  readonly access: RequestAccess;
  readonly settings: MediaSettings;
  /** The asset as read before the owner check, outside any transaction. */
  readonly asset: AssetRow;
  /** The lesson that waits for this upload. */
  readonly lessonId: string;
  readonly body: StepBody;
};

// A record, so the compiler insists that both routes are listed.
const KINDS: Readonly<Record<StepRoute, StepKind>> = { upload_parts: "parts", upload_complete: "complete" };
// Up to 16 part reports and 8 part numbers: 8 KiB holds them with room to spare.
const BODY_MAX_BYTES = 8192;

const isStepRoute = (value: unknown): value is StepRoute => typeof value === "string" && Object.hasOwn(KINDS, value);

function checkStepRoute(route: unknown): asserts route is StepRoute {
  if (!isStepRoute(route)) throw new TypeError("route must be upload_parts or upload_complete");
}

// True for an object with a function of that name, as a request's headers, a promise and a limiter are.
const hasFunction = (value: unknown, name: string): boolean =>
  typeof value === "object" && value !== null && typeof (value as Readonly<Record<string, unknown>>)[name] === "function";

function checkGateInputs(request: unknown, params: unknown, route: unknown, limiter: unknown): void {
  if (typeof request !== "object" || request === null || !hasFunction((request as { readonly headers?: unknown }).headers, "get")) {
    throw new TypeError("request must be a request with headers");
  }
  if (!hasFunction(params, "then")) throw new TypeError("params must be the route's params, as a promise");
  checkStepRoute(route);
  if (!hasFunction(limiter, "check")) throw new TypeError("limiter must be a limiter from createRateLimiter with a scope");
}

function checkEnd(cfg: unknown, asset: unknown, route: unknown): void {
  if (typeof cfg !== "object" || cfg === null) throw new TypeError(`cfg ${SETTINGS_RULE}`);
  if (typeof asset !== "object" || asset === null) throw new TypeError("asset must be an asset row");
  checkStepRoute(route);
}

/** The 409 for an upload its lesson no longer waits for, or that another call moved on first. */
export function replacedRefusal(): Response {
  return refusal(409, "This upload was replaced or cancelled.", { code: "replaced" });
}

/** Aborts the asset's upload, once it has moved to the status given, when S3 may still hold it open. */
export async function abortEnded(cfg: MediaConfig, asset: AssetRow, status: AssetStatus, route: StepRoute): Promise<void> {
  checkEnd(cfg, asset, route);
  if (!isAssetStatus(status)) throw new TypeError("status must be an asset status");
  const upload = abortableOf({ assetId: asset.id, uploadId: asset.uploadId, sourceKey: asset.sourceKey, status }, ABORT_DISCARDED);
  if (upload !== null) await abortAfter(cfg, upload, route, asset.id);
}

/**
 * Ends an upload its lesson no longer waits for, or its owner may no longer make. An open upload
 * moves to deleting (state.ts:62) and is aborted after the move. One a replace or a cancel already
 * moved on is aborted again, since that abort may have failed; one already past S3 is left as it
 * is. A lost move means another call moved the upload first and owns what comes next.
 */
export async function endUpload(cfg: MediaConfig, asset: AssetRow, route: StepRoute): Promise<void> {
  checkEnd(cfg, asset, route);
  if (!ASSET_TRANSITIONS.aborted_or_stale.from.includes(asset.status)) {
    await abortEnded(cfg, asset, asset.status, route);
    return;
  }
  const moved = await transitionAsset(asset.id, "aborted_or_stale");
  if (moved.ok) await abortEnded(cfg, asset, moved.status, route);
}

async function stepBodyOrRefusal(request: Request, route: StepRoute): Promise<StepBody | Response> {
  const sent = await jsonBodyOrRefusal(request, BODY_MAX_BYTES, route);
  if (sent instanceof Response) return sent;
  const read = readStepBody(sent.body, KINDS[route]);
  return read.ok ? read.body : refusal(400, read.error);
}

// Checked after the owner check, so neither answer tells a stranger anything about the upload.
async function lessonGate(
  settings: MediaSettings,
  access: RequestAccess,
  asset: AssetRow,
  body: StepBody,
  route: StepRoute,
): Promise<UploadStep | Response> {
  const pending = await pendingLessonOf(asset.id);
  if (pending === null) {
    await endUpload(settings.media, asset, route);
    return replacedRefusal();
  }
  if (!(await canUploadForLesson(whoOf(access), pending.lessonId))) {
    await endUpload(settings.media, asset, route);
    return refusal(403, "You can no longer upload for this lesson.");
  }
  const step: UploadStep = { access, settings, asset, lessonId: pending.lessonId, body };
  return Object.freeze(step);
}

/**
 * The gate in front of parts and complete, in order: the dev guard, a tutor's or admin's session,
 * the path's id, the settings, the body, the owner-only check (C18), the route's rate limit, then
 * the lesson checks. It hands back what the route needs, or the answer to give.
 */
export async function uploadStepGate(
  request: Request,
  params: Promise<{ assetId: string }>,
  route: StepRoute,
  limiter: ScopedLimiter,
): Promise<UploadStep | Response> {
  checkGateInputs(request, params, route, limiter);
  const guard = devGuardRefusal(request, route);
  if (guard !== null) return guard;
  const access = await requireAccess("tutor");
  if (access instanceof Response) return access;
  const { assetId } = await params;
  if (!isUuid(assetId)) return refusal(400, "Invalid upload id.");
  const settings = settingsOrRefusal(route);
  if (settings instanceof Response) return settings;
  const body = await stepBodyOrRefusal(request, route);
  if (body instanceof Response) return body;
  const asset = await getAsset(assetId);
  // Only the owner, as the owner_user_id column names them: anyone else's upload, a deleted one and
  // a missing one answer the same 404, so whether it exists doesn't leak.
  if (asset === null || asset.ownerUserId !== access.userId || asset.deletedAt !== null) return refusal(404, NO_SUCH_UPLOAD);
  const limited = await rateLimitRefusal(limiter, access.userId);
  return limited ?? lessonGate(settings, access, asset, body, route);
}

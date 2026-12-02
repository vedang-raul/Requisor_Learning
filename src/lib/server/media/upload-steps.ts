// The steps the upload routes share (build 2.5a; plan task 2.5; pre-flight C18, C20, C21 and C24):
// reading POST's body into an upload before any database write or AWS call, the gate in front of
// GET and DELETE, which upload to abort once a transaction has ended, and the abort itself, which
// runs after the COMMIT or ROLLBACK (P15) and never fails the answer.
import { isContainer, isUuid } from "@/lib/media/keys";
import { SETTINGS_RULE } from "@/lib/media/rules";
import type { AssetStatus, Container, MediaConfig, UploadSource } from "@/lib/media/types";
import { abortUpload, partPlan, uploadRules, type UploadRef, type UploadRules } from "@/lib/media/uploads";
import { requireAccess, type RequestAccess } from "@/lib/server/access";
import { ownsAsset } from "./authorization";
import { s3Sender } from "./clients";
import { cleanFileName, isLessonId, isUploadSource, uuidOf } from "./fields";
import type { DisplacedUpload } from "./lesson-uploads";
import {
  devGuardRefusal, errorNameOf, isMediaRoute, rateLimitRefusal, refusal, settingsOrRefusal, whoOf, type MediaRoute, type ScopedLimiter,
} from "./route-gates";
import type { MediaSettings } from "./settings";

/**
 * How many open uploads one person may have on other lessons (C24). It is a soft cap: it is read
 * before CreateMultipartUpload and outside any transaction, so two requests at once can both pass.
 * That is enough while Phase 2 runs in development behind the dev guard: each part URL signs its
 * length (K5e) and the declared size caps the bytes, S3's 3-day lifecycle rule caps the time, and
 * 10 creates a minute cap a burst. An exact count, under a lock on the user's row, is a gate before
 * production.
 */
export const MAX_OPEN_UPLOADS = 3;

/** The 404 for an upload that is missing or not the caller's, the same for both so neither leaks. */
export const NO_SUCH_UPLOAD = "No such upload.";

/** After a replace, only an upload that was still open can hold parts in S3. */
export const ABORT_REPLACED: readonly AssetStatus[] = Object.freeze(["awaiting_upload", "uploading"]);

/**
 * After a discard, an upload already deleting or rejected may still be open in S3, when an earlier
 * abort failed or never ran, so a repeated DELETE retries it. Once S3 holds nothing it answers
 * NoSuchUpload, which counts as aborted.
 */
export const ABORT_DISCARDED: readonly AssetStatus[] = Object.freeze(["awaiting_upload", "uploading", "deleting", "rejected"]);

/** POST's body, checked, with the rules its parts follow and how many parts it has. */
export type UploadRequest = {
  readonly lessonId: string;
  readonly container: Container;
  readonly size: number;
  readonly source: UploadSource;
  readonly fileName: string | null;
  /** The pending upload the tab showed, which this one may replace; null when it showed none. */
  readonly replaces: string | null;
  readonly rules: UploadRules;
  readonly partCount: number;
};

export type UploadRequestResult = { readonly ok: true; readonly upload: UploadRequest } | { readonly ok: false; readonly error: string };

/** What the gate hands GET and DELETE once the caller may act on the upload. */
export type OwnedUpload = { readonly access: RequestAccess; readonly settings: MediaSettings; readonly assetId: string };

type RequestField = Exclude<keyof UploadRequest, "rules" | "partCount">;

// A record, so the compiler insists that every field is listed. The body names no course and no
// owner: the course comes from the lesson, and the owner is the caller.
const FIELDS: Readonly<Record<RequestField, true>> = {
  lessonId: true, container: true, size: true, source: true, fileName: true, replaces: true,
};

const refused = (error: string): UploadRequestResult => Object.freeze({ ok: false, error });

// True for an object with a function of that name, as a request's headers, a promise and a limiter are.
const hasFunction = (value: unknown, name: string): boolean =>
  typeof value === "object" && value !== null && typeof (value as Readonly<Record<string, unknown>>)[name] === "function";

/** The size and its part count, or null for a size the rules refuse. */
function plannedSize(size: unknown, rules: UploadRules): { readonly size: number; readonly partCount: number } | null {
  if (typeof size !== "number") return null;
  try {
    return { size, partCount: partPlan(size, rules).length };
  } catch {
    // partPlan refuses, with a TypeError, a size that isn't a whole number of bytes within the caps.
    return null;
  }
}

/**
 * POST's body as an upload, or the message of the 400 to answer. The fields are checked in a fixed
 * order, so one request always gets the same message. Bad settings are a fault, not a bad request,
 * so they throw.
 */
export function readUploadRequest(body: unknown, cfg: Pick<MediaConfig, "maxUploadBytes">): UploadRequestResult {
  if (typeof cfg !== "object" || cfg === null) throw new TypeError(`cfg ${SETTINGS_RULE}`);
  if (typeof body !== "object" || body === null || Array.isArray(body)) return refused("The upload request must be a JSON object.");
  if (Object.keys(body).some((key) => !Object.hasOwn(FIELDS, key))) return refused("The upload request holds a field it can't have.");
  const { lessonId, container, source, size, fileName, replaces } = body as Partial<Record<RequestField, unknown>>;
  if (!isLessonId(lessonId)) return refused("Invalid lesson id.");
  if (!isContainer(container)) return refused("The video must be a webm, mp4, mov or mkv file.");
  if (!isUploadSource(source)) return refused("The upload must be a file or a recording.");
  const rules = uploadRules(cfg, source);
  const planned = plannedSize(size, rules);
  if (planned === null) return refused("The video's size is missing or over the limit.");
  if (fileName !== undefined && fileName !== null && typeof fileName !== "string") return refused("The file name must be text.");
  // Sent even when null, so a tab that showed no pending upload says so rather than leaving it out.
  if (replaces !== null && !isUuid(replaces)) return refused("replaces must be null or the id of the upload the lesson is waiting for.");
  const upload: UploadRequest = Object.freeze({
    lessonId, container, size: planned.size, source, fileName: cleanFileName(fileName), replaces, rules, partCount: planned.partCount,
  });
  return Object.freeze({ ok: true, upload });
}

/**
 * The upload to abort once the transaction has ended, or null: none when nothing was displaced, when
 * S3 never gave the upload an id, or when its status isn't one the list says S3 may still hold.
 */
export function abortableOf(displaced: DisplacedUpload | null, statuses: readonly AssetStatus[]): UploadRef | null {
  if (!Array.isArray(statuses)) throw new TypeError("statuses must be a list of asset statuses");
  if (displaced === null) return null;
  if (typeof displaced !== "object") throw new TypeError("displaced must be null or the upload a lesson no longer waits for");
  if (displaced.uploadId === null || !statuses.includes(displaced.status)) return null;
  return Object.freeze({ key: displaced.sourceKey, uploadId: displaced.uploadId });
}

/**
 * Aborts the upload once its transaction has ended (P15), so S3 drops its parts. A failed abort is
 * logged by the asset's id and the error's name, and swallowed: the answer already stands, and
 * S3's lifecycle rule ends an open upload after 3 days.
 */
export async function abortAfter(cfg: MediaConfig, upload: UploadRef, route: MediaRoute, assetId: string): Promise<void> {
  if (!isMediaRoute(route)) throw new TypeError("route must be a media route's name");
  const id = uuidOf("assetId", assetId);
  try {
    await abortUpload(cfg, s3Sender(), upload);
  } catch (error) {
    console.error(JSON.stringify({ event: "media_abort_failed", route, assetId: id, error: errorNameOf(error) }));
  }
}

function checkGateInputs(request: unknown, params: unknown, limiter: unknown): void {
  if (typeof request !== "object" || request === null || !hasFunction((request as { readonly headers?: unknown }).headers, "get")) {
    throw new TypeError("request must be a request with headers");
  }
  if (!hasFunction(params, "then")) throw new TypeError("params must be the route's params, as a promise");
  if (!hasFunction(limiter, "check")) throw new TypeError("limiter must be a limiter from createRateLimiter with a scope");
}

/**
 * The gate in front of GET and DELETE, in order: the dev guard, a tutor's or admin's session, the
 * path's id, the settings, the owner-only check (C18) and the route's rate limit. It hands back
 * what the route needs, or the answer to give.
 */
export async function ownedUploadGate(
  request: Request,
  params: Promise<{ assetId: string }>,
  route: MediaRoute,
  limiter: ScopedLimiter,
): Promise<OwnedUpload | Response> {
  checkGateInputs(request, params, limiter);
  const guard = devGuardRefusal(request, route);
  if (guard !== null) return guard;
  const access = await requireAccess("tutor");
  if (access instanceof Response) return access;
  const { assetId } = await params;
  if (!isUuid(assetId)) return refusal(400, "Invalid upload id.");
  const settings = settingsOrRefusal(route);
  if (settings instanceof Response) return settings;
  // Another person's upload answers as a missing one, so whether it exists doesn't leak.
  if (!(await ownsAsset(whoOf(access), assetId))) return refusal(404, NO_SUCH_UPLOAD);
  const limited = await rateLimitRefusal(limiter, access.userId);
  return limited ?? Object.freeze({ access, settings, assetId });
}

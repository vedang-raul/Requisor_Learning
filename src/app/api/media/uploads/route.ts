// POST /api/media/uploads/ (plan task 2.5; build 2.5a; pre-flight C19, C20, C22, C24 and C25): starts
// a lesson video's multipart upload. After its checks it calls CreateMultipartUpload, records the
// new upload as the lesson's pending one in a single transaction, then aborts whatever the lesson no
// longer waits for: the new upload when the transaction refused it or failed, or the open upload it
// replaced. No AWS call runs inside the transaction (P15). It answers the asset's id and the parts
// the browser cuts the file into.
import { randomUUID } from "node:crypto";
import type { Container, MediaConfig } from "@/lib/media/types";
import { createUpload, type UploadRef } from "@/lib/media/uploads";
import { requireAccess, type RequestAccess } from "@/lib/server/access";
import { canUploadForLesson } from "@/lib/server/media/authorization";
import { s3Sender } from "@/lib/server/media/clients";
import {
  createLessonUpload, openUploadLessons, type LessonUploadInput, type LessonUploadResult, type PendingUploadSummary,
} from "@/lib/server/media/lesson-uploads";
import {
  NO_STORE, awsFailure, devGuardRefusal, jsonBodyOrRefusal, rateLimitRefusal, refusal, routeFailure, settingsOrRefusal, whoOf,
} from "@/lib/server/media/route-gates";
import type { MediaSettings } from "@/lib/server/media/settings";
import { ABORT_REPLACED, MAX_OPEN_UPLOADS, abortAfter, abortableOf, readUploadRequest, type UploadRequest } from "@/lib/server/media/upload-steps";
import { createRateLimiter } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

const ROUTE = "upload_create";
// A person starts one upload per video; ten a minute leaves room to cancel and start again.
const limiter = createRateLimiter(10, 60_000, "media:upload-create");
// Six short fields: 4 KiB leaves room for a long file name and little else.
const BODY_MAX_BYTES = 4096;
// The same answer whether the lesson is missing or the caller may not upload for it, so neither leaks.
const NO_SUCH_LESSON = "No such lesson.";

type Checked = { readonly access: RequestAccess; readonly settings: MediaSettings; readonly upload: UploadRequest };

export async function POST(request: Request): Promise<Response> {
  try {
    return await startUpload(request);
  } catch (error) {
    return routeFailure(ROUTE, error);
  }
}

/** The checks before any statement: the dev guard, the session and role, the settings, then the body. */
async function checkRequest(request: Request): Promise<Checked | Response> {
  const guard = devGuardRefusal(request, ROUTE);
  if (guard !== null) return guard;
  const access = await requireAccess("tutor");
  if (access instanceof Response) return access;
  const settings = settingsOrRefusal(ROUTE);
  if (settings instanceof Response) return settings;
  const sent = await jsonBodyOrRefusal(request, BODY_MAX_BYTES, ROUTE);
  if (sent instanceof Response) return sent;
  const read = readUploadRequest(sent.body, settings.media);
  return read.ok ? { access, settings, upload: read.upload } : refusal(400, read.error);
}

/** Who may upload for the lesson, then how often, then how many uploads they have open (C24). */
async function callerRefusal(access: RequestAccess, lessonId: string): Promise<Response | null> {
  if (!(await canUploadForLesson(whoOf(access), lessonId))) return refusal(404, NO_SUCH_LESSON);
  const limited = await rateLimitRefusal(limiter, access.userId);
  if (limited !== null) return limited;
  // The lesson in hand is left out: its pending upload is the one this request may replace.
  const lessons = await openUploadLessons(access.userId, lessonId);
  if (lessons.length < MAX_OPEN_UPLOADS) return null;
  const error = `You already have ${MAX_OPEN_UPLOADS} uploads in progress. Finish or cancel one first.`;
  return refusal(409, error, { code: "too_many_uploads", lessons });
}

/** CreateMultipartUpload under the server's key for the asset, or the answer to its failure. */
async function startMultipart(cfg: MediaConfig, assetId: string, container: Container): Promise<UploadRef | Response> {
  const sender = s3Sender();
  try {
    return await createUpload(cfg, sender, assetId, container);
  } catch (error) {
    return awsFailure(ROUTE, error);
  }
}

/** The transaction's result. When it throws, the new upload is no lesson's, so it is aborted first. */
async function recordUpload(cfg: MediaConfig, input: LessonUploadInput, created: UploadRef): Promise<LessonUploadResult | Response> {
  try {
    return await createLessonUpload(input);
  } catch (error) {
    await abortAfter(cfg, created, ROUTE, input.assetId);
    return routeFailure(ROUTE, error);
  }
}

/** The conflict card: the pending upload's state and whether it is the caller's own, never whose it is. */
function uploadExists(summary: PendingUploadSummary, userId: number): Response {
  const { assetId, status, source, createdAt, ownerUserId } = summary;
  const extra = { code: "upload_exists", assetId, status, source, createdAt, mine: ownerUserId === userId } as const;
  return refusal(409, "This lesson already has an upload in progress.", extra);
}

async function startUpload(request: Request): Promise<Response> {
  const checked = await checkRequest(request);
  if (checked instanceof Response) return checked;
  const { access, settings, upload } = checked;
  const refused = await callerRefusal(access, upload.lessonId);
  if (refused !== null) return refused;
  const cfg = settings.media;
  const assetId = randomUUID();
  const created = await startMultipart(cfg, assetId, upload.container);
  if (created instanceof Response) return created;
  const input: LessonUploadInput = {
    assetId, sourceKey: created.key, uploadId: created.uploadId, container: upload.container, source: upload.source,
    fileName: upload.fileName, sizeBytes: upload.size, lessonId: upload.lessonId, replaces: upload.replaces, who: { userId: access.userId },
  };
  const result = await recordUpload(cfg, input, created);
  if (result instanceof Response) return result;
  if (!result.ok) {
    // The transaction rolled back, so the new upload is no lesson's.
    await abortAfter(cfg, created, ROUTE, assetId);
    return result.refused === "lesson_not_found" ? refusal(404, NO_SUCH_LESSON) : uploadExists(result.summary, access.userId);
  }
  const replaced = abortableOf(result.replaced, ABORT_REPLACED);
  if (result.replaced !== null && replaced !== null) await abortAfter(cfg, replaced, ROUTE, result.replaced.assetId);
  const { partSize, maxParts } = upload.rules;
  return Response.json({ assetId, partSize, maxParts, partCount: upload.partCount }, { headers: { "Cache-Control": NO_STORE } });
}

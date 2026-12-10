// GET /api/media/assets/<assetId>/editor/audio/ (plan task PTb): a short-lived presigned URL for the
// M4A extract of a lesson's live video's full-length copy, so the editor can find the pauses in the
// tutor's own browser (the pauses wave). It answers the people the editor's session answers, through
// that route's gates in its order and with its refusals: a tutor or admin who may manage the video
// and may still upload for its lesson, while it is the lesson's live video. It is SEC-3's one
// exception: the extract is not encrypted, so learners never get it, and only this route signs it,
// for people who may edit the video anyway. A HEAD first finds whether the copy has its audio, since
// nothing records whether a render wrote one. The answer is 200 JSON { url, expiresAt }, private and
// no-store, never a redirect, so the browser's ranged reads each go to S3 rather than through this
// route and its limit. The URL is in the answer's body alone: no log line, error or audit detail
// holds it, its key or its bucket. Lecture video is dev only: the dev guard comes first, and the
// settings check comes before any database or AWS work.
import { deliveryObjectExists } from "@/lib/media/delivery";
import { isUuid } from "@/lib/media/keys";
import { presignAudioGet } from "@/lib/media/playback";
import { lectureV1Outputs } from "@/lib/media/profiles/lecture-v1";
import type { MediaConfig } from "@/lib/media/types";
import { requireAccess } from "@/lib/server/access";
import { writeAudit } from "@/lib/server/media/audit";
import { canManageAsset, canUploadForLesson } from "@/lib/server/media/authorization";
import { presignS3, s3Sender } from "@/lib/server/media/clients";
import { getEditorMedia } from "@/lib/server/media/editor-media";
import { renderLessonOf } from "@/lib/server/media/render-retry";
import {
  NO_STORE, awsFailure, devGuardRefusal, rateLimitRefusal, refusal, routeFailure, settingsOrRefusal, whoOf, type RefusalCode,
} from "@/lib/server/media/route-gates";
import { createRateLimiter } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

const ROUTE = "editor_audio";
// One ask when the Pauses box is ticked, and one more when a URL runs out mid-read.
const limiter = createRateLimiter(10, 60_000, "media:editor-audio");
// The same answer whether the video is missing or the caller may not manage it, so neither leaks.
const NO_SUCH_VIDEO = "No such video.";

type Params = Promise<{ assetId: string }>;
type Conflict = "not_pending" | "not_live" | "not_ready";
/** The answer: the signed URL, and when it ends as toISOString writes it. */
type Audio = { readonly url: string; readonly expiresAt: string };

// The editor's session route's words and codes for the same refusals (its REFUSALS record, itself the
// renders route's), so a refusal reads alike whichever of the editor's asks met it.
const REFUSALS: Readonly<Record<Conflict, readonly [error: string, code: RefusalCode]>> = {
  not_pending: ["This video was replaced or removed from its lesson.", "not_pending"],
  not_live: ["Only a lesson's live video can be edited.", "edit_not_available"],
  not_ready: ["This video can't be edited right now.", "edit_not_available"],
};

export async function GET(request: Request, { params }: { params: Params }): Promise<Response> {
  try {
    return await startAudio(request, params);
  } catch (error) {
    return routeFailure(ROUTE, error);
  }
}

function refused(reason: Conflict): Response {
  const [error, code] = REFUSALS[reason];
  return refusal(409, error, { code });
}

// The copy's M4A, if its render wrote one: one HEAD through the owner-checked sender, then the URL
// from the presign-only client, lasting the settings' TTL. expiresAt counts from the whole second
// read just before signing: the presigner's X-Amz-Date is that second or a later one, so expiresAt
// is never after the URL really ends. Null for no M4A; awsFailure's answer when either step fails.
async function audioOf(cfg: MediaConfig, key: string): Promise<Audio | null | Response> {
  try {
    if (!(await deliveryObjectExists(cfg, s3Sender(), key))) return null;
    const signedAtMs = Math.floor(Date.now() / 1000) * 1000;
    const url = await presignAudioGet(cfg, presignS3(), key, cfg.playbackUrlTtlSeconds);
    return Object.freeze({ url, expiresAt: new Date(signedAtMs + cfg.playbackUrlTtlSeconds * 1000).toISOString() });
  } catch (error) {
    return awsFailure(ROUTE, error);
  }
}

// The editor's session route's gates, in its order: the dev guard, a tutor's or admin's session, the
// path's id, the settings, canManageAsset, the rate limit, the lesson that has the video, whether the
// caller may still upload for it, and whether it is the lesson's live video. Then the copy: the
// lesson's live, ready video must still be this one, with a full-length copy whose M4A exists.
async function startAudio(request: Request, params: Params): Promise<Response> {
  const guard = devGuardRefusal(request, ROUTE);
  if (guard !== null) return guard;
  const access = await requireAccess("tutor");
  if (access instanceof Response) return access;
  const { assetId } = await params;
  if (!isUuid(assetId)) return refusal(400, "Invalid video id.");
  const settings = settingsOrRefusal(ROUTE);
  if (settings instanceof Response) return settings;
  const who = whoOf(access);
  if (!(await canManageAsset(who, assetId))) return refusal(404, NO_SUCH_VIDEO);
  const limited = await rateLimitRefusal(limiter, access.userId);
  if (limited !== null) return limited;
  const lesson = await renderLessonOf(assetId);
  if (lesson === null) return refused("not_pending");
  if (!(await canUploadForLesson(who, lesson.lessonId))) return refusal(403, "You can no longer upload for this lesson.");
  if (!lesson.live) return refused("not_live");
  const media = await getEditorMedia(lesson.lessonId);
  if (media === null || media.assetId !== assetId || media.copy === null) return refused("not_ready");
  const cfg = settings.media;
  // The copy's audio, never the render learners play: the editor works in the original's time.
  const audio = await audioOf(cfg, lectureV1Outputs(cfg, assetId, media.copy.renderId).audioKey);
  if (audio instanceof Response) return audio;
  if (audio === null) return refused("not_ready");
  // One row per URL given, as the session writes one per token; a refusal writes none.
  await writeAudit([{ userId: access.userId, action: "playback_session", assetId, lessonId: lesson.lessonId }]);
  return Response.json(audio, { headers: { "Cache-Control": NO_STORE } });
}

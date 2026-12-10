// GET /api/media/assets/<assetId>/editor/ (plan task E2b): an editing session on a lesson's live
// video, for a tutor or admin who may manage the video and may still upload for its lesson. It
// answers the 360p rendition of the video's full-length copy under a fresh editor's token, when the
// token ends, the version and edit values the lesson's playback session carries, the original's
// length, and the kept parts and the editor's stored state of the version learners see now (null for
// a video never edited, and the state null for a version that stored none or one the reader refuses,
// PTb). It reads and changes nothing else, signs nothing and audits each session. Lecture video is
// dev only: the dev guard comes first, and the settings check comes before any token or database work.
import { isUuid } from "@/lib/media/keys";
import { requireAccess } from "@/lib/server/access";
import { writeAudit } from "@/lib/server/media/audit";
import { canManageAsset, canUploadForLesson } from "@/lib/server/media/authorization";
import { EDITOR_PLAYLIST, getEditorMedia } from "@/lib/server/media/editor-media";
import { mediaEdit, mediaVersion, playlistPath } from "@/lib/server/media/playback-links";
import { issueEditorToken } from "@/lib/server/media/playback-token";
import { renderLessonOf } from "@/lib/server/media/render-retry";
import {
  NO_STORE, devGuardRefusal, rateLimitRefusal, refusal, routeFailure, settingsOrRefusal, whoOf, type RefusalCode,
} from "@/lib/server/media/route-gates";
import { createRateLimiter } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

const ROUTE = "editor_session";
// An editor asks for one session when it opens, and another about a minute before each token ends.
const limiter = createRateLimiter(30, 60_000, "media:editor-session");
// The same answer whether the video is missing or the caller may not manage it, so neither leaks.
const NO_SUCH_VIDEO = "No such video.";

type Params = Promise<{ assetId: string }>;
type Conflict = "not_pending" | "not_live" | "not_ready";

// The renders route's own words and codes for the same refusals (its REFUSALS record), so one
// refusal reads alike whether the editor is opening or a new version is asked for.
const REFUSALS: Readonly<Record<Conflict, readonly [error: string, code: RefusalCode]>> = {
  not_pending: ["This video was replaced or removed from its lesson.", "not_pending"],
  not_live: ["Only a lesson's live video can be edited.", "edit_not_available"],
  not_ready: ["This video can't be edited right now.", "edit_not_available"],
};

export async function GET(request: Request, { params }: { params: Params }): Promise<Response> {
  try {
    return await startEditing(request, params);
  } catch (error) {
    return routeFailure(ROUTE, error);
  }
}

function refused(reason: Conflict): Response {
  const [error, code] = REFUSALS[reason];
  return refusal(409, error, { code });
}

// The renders route's gates, in its order: the dev guard, a tutor's or admin's session, the path's
// id, the settings, canManageAsset, the rate limit, the lesson that has the video, and whether the
// caller may still upload for it. The session opens the same video to the same people as "Make the
// new version" does, and whether the video is live or pending decides only after that, so only the
// lesson's managers learn which it is. Then the copy: the lesson's live, ready video must still be
// this one, with a full-length copy to play.
async function startEditing(request: Request, params: Params): Promise<Response> {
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
  // The token names the copy; edit names the render learners play, so the editor can tell when kept
  // is no longer the live version's.
  const grant = { userId: access.userId, lessonId: lesson.lessonId, assetId, renderId: media.copy.renderId };
  const { token, claims } = issueEditorToken(settings.playbackTokenSecret, settings.media, grant);
  await writeAudit([{ userId: access.userId, action: "playback_session", assetId, lessonId: lesson.lessonId }]);
  const session = {
    src: playlistPath(token, EDITOR_PLAYLIST),
    expiresAt: new Date(claims.exp).toISOString(),
    version: mediaVersion(assetId),
    edit: mediaEdit(media.currentRenderId),
    originalMs: media.copy.durationMs,
    kept: media.kept,
    editor: media.editor,
  };
  return Response.json(session, { headers: { "Cache-Control": NO_STORE } });
}

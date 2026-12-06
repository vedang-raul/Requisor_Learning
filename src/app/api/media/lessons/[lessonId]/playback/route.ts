// GET /api/media/lessons/<lessonId>/playback/ (plan task 2.9; ARCHITECTURE.md 8.4): starts a
// playback session for the lesson's live video. It answers the master playlist's URL under a fresh
// token, the poster route's URL, the caption tracks (task 5.1c; none while captions are off or an
// edit's render is live), when the token ends, a version that changes only when another video goes
// live, and an edit value that changes whenever another render goes live, so the player can tell an
// edit from a renewal. Every session is audited.
import type { MediaConfig } from "@/lib/media/types";
import { requireAccess } from "@/lib/server/access";
import { writeAudit } from "@/lib/server/media/audit";
import { canWatchLessonMedia } from "@/lib/server/media/authorization";
import { listCaptions } from "@/lib/server/media/caption-records";
import { isLessonId } from "@/lib/server/media/fields";
import { getLiveMedia, type LiveMedia } from "@/lib/server/media/lesson-media";
import {
  MASTER_PLAYLIST, captionPath, captionVersion, mediaEdit, mediaVersion, playlistPath, posterPath,
} from "@/lib/server/media/playback-links";
import { issuePlaybackToken } from "@/lib/server/media/playback-token";
import {
  NO_STORE, devGuardRefusal, errorNameOf, posterKeyOrWarn, rateLimitRefusal, refusal, routeFailure, settingsOrRefusal, whoOf,
} from "@/lib/server/media/route-gates";
import { createRateLimiter } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

const ROUTE = "playback_session";
// A player starts one session per page view, and another when its token runs out.
const limiter = createRateLimiter(30, 60_000, "media:playback-session");
// The same answer whether the person may not watch or nothing is live, so neither leaks.
const NOT_FOUND = "No video is available for this lesson.";

type Params = Promise<{ lessonId: string }>;

/** One caption track as the session lists it: the browser's menu shows the label. */
type SessionCaption = { readonly language: string; readonly label: string; readonly src: string };

export async function GET(request: Request, { params }: { params: Params }): Promise<Response> {
  try {
    return await startSession(request, params);
  } catch (error) {
    return routeFailure(ROUTE, error);
  }
}

async function startSession(request: Request, params: Params): Promise<Response> {
  const guard = devGuardRefusal(request, ROUTE);
  if (guard !== null) return guard;
  const access = await requireAccess("signed-in");
  if (access instanceof Response) return access;
  const { lessonId } = await params;
  if (!isLessonId(lessonId)) return refusal(400, "Invalid lesson id.");
  const settings = settingsOrRefusal(ROUTE);
  if (settings instanceof Response) return settings;
  if (!(await canWatchLessonMedia(whoOf(access), lessonId))) return refusal(404, NOT_FOUND);
  const limited = await rateLimitRefusal(limiter, access.userId);
  if (limited !== null) return limited;
  const live = await getLiveMedia(lessonId);
  if (live === null) return refusal(404, NOT_FOUND);
  const grant = { userId: access.userId, lessonId, assetId: live.assetId, renderId: live.renderId };
  const { token, claims } = issuePlaybackToken(settings.playbackTokenSecret, settings.media, grant);
  await writeAudit([{ userId: access.userId, action: "playback_session", assetId: live.assetId, lessonId }]);
  const session = {
    src: playlistPath(token, MASTER_PLAYLIST),
    poster: posterKeyOrWarn(settings.media, live, ROUTE) === null ? null : posterPath(lessonId),
    captions: await sessionCaptions(settings.media, live, lessonId),
    expiresAt: new Date(claims.exp).toISOString(),
    version: mediaVersion(live.assetId),
    edit: mediaEdit(live.renderId),
  };
  return Response.json(session, { headers: { "Cache-Control": NO_STORE } });
}

/**
 * The live video's caption tracks, in the language order listCaptions gives, each at the caption
 * route with a version of its file and the render. None, and no query, while captions are off, and
 * none for an edit's render, whose time the files aren't in until something re-times them. A list
 * that can't be read costs the captions, never the video, as posterKeyOrWarn drops a bad poster: it
 * is logged by its event, the route and the error's name alone.
 */
async function sessionCaptions(cfg: MediaConfig, live: LiveMedia, lessonId: string): Promise<readonly SessionCaption[]> {
  if (cfg.captions === "off" || live.edited) return [];
  try {
    const captions = await listCaptions(live.assetId);
    return captions.map(({ language, label, fileId }) => ({
      language, label, src: captionPath(lessonId, language, captionVersion(fileId, live.renderId)),
    }));
  } catch (error) {
    console.error(JSON.stringify({ event: "media_captions_list_failed", route: ROUTE, error: errorNameOf(error) }));
    return [];
  }
}

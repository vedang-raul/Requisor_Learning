// GET /api/media/lessons/<lessonId>/poster/ (plan task 2.9): redirects to a presigned GET of the
// live render's poster, the key ingest stored for it (2.6). The URL lasts the settings' TTL, and
// the redirect itself is never stored, so each view signs afresh.
import { presignGet } from "@/lib/media/playback";
import { requireAccess } from "@/lib/server/access";
import { canWatchLessonMedia } from "@/lib/server/media/authorization";
import { presignS3 } from "@/lib/server/media/clients";
import { isLessonId } from "@/lib/server/media/fields";
import { getLiveMedia } from "@/lib/server/media/lesson-media";
import {
  NO_STORE, devGuardRefusal, posterKeyOrWarn, rateLimitRefusal, refusal, routeFailure, settingsOrRefusal, whoOf,
} from "@/lib/server/media/route-gates";
import { createRateLimiter } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

const ROUTE = "poster";
// A lesson page shows its poster once, and again on each reload.
const limiter = createRateLimiter(60, 60_000, "media:poster");
// The same answer whether the person may not watch or there is no poster, so neither leaks.
const NOT_FOUND = "No poster is available for this lesson.";

type Params = Promise<{ lessonId: string }>;

export async function GET(request: Request, { params }: { params: Params }): Promise<Response> {
  try {
    return await redirectToPoster(request, params);
  } catch (error) {
    return routeFailure(ROUTE, error);
  }
}

async function redirectToPoster(request: Request, params: Params): Promise<Response> {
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
  const posterKey = live === null ? null : posterKeyOrWarn(settings.media, live, ROUTE);
  if (posterKey === null) return refusal(404, NOT_FOUND);
  const cfg = settings.media;
  const url = await presignGet(cfg, presignS3(), posterKey, cfg.playbackUrlTtlSeconds);
  // Built by hand: Response.redirect's headers can't take Cache-Control.
  return new Response(null, { status: 307, headers: { Location: url, "Cache-Control": NO_STORE } });
}

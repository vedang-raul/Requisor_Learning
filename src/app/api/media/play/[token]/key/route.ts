// GET /api/media/play/<token>/key/ (plan task 2.9; ARCHITECTURE.md 8.4): the live render's AES-128
// content key, which every media playlist names as its key URI. The token alone is not enough:
// the key goes only to the signed-in person it was issued to, while they may still watch the
// lesson and the token's render is still the live one. Nothing here logs the key in any form.
import { unwrapContentKey } from "@/lib/media/content-keys";
import { requireAccess } from "@/lib/server/access";
import { canWatchLessonMedia } from "@/lib/server/media/authorization";
import { getLiveMedia } from "@/lib/server/media/lesson-media";
import { servesGrant } from "@/lib/server/media/playback-links";
import { verifyPlaybackToken } from "@/lib/server/media/playback-token";
import {
  NO_STORE, devGuardRefusal, rateLimitRefusal, refusal, routeFailure, settingsOrRefusal, whoOf,
} from "@/lib/server/media/route-gates";
import { createRateLimiter } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

const ROUTE = "key";
// A player fetches the key about once a session: every rendition names the same key URL.
const limiter = createRateLimiter(60, 60_000, "media:key");
// One answer for every refusal after the session check, so none says which check failed.
const REFUSED = "This video link is no longer valid.";

type Params = Promise<{ token: string }>;

export async function GET(request: Request, { params }: { params: Params }): Promise<Response> {
  try {
    return await sendKey(request, params);
  } catch (error) {
    // Also where a stored key that will not open (ContentKeyError) ends: a generic 500 naming only the error.
    return routeFailure(ROUTE, error);
  }
}

async function sendKey(request: Request, params: Params): Promise<Response> {
  const guard = devGuardRefusal(request, ROUTE);
  if (guard !== null) return guard;
  const access = await requireAccess("signed-in");
  if (access instanceof Response) return access;
  const { token } = await params;
  const settings = settingsOrRefusal(ROUTE);
  if (settings instanceof Response) return settings;
  const claims = verifyPlaybackToken(settings.playbackTokenSecret, token);
  if (claims === null || claims.userId !== access.userId) return refusal(403, REFUSED);
  if (!(await canWatchLessonMedia(whoOf(access), claims.lessonId))) return refusal(403, REFUSED);
  const limited = await rateLimitRefusal(limiter, access.userId);
  if (limited !== null) return limited;
  const live = await getLiveMedia(claims.lessonId);
  if (!servesGrant(live, claims)) return refusal(403, REFUSED);
  // Wrapped for its own render's id (decision 18), so a row moved to another render will not open.
  const key = unwrapContentKey(live.contentKeyWrapped, settings.wrapSecrets, live.renderId);
  return new Response(new Uint8Array(key), { headers: { "Content-Type": "application/octet-stream", "Cache-Control": NO_STORE } });
}

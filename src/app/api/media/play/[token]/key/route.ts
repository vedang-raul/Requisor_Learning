// GET /api/media/play/<token>/key/ (plan task 2.9; ARCHITECTURE.md 8.4): the live render's AES-128
// content key, which every media playlist names as its key URI. The token alone is not enough:
// the key goes only to the signed-in person it was issued to, while they may still watch the
// lesson and the token's render is still the live one. Nothing here logs the key in any form.
// An editor's token (E2), which only a token that fails the watching check is tried as, gets the
// key of the video's full-length copy, while its person may still manage the video and upload for
// its lesson and the copy is still the live video's own.
import { unwrapContentKey } from "@/lib/media/content-keys";
import { requireAccess, type RequestAccess } from "@/lib/server/access";
import { canManageAsset, canUploadForLesson, canWatchLessonMedia } from "@/lib/server/media/authorization";
import { getEditorMedia, servesEditorGrant } from "@/lib/server/media/editor-media";
import { getLiveMedia } from "@/lib/server/media/lesson-media";
import { servesGrant } from "@/lib/server/media/playback-links";
import { verifyEditorToken, verifyPlaybackToken } from "@/lib/server/media/playback-token";
import {
  NO_STORE, devGuardRefusal, rateLimitRefusal, refusal, routeFailure, settingsOrRefusal, whoOf,
} from "@/lib/server/media/route-gates";
import type { MediaSettings } from "@/lib/server/media/settings";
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
  // Only a token that is no watching token is tried as an editor's, as in the playlist route.
  if (claims === null) return sendEditorKey(settings, access, token);
  if (claims.userId !== access.userId) return refusal(403, REFUSED);
  if (!(await canWatchLessonMedia(whoOf(access), claims.lessonId))) return refusal(403, REFUSED);
  const limited = await rateLimitRefusal(limiter, access.userId);
  if (limited !== null) return limited;
  const live = await getLiveMedia(claims.lessonId);
  if (!servesGrant(live, claims)) return refusal(403, REFUSED);
  // Wrapped for its own render's id (decision 18), so a row moved to another render will not open.
  return keyResponse(unwrapContentKey(live.contentKeyWrapped, settings.wrapSecrets, live.renderId));
}

const keyResponse = (key: Uint8Array): Response =>
  new Response(new Uint8Array(key), { headers: { "Content-Type": "application/octet-stream", "Cache-Control": NO_STORE } });

// An editor's token (E2): the full-length copy's key, which learners no longer get once an edit is
// live. Only to the signed-in person the token was issued to, while they may still manage the video
// and upload for its lesson, and while the copy is still the live video's own.
async function sendEditorKey(settings: MediaSettings, access: RequestAccess, token: string): Promise<Response> {
  const claims = verifyEditorToken(settings.playbackTokenSecret, token);
  if (claims === null || claims.userId !== access.userId) return refusal(403, REFUSED);
  const who = whoOf(access);
  if (!(await canManageAsset(who, claims.assetId))) return refusal(403, REFUSED);
  if (!(await canUploadForLesson(who, claims.lessonId))) return refusal(403, REFUSED);
  const limited = await rateLimitRefusal(limiter, access.userId);
  if (limited !== null) return limited;
  const copy = servesEditorGrant(await getEditorMedia(claims.lessonId), claims);
  if (copy === null) return refusal(403, REFUSED);
  // Wrapped for the copy's own render id, so no other render's key can come out here.
  return keyResponse(unwrapContentKey(copy.contentKeyWrapped, settings.wrapSecrets, copy.renderId));
}

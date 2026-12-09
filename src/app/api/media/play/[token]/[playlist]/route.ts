// GET /api/media/play/<token>/<playlist> (plan task 2.9; ARCHITECTURE.md 8.4): the player's HLS
// playlists. A learner's fetch reads no session, so the token is the grant, and each fetch checks
// that the lesson's live video is still the asset and render the token names. master.m3u8 points
// at the rendition playlists under the same token; each rendition playlist gets presigned segment
// URLs and the token's key URL. Each rendition is signed once per token and kept until the token
// expires (signed-playlists.ts). Nothing here logs the token, a URL or a playlist's text.
// An editor's token (E2), which only a token that fails the watching check is tried as, gets one
// playlist: the 360p rendition of the video's full-length copy. Unlike a learner's, it needs the
// signed-in person it was issued to, while they may still manage the video and upload for its lesson.
import { renderPrefix } from "@/lib/media/keys";
import { presignExpiry, presignGet } from "@/lib/media/playback";
import { listSegmentKeys, rewriteMasterPlaylist, rewriteMediaPlaylist } from "@/lib/media/playlists";
import type { MediaConfig } from "@/lib/media/types";
import { requireAccess } from "@/lib/server/access";
import { canManageAsset, canUploadForLesson } from "@/lib/server/media/authorization";
import { presignS3 } from "@/lib/server/media/clients";
import { EDITOR_PLAYLIST, getEditorMedia, servesEditorGrant } from "@/lib/server/media/editor-media";
import { getLiveMedia, type LiveMedia } from "@/lib/server/media/lesson-media";
import { MASTER_PLAYLIST, isPlaylistName, keyPath, playlistPath, servesGrant } from "@/lib/server/media/playback-links";
import { verifyEditorToken, verifyPlaybackToken, type PlaybackClaims } from "@/lib/server/media/playback-token";
import {
  NO_STORE, devGuardRefusal, rateLimitRefusal, refusal, routeFailure, settingsOrRefusal, whoOf,
} from "@/lib/server/media/route-gates";
import type { MediaSettings } from "@/lib/server/media/settings";
import { signInChunks, type SignedLookup } from "@/lib/server/media/sign-in-chunks";
import { signedPlaylists } from "@/lib/server/media/signed-playlists";
import { createRateLimiter } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

const ROUTE = "playlist";
// Every lesson view fetches one master, which signs nothing. The session route allows 30 sessions
// a minute, and 120 covers those with hls.js's master retries.
const masterLimiter = createRateLimiter(120, 60_000, "media:playlist");
// hls.js loads each rendition it plays once per token (VOD playlists): at most 3 for lecture-v1.
// One tab's worst minute, with a refused link and a Try again, is about 13 fetches, and two tabs
// playing need about 12. Each new token's rendition costs a whole signing, so no more than 20.
const renditionLimiter = createRateLimiter(20, 60_000, "media:rendition");
// One answer for every refused token, so none says which check failed.
const REFUSED = "This video link is no longer valid.";
const NOT_FOUND = "No such playlist.";
const MPEGURL = "application/vnd.apple.mpegurl";
// The signer stamps X-Amz-Date from its own clock, floored to the second and read a moment after
// ours, so each URL's lifetime is counted from a second past now: it then still ends before the
// token does (review SB-SEC-1).
const SIGNING_MARGIN_MS = 1000;

// Thrown inside the signing when the token runs out partway, and caught where the signing began.
class TokenEndedError extends Error {}

type Params = Promise<{ token: string; playlist: string }>;
// What a rendition is signed from: a render's ids and its stored media playlists. The lesson's
// live render fits, and so does the one playlist an editor's token gets from the full-length copy.
type Rendered = Pick<LiveMedia, "assetId" | "renderId" | "mediaPlaylists">;
type Grant = { readonly cfg: MediaConfig; readonly render: Rendered; readonly claims: PlaybackClaims; readonly token: string };

export async function GET(request: Request, { params }: { params: Params }): Promise<Response> {
  try {
    return await sendPlaylist(request, params);
  } catch (error) {
    return routeFailure(ROUTE, error);
  }
}

async function sendPlaylist(request: Request, params: Params): Promise<Response> {
  const guard = devGuardRefusal(request, ROUTE);
  if (guard !== null) return guard;
  const { token, playlist } = await params;
  if (!isPlaylistName(playlist)) return refusal(404, NOT_FOUND);
  const settings = settingsOrRefusal(ROUTE);
  if (settings instanceof Response) return settings;
  const claims = verifyPlaybackToken(settings.playbackTokenSecret, token);
  // Only a token that is no watching token is tried as an editor's. A watching token refused below
  // is never looked at again, so it can never reach the copy.
  if (claims === null) return sendEditorPlaylist(settings, token, playlist);
  const limited = await rateLimitRefusal(playlist === MASTER_PLAYLIST ? masterLimiter : renditionLimiter, claims.userId);
  if (limited !== null) return limited;
  const live = await getLiveMedia(claims.lessonId);
  if (!servesGrant(live, claims)) return refusal(403, REFUSED);
  if (playlist === MASTER_PLAYLIST) return sendMaster(settings.media, live, token);
  return sendRendition({ cfg: settings.media, render: live, claims, token }, playlist);
}

// An editor's token (E2): one playlist, the lowest rendition of the asset's full-length copy, while
// the token's video is still the lesson's live, ready one and that copy is still its own. No master
// and no other rendition: the sweep is to keep only this one of a superseded copy (plan decision 22).
// The copy is a render learners may no longer get, so the token alone is not enough: as for the key,
// the fetch needs the signed-in person it was issued to, while they may still manage the video and
// upload for its lesson. Every 403 after the name check answers alike, so none says which permission failed.
async function sendEditorPlaylist(settings: MediaSettings, token: string, playlist: string): Promise<Response> {
  const claims = verifyEditorToken(settings.playbackTokenSecret, token);
  if (claims === null) return refusal(403, REFUSED);
  if (playlist !== EDITOR_PLAYLIST) return refusal(404, NOT_FOUND);
  const access = await requireAccess("signed-in");
  if (access instanceof Response) return access;
  if (claims.userId !== access.userId) return refusal(403, REFUSED);
  const who = whoOf(access);
  if (!(await canManageAsset(who, claims.assetId))) return refusal(403, REFUSED);
  if (!(await canUploadForLesson(who, claims.lessonId))) return refusal(403, REFUSED);
  const limited = await rateLimitRefusal(renditionLimiter, claims.userId);
  if (limited !== null) return limited;
  const copy = servesEditorGrant(await getEditorMedia(claims.lessonId), claims);
  if (copy === null) return refusal(403, REFUSED);
  const render: Rendered = { assetId: claims.assetId, renderId: copy.renderId, mediaPlaylists: { [EDITOR_PLAYLIST]: copy.playlist } };
  return sendRendition({ cfg: settings.media, render, claims, token }, playlist);
}

const playlistResponse = (text: string): Response =>
  new Response(text, { headers: { "Content-Type": MPEGURL, "Cache-Control": NO_STORE } });

function sendMaster(cfg: MediaConfig, live: LiveMedia, token: string): Response {
  const prefix = renderPrefix(cfg, live.assetId, live.renderId);
  return playlistResponse(rewriteMasterPlaylist(live.masterPlaylist, prefix, (uri) => playlistPath(token, uri)));
}

async function sendRendition(grant: Grant, name: string): Promise<Response> {
  const { cfg, render, claims, token } = grant;
  if (!Object.hasOwn(render.mediaPlaylists, name)) return refusal(404, NOT_FOUND);
  // Also checked before any work, so a token that has run out costs no signing.
  if (urlLifetime(claims.exp, cfg.playbackUrlTtlSeconds) === null) return refusal(403, REFUSED);
  const sign = (): Promise<string | null> => signRendition(grant, name);
  // A token issued under a longer TTL, before a redeploy lowered it, gets links that last only this
  // TTL and end before the token does, so a copy kept until the token's expiry would outlive its own
  // links. Such a token is signed on each fetch.
  const text = claims.exp - Date.now() <= cfg.playbackUrlTtlSeconds * 1000
    ? await signedPlaylists.get(token, name, claims.exp, sign)
    : await sign();
  return text === null ? refusal(403, REFUSED) : playlistResponse(text);
}

// The rendition with presigned segment URLs and the token's key URL, or null when the token runs
// out partway through signing.
async function signRendition({ cfg, render, claims, token }: Grant, name: string): Promise<string | null> {
  const media = render.mediaPlaylists[name];
  const prefix = renderPrefix(cfg, render.assetId, render.renderId);
  const signed = await signSegments(cfg, claims.exp, listSegmentKeys(media, prefix));
  if (signed === null) return null;
  return rewriteMediaPlaylist(media, prefix, async (key) => signed(key), keyPath(token));
}

// Signed in chunks that yield between them, so a long lecture's playlist never holds the loop. That
// takes time, so each URL's lifetime is worked out just before it is signed. Null when the token
// runs out partway: the route then refuses it, and nothing partial is sent.
async function signSegments(cfg: MediaConfig, tokenExpiresAt: number, keys: readonly string[]): Promise<SignedLookup | null> {
  const s3 = presignS3();
  const sign = async (key: string): Promise<string> => {
    const expiresIn = urlLifetime(tokenExpiresAt, cfg.playbackUrlTtlSeconds);
    if (expiresIn === null) throw new TokenEndedError();
    return presignGet(cfg, s3, key, expiresIn);
  };
  try {
    return await signInChunks(keys, sign);
  } catch (error) {
    if (error instanceof TokenEndedError) return null;
    throw error;
  }
}

// Every segment URL ends with the token or the TTL, whichever is sooner, counted from a second past
// now. Under a second left by then is too little to sign for: the player must start a new session,
// as with an expired token.
function urlLifetime(tokenExpiresAt: number, ttlSeconds: number): number | null {
  try {
    return presignExpiry(Date.now() + SIGNING_MARGIN_MS, tokenExpiresAt, ttlSeconds);
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

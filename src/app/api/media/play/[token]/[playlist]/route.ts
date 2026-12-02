// GET /api/media/play/<token>/<playlist> (plan task 2.9; ARCHITECTURE.md 8.4): the player's HLS
// playlists. The player sends no session here, so the token is the grant, and each fetch checks
// that the lesson's live video is still the asset and render the token names. master.m3u8 points
// at the rendition playlists under the same token; each rendition playlist gets presigned segment
// URLs and the token's key URL. Nothing here logs the token, a URL or a playlist's text.
import { renderPrefix } from "@/lib/media/keys";
import { presignExpiry, presignGet } from "@/lib/media/playback";
import { listSegmentKeys, rewriteMasterPlaylist, rewriteMediaPlaylist } from "@/lib/media/playlists";
import type { MediaConfig } from "@/lib/media/types";
import { presignS3 } from "@/lib/server/media/clients";
import { getLiveMedia, type LiveMedia } from "@/lib/server/media/lesson-media";
import { MASTER_PLAYLIST, isPlaylistName, keyPath, playlistPath, servesGrant } from "@/lib/server/media/playback-links";
import { verifyPlaybackToken, type PlaybackClaims } from "@/lib/server/media/playback-token";
import { NO_STORE, devGuardRefusal, rateLimitRefusal, refusal, routeFailure, settingsOrRefusal } from "@/lib/server/media/route-gates";
import { signInChunks, type SignedLookup } from "@/lib/server/media/sign-in-chunks";
import { createRateLimiter } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

const ROUTE = "playlist";
// A session fetches the master once and each rendition it switches to once (VOD playlists).
const limiter = createRateLimiter(120, 60_000, "media:playlist");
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
type Grant = { readonly cfg: MediaConfig; readonly live: LiveMedia; readonly claims: PlaybackClaims; readonly token: string };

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
  if (claims === null) return refusal(403, REFUSED);
  const limited = await rateLimitRefusal(limiter, claims.userId);
  if (limited !== null) return limited;
  const live = await getLiveMedia(claims.lessonId);
  if (!servesGrant(live, claims)) return refusal(403, REFUSED);
  const grant: Grant = { cfg: settings.media, live, claims, token };
  return playlist === MASTER_PLAYLIST ? sendMaster(grant) : sendRendition(grant, playlist);
}

const playlistResponse = (text: string): Response =>
  new Response(text, { headers: { "Content-Type": MPEGURL, "Cache-Control": NO_STORE } });

function sendMaster({ cfg, live, token }: Grant): Response {
  const prefix = renderPrefix(cfg, live.assetId, live.renderId);
  return playlistResponse(rewriteMasterPlaylist(live.masterPlaylist, prefix, (uri) => playlistPath(token, uri)));
}

async function sendRendition({ cfg, live, claims, token }: Grant, name: string): Promise<Response> {
  if (!Object.hasOwn(live.mediaPlaylists, name)) return refusal(404, NOT_FOUND);
  // Also checked before any work, so a token that has run out costs no signing.
  if (urlLifetime(claims.exp, cfg.playbackUrlTtlSeconds) === null) return refusal(403, REFUSED);
  const media = live.mediaPlaylists[name];
  const prefix = renderPrefix(cfg, live.assetId, live.renderId);
  const signed = await signSegments(cfg, claims.exp, listSegmentKeys(media, prefix));
  if (signed === null) return refusal(403, REFUSED);
  return playlistResponse(await rewriteMediaPlaylist(media, prefix, async (key) => signed(key), keyPath(token)));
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

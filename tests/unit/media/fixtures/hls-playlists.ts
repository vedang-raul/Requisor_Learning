import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PlaylistError } from "@/lib/media/playlist-syntax";
import { thrownBy } from "./errors";
import { ASSET_ID, RENDER_ID } from "./lecture-v1-expected";

// Synthetic playlists in fixtures/playlists/, shaped like MediaConvert's HLS output for
// lecture-v1 (AWS_SETUP.md 7.6 and A.26): SINGLE_DIRECTORY names built from the base name
// "master", 6-second TS segments and one AES-128 key line naming the render's placeholder.
// Task 1.13's captured playlists replace them, and their ids then replace ASSET_ID and RENDER_ID.

export { ASSET_ID, RENDER_ID };
/** Another render of the same asset: no playlist here may name its folder or its placeholder. */
export const OTHER_RENDER_ID = "9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f";
export const RENDER_PREFIX = `dev-test/assets/${ASSET_ID}/renders/${RENDER_ID}/`;
export const HLS_PREFIX = `${RENDER_PREFIX}hls/`;
export const PLACEHOLDER = `https://keys.alma41.invalid/${RENDER_ID}`;
export const KEY_LINE = `#EXT-X-KEY:METHOD=AES-128,URI="${PLACEHOLDER}"`;
export const RENDITIONS = Object.freeze(["master_1080p.m3u8", "master_720p.m3u8", "master_360p.m3u8"] as const);

export type FixtureName = "master.m3u8" | (typeof RENDITIONS)[number];

export const readPlaylist = (name: FixtureName): string => readFileSync(join(__dirname, "playlists", name), "utf8");

/** Playlist text with each line ending in LF. */
export const playlist = (...lines: readonly string[]): string => lines.map((line) => `${line}\n`).join("");

export const toCrlf = (text: string): string => text.split("\n").join("\r\n");

/** A variant: its EXT-X-STREAM-INF tag, then its URI line. */
export const variant = (uri: string): readonly string[] => ["#EXT-X-STREAM-INF:BANDWIDTH=936800,RESOLUTION=640x360", uri];

/** A master playlist: #EXTM3U and a version line (lines 1 and 2), then the given lines from line 3. */
export const masterPlaylist = (...lines: readonly string[]): string => playlist("#EXTM3U", "#EXT-X-VERSION:3", ...lines);

/** A segment: its EXTINF tag, then its URI line. */
export const segment = (uri: string): readonly string[] => ["#EXTINF:6.00000,", uri];

const MEDIA_HEAD = Object.freeze([
  "#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:6", "#EXT-X-MEDIA-SEQUENCE:1", "#EXT-X-PLAYLIST-TYPE:VOD",
]);

/** A media playlist: the fixtures' five header lines, the key lines (from line 6), the body, then EXT-X-ENDLIST. */
export const mediaPlaylist = (body: readonly string[], keyLines: readonly string[] = [KEY_LINE]): string =>
  playlist(...MEDIA_HEAD, ...keyLines, ...body, "#EXT-X-ENDLIST");

export type Problem = { readonly reason: string; readonly line: number | null };

const problem = (error: unknown): Problem | undefined =>
  error instanceof PlaylistError ? { reason: error.reason, line: error.line } : undefined;

/** The reason and line of the PlaylistError a call throws; undefined when it throws anything else, or nothing. */
export const problemOf = (call: () => unknown): Problem | undefined => problem(thrownBy(call));

/** The same for an async call: the reason and line of the PlaylistError it rejects with. */
export async function rejectionProblem(call: () => Promise<unknown>): Promise<Problem | undefined> {
  try {
    await call();
  } catch (error) {
    return problem(error);
  }
  return undefined;
}

/** URIs refused wherever a playlist names one, each with the reason it is refused. */
export const REFUSED_URIS: readonly (readonly [string, string])[] = Object.freeze([
  ["https://evil.example/x.m3u8", "absolute_uri"],
  ["HTTPS://evil.example/x.m3u8", "absolute_uri"],
  ["s3://test-delivery/x.m3u8", "absolute_uri"],
  ["data:application/vnd.apple.mpegurl;base64,I0VYVE0zVQ==", "absolute_uri"],
  ["/dev-test/assets/x.m3u8", "rooted_uri"],
  ["//evil.example/x.m3u8", "rooted_uri"],
  ["x.m3u8?v=1", "query_or_fragment"],
  ["x.m3u8#t=1", "query_or_fragment"],
  ["sub\\x.m3u8", "backslash"],
  ["%2e%2e/x.m3u8", "encoded_dot"],
  ["%2E%2E/x.m3u8", "encoded_dot"],
  ["x%2em3u8", "encoded_dot"],
  ["../../../x.m3u8", "outside_render"],
  [`../../${OTHER_RENDER_ID}/hls/x.m3u8`, "outside_render"],
  ["../x.m3u8", "dot_dot"],
  ["x..m3u8", "dot_dot"],
  ["sub/x.m3u8", "bad_uri"],
  ["./x.m3u8", "bad_uri"],
  [" x.m3u8", "bad_uri"],
  ["x.m3u8 ", "bad_uri"],
  // A URL parser drops the space and reads a host; the second host would make it throw.
  [" //evil.example/x.m3u8", "bad_uri"],
  [" //[::1/x.m3u8", "bad_uri"],
  ["x y.m3u8", "bad_uri"],
  ["%41.m3u8", "bad_uri"],
]);

// What the playback routes hand out and check (plan task 2.9; build 2.9, amendments 2, 3 and 5):
// the URLs of a token's playlists and key and of a lesson's poster, the version and edit values a
// session carries (E1 added edit), whether the live video is still the one a token was issued for,
// and which poster key may be signed.
import type { LiveMedia } from "@/lib/server/media/lesson-media";
import {
  MASTER_PLAYLIST, isPlaylistName, keyPath, mediaEdit, mediaVersion, playlistPath, posterPath, servedPosterKey, servesGrant,
} from "@/lib/server/media/playback-links";
import type { PlaybackClaims } from "@/lib/server/media/playback-token";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { isRefusalOf, loose, thrownBy } from "./fixtures/errors";
import { ASSET_ID, OTHER_RENDER_ID, RENDER_ID, RENDER_PREFIX } from "./fixtures/hls-playlists";

const TOKEN = "eyJ2IjoxfQ.c2lnbmF0dXJlLWJ5dGVz_-";
const OTHER_ASSET_ID = "5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e";
const LESSON = "intro-course-lesson-1";

const live = (changes: Partial<LiveMedia> = {}): LiveMedia => ({
  assetId: ASSET_ID,
  renderId: RENDER_ID,
  masterPlaylist: "#EXTM3U\n",
  mediaPlaylists: {},
  renditions: [],
  contentKeyWrapped: new Uint8Array(45),
  posterKey: `${RENDER_PREFIX}posters/poster.0000000.jpg`,
  ...changes,
});

const claims = (changes: Partial<PlaybackClaims> = {}): PlaybackClaims => ({
  v: 1, userId: 60, lessonId: LESSON, assetId: ASSET_ID, renderId: RENDER_ID, exp: 1_800_000_000_000, ...changes,
});

describe("isPlaylistName", () => {
  it.each([MASTER_PLAYLIST, "master_720p.m3u8", "master_1080p.m3u8", "a.m3u8"])("takes %s", (name) => {
    expect(isPlaylistName(name)).toBe(true);
  });

  it.each([
    "key", "master.ts", "master.M3U8", ".m3u8", "../master.m3u8", "a/master.m3u8", "%2e%2e.m3u8", " master.m3u8", "",
    `${"a".repeat(251)}.m3u8`, 5, null,
  ])("refuses %p", (name) => {
    expect(isPlaylistName(name)).toBe(false);
  });

  it("names the master playlist master.m3u8", () => {
    expect(MASTER_PLAYLIST).toBe("master.m3u8");
  });
});

describe("the URLs a token's playback uses", () => {
  it("puts a playlist under the token", () => {
    expect(playlistPath(TOKEN, "master_720p.m3u8")).toBe(`/api/media/play/${TOKEN}/master_720p.m3u8`);
  });

  it("puts the key under the token, with the trailing slash the app's routes use", () => {
    expect(keyPath(TOKEN)).toBe(`/api/media/play/${TOKEN}/key/`);
  });

  it.each(["", "abc", "a.b.c", "a/b.c", "a.b?c", "a.b c", `${"a".repeat(1024)}.b`, 7])("refuses the token %p", (token) => {
    expect(isRefusalOf(thrownBy(() => playlistPath(loose<string>(token), MASTER_PLAYLIST)), "token")).toBe(true);
    expect(isRefusalOf(thrownBy(() => keyPath(loose<string>(token))), "token")).toBe(true);
  });

  it("refuses a playlist name that is not one", () => {
    expect(isRefusalOf(thrownBy(() => playlistPath(TOKEN, "../key")), "name")).toBe(true);
  });
});

describe("posterPath", () => {
  it("is the lesson's poster route, with its trailing slash", () => {
    expect(posterPath(LESSON)).toBe(`/api/media/lessons/${LESSON}/poster/`);
  });

  it.each(["", "a/b", "../x", 5])("refuses the lesson id %p", (lessonId) => {
    expect(isRefusalOf(thrownBy(() => posterPath(loose<string>(lessonId))), "lessonId")).toBe(true);
  });
});

describe("mediaVersion", () => {
  it("is a short hash: 16 lowercase hex digits", () => {
    expect(mediaVersion(ASSET_ID)).toMatch(/^[0-9a-f]{16}$/);
  });

  it("stays the same for the same asset, so an edit (a new render) keeps it", () => {
    expect(mediaVersion(ASSET_ID)).toBe(mediaVersion(ASSET_ID));
  });

  it("changes when another asset goes live", () => {
    expect(mediaVersion(OTHER_ASSET_ID)).not.toBe(mediaVersion(ASSET_ID));
  });

  it("never shows the asset id or a piece of it", () => {
    const version = mediaVersion(ASSET_ID);
    const pieces = ASSET_ID.split("-").filter((piece) => piece.length >= 4);
    expect(pieces.some((piece) => version.includes(piece))).toBe(false);
  });

  it.each(["", "not-a-uuid", ASSET_ID.toUpperCase(), null])("refuses the asset id %p", (assetId) => {
    expect(isRefusalOf(thrownBy(() => mediaVersion(loose<string>(assetId))), "assetId")).toBe(true);
  });
});

// E1's per-edit value: the player tells an edit from a renewal by it, since the version stays.
describe("mediaEdit", () => {
  it("is a short hash: 16 lowercase hex digits", () => {
    expect(mediaEdit(RENDER_ID)).toMatch(/^[0-9a-f]{16}$/);
  });

  // The agreed value, worked out once apart from this code (Python's hashlib).
  it("is the first 16 hex digits of sha256(\"media-edit:\" + renderId), never the version's hash", () => {
    expect(mediaEdit(RENDER_ID)).toBe("27fb3e42f162cf99");
    expect(mediaEdit(RENDER_ID)).not.toBe(mediaVersion(RENDER_ID));
  });

  it("stays the same for the same render, so a renewed session keeps it", () => {
    expect(mediaEdit(RENDER_ID)).toBe(mediaEdit(RENDER_ID));
  });

  it("changes when an edit makes another render live", () => {
    expect(mediaEdit(OTHER_RENDER_ID)).not.toBe(mediaEdit(RENDER_ID));
  });

  it("never shows the render id or a piece of it", () => {
    const edit = mediaEdit(RENDER_ID);
    const pieces = RENDER_ID.split("-").filter((piece) => piece.length >= 4);
    expect(pieces.some((piece) => edit.includes(piece))).toBe(false);
  });

  it.each(["", "not-a-uuid", RENDER_ID.toUpperCase(), null])("refuses the render id %p", (renderId) => {
    expect(isRefusalOf(thrownBy(() => mediaEdit(loose<string>(renderId))), "renderId")).toBe(true);
  });
});

describe("servesGrant", () => {
  it("is true while the lesson's live video is the asset and render the token was issued for", () => {
    expect(servesGrant(live(), claims())).toBe(true);
  });

  it("is false when the lesson has no live video: detached, deleted or never ready", () => {
    expect(servesGrant(null, claims())).toBe(false);
  });

  it("is false when another asset replaced it", () => {
    expect(servesGrant(live({ assetId: OTHER_ASSET_ID }), claims())).toBe(false);
  });

  it("is false when an edit made another render current", () => {
    expect(servesGrant(live({ renderId: OTHER_RENDER_ID }), claims())).toBe(false);
  });

  it.each([
    ["live", "live", claims()],
    ["claims", live(), null],
    ["claims", live(), "token"],
  ])("refuses a bad %s", (field, given, grant) => {
    const call = () => servesGrant(loose<LiveMedia | null>(given), loose<PlaybackClaims>(grant));
    expect(isRefusalOf(thrownBy(call), field)).toBe(true);
  });
});

describe("servedPosterKey", () => {
  it("gives the live render's poster: one file in its posters/ folder", () => {
    expect(servedPosterKey(TEST_MEDIA_CONFIG, live())).toBe(`${RENDER_PREFIX}posters/poster.0000000.jpg`);
  });

  it("gives null when the render has no poster", () => {
    expect(servedPosterKey(TEST_MEDIA_CONFIG, live({ posterKey: null }))).toBeNull();
  });

  it.each([
    ["another render's poster", `dev-test/assets/${ASSET_ID}/renders/${OTHER_RENDER_ID}/posters/poster.0000000.jpg`],
    ["a file outside posters/", `${RENDER_PREFIX}hls/master_720p_00001.ts`],
    ["a file in a folder inside posters/", `${RENDER_PREFIX}posters/a/poster.jpg`],
    ["a name with two dots in a row", `${RENDER_PREFIX}posters/poster..jpg`],
    ["the posters/ folder itself", `${RENDER_PREFIX}posters/`],
    ["another prefix's poster", `prod/assets/${ASSET_ID}/renders/${RENDER_ID}/posters/poster.jpg`],
  ])("gives null for %s, which the poster route must not sign", (_, posterKey) => {
    expect(servedPosterKey(TEST_MEDIA_CONFIG, live({ posterKey }))).toBeNull();
  });

  it("refuses a live video that is not one", () => {
    expect(isRefusalOf(thrownBy(() => servedPosterKey(TEST_MEDIA_CONFIG, loose<LiveMedia>(null))), "live")).toBe(true);
  });
});

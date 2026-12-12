// What the playback routes hand out and check (plan task 2.9; build 2.9, amendments 2, 3 and 5):
// the URLs of a token's playlists and key, of a lesson's poster and of its caption tracks, the
// version, edit and caption version values a session carries (E1 added edit, task 5.1c the
// captions), whether the live video is still the one a token was issued for, and which poster key
// may be signed.
import type { LiveMedia } from "@/lib/server/media/lesson-media";
import {
  MASTER_PLAYLIST, captionLabel, captionPath, captionVersion, isPlaylistName, keyPath, mediaEdit, mediaVersion, playlistPath, posterPath,
  servedPosterKey, servesGrant,
} from "@/lib/server/media/playback-links";
import type { PlaybackClaims } from "@/lib/server/media/playback-token";
import { CAPTION_FILE, OLD_CAPTION_FILE } from "./fixtures/captions";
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
  edited: false,
  kept: null,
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

// Task 5.1c: a caption track's ?v=, so the browser loads new cues for a new file or another render.
describe("captionVersion", () => {
  // The agreed values, worked out once apart from this code (Python's hashlib), as mediaEdit's was.
  it("is the first 16 hex digits of sha256(\"media-caption:\" + fileId + \":\" + renderId)", () => {
    expect(captionVersion(CAPTION_FILE, RENDER_ID)).toBe("485a6aa404ad2be0");
  });

  it("changes with a new file, and with another render of the same video", () => {
    expect(captionVersion(OLD_CAPTION_FILE, RENDER_ID)).toBe("75e1d40d9d7dae8b");
    expect(captionVersion(CAPTION_FILE, OTHER_RENDER_ID)).toBe("0b7415d67eb0cf4d");
  });

  it("takes the file's id first, and is neither the version's nor the edit's hash", () => {
    const version = captionVersion(CAPTION_FILE, RENDER_ID);
    expect(captionVersion(RENDER_ID, CAPTION_FILE)).not.toBe(version);
    expect([mediaVersion(CAPTION_FILE), mediaEdit(RENDER_ID)]).not.toContain(version);
  });

  it("never shows either id or a piece of it", () => {
    const version = captionVersion(CAPTION_FILE, RENDER_ID);
    const pieces = [...CAPTION_FILE.split("-"), ...RENDER_ID.split("-")].filter((piece) => piece.length >= 4);
    expect(pieces.some((piece) => version.includes(piece))).toBe(false);
  });

  it.each(["", "not-a-uuid", CAPTION_FILE.toUpperCase(), null])("refuses the file id %p", (fileId) => {
    expect(isRefusalOf(thrownBy(() => captionVersion(loose<string>(fileId), RENDER_ID)), "fileId")).toBe(true);
  });

  it.each(["", "not-a-uuid", RENDER_ID.toUpperCase(), null])("refuses the render id %p", (renderId) => {
    expect(isRefusalOf(thrownBy(() => captionVersion(CAPTION_FILE, loose<string>(renderId))), "renderId")).toBe(true);
  });
});

describe("captionPath", () => {
  const VERSION = "485a6aa404ad2be0";

  it("is the lesson's caption route for the language, with the trailing slash the app's routes use, then the version", () => {
    expect(captionPath(LESSON, "en", VERSION)).toBe(`/api/media/lessons/${LESSON}/captions/en/?v=${VERSION}`);
  });

  it.each(["pt-BR", "zh-Hant-TW", "es-419", "fil"])("takes the language %s as it is", (language) => {
    expect(captionPath(LESSON, language, VERSION)).toBe(`/api/media/lessons/${LESSON}/captions/${language}/?v=${VERSION}`);
  });

  it.each(["", "a/b", "../x", 5])("refuses the lesson id %p", (lessonId) => {
    expect(isRefusalOf(thrownBy(() => captionPath(loose<string>(lessonId), "en", VERSION)), "lessonId")).toBe(true);
  });

  it.each(["", "EN", "en-us", "en_US", "en/../x", "en?v=1", null])("refuses the language %p", (language) => {
    expect(isRefusalOf(thrownBy(() => captionPath(LESSON, loose<string>(language), VERSION)), "language")).toBe(true);
  });

  it.each(["", VERSION.slice(1), `${VERSION}0`, VERSION.toUpperCase(), `${VERSION.slice(1)}g`, `${VERSION}&x=1`, null, 5])(
    "refuses the version %p",
    (version) => {
      expect(isRefusalOf(thrownBy(() => captionPath(LESSON, "en", loose<string>(version))), "version")).toBe(true);
    },
  );
});

// FB-LANGS C4 (design 3.8, decision 13): the name a session lists for a track. A machine translation's own file
// (class 1) gains " (translated)" while the whole stays within the 40 characters media_captions.label and the
// player count, by code point (playback-session.ts's isCaptionLabel), so the player never drops the list.
describe("captionLabel", () => {
  // Spanish's own name, its one letter outside ASCII built here, so this file stays plain ASCII.
  const ESPANOL = `Espa${String.fromCodePoint(0xf1)}ol`;
  const EMOJI = String.fromCodePoint(0x1f600);

  it("adds ' (translated)' to a machine translation's own file's name: 20 characters for Spanish", () => {
    expect(captionLabel(ESPANOL, true)).toBe(`${ESPANOL} (translated)`);
    expect(Array.from(captionLabel(ESPANOL, true))).toHaveLength(20);
  });

  it("keeps any other file's name as stored", () => {
    expect([captionLabel(ESPANOL, false), captionLabel("English", false), captionLabel(`a${EMOJI}`, false)]).toEqual([ESPANOL, "English", `a${EMOJI}`]);
  });

  // 27 + 13 = 40. The emoji is one character and two UTF-16 units: the mark counts characters, as the player does.
  it("marks a name whose mark ends at exactly 40 characters, counting a character outside the BMP once", () => {
    expect(captionLabel("a".repeat(27), true)).toBe(`${"a".repeat(27)} (translated)`);
    const astral = `${"a".repeat(26)}${EMOJI}`;
    expect(captionLabel(astral, true)).toBe(`${astral} (translated)`);
    expect([Array.from(captionLabel(astral, true)).length, captionLabel(astral, true).length]).toEqual([40, 41]);
  });

  it.each([28, 39, 40])("keeps a machine translation's %i-character name as stored, since the mark would take it past 40", (length) => {
    const name = "a".repeat(length);
    expect(captionLabel(name, true)).toBe(name);
    expect(captionLabel(`${"a".repeat(length - 1)}${EMOJI}`, true)).toBe(`${"a".repeat(length - 1)}${EMOJI}`);
  });

  it.each(["", " English", "English ", "Eng  lish", "a".repeat(41), null, 5])("refuses the name %p, which no listed file holds", (label) => {
    expect(isRefusalOf(thrownBy(() => captionLabel(loose<string>(label), true)), "label")).toBe(true);
  });

  it.each(["true", 1, null, undefined])("refuses %p for whether the file is a machine translation's own", (machine) => {
    expect(isRefusalOf(thrownBy(() => captionLabel(ESPANOL, loose<boolean>(machine))), "machine")).toBe(true);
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

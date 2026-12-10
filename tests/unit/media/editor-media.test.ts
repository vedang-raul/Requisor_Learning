// The editor's read of a lesson's live video (plan task E2b): the asset, the render learners play
// with its kept parts when it is an edit's and the editor's state stored beside them (PTb), which
// reads as none when readEditorState refuses it, and the asset's full-length copy, which is its oldest
// complete transcode. Only the copy's lowest rendition leaves the module. servesEditorGrant says
// whether an editor's token still names that copy, and never asks which render learners play.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { EDITOR_PLAYLIST, getEditorMedia, servesEditorGrant, type EditorMedia } from "@/lib/server/media/editor-media";
import type { EditorClaims, PlaybackClaims } from "@/lib/server/media/playback-token";
import { E1_STATE } from "../video/fixtures/editor-frames";
import { isRefusalOf, loose, thrownBy } from "./fixtures/errors";
import { ROOT, SRC, loadsFrom } from "./fixtures/module-graph";
import {
  LESSON, LIVE_ASSET, OLD_ASSET, OTHER_RENDER, RENDER, fakeClient, fold, poolAnswers, poolQuery, rejectionOf, resetPool, type Row,
} from "./fixtures/repository";

const SERVER_MEDIA = join(SRC, "lib", "server", "media");
const AWS_PACKAGE = /^(?:@aws-sdk\/|@smithy\/|aws-sdk$)/;

// Step 3's statement, written out whole: the fake client folds whitespace, so any change to it shows.
const EDITOR = [
  "SELECT a.id AS asset_id, cr.id AS current_render_id, cr.kind AS current_kind, cr.edit AS current_edit,",
  "cp.id AS copy_render_id, cp.media_playlists AS copy_media_playlists, cp.content_key_wrapped AS copy_content_key_wrapped,",
  "cp.duration_ms AS copy_duration_ms",
  "FROM course_lessons l JOIN courses c ON c.slug = l.course_slug",
  "JOIN lesson_media lm ON lm.lesson_id = l.id AND lm.course_slug = l.course_slug",
  "JOIN media_assets a ON a.id = lm.asset_id",
  "JOIN media_renders cr ON cr.id = a.current_render_id AND cr.asset_id = a.id",
  "LEFT JOIN LATERAL (SELECT id, media_playlists, content_key_wrapped, duration_ms FROM media_renders",
  "WHERE asset_id = a.id AND kind = 'transcode' AND status = 'complete' ORDER BY created_at, id LIMIT 1) cp ON TRUE",
  "WHERE l.id = $1 AND a.status = 'ready' AND a.deleted_at IS NULL AND cr.status = 'complete'",
  "AND a.university_id IS NOT DISTINCT FROM c.university_id",
].join(" ");
const MEDIA_KEY = "cp.id AS copy_render_id";

// Two rendition texts, each with its own marker, so a test can tell which one came out.
const HIGH = "#EXTM3U\n#EXT-X-VERSION:3\n#marker-of-the-1080p-rendition\n";
const LOW = "#EXTM3U\n#EXT-X-VERSION:3\n#marker-of-the-360p-rendition\n";
const SPANS = [{ startMs: 0, endMs: 20_000 }, { startMs: 30_000, endMs: 71_900 }];
const SEVENS = (): Buffer => Buffer.alloc(45, 7);

// An edited video: learners play OTHER_RENDER, an edit's, while the copy is RENDER.
const row = (changes: Row = {}): Row => ({
  asset_id: LIVE_ASSET,
  current_render_id: OTHER_RENDER,
  current_kind: "edit",
  current_edit: { kept: SPANS },
  copy_render_id: RENDER,
  copy_media_playlists: { "master_1080p.m3u8": HIGH, "master_360p.m3u8": LOW },
  copy_content_key_wrapped: SEVENS(),
  copy_duration_ms: 71_900,
  ...changes,
});
const NO_COPY: Row = { copy_render_id: null, copy_media_playlists: null, copy_content_key_wrapped: null, copy_duration_ms: null };
const UNEDITED: Row = { current_kind: "transcode", current_edit: null };

const clientWith = (rows: readonly Row[]) => fakeClient([[MEDIA_KEY, rows]]);
const read = (stored: Row) => getEditorMedia(LESSON, clientWith([stored]));

beforeEach(() => resetPool());

describe("getEditorMedia", () => {
  it("reads the lesson's live video, the render learners play and the full-length copy in one statement, through the client it is given", async () => {
    const stored = row();
    const client = clientWith([stored]);
    const media = await getEditorMedia(LESSON, client);
    expect(client.calls).toEqual([{ sql: EDITOR, params: [LESSON] }]);
    expect(media).toEqual({
      assetId: LIVE_ASSET,
      currentRenderId: OTHER_RENDER,
      kept: SPANS,
      // An edit made before the editor's state was stored beside its kept parts.
      editor: null,
      copy: { renderId: RENDER, playlist: LOW, contentKeyWrapped: Uint8Array.from(SEVENS()), durationMs: 71_900 },
    });
    // A copy of the stored key, so pg's buffer is never shared.
    expect(media?.copy?.contentKeyWrapped).not.toBe(stored.copy_content_key_wrapped);
    expect(Object.isFrozen(media)).toBe(true);
    expect(Object.isFrozen(media?.kept)).toBe(true);
    expect(Object.isFrozen(media?.copy)).toBe(true);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("takes only a ready, undeleted asset of the course's university that the lesson has live, on a current, complete render", async () => {
    const client = clientWith([]);
    await getEditorMedia(LESSON, client);
    const [{ sql }] = client.calls;
    for (const rule of [
      "a.status = 'ready'", "a.deleted_at IS NULL", "cr.status = 'complete'", "cr.id = a.current_render_id AND cr.asset_id = a.id",
      "a.university_id IS NOT DISTINCT FROM c.university_id", "lm.course_slug = l.course_slug", "a.id = lm.asset_id",
    ]) {
      expect(sql).toContain(rule);
    }
    expect(sql).not.toContain("pending_asset_id");
  });

  it("takes the copy by the rule the edit's first length uses: the asset's oldest complete transcode", () => {
    const rule = "AND kind = 'transcode' AND status = 'complete' ORDER BY created_at, id LIMIT 1";
    expect(EDITOR).toContain(rule);
    expect(fold(readFileSync(join(SERVER_MEDIA, "render-edit.ts"), "utf8"))).toContain(rule);
  });

  it("gives null when the lesson has no playable live video", async () => {
    await expect(getEditorMedia(LESSON, clientWith([]))).resolves.toBeNull();
  });

  it("gives the live version's kept parts when its render is an edit's, and null for a first version", async () => {
    expect((await read(row()))?.kept).toEqual(SPANS);
    expect((await read(row(UNEDITED)))?.kept).toBeNull();
    const firstVersion = await read(row({ ...UNEDITED, current_render_id: RENDER }));
    expect(firstVersion?.kept).toBeNull();
    expect(firstVersion?.currentRenderId).toBe(RENDER);
    expect(firstVersion?.copy?.renderId).toBe(RENDER);
  });

  it("EM1 gives the live version's stored editor state", async () => {
    const media = await read(row({ current_edit: { kept: SPANS, editor: E1_STATE } }));
    expect([media?.editor, media?.kept]).toEqual([E1_STATE, SPANS]);
  });

  it("EM2 editor null for a video never edited and for an edit made before the state was kept", async () => {
    const unedited = await read(row(UNEDITED));
    expect([unedited?.editor, unedited?.kept]).toEqual([null, null]);
    const keptOnly = await read(row());
    expect([keptOnly?.editor, keptOnly?.kept]).toEqual([null, SPANS]);
  });

  it("EM3 a stored state readEditorState refuses reads as none, not a damaged row; the kind decides", async () => {
    const refused = await read(row({ current_edit: { kept: SPANS, editor: { v: 2 } } }));
    expect([refused?.editor, refused?.kept]).toEqual([null, SPANS]);
    // A transcode's edit column is never read, whatever it holds.
    const transcode = await read(row({ current_kind: "transcode", current_edit: { kept: SPANS, editor: E1_STATE } }));
    expect([transcode?.editor, transcode?.kept]).toEqual([null, null]);
    // A damaged kept list is still a damaged row, and a state beside it changes nothing.
    for (const currentEdit of [{ kept: [] }, { kept: [], editor: E1_STATE }]) {
      expect(isRefusalOf(await rejectionOf(() => read(row({ current_edit: currentEdit }))), "current_edit")).toBe(true);
    }
  });

  it("EM4 the state comes out frozen and copied", async () => {
    // A plain copy, as pg parses the stored JSON, so freezing it is the reader's.
    const stored = JSON.parse(JSON.stringify(E1_STATE)) as unknown;
    const media = await read(row({ current_edit: { kept: SPANS, editor: stored } }));
    expect(media?.editor).toEqual(E1_STATE);
    expect([Object.isFrozen(media?.editor), media?.editor === stored]).toEqual([true, false]);
  });

  it("hands on the copy's lowest rendition alone, never another playlist's text", async () => {
    const shown = JSON.stringify(await read(row()));
    expect(EDITOR_PLAYLIST).toBe("master_360p.m3u8");
    expect(shown).toContain("marker-of-the-360p-rendition");
    expect(shown).not.toContain("marker-of-the-1080p-rendition");
  });

  it.each<readonly [string, Row]>([
    ["the asset has no complete transcode", NO_COPY],
    ["the copy has no lowest rendition", { copy_media_playlists: { "master_1080p.m3u8": HIGH } }],
    ["the copy's length was never stored", { copy_duration_ms: null }],
    ["the copy's length is 0", { copy_duration_ms: 0 }],
  ])("has no copy when %s", async (_label, changes) => {
    const media = await read(row(changes));
    expect(media?.copy).toBeNull();
    expect([media?.assetId, media?.currentRenderId, media?.kept]).toEqual([LIVE_ASSET, OTHER_RENDER, SPANS]);
  });

  it.each<readonly [string, Row]>([
    ["asset_id", { asset_id: null }],
    ["current_render_id", { current_render_id: "x" }],
    ["current_kind", { current_kind: "video" }],
    ["current_kind", { current_kind: "EDIT" }],
    ["current_kind", { current_kind: null }],
    ["current_edit", { current_edit: null }],
    ["current_edit", { current_edit: { kept: [] } }],
    ["current_edit", { current_edit: SPANS }],
    ["current_edit", { current_edit: { kept: [{ startMs: 0, endMs: 100 }] } }],
    ["copy_render_id", { copy_render_id: "x" }],
    ["copy_media_playlists", { copy_media_playlists: null }],
    ["copy_media_playlists", { copy_media_playlists: [LOW] }],
    ["copy_media_playlists", { copy_media_playlists: { "master_360p.m3u8": 7 } }],
    ["copy_media_playlists", { copy_media_playlists: { "master_360p.m3u8": "" } }],
    ["copy_content_key_wrapped", { copy_content_key_wrapped: Buffer.alloc(44, 7) }],
    ["copy_content_key_wrapped", { copy_content_key_wrapped: SEVENS().toString("hex") }],
    ["copy_duration_ms", { copy_duration_ms: "x" }],
    ["copy_duration_ms", { copy_duration_ms: -1 }],
  ])("refuses a damaged %s", async (column, changes) => {
    expect(isRefusalOf(await rejectionOf(() => read(row(changes))), column)).toBe(true);
  });

  it("uses the shared pool's query when given no client, and refuses a bad lesson id and a bad client before any query", async () => {
    const pool = poolAnswers([[MEDIA_KEY, [row()]]]);
    expect((await getEditorMedia(LESSON))?.assetId).toBe(LIVE_ASSET);
    expect(pool.calls).toEqual([{ sql: EDITOR, params: [LESSON] }]);
    poolQuery.mockClear();
    const client = clientWith([row()]);
    expect(isRefusalOf(await rejectionOf(() => getEditorMedia("ab", client)), "lessonId")).toBe(true);
    expect(isRefusalOf(await rejectionOf(() => getEditorMedia(LESSON, loose({}))), "client")).toBe(true);
    expect(client.query).not.toHaveBeenCalled();
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("loads no AWS SDK package and not clients.ts, directly or through its imports", () => {
    const { files, packages } = loadsFrom(join(SERVER_MEDIA, "editor-media.ts"));
    expect(files.length).toBeGreaterThan(1);
    expect(packages.filter((specifier) => AWS_PACKAGE.test(specifier))).toEqual([]);
    expect(files.map((file) => relative(ROOT, file))).not.toContain(relative(ROOT, join(SERVER_MEDIA, "clients.ts")));
  });
});

describe("servesEditorGrant", () => {
  const COPY = Object.freeze({ renderId: RENDER, playlist: LOW, contentKeyWrapped: Uint8Array.from(SEVENS()), durationMs: 71_900 });
  const media = (changes: Partial<EditorMedia> = {}): EditorMedia =>
    ({ assetId: LIVE_ASSET, currentRenderId: OTHER_RENDER, kept: SPANS, editor: null, copy: COPY, ...changes });
  const CLAIMS = loose<EditorClaims>({ v: 1, userId: 7, lessonId: LESSON, assetId: LIVE_ASSET, renderId: RENDER, exp: Date.UTC(2026, 10, 20, 12, 10) });

  it("gives the copy while the lesson's live video is the token's asset and its copy the token's render", () => {
    expect(servesEditorGrant(media(), CLAIMS)).toBe(COPY);
  });

  it.each<readonly [string, EditorMedia | null]>([
    ["the lesson has no live video", null],
    ["another asset replaced it", media({ assetId: OLD_ASSET })],
    ["the asset has no copy", media({ copy: null })],
    ["the copy is another render", media({ copy: { ...COPY, renderId: OTHER_RENDER } })],
  ])("gives null when %s", (_label, live) => {
    expect(servesEditorGrant(live, CLAIMS)).toBeNull();
  });

  it("does not ask which render learners play, so an edit going live leaves an editor's token good", () => {
    expect(servesEditorGrant(media({ currentRenderId: RENDER }), CLAIMS)).toBe(COPY);
    expect(servesEditorGrant(media({ currentRenderId: OTHER_RENDER }), CLAIMS)).toBe(COPY);
    expect(servesEditorGrant(media({ currentRenderId: "5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e" }), CLAIMS)).toBe(COPY);
  });

  it.each<readonly [string, () => unknown]>([
    ["media", () => servesEditorGrant(loose("media"), CLAIMS)],
    ["claims", () => servesEditorGrant(media(), loose(null))],
    ["claims", () => servesEditorGrant(media(), loose("claims"))],
  ])("refuses a bad %s", (field, call) => {
    expect(isRefusalOf(thrownBy(call), field)).toBe(true);
  });

  // Types only, on the pattern of hls-controller.test.ts: Jest transpiles without type checks, so this
  // case cannot fail under Jest. npx tsc --noEmit -p . is the check, and fails with TS2578 if the mark
  // on EditorClaims goes.
  it("takes only an editor token's claims, never a watching token's (checked by tsc)", () => {
    const watching: PlaybackClaims = { v: 1, userId: 7, lessonId: LESSON, assetId: LIVE_ASSET, renderId: RENDER, exp: 1 };
    // @ts-expect-error a watching token's claims are not an editor's
    expect(servesEditorGrant(null, watching)).toBeNull();
  });
});

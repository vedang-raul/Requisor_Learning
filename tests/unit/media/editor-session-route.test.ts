// GET /api/media/assets/<assetId>/editor/ (plan task E2b): an editing session on a lesson's live
// video, for whoever may manage the video and still upload for its lesson. It answers the 360p
// rendition of the video's full-length copy under an editor's token, the original's length, and the
// kept parts and the editor's stored state (PTb) of the version learners see now. The gates are the
// renders route's, in its order, and so are the refusals' words. It signs nothing and loads no AWS
// client.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";
import { getServerSession } from "next-auth/next";
import { GET, runtime } from "@/app/api/media/assets/[assetId]/editor/route";
import { readEditorSession } from "@/lib/player/editor-session";
import type { Who } from "@/lib/server/media/authorization";
import { verifyEditorToken, verifyPlaybackToken } from "@/lib/server/media/playback-token";
import { resetMediaSettingsForTests } from "@/lib/server/media/settings";
import {
  DELETED_AT, assetRow, colleague, courseRow, learner, otherAdmin, owner, removedOwner, superAdmin, uniAdmin,
} from "./fixtures/authorization";
import {
  EDITOR_SQL, EDITOR_STATE, KEPT, KEPT_ONLY, NO_COPY, UNEDITED, answerEditorPool, editorRow, type EditorPoolSetup,
} from "./fixtures/editor";
import { ASSET_ID, RENDER_ID } from "./fixtures/hls-playlists";
import { SRC } from "./fixtures/module-graph";
import { runtimeReferences } from "./fixtures/module-references";
import {
  EDIT_RENDER_ID, LESSON, MEDIA_PLAYLISTS, REPLACEMENT_ASSET_ID, SQL, captureConsole, currentSettings, getRequest, signIn,
  useRouteEnvironment,
} from "./fixtures/playback";
import { callWith, firstIndex, poolQuery, ran, resetPool, type FakeClient } from "./fixtures/repository";
import { isolateAwsEnvironment } from "./fixtures/s3";
import { restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";
import { accountKey } from "./fixtures/upload-routes";

isolateAwsEnvironment();
restoreSettingsVariables();
useRouteEnvironment();
const output = captureConsole();

beforeEach(() => {
  resetPool();
  (getServerSession as jest.Mock).mockReset();
  signIn(owner);
});

afterEach(() => jest.restoreAllMocks());

const NO_STORE = "private, no-store";
const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);
const API_MEDIA = join(SRC, "app", "api", "media");
const ROUTE_FILE = join(API_MEDIA, "assets", "[assetId]", "editor", "route.ts");
const RENDERS_FILE = join(API_MEDIA, "assets", "[assetId]", "renders", "route.ts");
const SRC_PATTERN = /^\/api\/media\/play\/([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\/master_360p\.m3u8$/;
const NOT_READY = { error: "This video can't be edited right now.", code: "edit_not_available" };

const open = (assetId: string = ASSET_ID, host?: string): Promise<Response> =>
  GET(getRequest(`/api/media/assets/${assetId}/editor/`, host), { params: Promise.resolve({ assetId }) });
const answerOf = async (response: Response): Promise<readonly unknown[]> =>
  [response.status, response.headers.get("Cache-Control"), await response.json()];
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);
const at = (now: number): void => {
  jest.spyOn(Date, "now").mockReturnValue(now);
};

// The settings are kept once read, so a test that changes them reads afresh.
const switchSettings = (changes: Record<string, string>): void => {
  resetMediaSettingsForTests();
  useSettingsInProcessEnv(changes);
};

/** The token inside a session's src. */
function tokenOf(src: unknown): string {
  const match = typeof src === "string" ? SRC_PATTERN.exec(src) : null;
  if (match === null) throw new Error("the src is not the copy's 360p playlist under a token");
  return match[1];
}

type Session = { readonly src: string; readonly [field: string]: unknown };
const sessionOf = async (response: Response): Promise<Session> => (await response.json()) as Session;

// S6's six setups, each one step further through the gates, with the answer each gives and what ran.
type Refused = readonly [label: string, setup: EditorPoolSetup, answer: readonly unknown[], check: (pool: FakeClient) => void];
const REFUSED: readonly Refused[] = [
  ["no such video", { asset: null }, [404, NO_STORE, { error: "No such video." }], (pool) => {
    expect(callWith(pool, EDITOR_SQL.ownsAsset).params).toEqual([ASSET_ID]);
    expect(ran(pool, SQL.limit)).toBe(false);
  }],
  ["over the limit", { limited: true }, [429], (pool) => {
    expect(firstIndex(pool, EDITOR_SQL.ownsAsset)).toBeLessThan(firstIndex(pool, SQL.limit));
    expect(ran(pool, EDITOR_SQL.renderLesson)).toBe(false);
  }],
  ["no lesson has the video", { lesson: null },
    [409, NO_STORE, { error: "This video was replaced or removed from its lesson.", code: "not_pending" }], (pool) => {
      expect(firstIndex(pool, SQL.limit)).toBeLessThan(firstIndex(pool, EDITOR_SQL.renderLesson));
      expect(ran(pool, EDITOR_SQL.lessonCourse)).toBe(false);
    }],
  ["may no longer upload for the lesson", { course: courseRow({ owner_user_id: 99 }) },
    [403, NO_STORE, { error: "You can no longer upload for this lesson." }], (pool) => {
      expect(firstIndex(pool, EDITOR_SQL.renderLesson)).toBeLessThan(firstIndex(pool, EDITOR_SQL.lessonCourse));
      expect(callWith(pool, EDITOR_SQL.lessonCourse).params).toEqual([LESSON]);
      expect(ran(pool, EDITOR_SQL.media)).toBe(false);
    }],
  ["a pending upload", { lesson: { lesson_id: LESSON, live: false } },
    [409, NO_STORE, { error: "Only a lesson's live video can be edited.", code: "edit_not_available" }], (pool) => {
      expect(ran(pool, EDITOR_SQL.lessonCourse)).toBe(true);
      expect(ran(pool, EDITOR_SQL.media)).toBe(false);
    }],
  ["no playable live video", { media: null }, [409, NO_STORE, NOT_READY], (pool) => {
    expect(callWith(pool, EDITOR_SQL.media).params).toEqual([LESSON]);
    expect(ran(pool, SQL.audit)).toBe(false);
  }],
];

describe("GET /api/media/assets/<assetId>/editor/: before any statement", () => {
  it("runs on Node", () => {
    expect(runtime).toBe("nodejs");
  });

  it("answers 503 to a request the dev guard refuses, before reading the session", async () => {
    const response = await open(ASSET_ID, "evil.example:3000");
    expect(await answerOf(response)).toEqual([503, NO_STORE, { error: "Lecture video is not available on this server." }]);
    expect(getServerSession).not.toHaveBeenCalled();
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each<readonly [string, number, Who | null]>([
    ["no session", 401, null], ["a learner", 403, learner], ["the owner, made a student", 403, removedOwner],
  ])("refuses %s with %i before any query", async (_label, status, who) => {
    signIn(who);
    expect((await open()).status).toBe(status);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each(["x", ASSET_ID.toUpperCase(), `${ASSET_ID}x`])("answers 400 to the path id %p", async (assetId) => {
    expect(await answerOf(await open(assetId))).toEqual([400, NO_STORE, { error: "Invalid video id." }]);
    // The id is checked before the settings, as in the renders route.
    switchSettings({ MEDIA_PIPELINE: "off" });
    expect(await answerOf(await open(assetId))).toEqual([400, NO_STORE, { error: "Invalid video id." }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers 503 when the pipeline is off, and a generic 503 when the settings are bad, before any query", async () => {
    useSettingsInProcessEnv({ MEDIA_PIPELINE: "off" });
    expect(await answerOf(await open())).toEqual([503, NO_STORE, { error: "Lecture video is switched off." }]);
    switchSettings({ MEDIA_PLAYBACK_TOKEN_SECRET: "too-short" });
    expect(await answerOf(await open())).toEqual([503, NO_STORE, { error: "Lecture video is not available right now." }]);
    expect(logged()).toEqual([{ event: "media_settings_invalid", route: "editor_session", variables: ["MEDIA_PLAYBACK_TOKEN_SECRET"] }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });
});

describe("GET /api/media/assets/<assetId>/editor/: who may open it", () => {
  it("refuses in the renders route's order: 404, 429, 409 not_pending, 403, 409 edit_not_available", async () => {
    for (const [, setup, answer, check] of REFUSED) {
      resetPool();
      const pool = answerEditorPool(setup);
      const response = await open();
      if (answer[0] === 429) {
        expect(response.status).toBe(429);
        expect(response.headers.get("Retry-After")).toBe("42");
      } else {
        expect(await answerOf(response)).toEqual(answer);
      }
      check(pool);
    }
  });

  it.each<readonly [string, Who, EditorPoolSetup]>([
    ["a video that doesn't exist", owner, { asset: null }],
    ["a deleted video", owner, { asset: assetRow({ deleted_at: DELETED_AT }) }],
    ["a colleague tutor", colleague, {}],
    ["another university's admin", otherAdmin, {}],
    ["the course's owner on a video the university's admin uploaded", owner, { asset: assetRow({ owner_user_id: uniAdmin.userId }) }],
  ])("answers the same 404 to %s, and counts nothing against the limit", async (_label, who, setup) => {
    signIn(who);
    const pool = answerEditorPool(setup);
    expect(await answerOf(await open())).toEqual([404, NO_STORE, { error: "No such video." }]);
    expect(ran(pool, SQL.limit)).toBe(false);
  });

  it.each<readonly [string, Who]>([
    ["the university's admin", uniAdmin], ["a super admin", superAdmin],
  ])("lets %s open the owner's video, and names them in the token and the audit row", async (_label, who) => {
    signIn(who);
    const pool = answerEditorPool();
    const response = await open();
    expect(response.status).toBe(200);
    const { src } = await sessionOf(response);
    expect(verifyEditorToken(currentSettings().playbackTokenSecret, tokenOf(src))?.userId).toBe(who.userId);
    expect(callWith(pool, SQL.audit).params).toEqual([[who.userId], ["playback_session"], [ASSET_ID], [LESSON], [null]]);
  });

  it("limits each person to 30 sessions a minute, in its own scope", async () => {
    const pool = answerEditorPool();
    expect((await open()).status).toBe(200);
    expect(callWith(pool, SQL.limit).params).toEqual(["media:editor-session", accountKey(owner.userId), 30, 60_000]);
  });

  it.each<readonly [string, EditorPoolSetup]>([
    ["the lesson has no playable live video", { media: null }],
    ["another video went live meanwhile", { media: editorRow({ asset_id: REPLACEMENT_ASSET_ID }) }],
    ["the video has no full-length copy", { media: editorRow(NO_COPY) }],
    ["the copy has no lowest rendition", { media: editorRow({ copy_media_playlists: { "master_1080p.m3u8": MEDIA_PLAYLISTS["master_1080p.m3u8"] } }) }],
    ["the copy's length was never stored", { media: editorRow({ copy_duration_ms: null }) }],
  ])("answers 409 edit_not_available, with no token and no audit row, when %s", async (_label, setup) => {
    const pool = answerEditorPool(setup);
    const response = await open();
    const text = await response.clone().text();
    expect(await answerOf(response)).toEqual([409, NO_STORE, NOT_READY]);
    expect(text).not.toContain("src");
    expect(ran(pool, SQL.audit)).toBe(false);
  });

  it("words each refusal as the renders route does", () => {
    const renders = readFileSync(RENDERS_FILE, "utf8");
    const editor = readFileSync(ROUTE_FILE, "utf8");
    for (const sentence of [
      "No such video.", "This video was replaced or removed from its lesson.", "Only a lesson's live video can be edited.",
      "This video can't be edited right now.", "Invalid video id.", "You can no longer upload for this lesson.",
    ]) {
      expect(renders).toContain(sentence);
      expect(editor).toContain(sentence);
    }
  });
});

describe("GET /api/media/assets/<assetId>/editor/: the session", () => {
  beforeEach(() => at(NOW));

  it("answers the copy's 360p playlist, the original's length and the live version's kept parts", async () => {
    answerEditorPool();
    const response = await open();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe(NO_STORE);
    const body = await sessionOf(response);
    const token = tokenOf(body.src);
    expect(body).toEqual({
      src: `/api/media/play/${token}/master_360p.m3u8`,
      expiresAt: new Date(NOW + 600_000).toISOString(),
      // Worked out apart from the code, with Python's hashlib: the first 16 hex of sha256 over
      // "media-version:" and ASSET_ID, and over "media-edit:" and EDIT_RENDER_ID.
      version: "fe7cdd7b6e430154",
      edit: "24750bcf5ff5b024",
      originalMs: 71_900,
      kept: [{ startMs: 0, endMs: 20_000 }, { startMs: 30_000, endMs: 71_900 }],
      // ES1: the live version's stored editor state, as its seventh key.
      editor: EDITOR_STATE,
    });
    const secret = currentSettings().playbackTokenSecret;
    // The token names the copy (RENDER_ID), while edit names the render learners play.
    expect(verifyEditorToken(secret, token, NOW)).toEqual({
      v: 1, userId: owner.userId, lessonId: LESSON, assetId: ASSET_ID, renderId: RENDER_ID, exp: NOW + 600_000,
    });
    expect(verifyPlaybackToken(secret, token, NOW)).toBeNull();
  });

  it("answers kept: null for a video never edited, whose copy is the render learners play", async () => {
    answerEditorPool({ media: editorRow(UNEDITED) });
    const body = await sessionOf(await open());
    expect(body.kept).toBeNull();
    // ES2: a video never edited has no stored state either.
    expect(body.editor).toBeNull();
    expect(body.edit).toBe("27fb3e42f162cf99");
    expect(verifyEditorToken(currentSettings().playbackTokenSecret, tokenOf(body.src), NOW)?.renderId).toBe(RENDER_ID);
  });

  it("ES3 answers editor: null for a version made before the state was kept, and for a stored state the reader refuses, and still opens", async () => {
    answerEditorPool({ media: editorRow(KEPT_ONLY) });
    const response = await open();
    expect(response.status).toBe(200);
    const before = await sessionOf(response);
    expect([before.editor, before.kept]).toEqual([null, KEPT]);
    resetPool();
    answerEditorPool({ media: editorRow({ current_edit: { kept: KEPT, editor: { v: 2 } } }) });
    const refusedResponse = await open();
    expect(refusedResponse.status).toBe(200);
    const refused = await sessionOf(refusedResponse);
    expect([refused.editor, refused.kept]).toEqual([null, KEPT]);
    expect(output.lines()).toEqual([]);
  });

  it("writes one playback_session audit row, for the person, the asset and the lesson, and none on a refusal", async () => {
    const pool = answerEditorPool();
    expect((await open()).status).toBe(200);
    const audits = pool.calls.filter((call) => call.sql.includes(SQL.audit));
    expect(audits.map((call) => call.params)).toEqual([[[owner.userId], ["playback_session"], [ASSET_ID], [LESSON], [null]]]);
    expect(firstIndex(pool, SQL.audit)).toBeGreaterThan(firstIndex(pool, EDITOR_SQL.media));
    for (const [, setup] of REFUSED) {
      resetPool();
      const refusedPool = answerEditorPool(setup);
      expect((await open()).status).not.toBe(200);
      expect(ran(refusedPool, SQL.audit)).toBe(false);
    }
  });

  it("shows no asset or render id outside the token", async () => {
    answerEditorPool();
    const { src, ...rest } = await sessionOf(await open());
    const shown = JSON.stringify(rest);
    for (const id of [ASSET_ID, RENDER_ID, EDIT_RENDER_ID]) {
      expect(shown).not.toContain(id);
      expect(src).not.toContain(id);
    }
  });

  it("logs nothing on success, and signs nothing: the route names no AWS client", async () => {
    answerEditorPool();
    expect((await open()).status).toBe(200);
    expect(output.lines()).toEqual([]);
    const source = ts.createSourceFile(ROUTE_FILE, readFileSync(ROUTE_FILE, "utf8"), ts.ScriptTarget.Latest, true);
    const references = runtimeReferences(source);
    expect(references.length).toBeGreaterThan(0);
    expect(references).not.toContain("@/lib/server/media/clients");
    expect(references.filter((name) => name.startsWith("@aws-sdk/") || name.startsWith("@smithy/"))).toEqual([]);
  });

  it.each<readonly [string, () => void, string]>([
    ["a database fault", () => poolQuery.mockRejectedValue(new Error("connection to db.internal.example failed for user app")), "Error"],
    ["a damaged stored cut list", () => answerEditorPool({ media: editorRow({ current_edit: { kept: [] } }) }), "TypeError"],
  ])("answers a generic 500 to %s, logging only the error's name", async (_label, arrange, error) => {
    arrange();
    expect(await answerOf(await open())).toEqual([500, NO_STORE, { error: "Lecture video is not available right now." }]);
    expect(logged()).toEqual([{ event: "media_route_failed", route: "editor_session", error }]);
    expect(output.lines().join("\n")).not.toMatch(/db\.internal|for user app|readKeptSpans/);
  });

  // The together check's first contract test (E2b and E2c): E2c's reader hard-codes the 360p name in
  // its src pattern, and this route works its name out from the ladder, so the two meet here.
  it("gives an answer the editor's own reader takes whole (E2c's readEditorSession)", async () => {
    answerEditorPool();
    const body: unknown = await (await open()).json();
    expect(readEditorSession(body)).toEqual(body);
  });
});

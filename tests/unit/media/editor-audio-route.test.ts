// GET /api/media/assets/<assetId>/editor/audio/ (plan task PTb): a short-lived signed URL for the
// M4A extract of a lesson's live video's full-length copy, so the editor can read the copy's sound.
// It is for whoever may open the editor's session on the video: the gates, their order and their
// words are the session route's. One HeadObject, through clients.ts's owner-checked sender, finds
// whether the copy has its audio; only then is the URL signed, with the presign-only client, and
// audited. It is SEC-3's one exception: learners never get the M4A. Rule 14: the real clients.ts,
// with both AWS client factories given made-up credentials and a capturing handler.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";
import { getServerSession } from "next-auth/next";
import { GET, runtime } from "@/app/api/media/assets/[assetId]/editor/audio/route";
import type { StaticCredentials } from "@/lib/media/client-options";
import * as playback from "@/lib/media/playback";
import type { MediaConfig } from "@/lib/media/types";
import type { Who } from "@/lib/server/media/authorization";
import { expectedBucketOwner, presignS3 } from "@/lib/server/media/clients";
import { resetMediaSettingsForTests } from "@/lib/server/media/settings";
import {
  DELETED_AT, assetRow, colleague, courseRow, learner, otherAdmin, owner, removedOwner, superAdmin, uniAdmin,
} from "./fixtures/authorization";
import { EDITOR_SQL, NEVER_EDITED, NO_COPY, answerEditorPool, editorRow, type EditorPoolSetup } from "./fixtures/editor";
import { ASSET_ID, RENDER_ID } from "./fixtures/hls-playlists";
import { SRC } from "./fixtures/module-graph";
import { runtimeReferences } from "./fixtures/module-references";
import {
  EDIT_RENDER_ID, LESSON, MEDIA_PLAYLISTS, REPLACEMENT_ASSET_ID, SQL, captureConsole, currentSettings, getRequest, signIn,
  useRouteEnvironment,
} from "./fixtures/playback";
import { callWith, firstIndex, poolQuery, ran, resetPool, type FakeClient } from "./fixtures/repository";
import { TEST_CREDENTIALS, capturingHandler, isolateAwsEnvironment, type CannedResponse, type CapturingHandler } from "./fixtures/s3";
import { restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";
import { accountKey } from "./fixtures/upload-routes";

// Rule 14: the real clients.ts, with both AWS client factories given made-up credentials and a
// capturing handler, so nothing can reach AWS and any request that tried would be recorded.
const mockClientOptions: { current: { credentials?: StaticCredentials; requestHandler?: CapturingHandler["handler"] } } = { current: {} };
jest.mock("@/lib/media/s3-client", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/s3-client")>("@/lib/media/s3-client");
  return { ...actual, createS3Client: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createS3Client(cfg, mockClientOptions.current)) };
});
jest.mock("@/lib/media/jobs", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/jobs")>("@/lib/media/jobs");
  return {
    ...actual,
    createMediaConvertClient: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createMediaConvertClient(cfg, mockClientOptions.current)),
  };
});

isolateAwsEnvironment();
restoreSettingsVariables();
useRouteEnvironment();
const output = captureConsole();
let capture: CapturingHandler;

// S3's replies to the test's requests, in order. clients.ts builds its clients once per settings
// object, so a test gives every reply it needs here, before the route's first AWS call.
function useS3(...responses: readonly CannedResponse[]): void {
  capture = capturingHandler(...responses);
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: capture.handler };
}

beforeEach(() => {
  resetPool();
  (getServerSession as jest.Mock).mockReset();
  signIn(owner);
  useS3();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const NO_STORE = "private, no-store";
const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);
const DELIVERY = "https://test-delivery.s3.us-east-2.amazonaws.com";
const AUDIO_KEY = `dev-test/assets/${ASSET_ID}/renders/${RENDER_ID}/audio/audio.m4a`;
const NOT_READY = { error: "This video can't be edited right now.", code: "edit_not_available" };
const UNAVAILABLE = { error: "Lecture video is not available right now." };
const API_MEDIA = join(SRC, "app", "api", "media");
const ROUTE_FILE = join(API_MEDIA, "assets", "[assetId]", "editor", "audio", "route.ts");
const SESSION_FILE = join(API_MEDIA, "assets", "[assetId]", "editor", "route.ts");
// What no log line may hold: the URL or any part of it, the key, or the database's words.
const LEAKS = /X-Amz|audio\.m4a|https:|dev-test|db\.internal|for user app/;

const ask = (assetId: string = ASSET_ID, host?: string): Promise<Response> =>
  GET(getRequest(`/api/media/assets/${assetId}/editor/audio/`, host), { params: Promise.resolve({ assetId }) });
const answerOf = async (response: Response): Promise<readonly unknown[]> =>
  [response.status, response.headers.get("Cache-Control"), await response.json()];
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);
const audited = (): boolean => poolQuery.mock.calls.some(([sql]: unknown[]) => String(sql).includes(SQL.audit));

type Audio = { readonly url: string; readonly expiresAt: string };
const audioOf = async (response: Response): Promise<Audio> => (await response.json()) as Audio;

// The settings are kept once read, so a test that changes them reads afresh.
const switchSettings = (changes: Record<string, string>): void => {
  resetMediaSettingsForTests();
  useSettingsInProcessEnv(changes);
};

// Every identifier in a source file, in source order.
function identifiersOf(source: ts.SourceFile): readonly string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) found.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

// editor-session-route.test.ts's REFUSED table: S6's six setups, each one step further through the
// gates, with the answer each gives and what ran.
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

// The five worlds with no copy to read, as editor-session-route.test.ts gives them.
const NO_COPY_ROWS: readonly (readonly [label: string, setup: EditorPoolSetup])[] = [
  ["the lesson has no playable live video", { media: null }],
  ["another video went live meanwhile", { media: editorRow({ asset_id: REPLACEMENT_ASSET_ID }) }],
  ["the video has no full-length copy", { media: editorRow(NO_COPY) }],
  ["the copy has no lowest rendition", { media: editorRow({ copy_media_playlists: { "master_1080p.m3u8": MEDIA_PLAYLISTS["master_1080p.m3u8"] } }) }],
  ["the copy's length was never stored", { media: editorRow({ copy_duration_ms: null }) }],
];

describe("GET /api/media/assets/<assetId>/editor/audio/: before any statement", () => {
  it("AR1 runs on Node", () => {
    expect(runtime).toBe("nodejs");
  });

  it("AR2 before any statement, and with no S3 request: the dev guard's 503, before reading the session", async () => {
    expect(await answerOf(await ask(ASSET_ID, "evil.example:3000"))).toEqual(
      [503, NO_STORE, { error: "Lecture video is not available on this server." }],
    );
    expect(getServerSession).not.toHaveBeenCalled();
    expect(poolQuery).not.toHaveBeenCalled();
    expect(capture.requests).toEqual([]);
  });

  it.each<readonly [string, number, Who | null]>([
    ["no session", 401, null], ["a learner", 403, learner], ["the owner, made a student", 403, removedOwner],
  ])("AR2 before any statement, and with no S3 request: refuses %s with %i", async (_label, status, who) => {
    signIn(who);
    expect((await ask()).status).toBe(status);
    expect(poolQuery).not.toHaveBeenCalled();
    expect(capture.requests).toEqual([]);
  });

  it.each(["x", ASSET_ID.toUpperCase(), `${ASSET_ID}x`])(
    "AR2 before any statement, and with no S3 request: answers 400 to the path id %p, also with the pipeline off",
    async (assetId) => {
      expect(await answerOf(await ask(assetId))).toEqual([400, NO_STORE, { error: "Invalid video id." }]);
      switchSettings({ MEDIA_PIPELINE: "off" });
      expect(await answerOf(await ask(assetId))).toEqual([400, NO_STORE, { error: "Invalid video id." }]);
      expect(poolQuery).not.toHaveBeenCalled();
      expect(capture.requests).toEqual([]);
    },
  );

  it("AR2 before any statement, and with no S3 request: 503 when the pipeline is off, and a generic 503 when the settings are bad", async () => {
    useSettingsInProcessEnv({ MEDIA_PIPELINE: "off" });
    expect(await answerOf(await ask())).toEqual([503, NO_STORE, { error: "Lecture video is switched off." }]);
    switchSettings({ MEDIA_PLAYBACK_TOKEN_SECRET: "too-short" });
    expect(await answerOf(await ask())).toEqual([503, NO_STORE, UNAVAILABLE]);
    expect(logged()).toEqual([{ event: "media_settings_invalid", route: "editor_audio", variables: ["MEDIA_PLAYBACK_TOKEN_SECRET"] }]);
    expect(poolQuery).not.toHaveBeenCalled();
    expect(capture.requests).toEqual([]);
  });
});

describe("GET /api/media/assets/<assetId>/editor/audio/: who may have it", () => {
  it("AR3 refuses in the editor session's order: 404, 429, 409 not_pending, 403, 409 edit_not_available", async () => {
    for (const [, setup, answer, check] of REFUSED) {
      resetPool();
      const pool = answerEditorPool(setup);
      const response = await ask();
      if (answer[0] === 429) {
        expect(response.status).toBe(429);
        expect(response.headers.get("Retry-After")).toBe("42");
      } else {
        expect(await answerOf(response)).toEqual(answer);
      }
      check(pool);
      expect(capture.requests).toEqual([]);
      expect(ran(pool, SQL.audit)).toBe(false);
    }
  });

  it.each<readonly [string, Who, EditorPoolSetup]>([
    ["a video that doesn't exist", owner, { asset: null }],
    ["a deleted video", owner, { asset: assetRow({ deleted_at: DELETED_AT }) }],
    ["a colleague tutor", colleague, {}],
    ["another university's admin", otherAdmin, {}],
    ["the course's owner on a video the university's admin uploaded", owner, { asset: assetRow({ owner_user_id: uniAdmin.userId }) }],
  ])("AR4 answers the same 404 to each outsider, and counts nothing against the limit: %s", async (_label, who, setup) => {
    signIn(who);
    const pool = answerEditorPool(setup);
    expect(await answerOf(await ask())).toEqual([404, NO_STORE, { error: "No such video." }]);
    expect(ran(pool, SQL.limit)).toBe(false);
    expect(capture.requests).toEqual([]);
  });

  it.each(NO_COPY_ROWS)(
    "AR5 answers 409 edit_not_available, with no S3 request and no audit row, when there is no copy to read: %s",
    async (_label, setup) => {
      const pool = answerEditorPool(setup);
      const response = await ask();
      const text = await response.clone().text();
      expect(await answerOf(response)).toEqual([409, NO_STORE, NOT_READY]);
      expect(text).not.toContain("url");
      expect(capture.requests).toEqual([]);
      expect(ran(pool, SQL.audit)).toBe(false);
    },
  );

  it("AR6 answers 409 edit_not_available when the copy has no M4A", async () => {
    useS3({ status: 404 });
    const presign = jest.spyOn(playback, "presignAudioGet");
    const pool = answerEditorPool();
    const response = await ask();
    const text = await response.clone().text();
    expect(await answerOf(response)).toEqual([409, NO_STORE, NOT_READY]);
    expect(text).not.toContain("url");
    expect(capture.requests).toHaveLength(1);
    const [head] = capture.requests;
    expect([head.method, head.hostname, head.path]).toEqual(["HEAD", "test-delivery.s3.us-east-2.amazonaws.com", `/${AUDIO_KEY}`]);
    expect(head.headers["x-amz-expected-bucket-owner"]).toBe(expectedBucketOwner(currentSettings().media));
    expect(ran(pool, SQL.audit)).toBe(false);
    expect(presign).not.toHaveBeenCalled();
  });

  it("AR10 limits each person to 10 a minute, in its own scope", async () => {
    useS3({ status: 200 });
    const pool = answerEditorPool();
    expect((await ask()).status).toBe(200);
    expect(callWith(pool, SQL.limit).params).toEqual(["media:editor-audio", accountKey(owner.userId), 10, 60_000]);
  });

  it("AR13 words each refusal as the editor's session route does", () => {
    const session = readFileSync(SESSION_FILE, "utf8");
    const audio = readFileSync(ROUTE_FILE, "utf8");
    for (const sentence of [
      "No such video.", "This video was replaced or removed from its lesson.", "Only a lesson's live video can be edited.",
      "This video can't be edited right now.", "Invalid video id.", "You can no longer upload for this lesson.",
    ]) {
      expect(session).toContain(sentence);
      expect(audio).toContain(sentence);
    }
  });
});

describe("GET /api/media/assets/<assetId>/editor/audio/: the URL", () => {
  it("AR7 answers 200 JSON of exactly url and expiresAt, private and no-store, lasting the TTL from the signing second", async () => {
    useS3({ status: 200 });
    // Only Date is faked, so the SDK's own timers and microtasks still run.
    jest.useFakeTimers({
      now: NOW + 999,
      doNotFake: [
        "hrtime", "nextTick", "performance", "queueMicrotask", "requestAnimationFrame", "cancelAnimationFrame", "requestIdleCallback",
        "cancelIdleCallback", "setImmediate", "clearImmediate", "setInterval", "clearInterval", "setTimeout", "clearTimeout",
      ],
    });
    answerEditorPool();
    const response = await ask();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe(NO_STORE);
    expect(response.headers.get("Content-Type")).toMatch(/^application\/json/);
    const body = (await response.json()) as Readonly<Record<string, unknown>>;
    expect(Object.keys(body).sort()).toEqual(["expiresAt", "url"]);
    // The signing second (12:00:00, the 999 ms dropped) plus the settings' 600 s.
    expect(body.expiresAt).toBe("2026-11-20T12:10:00.000Z");
    const url = new URL(String(body.url));
    expect(url.origin).toBe(DELIVERY);
    expect(url.pathname).toBe(`/${AUDIO_KEY}`);
    expect(url.searchParams.get("X-Amz-Expires")).toBe("600");
    expect(url.searchParams.get("X-Amz-Date")).toBe("20261120T120000Z");
    expect(url.searchParams.get("response-cache-control")).toBe("private, no-store");
    expect(url.searchParams.get("response-content-type")).toBe("audio/mp4");
    expect(url.searchParams.get("X-Amz-Credential")).toMatch(/^TESTACCESSKEYID\//);
    // The HEAD alone: the presign sends nothing.
    expect(capture.requests.map((request) => request.method)).toEqual(["HEAD"]);
    // The settings' TTL, whatever it is: under 300 s, the URL and expiresAt both last 300 s.
    switchSettings({ MEDIA_PLAYBACK_URL_TTL_SECONDS: "300" });
    useS3({ status: 200 });
    resetPool();
    answerEditorPool();
    const shorter = await audioOf(await ask());
    expect(shorter.expiresAt).toBe("2026-11-20T12:05:00.000Z");
    expect(new URL(shorter.url).searchParams.get("X-Amz-Expires")).toBe("300");
  });

  it("AR8 signs the copy's audio, never the render learners play", async () => {
    useS3({ status: 200 }, { status: 200 });
    // The default world: the current render is EDIT_RENDER_ID, the copy RENDER_ID.
    answerEditorPool();
    const edited = await audioOf(await ask());
    resetPool();
    answerEditorPool(NEVER_EDITED);
    const unedited = await audioOf(await ask());
    const signed = [edited.url, unedited.url].map((url) => new URL(url).pathname);
    const heads = capture.requests.map((request) => request.path);
    expect(signed).toEqual([`/${AUDIO_KEY}`, `/${AUDIO_KEY}`]);
    expect(heads).toEqual([`/${AUDIO_KEY}`, `/${AUDIO_KEY}`]);
    for (const path of [...signed, ...heads]) {
      expect(path).toContain(RENDER_ID);
      expect(path).not.toContain(EDIT_RENDER_ID);
    }
  });

  it("AR9 writes one playback_session audit row per URL, after the copy's read, and none on any refusal", async () => {
    // S3's replies in order: the owner's URL, AR6's missing M4A, and the two admins' URLs.
    useS3({ status: 200 }, { status: 404 }, { status: 200 }, { status: 200 });
    const pool = answerEditorPool();
    expect((await ask()).status).toBe(200);
    const audits = pool.calls.filter((call) => call.sql.includes(SQL.audit));
    expect(audits.map((call) => call.params)).toEqual([[[owner.userId], ["playback_session"], [ASSET_ID], [LESSON], [null]]]);
    expect(firstIndex(pool, SQL.audit)).toBeGreaterThan(firstIndex(pool, EDITOR_SQL.media));
    // AR3's rows, AR5's rows, then AR6's world ({}), whose HEAD finds no M4A.
    for (const setup of [...REFUSED.map(([, refused]) => refused), ...NO_COPY_ROWS.map(([, row]) => row), {}]) {
      resetPool();
      const refusedPool = answerEditorPool(setup);
      expect((await ask()).status).not.toBe(200);
      expect(ran(refusedPool, SQL.audit)).toBe(false);
    }
    for (const who of [uniAdmin, superAdmin]) {
      resetPool();
      signIn(who);
      const adminPool = answerEditorPool();
      expect((await ask()).status).toBe(200);
      expect(callWith(adminPool, SQL.audit).params).toEqual([[who.userId], ["playback_session"], [ASSET_ID], [LESSON], [null]]);
    }
    expect(capture.requests.map((request) => request.method)).toEqual(["HEAD", "HEAD", "HEAD", "HEAD"]);
  });

  it.each<readonly [string, () => void, number, readonly unknown[]]>([
    ["S3 refusing the HEAD", () => {
      useS3({ status: 403 });
      answerEditorPool();
    }, 502, [{ event: "media_aws_failed", route: "editor_audio", error: expect.any(String), httpStatus: 403 }]],
    ["a database fault", () => {
      poolQuery.mockRejectedValue(new Error("connection to db.internal.example failed for user app"));
    }, 500, [{ event: "media_route_failed", route: "editor_audio", error: "Error" }]],
    ["a damaged stored cut list", () => {
      answerEditorPool({ media: editorRow({ current_edit: { kept: [] } }) });
    }, 500, [{ event: "media_route_failed", route: "editor_audio", error: "TypeError" }]],
  ])("AR11 answers failures generically and logs only names: %s", async (_label, arrange, status, lines) => {
    arrange();
    expect(await answerOf(await ask())).toEqual([status, NO_STORE, UNAVAILABLE]);
    expect(logged()).toEqual(lines);
    expect(audited()).toBe(false);
    const text = output.lines().join("\n");
    expect(text).not.toMatch(LEAKS);
    expect(text).not.toContain(ASSET_ID);
    expect(text).not.toContain(RENDER_ID);
  });

  it("AR12 logs nothing on success, and reaches AWS only through clients.ts", async () => {
    useS3({ status: 200 });
    answerEditorPool();
    expect((await ask()).status).toBe(200);
    expect(output.lines()).toEqual([]);
    const source = ts.createSourceFile(ROUTE_FILE, readFileSync(ROUTE_FILE, "utf8"), ts.ScriptTarget.Latest, true);
    const references = runtimeReferences(source);
    expect(references).toContain("@/lib/server/media/clients");
    expect(references.filter((name) => name.startsWith("@aws-sdk/") || name.startsWith("@smithy/"))).toEqual([]);
    expect(identifiersOf(source)).toEqual(expect.arrayContaining(["presignS3", "s3Sender"]));
  });

  it("AR14 hands presignAudioGet the settings, the presign-only client, the copy's audio key and the settings' TTL", async () => {
    useS3({ status: 200 });
    const presign = jest.spyOn(playback, "presignAudioGet");
    answerEditorPool();
    expect((await ask()).status).toBe(200);
    expect(presign).toHaveBeenCalledTimes(1);
    const [cfg, client, key, expiresInSeconds] = presign.mock.calls[0];
    // The very objects: the settings the route read, and clients.ts's presign-only client.
    expect(cfg).toBe(currentSettings().media);
    expect(client).toBe(presignS3());
    expect([key, expiresInSeconds]).toEqual([AUDIO_KEY, 600]);
  });
});

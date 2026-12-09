// GET /api/media/play/<token>/<playlist> for an editor's token (plan task E2b): one playlist, the
// 360p rendition of the video's full-length copy, while the token's video is still the lesson's
// live, ready one and that copy is still its own. Unlike a learner's token, an editor's needs the
// app's session of the token's own user, who must still manage the video and upload for its lesson
// (the main session's ruling of 9 December). A learner's token is checked first and answers exactly
// as before: a watching token the learner path refuses is never tried as an editor's.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { getServerSession } from "next-auth/next";
import { GET as getPlaylist } from "@/app/api/media/play/[token]/[playlist]/route";
import type { StaticCredentials } from "@/lib/media/client-options";
import * as playback from "@/lib/media/playback";
import type { MediaConfig } from "@/lib/media/types";
import type { Who } from "@/lib/server/media/authorization";
import * as playbackToken from "@/lib/server/media/playback-token";
import { resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { signedPlaylists } from "@/lib/server/media/signed-playlists";
import { DELETED_AT, assetRow, courseRow, owner, removedOwner, uniAdmin } from "./fixtures/authorization";
import { EDITOR_PLAYLIST, EDITOR_SQL, NEVER_EDITED, answerEditorPool, editorRow, editorTokenFor, type EditorPoolSetup } from "./fixtures/editor";
import { HLS_PREFIX, PLACEHOLDER, readPlaylist } from "./fixtures/hls-playlists";
import { LESSON, REPLACEMENT_ASSET_ID, SQL, captureConsole, getRequest, signIn, tokenFor, useRouteEnvironment } from "./fixtures/playback";
import { OTHER_RENDER, callWith, poolQuery, ran, resetPool } from "./fixtures/repository";
import { TEST_CREDENTIALS, capturingHandler, isolateAwsEnvironment, type CapturingHandler } from "./fixtures/s3";
import { TEST_PLAYBACK_TOKEN_SECRET, restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";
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

beforeEach(() => {
  resetPool();
  (getServerSession as jest.Mock).mockReset();
  signIn(owner);
  capture = capturingHandler();
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: capture.handler };
  // Tests at one clock share a token, so a playlist kept by one would answer the next.
  signedPlaylists.clear();
});

// Unlike playlist-route.test.ts, no check here that the session was never read: an editor's token
// needs it. PL5 shows that a learner's token still reads none.
afterEach(() => {
  jest.restoreAllMocks();
  expect(capture.requests).toEqual([]);
});

const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);
const MPEGURL = "application/vnd.apple.mpegurl";
const DELIVERY = "https://test-delivery.s3.us-east-2.amazonaws.com";
const REFUSED = { error: "This video link is no longer valid." };

const fetchPlaylist = (token: string, playlist: string = EDITOR_PLAYLIST): Promise<Response> =>
  getPlaylist(getRequest(`/api/media/play/${token}/${playlist}`), { params: Promise.resolve({ token, playlist }) });
const at = (now: number): void => {
  jest.spyOn(Date, "now").mockReturnValue(now);
};
const uriLines = (text: string): readonly string[] => text.split("\n").filter((line) => line !== "" && !line.startsWith("#"));
const segmentUrls = (text: string): readonly string[] => uriLines(text).map((line) => {
  const url = new URL(line);
  return `${url.origin}${url.pathname}`;
});
const COPY_SEGMENTS = (): readonly string[] => uriLines(readPlaylist("master_360p.m3u8")).map((segment) => `${DELIVERY}/${HLS_PREFIX}${segment}`);

// The settings are kept once read, so a test that changes them after issuing a token reads afresh.
const switchSettings = (changes: Record<string, string>): void => {
  resetMediaSettingsForTests();
  useSettingsInProcessEnv(changes);
};

// Another character in the middle of the signature, where every bit counts.
function tampered(token: string): string {
  const index = token.length - 10;
  return `${token.slice(0, index)}${token[index] === "A" ? "B" : "A"}${token.slice(index + 1)}`;
}

describe("GET /api/media/play/<token>/<playlist>: an editor's token", () => {
  beforeEach(() => at(NOW));

  it("an editor's token gets the copy's lowest rendition and nothing else", async () => {
    answerEditorPool();
    const presign = jest.spyOn(playback, "presignGet");
    const { token } = editorTokenFor({}, NOW);
    const response = await fetchPlaylist(token);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(MPEGURL);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const text = await response.text();
    // Under the copy's own hls/ folder (RENDER_ID's), not the render learners play.
    expect(segmentUrls(text)).toEqual(COPY_SEGMENTS());
    expect(text).toContain(`#EXT-X-KEY:METHOD=AES-128,URI="/api/media/play/${token}/key/"`);
    expect(text).not.toContain(PLACEHOLDER);
    const signed = presign.mock.calls.length;
    expect(signed).toBe(12);
    // Another name's 404 needs no session: it is answered before the session is read.
    (getServerSession as jest.Mock).mockClear();
    for (const name of ["master.m3u8", "master_1080p.m3u8", "master_720p.m3u8", "master_480p.m3u8"]) {
      resetPool();
      const refused = await fetchPlaylist(token, name);
      expect([refused.status, await refused.json()]).toEqual([404, { error: "No such playlist." }]);
      expect(poolQuery).not.toHaveBeenCalled();
      expect(getServerSession).not.toHaveBeenCalled();
    }
    expect(presign).toHaveBeenCalledTimes(signed);
  });

  it("serves the same playlist for a video never edited, whose copy is the render learners play", async () => {
    answerEditorPool(NEVER_EDITED);
    const response = await fetchPlaylist(editorTokenFor({}, NOW).token);
    expect(response.status).toBe(200);
    expect(segmentUrls(await response.text())).toEqual(COPY_SEGMENTS());
  });

  it.each<readonly [string, EditorPoolSetup]>([
    ["the video is no longer the lesson's live, ready one", { media: null }],
    ["another video went live in its place", { media: editorRow({ asset_id: REPLACEMENT_ASSET_ID }) }],
    ["the copy is another render", { media: editorRow({ copy_render_id: OTHER_RENDER }) }],
    ["the video has no copy the editor can play", { media: editorRow({ copy_duration_ms: null }) }],
  ])("answers 403 to an editor's token when %s", async (_label, setup) => {
    const pool = answerEditorPool(setup);
    const presign = jest.spyOn(playback, "presignGet");
    const response = await fetchPlaylist(editorTokenFor({}, NOW).token);
    expect([response.status, await response.json()]).toEqual([403, REFUSED]);
    expect(callWith(pool, EDITOR_SQL.media).params).toEqual([LESSON]);
    expect(presign).not.toHaveBeenCalled();
  });

  it("counts an editor's fetch against the rendition limit, 20 a minute by the token's user, before reading the video", async () => {
    const pool = answerEditorPool({ limited: true });
    const response = await fetchPlaylist(editorTokenFor({}, NOW).token);
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("42");
    expect(callWith(pool, SQL.limit).params).toEqual(["media:rendition", accountKey(owner.userId), 20, 60_000]);
    expect(ran(pool, EDITOR_SQL.media)).toBe(false);
  });

  it("a learner's token still gets only the current render", async () => {
    const verifyEditor = jest.spyOn(playbackToken, "verifyEditorToken");
    // The edited video: a watching token that names the copy is refused, and never tried as an editor's.
    const edited = answerEditorPool();
    const watching = tokenFor({ userId: owner.userId }, NOW).token;
    expect((await fetchPlaylist(watching, "master.m3u8")).status).toBe(403);
    expect((await fetchPlaylist(watching, EDITOR_PLAYLIST)).status).toBe(403);
    expect(ran(edited, EDITOR_SQL.media)).toBe(false);
    // The video never edited: the master with all three renditions under the watching token's own name.
    resetPool();
    const unedited = answerEditorPool(NEVER_EDITED);
    const master = await fetchPlaylist(watching, "master.m3u8");
    expect(master.status).toBe(200);
    const renditions = uriLines(await master.text());
    expect(renditions).toEqual(["master_1080p.m3u8", "master_720p.m3u8", "master_360p.m3u8"].map((name) => `/api/media/play/${watching}/${name}`));
    expect((await fetchPlaylist(watching, "master_1080p.m3u8")).status).toBe(200);
    expect(ran(unedited, EDITOR_SQL.media)).toBe(false);
    expect(verifyEditor).not.toHaveBeenCalled();
    expect(getServerSession).not.toHaveBeenCalled();
    // The spy sees the route's calls: a token that is no watching token is tried as an editor's.
    expect((await fetchPlaylist("not-a-token")).status).toBe(403);
    expect(verifyEditor).toHaveBeenCalledTimes(1);
  });

  it("signs an editor's rendition once per token, and ends every link by the token's expiry", async () => {
    answerEditorPool();
    const presign = jest.spyOn(playback, "presignGet");
    const get = jest.spyOn(signedPlaylists, "get");
    const { token, claims } = editorTokenFor({}, NOW);
    expect((await fetchPlaylist(token)).status).toBe(200);
    expect((await fetchPlaylist(token)).status).toBe(200);
    expect(presign).toHaveBeenCalledTimes(12);
    expect(get.mock.calls.map((call) => call.slice(0, 3))).toEqual([[token, EDITOR_PLAYLIST, claims.exp], [token, EDITOR_PLAYLIST, claims.exp]]);
    const shorter = await (await fetchPlaylist(editorTokenFor({}, NOW - 300_000).token)).text();
    const expiries = uriLines(shorter).map((line) => new URL(line).searchParams.get("X-Amz-Expires"));
    expect(expiries).toHaveLength(12);
    expect(new Set(expiries)).toEqual(new Set(["299"]));
  });

  it("reads the session of the token's own user, writes no audit row and logs nothing for an editor's token", async () => {
    const pool = answerEditorPool();
    expect((await fetchPlaylist(editorTokenFor({}, NOW).token)).status).toBe(200);
    expect(getServerSession).toHaveBeenCalledTimes(1);
    expect(ran(pool, SQL.audit)).toBe(false);
    expect(output.lines()).toEqual([]);
  });

  it("keeps serving the copy when an edit goes live during the editing session", async () => {
    answerEditorPool(NEVER_EDITED);
    const { token } = editorTokenFor({}, NOW);
    expect((await fetchPlaylist(token)).status).toBe(200);
    // The edit goes live: learners now play EDIT_RENDER_ID, and a learner's token for the copy ends.
    resetPool();
    signedPlaylists.clear();
    const edited = answerEditorPool();
    const again = await fetchPlaylist(token);
    expect(again.status).toBe(200);
    expect(segmentUrls(await again.text())).toEqual(COPY_SEGMENTS());
    expect(ran(edited, EDITOR_SQL.media)).toBe(true);
    expect((await fetchPlaylist(tokenFor({ userId: owner.userId }, NOW).token, "master.m3u8")).status).toBe(403);
  });
});

describe("GET /api/media/play/<token>/<playlist>: who may use an editor's token", () => {
  it.each<readonly [string, () => string]>([
    ["was tampered with", () => tampered(editorTokenFor().token)],
    ["has expired", () => editorTokenFor({}, Date.now() - 600_000).token],
  ])("answers 403 to an editor's token that %s, and runs no database query", async (_label, token) => {
    const response = await fetchPlaylist(token());
    expect([response.status, await response.json()]).toEqual([403, REFUSED]);
    expect(poolQuery).not.toHaveBeenCalled();
    expect(getServerSession).not.toHaveBeenCalled();
  });

  it("answers 403 to an editor's token that was signed with a secret the server no longer has, and runs no database query", async () => {
    const { token } = editorTokenFor();
    switchSettings({ MEDIA_PLAYBACK_TOKEN_SECRET: `${TEST_PLAYBACK_TOKEN_SECRET}-rotated` });
    expect((await fetchPlaylist(token)).status).toBe(403);
    expect(poolQuery).not.toHaveBeenCalled();
    expect(getServerSession).not.toHaveBeenCalled();
  });

  it("answers 401 to a good editor's token without a session, and runs no media statement", async () => {
    signIn(null);
    answerEditorPool();
    expect((await fetchPlaylist(editorTokenFor().token)).status).toBe(401);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers 403 to a good editor's token when another person is signed in, and runs no media statement", async () => {
    signIn(uniAdmin);
    answerEditorPool();
    const response = await fetchPlaylist(editorTokenFor().token);
    expect([response.status, await response.json()]).toEqual([403, REFUSED]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each<readonly [string, Who, EditorPoolSetup]>([
    ["the video is another person's", owner, { asset: assetRow({ owner_user_id: uniAdmin.userId }) }],
    ["the video was deleted", owner, { asset: assetRow({ deleted_at: DELETED_AT }) }],
    ["the video is gone", owner, { asset: null }],
    ["the course went to another tutor", owner, { course: courseRow({ owner_user_id: 99 }) }],
    ["the owner was made a student", removedOwner, {}],
  ])("answers 403 once the token's user may no longer manage the video or upload for its lesson: %s", async (_label, who, setup) => {
    signIn(who);
    const pool = answerEditorPool(setup);
    const response = await fetchPlaylist(editorTokenFor().token);
    expect([response.status, await response.json()]).toEqual([403, REFUSED]);
    expect(ran(pool, EDITOR_SQL.media)).toBe(false);
    expect(ran(pool, SQL.limit)).toBe(false);
  });
});

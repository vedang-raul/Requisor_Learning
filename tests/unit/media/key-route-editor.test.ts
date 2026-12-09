// GET /api/media/play/<token>/key/ for an editor's token (plan task E2b): the key of the video's
// full-length copy, which learners no longer get once an edit is live. It goes only to the
// signed-in person the token was issued to, while they may still manage the video and upload for
// its lesson, and while the copy is still the live video's own. A learner's token is checked first
// and answers exactly as before: a watching token the learner path refuses is never tried as an
// editor's. The key's bytes never reach a log line or an error body.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { getServerSession } from "next-auth/next";
import { GET as getKey } from "@/app/api/media/play/[token]/key/route";
import type { StaticCredentials } from "@/lib/media/client-options";
import { parseWrapSecrets, wrapContentKey } from "@/lib/media/content-keys";
import type { MediaConfig } from "@/lib/media/types";
import type { Who } from "@/lib/server/media/authorization";
import * as playbackToken from "@/lib/server/media/playback-token";
import { DELETED_AT, assetRow, colleague, courseRow, learner, owner, removedOwner, uniAdmin } from "./fixtures/authorization";
import { EDITOR_SQL, NEVER_EDITED, answerEditorPool, editorRow, editorTokenFor, type EditorPoolSetup } from "./fixtures/editor";
import {
  CONTENT_KEY, EDIT_RENDER_ID, LESSON, REPLACEMENT_ASSET_ID, SQL, WRAPPED_KEY, captureConsole, contentKeyForms, getRequest, liveRow,
  signIn, tokenFor, useRouteEnvironment,
} from "./fixtures/playback";
import { OTHER_RENDER, callWith, firstIndex, poolQuery, ran, resetPool } from "./fixtures/repository";
import { TEST_CREDENTIALS, capturingHandler, isolateAwsEnvironment, type CapturingHandler } from "./fixtures/s3";
import { TEST_WRAP_SECRET, restoreSettingsVariables } from "./fixtures/settings";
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
let bodies: string[];

beforeEach(() => {
  resetPool();
  (getServerSession as jest.Mock).mockReset();
  signIn(owner);
  capture = capturingHandler();
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: capture.handler };
  bodies = [];
});

afterEach(() => {
  jest.restoreAllMocks();
  expect(capture.requests).toEqual([]);
});

const OCTETS = "application/octet-stream";
const REFUSED = { error: "This video link is no longer valid." };
/** Another render's key: made-up bytes, wrapped for the render learners play after the edit. */
const EDIT_KEY = Buffer.from("c3e1a9075d2b4f68e0137a95b2d4c6f1", "hex");
const WRAPPED_FOR_EDIT = (key: Buffer): Buffer => wrapContentKey(key, parseWrapSecrets(TEST_WRAP_SECRET), EDIT_RENDER_ID);

// Keeps each refusal's body, so a test can check that no form of the key is in any of them.
async function fetchKey(token: string): Promise<Response> {
  const response = await getKey(getRequest(`/api/media/play/${token}/key/`), { params: Promise.resolve({ token }) });
  if (response.status !== 200) bodies.push(await response.clone().text());
  return response;
}

const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);
const bytesOf = async (response: Response): Promise<Buffer> => Buffer.from(await response.arrayBuffer());

// PL3's four setups: the copy the token names is no longer one the editor may play.
const NOT_SERVED: readonly (readonly [string, EditorPoolSetup])[] = [
  ["the video is no longer the lesson's live, ready one", { media: null }],
  ["another video went live in its place", { media: editorRow({ asset_id: REPLACEMENT_ASSET_ID }) }],
  ["the copy is another render", { media: editorRow({ copy_render_id: OTHER_RENDER }) }],
  ["the video has no copy the editor can play", { media: editorRow({ copy_duration_ms: null }) }],
];

describe("GET /api/media/play/<token>/key/: an editor's token", () => {
  it("the copy's key goes only to the token's own user while they may still manage the video and upload for its lesson", async () => {
    answerEditorPool();
    const response = await fetchKey(editorTokenFor().token);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(OCTETS);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect((await bytesOf(response)).equals(CONTENT_KEY)).toBe(true);
    const refusals: readonly (readonly [string, Who, () => string, EditorPoolSetup])[] = [
      ["the university's admin with the owner's token", uniAdmin, () => editorTokenFor().token, {}],
      ["a colleague with a token issued to the colleague", colleague, () => editorTokenFor({ userId: colleague.userId }).token, {}],
      ["the owner once the video is another person's", owner, () => editorTokenFor().token, { asset: assetRow({ owner_user_id: uniAdmin.userId }) }],
      ["the owner once the video is deleted", owner, () => editorTokenFor().token, { asset: assetRow({ deleted_at: DELETED_AT }) }],
      ["the owner once the video is gone", owner, () => editorTokenFor().token, { asset: null }],
      ["the owner once the course went to another tutor", owner, () => editorTokenFor().token, { course: courseRow({ owner_user_id: 99 }) }],
      // A manager who lost the role: the key route is open to anyone signed in, so only the two
      // manager checks stop them.
      ["the owner, made a student, with their own unexpired token", removedOwner, () => editorTokenFor().token, {}],
    ];
    for (const [label, who, token, setup] of refusals) {
      resetPool();
      signIn(who);
      const pool = answerEditorPool(setup);
      const refused = await fetchKey(token());
      expect([label, refused.status, await refused.json()]).toEqual([label, 403, REFUSED]);
      expect([label, ran(pool, EDITOR_SQL.media)]).toEqual([label, false]);
    }
  });

  it("checks in order: the token and its user, the video, the lesson, the limit, then the copy", async () => {
    const pool = answerEditorPool();
    expect((await fetchKey(editorTokenFor().token)).status).toBe(200);
    const order = [EDITOR_SQL.ownsAsset, EDITOR_SQL.lessonCourse, SQL.limit, EDITOR_SQL.media].map((key) => firstIndex(pool, key));
    expect(order.every((index, place) => index >= 0 && (place === 0 || index > order[place - 1]))).toBe(true);
    resetPool();
    const limitedPool = answerEditorPool({ limited: true });
    const limited = await fetchKey(editorTokenFor().token);
    expect(limited.status).toBe(429);
    expect(callWith(limitedPool, SQL.limit).params).toEqual(["media:key", accountKey(owner.userId), 60, 60_000]);
    expect(ran(limitedPool, EDITOR_SQL.media)).toBe(false);
    resetPool();
    expect((await fetchKey(editorTokenFor({ userId: colleague.userId }).token)).status).toBe(403);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each(NOT_SERVED)("answers 403 to an editor's token when %s", async (_label, setup) => {
    const pool = answerEditorPool(setup);
    const response = await fetchKey(editorTokenFor().token);
    expect([response.status, await response.json()]).toEqual([403, REFUSED]);
    expect(callWith(pool, EDITOR_SQL.media).params).toEqual([LESSON]);
  });

  it("gives the copy's key, never the key of the render learners play", async () => {
    const pool = answerEditorPool({ live: liveRow({ render_id: EDIT_RENDER_ID, content_key_wrapped: WRAPPED_FOR_EDIT(EDIT_KEY) }) });
    const key = await bytesOf(await fetchKey(editorTokenFor().token));
    expect(key.equals(CONTENT_KEY)).toBe(true);
    expect(key.equals(EDIT_KEY)).toBe(false);
    expect(ran(pool, SQL.live)).toBe(false);
  });

  it("a learner's token still gets only the current render's key", async () => {
    const verifyEditor = jest.spyOn(playbackToken, "verifyEditorToken");
    // The edited video: a learner's watching token that names the copy.
    signIn(learner);
    const edited = answerEditorPool();
    expect((await fetchKey(tokenFor().token)).status).toBe(403);
    expect(ran(edited, EDITOR_SQL.media)).toBe(false);
    // The owner's own watching token that names the copy: refused too, and not tried as an editor's.
    signIn(owner);
    expect((await fetchKey(tokenFor({ userId: owner.userId }).token)).status).toBe(403);
    expect(ran(edited, EDITOR_SQL.media)).toBe(false);
    // The video never edited: the learner gets the key, and the editor's checks never run.
    resetPool();
    signIn(learner);
    const unedited = answerEditorPool(NEVER_EDITED);
    const response = await fetchKey(tokenFor().token);
    expect(response.status).toBe(200);
    expect((await bytesOf(response)).equals(CONTENT_KEY)).toBe(true);
    expect(ran(unedited, EDITOR_SQL.media) || ran(unedited, EDITOR_SQL.ownsAsset)).toBe(false);
    // The learner path's two refusals before the render check, where the copy is the render learners
    // play, so a token that reached the copy would show as a 200.
    const notAllowed: readonly (readonly [string, EditorPoolSetup, string])[] = [
      ["a learner who may no longer watch the lesson", { ...NEVER_EDITED, watch: null }, tokenFor().token],
      ["a learner with another person's watching token", NEVER_EDITED, tokenFor({ userId: owner.userId }).token],
    ];
    for (const [label, setup, token] of notAllowed) {
      resetPool();
      const pool = answerEditorPool(setup);
      const refused = await fetchKey(token);
      expect([label, refused.status]).toEqual([label, 403]);
      expect(await refused.json()).toEqual(REFUSED);
      expect([label, ran(pool, EDITOR_SQL.media), ran(pool, EDITOR_SQL.ownsAsset)]).toEqual([label, false, false]);
    }
    expect(verifyEditor).not.toHaveBeenCalled();
    // The spy sees the route's calls: a token that is no watching token is tried as an editor's.
    expect((await fetchKey("not-a-token")).status).toBe(403);
    expect(verifyEditor).toHaveBeenCalledTimes(1);
  });

  it("answers 401 without a session, even with a good editor's token", async () => {
    signIn(null);
    expect((await fetchKey(editorTokenFor().token)).status).toBe(401);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers a generic 500 when the copy's stored key will not open for the copy's own id, logging only the error's name", async () => {
    answerEditorPool({ media: editorRow({ copy_content_key_wrapped: WRAPPED_FOR_EDIT(CONTENT_KEY) }) });
    const response = await fetchKey(editorTokenFor().token);
    expect(response.status).toBe(500);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(logged()).toEqual([{ event: "media_route_failed", route: "key", error: "ContentKeyError" }]);
  });

  it("never puts the key, in any form, in a log line or an error body, and writes no audit row", async () => {
    const good = answerEditorPool();
    expect((await fetchKey(editorTokenFor().token)).status).toBe(200);
    expect(ran(good, SQL.audit)).toBe(false);
    resetPool();
    answerEditorPool({ media: editorRow({ copy_content_key_wrapped: WRAPPED_FOR_EDIT(CONTENT_KEY) }) });
    await fetchKey(editorTokenFor().token);
    resetPool();
    answerEditorPool(NOT_SERVED[2][1]);
    await fetchKey(editorTokenFor().token);
    const seen = [...output.lines(), ...bodies];
    expect(bodies).toHaveLength(2);
    for (const form of [...contentKeyForms(), WRAPPED_KEY.toString("hex"), WRAPPED_KEY.toString("base64")]) {
      expect(seen.filter((text) => text.includes(form))).toEqual([]);
    }
  });

  it("keeps giving the copy's key when an edit goes live during the editing session", async () => {
    answerEditorPool(NEVER_EDITED);
    const { token } = editorTokenFor();
    expect((await bytesOf(await fetchKey(token))).equals(CONTENT_KEY)).toBe(true);
    // The edit goes live: learners now play EDIT_RENDER_ID, and a learner's token for the copy ends.
    resetPool();
    const edited = answerEditorPool();
    const again = await fetchKey(token);
    expect(again.status).toBe(200);
    expect((await bytesOf(again)).equals(CONTENT_KEY)).toBe(true);
    expect(ran(edited, EDITOR_SQL.media)).toBe(true);
    signIn(learner);
    expect((await fetchKey(tokenFor().token)).status).toBe(403);
  });
});

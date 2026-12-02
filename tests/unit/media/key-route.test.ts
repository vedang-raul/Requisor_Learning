// GET /api/media/play/<token>/key/ (plan task 2.9; build 2.9, amendments 1, 2, 6 and 7): the live
// render's 16-byte content key, which the media playlists name as their key URI. Unlike the
// playlists, it needs the app's session too: the key goes only to the person the token was issued
// to, while they may still watch the lesson and the token's render is still live. The key's bytes
// never reach a log line or an error body.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { createHash } from "node:crypto";
import { getServerSession } from "next-auth/next";
import { GET as getKey, runtime } from "@/app/api/media/play/[token]/key/route";
import type { StaticCredentials } from "@/lib/media/client-options";
import { parseWrapSecrets, wrapContentKey } from "@/lib/media/content-keys";
import type { MediaConfig } from "@/lib/media/types";
import { resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { DRAFT, NO_LIVE_ASSET, colleague, learner, owner, watchRow } from "./fixtures/authorization";
import { RENDER_ID } from "./fixtures/hls-playlists";
import {
  CONTENT_KEY, EDIT_RENDER_ID, LESSON, REPLACEMENT_ASSET_ID, SQL, WRAPPED_KEY, answerPool, captureConsole, contentKeyForms, getRequest,
  liveRow, signIn, tokenFor, useRouteEnvironment,
} from "./fixtures/playback";
import { callWith, poolQuery, ran, resetPool } from "./fixtures/repository";
import { TEST_CREDENTIALS, capturingHandler, isolateAwsEnvironment, type CapturingHandler } from "./fixtures/s3";
import {
  TEST_OLD_WRAP_SECRET, TEST_PLAYBACK_TOKEN_SECRET, TEST_WRAP_SECRET, restoreSettingsVariables, useSettingsInProcessEnv,
} from "./fixtures/settings";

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
  signIn(learner);
  capture = capturingHandler();
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: capture.handler };
  bodies = [];
});

afterEach(() => {
  jest.restoreAllMocks();
  expect(capture.requests).toEqual([]);
});

const OCTETS = "application/octet-stream";

// Keeps each refusal's body, so a test can check that no form of the key is in any of them.
async function fetchKey(token: string, host?: string): Promise<Response> {
  const response = await getKey(getRequest(`/api/media/play/${token}/key/`, host), { params: Promise.resolve({ token }) });
  if (response.status !== 200) bodies.push(await response.clone().text());
  return response;
}

const accountKey = (userId: number): string => createHash("sha256").update(String(userId)).digest("hex");
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);
const bytesOf = async (response: Response): Promise<Buffer> => Buffer.from(await response.arrayBuffer());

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

describe("GET /api/media/play/<token>/key/: the checks before the key", () => {
  it("runs on Node", () => {
    expect(runtime).toBe("nodejs");
  });

  it("answers 503 to a request the dev guard refuses, before reading the session", async () => {
    expect((await fetchKey(tokenFor().token, "evil.example:3000")).status).toBe(503);
    expect(getServerSession).not.toHaveBeenCalled();
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers 401 without a session, even with a good token", async () => {
    signIn(null);
    expect((await fetchKey(tokenFor().token)).status).toBe(401);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers 503 when the pipeline is off, and runs no database query", async () => {
    const { token } = tokenFor();
    useSettingsInProcessEnv({ MEDIA_PIPELINE: "off" });
    expect((await fetchKey(token)).status).toBe(503);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers a generic 503 when the settings are bad, logging only the variables at fault", async () => {
    const { token } = tokenFor();
    switchSettings({ MEDIA_KEY_WRAP_SECRETS: "not-base64" });
    expect((await fetchKey(token)).status).toBe(503);
    expect(logged()).toEqual([{ event: "media_settings_invalid", route: "key", variables: ["MEDIA_KEY_WRAP_SECRETS"] }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each([
    ["is not a token", (): string => "not-a-token"],
    ["was tampered with", (): string => tampered(tokenFor().token)],
    ["has expired", (): string => tokenFor({}, Date.now() - 600_000).token],
    ["was issued to someone else", (): string => tokenFor({ userId: colleague.userId }).token],
  ])("answers 403 to a token that %s, and runs no database query", async (_, token) => {
    const response = await fetchKey(token());
    expect(response.status).toBe(403);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers 403 to a token signed with a secret the server no longer has", async () => {
    const { token } = tokenFor();
    switchSettings({ MEDIA_PLAYBACK_TOKEN_SECRET: `${TEST_PLAYBACK_TOKEN_SECRET}-rotated` });
    expect((await fetchKey(token)).status).toBe(403);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each([
    ["the lesson is gone", null],
    ["the video was detached", watchRow(NO_LIVE_ASSET)],
    ["the lesson went back to draft", watchRow(DRAFT)],
  ])("answers 403 once the person may no longer watch: %s", async (_, watch) => {
    const pool = answerPool({ watch });
    expect((await fetchKey(tokenFor().token)).status).toBe(403);
    expect(callWith(pool, SQL.watch).params).toEqual([LESSON]);
    expect(ran(pool, SQL.limit) || ran(pool, SQL.live)).toBe(false);
  });

  it("answers the app's 429 once the signed-in person is over the limit, before reading the live video", async () => {
    const pool = answerPool({ limited: true });
    const response = await fetchKey(tokenFor().token);
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("42");
    expect(callWith(pool, SQL.limit).params).toEqual(["media:key", accountKey(learner.userId), 60, 60_000]);
    expect(ran(pool, SQL.live)).toBe(false);
  });

  it.each([
    ["is no longer live", null],
    ["was replaced by another asset", liveRow({ asset_id: REPLACEMENT_ASSET_ID })],
    ["has another render current after an edit", liveRow({ render_id: EDIT_RENDER_ID })],
  ])("answers 403 when the token's video %s", async (_, live) => {
    const pool = answerPool({ live });
    expect((await fetchKey(tokenFor().token)).status).toBe(403);
    expect(callWith(pool, SQL.live).params).toEqual([LESSON]);
  });

  it("answers a generic 500 to a database fault, logging only the error's name", async () => {
    poolQuery.mockRejectedValue(new Error("connection to db.internal.example failed for user app"));
    expect((await fetchKey(tokenFor().token)).status).toBe(500);
    expect(logged()).toEqual([{ event: "media_route_failed", route: "key", error: "Error" }]);
  });
});

describe("GET /api/media/play/<token>/key/", () => {
  it("answers the live render's 16-byte key to the token's person, never stored", async () => {
    const pool = answerPool();
    const response = await fetchKey(tokenFor().token);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(OCTETS);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect((await bytesOf(response)).equals(CONTENT_KEY)).toBe(true);
    expect(callWith(pool, SQL.live).params).toEqual([LESSON]);
    expect(ran(pool, SQL.audit)).toBe(false);
  });

  it("lets the lesson's tutor fetch the key of a draft they preview", async () => {
    signIn(owner);
    answerPool({ watch: watchRow(DRAFT) });
    const response = await fetchKey(tokenFor({ userId: owner.userId }).token);
    expect(response.status).toBe(200);
    expect((await bytesOf(response)).equals(CONTENT_KEY)).toBe(true);
  });

  it("opens a key wrapped with an older secret that is still in the list", async () => {
    const { token } = tokenFor();
    switchSettings({ MEDIA_KEY_WRAP_SECRETS: `${TEST_WRAP_SECRET},${TEST_OLD_WRAP_SECRET}` });
    const older = wrapContentKey(CONTENT_KEY, parseWrapSecrets(TEST_OLD_WRAP_SECRET), RENDER_ID);
    answerPool({ live: liveRow({ content_key_wrapped: older }) });
    expect((await bytesOf(await fetchKey(token))).equals(CONTENT_KEY)).toBe(true);
  });

  it.each([
    ["was wrapped for another render", wrapContentKey(CONTENT_KEY, parseWrapSecrets(TEST_WRAP_SECRET), EDIT_RENDER_ID)],
    ["was wrapped with a secret the server does not have", wrapContentKey(CONTENT_KEY, parseWrapSecrets(TEST_OLD_WRAP_SECRET), RENDER_ID)],
    ["is damaged", Buffer.from(WRAPPED_KEY.map((byte, index) => (index === 20 ? byte ^ 1 : byte)))],
  ])("answers a generic 500 when the stored key %s, logging only the error's name", async (_, wrapped) => {
    answerPool({ live: liveRow({ content_key_wrapped: wrapped }) });
    const response = await fetchKey(tokenFor().token);
    expect(response.status).toBe(500);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(logged()).toEqual([{ event: "media_route_failed", route: "key", error: "ContentKeyError" }]);
  });

  it("logs nothing on success", async () => {
    answerPool();
    await fetchKey(tokenFor().token);
    expect(output.lines()).toEqual([]);
  });

  it("never puts the key, in any form, in a log line or an error body", async () => {
    answerPool();
    await fetchKey(tokenFor().token);
    answerPool({ live: liveRow({ content_key_wrapped: wrapContentKey(CONTENT_KEY, parseWrapSecrets(TEST_WRAP_SECRET), EDIT_RENDER_ID) }) });
    await fetchKey(tokenFor().token);
    answerPool({ live: liveRow({ render_id: EDIT_RENDER_ID }) });
    await fetchKey(tokenFor().token);
    const seen = [...output.lines(), ...bodies];
    expect(bodies).toHaveLength(2);
    for (const form of [...contentKeyForms(), WRAPPED_KEY.toString("hex"), WRAPPED_KEY.toString("base64")]) {
      expect(seen.filter((text) => text.includes(form))).toEqual([]);
    }
  });
});

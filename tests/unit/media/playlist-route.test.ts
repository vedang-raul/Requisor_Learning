// GET /api/media/play/<token>/<playlist> (plan task 2.9; build 2.9, amendments 1 to 4 and 7): the
// player's playlists, with no session; the token is the grant. Each fetch checks that the lesson's
// live video is still the asset and render the token names. master.m3u8 points at the token's
// rendition playlists, and each of those has presigned segment URLs and the token's key URL.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { createHash } from "node:crypto";
import { S3Client } from "@aws-sdk/client-s3";
import { getServerSession } from "next-auth/next";
import { GET as getPlaylist, runtime } from "@/app/api/media/play/[token]/[playlist]/route";
import type { StaticCredentials } from "@/lib/media/client-options";
import * as playback from "@/lib/media/playback";
import type { MediaConfig } from "@/lib/media/types";
import { resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { SIGN_CHUNK_SIZE } from "@/lib/server/media/sign-in-chunks";
import { signedPlaylists } from "@/lib/server/media/signed-playlists";
import { colleague } from "./fixtures/authorization";
import { HLS_PREFIX, PLACEHOLDER, RENDITIONS, mediaPlaylist, readPlaylist, segment } from "./fixtures/hls-playlists";
import {
  EDIT_RENDER_ID, LESSON, MEDIA_PLAYLISTS, REPLACEMENT_ASSET_ID, SQL, answerPool, captureConsole, getRequest, liveRow, tokenFor,
  useRouteEnvironment,
} from "./fixtures/playback";
import { callWith, poolAnswers, poolQuery, ran, resetPool, type FakeClient } from "./fixtures/repository";
import { TEST_CREDENTIALS, capturingHandler, isolateAwsEnvironment, type CapturingHandler } from "./fixtures/s3";
import { TEST_PLAYBACK_TOKEN_SECRET, restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";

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
  capture = capturingHandler();
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: capture.handler };
  // Tests at one clock share a token, so a playlist kept by one would answer the next.
  signedPlaylists.clear();
});

afterEach(() => {
  jest.restoreAllMocks();
  expect(capture.requests).toEqual([]);
  // The token is the grant: the player fetches playlists without the app's session.
  expect(getServerSession).not.toHaveBeenCalled();
});

const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);
const MASTER = "master.m3u8";
const MPEGURL = "application/vnd.apple.mpegurl";
const DELIVERY = "https://test-delivery.s3.us-east-2.amazonaws.com";

const fetchPlaylist = (token: string, playlist: string = MASTER, host?: string): Promise<Response> =>
  getPlaylist(getRequest(`/api/media/play/${token}/${playlist}`, host), { params: Promise.resolve({ token, playlist }) });
const at = (now: number): void => {
  jest.spyOn(Date, "now").mockReturnValue(now);
};
const accountKey = (userId: number): string => createHash("sha256").update(String(userId)).digest("hex");
const uriLines = (text: string): readonly string[] => text.split("\n").filter((line) => line !== "" && !line.startsWith("#"));
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);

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

function forAnotherUser(token: string): string {
  const [payload, mac] = token.split(".");
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
  return `${Buffer.from(JSON.stringify({ ...claims, userId: colleague.userId })).toString("base64url")}.${mac}`;
}

// When a presigned URL stops working: its X-Amz-Date, which the signer floors to the second, plus X-Amz-Expires.
function urlEnd(line: string): number {
  const query = new URL(line).searchParams;
  const date = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(query.get("X-Amz-Date") ?? "");
  if (date === null) throw new Error("the URL has no X-Amz-Date");
  const [year, month, day, hour, minute, second] = date.slice(1).map(Number);
  return Date.UTC(year, month - 1, day, hour, minute, second) + Number(query.get("X-Amz-Expires")) * 1000;
}

// Only the clock is faked (Date, and the default dates Intl formats with it). The timers stay real:
// the route yields between chunks with setImmediate, and the SDK runs on promises.
function fakeOnlyTheDate(): void {
  jest.useFakeTimers({
    doNotFake: [
      "hrtime", "nextTick", "performance", "queueMicrotask", "requestAnimationFrame", "cancelAnimationFrame", "requestIdleCallback",
      "cancelIdleCallback", "setImmediate", "clearImmediate", "setInterval", "clearInterval", "setTimeout", "clearTimeout",
    ],
  });
}

type Presign = typeof playback.presignGet;

/**
 * Real signing on a clock that moves: beforeMs between the route working out a URL's lifetime and
 * the signer reading its own clock, and afterChunkMs after the last signing of each chunk, as other
 * requests run while the route yields.
 */
function slowSigner(beforeMs: number, afterChunkMs = 0): jest.SpyInstance {
  const sign: Presign = playback.presignGet;
  let signed = 0;
  return jest.spyOn(playback, "presignGet").mockImplementation(async (...args: Parameters<Presign>) => {
    jest.setSystemTime(Date.now() + beforeMs);
    const url = await sign(...args);
    signed += 1;
    if (signed % SIGN_CHUNK_SIZE === 0) jest.setSystemTime(Date.now() + afterChunkMs);
    return url;
  });
}

const liveReads = (pool: FakeClient): number => pool.calls.filter((call) => call.sql.includes(SQL.live)).length;

// Checks the condition after each turn of the event loop, by which time every promise that could
// settle has, so each fetch has gone as far as it can.
async function untilTrue(condition: () => boolean): Promise<void> {
  for (let turn = 0; !condition(); turn += 1) {
    if (turn === 50) throw new Error("the condition never held");
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

describe("GET /api/media/play/<token>/<playlist>: the checks before the work", () => {
  it("runs on Node", () => {
    expect(runtime).toBe("nodejs");
  });

  it("answers 503 to a request the dev guard refuses, and runs no database query", async () => {
    const response = await fetchPlaylist(tokenFor().token, MASTER, "evil.example:3000");
    expect(response.status).toBe(503);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each(["key", "master.ts", "master.m3u8.bak", "../master.m3u8", ".m3u8", "master m3u8.m3u8"])(
    "answers 404 to %p, which is no playlist's name, before reading the settings",
    async (name) => {
      useSettingsInProcessEnv({ MEDIA_PIPELINE: "off" });
      const response = await fetchPlaylist("not-a-token", name);
      expect(response.status).toBe(404);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(poolQuery).not.toHaveBeenCalled();
    },
  );

  it("answers 503 when the pipeline is off, and runs no database query", async () => {
    const { token } = tokenFor();
    useSettingsInProcessEnv({ MEDIA_PIPELINE: "off" });
    expect((await fetchPlaylist(token)).status).toBe(503);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers a generic 503 when the settings are bad, logging only the variables at fault", async () => {
    const { token } = tokenFor();
    switchSettings({ MEDIA_PLAYBACK_TOKEN_SECRET: "too-short" });
    expect((await fetchPlaylist(token)).status).toBe(503);
    expect(logged()).toEqual([{ event: "media_settings_invalid", route: "playlist", variables: ["MEDIA_PLAYBACK_TOKEN_SECRET"] }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each([
    ["is not a token", (): string => "not-a-token"],
    ["was tampered with", (): string => tampered(tokenFor().token)],
    ["was changed to name another user", (): string => forAnotherUser(tokenFor().token)],
  ])("answers 403 to a token that %s, and runs no database query", async (_, token) => {
    const response = await fetchPlaylist(token());
    expect(response.status).toBe(403);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers 403 to a token signed with a secret the server no longer has", async () => {
    const { token } = tokenFor();
    switchSettings({ MEDIA_PLAYBACK_TOKEN_SECRET: `${TEST_PLAYBACK_TOKEN_SECRET}-rotated` });
    expect((await fetchPlaylist(token)).status).toBe(403);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers 403 to a token at its expiry, and runs no database query", async () => {
    const { token, claims } = tokenFor({}, NOW);
    at(claims.exp);
    expect((await fetchPlaylist(token)).status).toBe(403);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers the app's 429 once the token's user is over the limit, before reading the live video", async () => {
    const pool = answerPool({ limited: true });
    const response = await fetchPlaylist(tokenFor({ userId: colleague.userId }).token);
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("42");
    expect(callWith(pool, SQL.limit).params).toEqual(["media:playlist", accountKey(colleague.userId), 120, 60_000]);
    expect(ran(pool, SQL.live)).toBe(false);
  });

  // master_480p.m3u8 is no playlist of the render: the limit comes before the live read that would say so.
  it.each(["master_720p.m3u8", "master_480p.m3u8"])(
    "answers the app's 429 once the token's user is over the rendition limit (%s): 20 a minute in its own scope, before reading the live video",
    async (name) => {
      const pool = answerPool({ limited: true });
      const response = await fetchPlaylist(tokenFor({ userId: colleague.userId }).token, name);
      expect(response.status).toBe(429);
      expect(response.headers.get("Retry-After")).toBe("42");
      expect(callWith(pool, SQL.limit).params).toEqual(["media:rendition", accountKey(colleague.userId), 20, 60_000]);
      expect(ran(pool, SQL.live)).toBe(false);
    },
  );

  it.each([
    ["is no longer live: detached, deleted or no longer ready", null],
    ["was replaced by another asset", liveRow({ asset_id: REPLACEMENT_ASSET_ID })],
    ["has another render current after an edit", liveRow({ render_id: EDIT_RENDER_ID })],
  ])("answers 403 when the token's video %s", async (_, live) => {
    const pool = answerPool({ live });
    expect((await fetchPlaylist(tokenFor().token, "master_720p.m3u8")).status).toBe(403);
    expect(callWith(pool, SQL.live).params).toEqual([LESSON]);
  });

  it("answers a generic 500 to a database fault, logging only the error's name", async () => {
    poolAnswers([[SQL.limit, [{ allowed: true, retry_ms: 0 }]], [SQL.live, new Error("relation media_renders is locked by pid 4242")]]);
    expect((await fetchPlaylist(tokenFor().token)).status).toBe(500);
    expect(logged()).toEqual([{ event: "media_route_failed", route: "playlist", error: "Error" }]);
  });

  it("writes no audit row: the session that issued the token wrote one", async () => {
    const pool = answerPool();
    await fetchPlaylist(tokenFor().token);
    await fetchPlaylist(tokenFor().token, "master_360p.m3u8");
    expect(ran(pool, SQL.audit)).toBe(false);
  });
});

describe("GET /api/media/play/<token>/master.m3u8", () => {
  it("answers the stored master with each rendition's URL under the same token, never stored", async () => {
    answerPool();
    const { token } = tokenFor();
    const response = await fetchPlaylist(token);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(MPEGURL);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const expected = readPlaylist("master.m3u8").replace(/^(master_\d+p\.m3u8)$/gm, `/api/media/play/${token}/$1`);
    expect(await response.text()).toBe(expected);
    expect(output.lines()).toEqual([]);
  });

  it("presigns nothing", async () => {
    answerPool();
    const presign = jest.spyOn(playback, "presignGet");
    await fetchPlaylist(tokenFor().token);
    expect(presign).not.toHaveBeenCalled();
  });
});

describe("GET /api/media/play/<token>/<rendition>.m3u8", () => {
  beforeEach(() => at(NOW));

  it.each(RENDITIONS)("answers %s with presigned segments and the token's key URL, never stored", async (name) => {
    answerPool();
    const { token } = tokenFor();
    const response = await fetchPlaylist(token, name);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(MPEGURL);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const text = await response.text();
    const urls = uriLines(text).map((line) => new URL(line));
    expect(urls.map((url) => `${url.origin}${url.pathname}`)).toEqual(
      uriLines(readPlaylist(name)).map((segment) => `${DELIVERY}/${HLS_PREFIX}${segment}`),
    );
    expect(urls.every((url) => url.searchParams.get("response-cache-control") === "private, no-store")).toBe(true);
    expect(text).toContain(`#EXT-X-KEY:METHOD=AES-128,URI="/api/media/play/${token}/key/"`);
    expect(text).not.toContain(PLACEHOLDER);
  });

  it("signs each segment once, in order, with one presigning client and, while the clock stands still, one expiry", async () => {
    answerPool();
    const presign = jest.spyOn(playback, "presignGet");
    await fetchPlaylist(tokenFor().token, "master_720p.m3u8");
    expect(presign.mock.calls.map(([, , key]) => key)).toEqual(uriLines(readPlaylist("master_720p.m3u8")).map((s) => `${HLS_PREFIX}${s}`));
    expect(new Set(presign.mock.calls.map(([, s3]) => s3)).size).toBe(1);
    expect(presign.mock.calls[0][1]).toBeInstanceOf(S3Client);
    // A fresh token has the TTL's 600 s left; each URL keeps a second of margin inside it.
    expect(new Set(presign.mock.calls.map(([, , , expiresIn]) => expiresIn))).toEqual(new Set([599]));
  });

  const expiriesFor = async (token: string): Promise<readonly (string | null)[]> => {
    answerPool();
    const text = await (await fetchPlaylist(token, "master_360p.m3u8")).text();
    return [...new Set(uriLines(text).map((line) => new URL(line).searchParams.get("X-Amz-Expires")))];
  };

  // The signer stamps each URL from its own clock, floored to the second and read a moment after the
  // route's, so a URL's lifetime is counted from a second past now and ends that much inside the token.
  it("makes segment URLs end a second inside the token when it has less time left than the TTL", async () => {
    expect(await expiriesFor(tokenFor({}, NOW - 300_000).token)).toEqual(["299"]);
  });

  it("makes segment URLs last the TTL when the token has longer left", async () => {
    expect(await expiriesFor(tokenFor({}, NOW, 900).token)).toEqual(["600"]);
  });

  it("signs for one second when exactly two are left", async () => {
    expect(await expiriesFor(tokenFor({}, NOW - 600_000 + 2_000).token)).toEqual(["1"]);
  });

  it.each([
    ["under a second left", 500],
    ["under two seconds left, so under one once the second of margin is kept", 1_999],
  ])("answers 403 when the token has %s, too little to sign for", async (_, msLeft) => {
    const pool = answerPool();
    const presign = jest.spyOn(playback, "presignGet");
    const response = await fetchPlaylist(tokenFor({}, NOW - 600_000 + msLeft).token, "master_360p.m3u8");
    expect(response.status).toBe(403);
    expect(ran(pool, SQL.live)).toBe(true);
    expect(presign).not.toHaveBeenCalled();
  });

  it("answers a generic 500 when the expiry fails for any other reason", async () => {
    answerPool();
    jest.spyOn(playback, "presignExpiry").mockImplementation(() => {
      throw new TypeError("ttlSeconds must be a whole number of seconds");
    });
    expect((await fetchPlaylist(tokenFor().token, "master_360p.m3u8")).status).toBe(500);
    expect(logged()).toEqual([{ event: "media_route_failed", route: "playlist", error: "TypeError" }]);
  });

  it.each(["master_480p.m3u8", "MASTER_720P.m3u8"])("answers 404 to %s, which the render does not have", async (name) => {
    const pool = answerPool();
    const response = await fetchPlaylist(tokenFor().token, name);
    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(ran(pool, SQL.live)).toBe(true);
  });

  it("logs nothing on success: no token, no URL and no playlist text", async () => {
    answerPool();
    await fetchPlaylist(tokenFor().token, "master_1080p.m3u8");
    expect(output.lines()).toEqual([]);
  });

  // Each rendition is signed once per token and kept until the token expires (plan task S1), so
  // repeats, retries and fetches at once cost no more signing. Every check still runs first.
  it("signs a rendition once per token: the same token's next fetch gets the kept playlist", async () => {
    answerPool();
    const presign = jest.spyOn(playback, "presignGet");
    const get = jest.spyOn(signedPlaylists, "get");
    const { token, claims } = tokenFor();
    const first = await fetchPlaylist(token, "master_720p.m3u8");
    // A second later, so an expiry worked out afresh from the clock would differ from the token's.
    at(NOW + 1_000);
    const answers = [first, await fetchPlaylist(token, "master_720p.m3u8")];
    for (const response of answers) {
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe(MPEGURL);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    }
    expect(presign).toHaveBeenCalledTimes(12);
    expect(get.mock.calls.map((call) => call.slice(0, 3))).toEqual([
      [token, "master_720p.m3u8", claims.exp],
      [token, "master_720p.m3u8", claims.exp],
    ]);
    const [firstText, secondText] = await Promise.all(answers.map((response) => response.text()));
    expect(secondText).toBe(firstText);
    expect(output.lines()).toEqual([]);
  });

  it("shares one signing between two fetches of the same rendition at once", async () => {
    const pool = answerPool();
    const { token } = tokenFor();
    const sign: Presign = playback.presignGet;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const presign = jest.spyOn(playback, "presignGet").mockImplementation(async (...args: Parameters<Presign>) => {
      calls += 1;
      if (calls === 1) await gate;
      return sign(...args);
    });
    const fetches = [fetchPlaylist(token, "master_720p.m3u8"), fetchPlaylist(token, "master_720p.m3u8")];
    await untilTrue(() => liveReads(pool) === 2);
    release();
    const answers = await Promise.all(fetches);
    expect(presign).toHaveBeenCalledTimes(12);
    expect(answers.map((response) => response.status)).toEqual([200, 200]);
    const [first, second] = await Promise.all(answers.map((response) => response.text()));
    expect(second).toBe(first);
  });

  it("signs again for another token, and each answer names its own token's key", async () => {
    answerPool();
    const presign = jest.spyOn(playback, "presignGet");
    const mine = tokenFor().token;
    const other = tokenFor({}, NOW - 1_000).token;
    const mineText = await (await fetchPlaylist(mine, "master_720p.m3u8")).text();
    const otherText = await (await fetchPlaylist(other, "master_720p.m3u8")).text();
    expect(presign).toHaveBeenCalledTimes(24);
    expect(mineText).toContain(`#EXT-X-KEY:METHOD=AES-128,URI="/api/media/play/${mine}/key/"`);
    expect(otherText).toContain(`#EXT-X-KEY:METHOD=AES-128,URI="/api/media/play/${other}/key/"`);
  });

  it("signs each rendition of one token on its own", async () => {
    answerPool();
    const presign = jest.spyOn(playback, "presignGet");
    const { token } = tokenFor();
    const segmentsOf = async (name: "master_720p.m3u8" | "master_360p.m3u8"): Promise<readonly string[]> => {
      const text = await (await fetchPlaylist(token, name)).text();
      return uriLines(text).map((line) => `${new URL(line).origin}${new URL(line).pathname}`);
    };
    const storedSegments = (name: "master_720p.m3u8" | "master_360p.m3u8"): readonly string[] =>
      uriLines(readPlaylist(name)).map((stored) => `${DELIVERY}/${HLS_PREFIX}${stored}`);
    const high = await segmentsOf("master_720p.m3u8");
    const low = await segmentsOf("master_360p.m3u8");
    expect(presign).toHaveBeenCalledTimes(24);
    expect(high).toEqual(storedSegments("master_720p.m3u8"));
    expect(low).toEqual(storedSegments("master_360p.m3u8"));
  });

  it("answers 403 from a kept playlist once the token's video is replaced", async () => {
    answerPool();
    const presign = jest.spyOn(playback, "presignGet");
    const { token } = tokenFor();
    expect((await fetchPlaylist(token, "master_720p.m3u8")).status).toBe(200);
    answerPool({ live: liveRow({ asset_id: REPLACEMENT_ASSET_ID }) });
    expect((await fetchPlaylist(token, "master_720p.m3u8")).status).toBe(403);
    expect(presign).toHaveBeenCalledTimes(12);
  });

  it("answers 403 from a kept playlist once the token has under 2 s left", async () => {
    answerPool();
    const presign = jest.spyOn(playback, "presignGet");
    const { token } = tokenFor({}, NOW - 590_000);
    expect((await fetchPlaylist(token, "master_720p.m3u8")).status).toBe(200);
    at(NOW + 8_500);
    expect((await fetchPlaylist(token, "master_720p.m3u8")).status).toBe(403);
    expect(presign).toHaveBeenCalledTimes(12);
  });

  it("answers the 429 for a kept playlist, before reading the live video", async () => {
    answerPool();
    const presign = jest.spyOn(playback, "presignGet");
    const { token } = tokenFor();
    expect((await fetchPlaylist(token, "master_720p.m3u8")).status).toBe(200);
    const pool = answerPool({ limited: true });
    expect((await fetchPlaylist(token, "master_720p.m3u8")).status).toBe(429);
    expect(ran(pool, SQL.live)).toBe(false);
    expect(presign).toHaveBeenCalledTimes(12);
  });

  it("keeps no playlist after a failed signing", async () => {
    answerPool();
    const presign = jest.spyOn(playback, "presignGet").mockRejectedValueOnce(new Error("socket hang up"));
    const { token } = tokenFor();
    expect((await fetchPlaylist(token, "master_720p.m3u8")).status).toBe(500);
    expect(logged()).toEqual([{ event: "media_route_failed", route: "playlist", error: "Error" }]);
    expect((await fetchPlaylist(token, "master_720p.m3u8")).status).toBe(200);
    expect(presign).toHaveBeenCalledTimes(13);
  });

  // After a redeploy that lowers the TTL, a token the old process issued has more time left than
  // this TTL, so its links end before it does: a copy kept until the token's expiry would outlive them.
  it("keeps nothing for a token with more time left than the TTL, whose links last only the TTL", async () => {
    answerPool();
    const presign = jest.spyOn(playback, "presignGet");
    const get = jest.spyOn(signedPlaylists, "get");
    const { token } = tokenFor({}, NOW, 900);
    const statuses = [(await fetchPlaylist(token, "master_360p.m3u8")).status, (await fetchPlaylist(token, "master_360p.m3u8")).status];
    expect(statuses).toEqual([200, 200]);
    expect(presign).toHaveBeenCalledTimes(24);
    expect(get).not.toHaveBeenCalled();
  });
});

// Signing a long playlist takes time (about 250 ms at the cap, more under load), and the signer
// stamps each URL from its own clock. No URL may outlive the token, so each one's lifetime is
// worked out just before it is signed (review SB-SEC-1; ARCHITECTURE.md's threat table).
describe("GET /api/media/play/<token>/<rendition>.m3u8 while signing takes time", () => {
  // 12:00:00.900, so the first second boundary comes a moment after signing starts.
  const START = NOW + 900;
  const RENDITION = "master_360p.m3u8";
  // Two full chunks and one more key, so the route yields twice between signings.
  const SEGMENTS = 2 * SIGN_CHUNK_SIZE + 1;
  const LONG = mediaPlaylist(
    Array.from({ length: SEGMENTS }, (_, index) => segment(`master_360p_${String(index + 1).padStart(5, "0")}.ts`)).flat(),
  );

  beforeEach(() => {
    fakeOnlyTheDate();
    jest.setSystemTime(START);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("ends every segment URL by the token's expiry while the clock crosses second boundaries, within chunks and between them", async () => {
    answerPool({ live: liveRow({ media_playlists: { ...MEDIA_PLAYLISTS, [RENDITION]: LONG } }) });
    // 59.05 s left when signing starts: under the TTL, so the token, not the TTL, bounds each URL.
    const { token, claims } = tokenFor({}, START + 59_050 - 600_000);
    const presign = slowSigner(10, 250);
    const response = await fetchPlaylist(token, RENDITION);
    expect(response.status).toBe(200);
    const urls = uriLines(await response.text());
    expect(urls).toHaveLength(SEGMENTS);
    expect(presign).toHaveBeenCalledTimes(SEGMENTS);
    // Worth something only if signing really crossed second boundaries: 4.5 s from 12:00:00.900.
    expect(new Set(urls.map((url) => new URL(url).searchParams.get("X-Amz-Date"))).size).toBeGreaterThanOrEqual(5);
    expect(urls.map(urlEnd).filter((end) => end > claims.exp)).toEqual([]);
  });

  it("answers the same 403 as any refused token, and no playlist, when the token runs out partway through signing", async () => {
    answerPool();
    // 2.5 s left: enough for the check before signing, and for six signings 100 ms apart. The
    // seventh would find under a second left once the second of margin is kept.
    const { token } = tokenFor({}, START + 2_500 - 600_000);
    const presign = slowSigner(100);
    const response = await fetchPlaylist(token, RENDITION);
    expect(response.status).toBe(403);
    expect(response.headers.get("Content-Type")).toMatch(/^application\/json/);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ error: "This video link is no longer valid." });
    expect(presign).toHaveBeenCalledTimes(6);
    expect(output.lines()).toEqual([]);
  });

  it("answers a generic 500 when a segment fails to sign for any other reason, logging only the error's name", async () => {
    answerPool();
    jest.spyOn(playback, "presignGet").mockRejectedValue(new TypeError("key must be under arn:aws:s3:::test-delivery"));
    expect((await fetchPlaylist(tokenFor().token, RENDITION)).status).toBe(500);
    expect(logged()).toEqual([{ event: "media_route_failed", route: "playlist", error: "TypeError" }]);
  });

  // Here because the signer stamps X-Amz-Date from new Date(), which at() leaves alone.
  it("answers the kept playlist unchanged later in the token's life, every link still ending by the token's expiry", async () => {
    answerPool();
    // 59.05 s left at the first fetch: under the TTL, so the token bounds each link and the text is kept.
    const { token, claims } = tokenFor({}, START + 59_050 - 600_000);
    const presign = jest.spyOn(playback, "presignGet");
    const first = await (await fetchPlaylist(token, RENDITION)).text();
    jest.setSystemTime(START + 30_000);
    const response = await fetchPlaylist(token, RENDITION);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(first);
    expect(presign).toHaveBeenCalledTimes(12);
    const ends = uriLines(first).map(urlEnd);
    expect(ends).toHaveLength(12);
    expect(ends.filter((end) => end <= claims.exp - 3_000 || end > claims.exp)).toEqual([]);
  });
});

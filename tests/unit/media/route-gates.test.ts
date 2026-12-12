// The checks every media route shares (plan Phase 2 route rules; build 2.9, amendment 1): the dev
// guard, the settings, the rate limit, the answer to an unexpected error and the poster key the
// two lesson routes may sign (B17). Each log line holds a fixed event and the route's name, plus:
// for the dev guard, a fixed hint; for bad settings, the variables at fault; for an unexpected
// error, its name. Never a value.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import * as settingsModule from "@/lib/server/media/settings";
import type { RequestAccess } from "@/lib/server/access";
import type { LiveMedia } from "@/lib/server/media/lesson-media";
import {
  NO_STORE, awsFailure, devGuardRefusal, isMediaRoute, posterKeyOrWarn, rateLimitRefusal, refusal, routeFailure, settingsOrRefusal, whoOf,
  type MediaRoute,
} from "@/lib/server/media/route-gates";
import { getMediaSettings, resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { isRefusalOf, loose, thrownBy } from "./fixtures/errors";
import { ASSET_ID, OTHER_RENDER_ID, RENDER_ID, RENDER_PREFIX } from "./fixtures/hls-playlists";
import { isolateAwsEnvironment, s3Exception } from "./fixtures/s3";
import { restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";

isolateAwsEnvironment();
restoreSettingsVariables();

const LOOPBACK = "MEDIA_DEV_LOOPBACK";
let savedLoopback: string | undefined;
let logged: jest.SpyInstance[] = [];

beforeEach(() => {
  savedLoopback = process.env[LOOPBACK];
  resetMediaSettingsForTests();
  logged = (["error", "warn", "info", "log", "debug"] as const).map((level) => jest.spyOn(console, level).mockImplementation(() => undefined));
});

afterEach(() => {
  if (savedLoopback === undefined) delete process.env[LOOPBACK];
  else process.env[LOOPBACK] = savedLoopback;
  for (const spy of logged) spy.mockRestore();
  jest.restoreAllMocks();
});

afterAll(() => resetMediaSettingsForTests());

/** Every line the console was given, in order. */
const consoleLines = (): readonly string[] => logged.flatMap((spy) => spy.mock.calls.map((args: unknown[]) => args.map(String).join(" ")));
const onlyLine = (): Record<string, unknown> => {
  const lines = consoleLines();
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0]) as Record<string, unknown>;
};

const requestTo = (host: string): Request => new Request("http://localhost:3000/api/media/play/t/key/", { headers: { host } });
const bodyOf = async (response: Response): Promise<unknown> => response.json();

describe("refusal", () => {
  it.each([400, 403, 404, 500, 503] as const)("answers %i as JSON that no one may store", async (status) => {
    const response = refusal(status, "No video found.");
    expect(response.status).toBe(status);
    expect(response.headers.get("Cache-Control")).toBe(NO_STORE);
    expect(await bodyOf(response)).toEqual({ error: "No video found." });
  });

  it("keeps no copy anywhere: private, no-store", () => {
    expect(NO_STORE).toBe("private, no-store");
  });

  it.each([200, 302, 401, 429, 404.5, "404"])("refuses the status %p, which a route never refuses with here", (status) => {
    expect(isRefusalOf(thrownBy(() => refusal(loose<404>(status), "No.")), "status")).toBe(true);
  });

  it.each(["", 5, null])("refuses the message %p", (error) => {
    expect(isRefusalOf(thrownBy(() => refusal(404, loose<string>(error))), "error")).toBe(true);
  });
});

describe("devGuardRefusal", () => {
  it("lets a request through when the dev guard allows it", () => {
    process.env[LOOPBACK] = "1";
    expect(devGuardRefusal(requestTo("localhost:3000"), "key")).toBeNull();
    expect(consoleLines()).toEqual([]);
  });

  it("answers 503 to a request the dev guard refuses, and logs how to start the app, not the host", async () => {
    process.env[LOOPBACK] = "1";
    const response = devGuardRefusal(requestTo("evil.example:3000"), "playlist") as Response;
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe(NO_STORE);
    expect(await bodyOf(response)).toEqual({ error: "Lecture video is not available on this server." });
    expect(onlyLine()).toEqual({ event: "media_dev_guard_refused", route: "playlist", fix: "start the app with npm run dev:local" });
    expect(consoleLines().join("\n")).not.toContain("evil.example");
  });

  it("refuses every request outside production when npm run dev:local did not start the server", () => {
    delete process.env[LOOPBACK];
    expect(devGuardRefusal(requestTo("localhost:3000"), "poster")?.status).toBe(503);
  });

  it("refuses a route name it does not know", () => {
    expect(isRefusalOf(thrownBy(() => devGuardRefusal(requestTo("localhost:3000"), loose<MediaRoute>("upload"))), "route")).toBe(true);
  });
});

describe("settingsOrRefusal", () => {
  it("gives the settings when the pipeline is on and its settings pass", () => {
    useSettingsInProcessEnv();
    expect(settingsOrRefusal("playback_session")).toBe(getMediaSettings());
  });

  it("answers 503 when the pipeline is off, and logs nothing", async () => {
    useSettingsInProcessEnv({ MEDIA_PIPELINE: "off" });
    const response = settingsOrRefusal("key") as Response;
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe(NO_STORE);
    expect(await bodyOf(response)).toEqual({ error: "Lecture video is switched off." });
    expect(consoleLines()).toEqual([]);
  });

  it("answers a generic 503 when the settings are bad, and logs only the variables at fault", async () => {
    useSettingsInProcessEnv({ MEDIA_DELIVERY_BUCKET: "Not_A_Bucket", MEDIA_KEY_WRAP_SECRETS: "c2hvcnQ=" });
    const response = settingsOrRefusal("poster") as Response;
    expect(response.status).toBe(503);
    expect(await bodyOf(response)).toEqual({ error: "Lecture video is not available right now." });
    expect(onlyLine()).toEqual({
      event: "media_settings_invalid", route: "poster", variables: ["MEDIA_DELIVERY_BUCKET", "MEDIA_KEY_WRAP_SECRETS"],
    });
    expect(consoleLines().join("\n")).not.toMatch(/Not_A_Bucket|c2hvcnQ/);
  });

  it("answers the generic 503 in production with the pipeline on, and logs only MEDIA_PIPELINE (L11)", async () => {
    useSettingsInProcessEnv({ NODE_ENV: "production" });
    const response = settingsOrRefusal("upload_complete") as Response;
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe(NO_STORE);
    expect(await bodyOf(response)).toEqual({ error: "Lecture video is not available right now." });
    expect(onlyLine()).toEqual({ event: "media_settings_invalid", route: "upload_complete", variables: ["MEDIA_PIPELINE"] });
  });

  // FB-LANGS B4 (design 3.5): a conflicting MEDIA_CAPTION_TRANSLATE reads as off, so the route works on.
  it("gives the settings, not a 503, for MEDIA_CAPTION_TRANSLATE on beside captions that aren't auto, and logs only its one warning", () => {
    useSettingsInProcessEnv({ MEDIA_CAPTION_TRANSLATE: "on" });
    const settings = settingsOrRefusal("lesson_status");
    expect(settings).toBe(getMediaSettings());
    expect(settings instanceof Response ? "a refusal" : settings.media.translateCaptions).toBe(false);
    expect(onlyLine()).toEqual({ event: "media_caption_translate_ignored", variable: "MEDIA_CAPTION_TRANSLATE" });
  });

  it("lets any other error through, since it is a fault rather than a setting", () => {
    const fault = new Error("not a settings problem");
    jest.spyOn(settingsModule, "getMediaSettings").mockImplementation(() => {
      throw fault;
    });
    expect(thrownBy(() => settingsOrRefusal("playlist"))).toBe(fault);
  });

  it("refuses a route name it does not know", () => {
    expect(isRefusalOf(thrownBy(() => settingsOrRefusal(loose<MediaRoute>("PLAYLIST"))), "route")).toBe(true);
  });
});

describe("whoOf", () => {
  const access: RequestAccess = { userId: 60, email: "learner@example.edu", role: "employee", superAdmin: false, universityId: 11 };

  it("gives the person as the access checks take them: not pending, and without the email", () => {
    expect(whoOf(access)).toEqual({ userId: 60, role: "employee", superAdmin: false, universityId: 11, pending: false });
  });

  it.each([null, "learner@example.edu", 60])("refuses %p", (value) => {
    expect(isRefusalOf(thrownBy(() => whoOf(loose<RequestAccess>(value))), "access")).toBe(true);
  });
});

describe("rateLimitRefusal", () => {
  const limiterAnswering = (limited: boolean, retryAfterMs: number) => ({ check: jest.fn(async () => ({ limited, retryAfterMs })) });

  it("lets the request through while the person is under the limit, keyed by their id", async () => {
    const limiter = limiterAnswering(false, 0);
    expect(await rateLimitRefusal(limiter, 60)).toBeNull();
    expect(limiter.check).toHaveBeenCalledWith("60");
  });

  it("answers the app's 429 with Retry-After once they are over it", async () => {
    const response = (await rateLimitRefusal(limiterAnswering(true, 1500), 60)) as Response;
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("2");
    expect(await bodyOf(response)).toEqual({ error: "Too many requests. Please wait a moment before trying again." });
  });

  it.each([
    ["limiter", null, 60],
    ["limiter", {}, 60],
    ["userId", { check: jest.fn() }, 0],
    ["userId", { check: jest.fn() }, "60"],
  ])("refuses a bad %s", async (field, limiter, userId) => {
    const call = () => rateLimitRefusal(loose<{ check: () => Promise<never> }>(limiter), loose<number>(userId));
    expect(isRefusalOf(await call().catch((error: unknown) => error), field)).toBe(true);
  });
});

describe("routeFailure", () => {
  it("answers a generic 500 and logs the error's name only, never its message", async () => {
    const response = routeFailure("key", new RangeError("arn:aws:s3:::test-delivery key bytes 00112233"));
    expect(response.status).toBe(500);
    expect(response.headers.get("Cache-Control")).toBe(NO_STORE);
    expect(await bodyOf(response)).toEqual({ error: "Lecture video is not available right now." });
    expect(onlyLine()).toEqual({ event: "media_route_failed", route: "key", error: "RangeError" });
  });

  it("logs a thrown value that is not an Error as unknown", () => {
    routeFailure("playlist", "a thrown string with a secret in it");
    expect(onlyLine()).toEqual({ event: "media_route_failed", route: "playlist", error: "unknown" });
  });

  it("refuses a route name it does not know", () => {
    expect(isRefusalOf(thrownBy(() => routeFailure(loose<MediaRoute>(""), new Error("x"))), "route")).toBe(true);
  });

  // E2b's GET /api/media/assets/<assetId>/editor/.
  it("knows the editor's session route by name, so its log lines can name it", () => {
    expect(isMediaRoute("editor_session")).toBe(true);
    routeFailure("editor_session", new Error("x"));
    expect(onlyLine()).toEqual({ event: "media_route_failed", route: "editor_session", error: "Error" });
  });

  // PTb's GET /api/media/assets/<assetId>/editor/audio/, whose HEAD can fail.
  it("RG1 knows the editor's audio route by name, so its log lines can name it", async () => {
    expect(isMediaRoute("editor_audio")).toBe(true);
    const response = awsFailure("editor_audio", s3Exception("AccessDenied", 403));
    expect([response.status, await bodyOf(response)]).toEqual([502, { error: "Lecture video is not available right now." }]);
    expect(onlyLine()).toEqual({ event: "media_aws_failed", route: "editor_audio", error: "AccessDenied", httpStatus: 403 });
  });
});

describe("posterKeyOrWarn", () => {
  const POSTER_KEY = `${RENDER_PREFIX}posters/poster.0000000.jpg`;
  const live = (posterKey: string | null): LiveMedia => ({
    assetId: ASSET_ID, renderId: RENDER_ID, masterPlaylist: "#EXTM3U\n", mediaPlaylists: {}, renditions: [],
    contentKeyWrapped: new Uint8Array(45), posterKey, edited: false, kept: null,
  });

  it("gives the live render's poster key, one file in its posters/ folder, and logs nothing", () => {
    expect(posterKeyOrWarn(TEST_MEDIA_CONFIG, live(POSTER_KEY), "poster")).toBe(POSTER_KEY);
    expect(consoleLines()).toEqual([]);
  });

  it("gives null and logs nothing when the render simply has no poster", () => {
    expect(posterKeyOrWarn(TEST_MEDIA_CONFIG, live(null), "playback_session")).toBeNull();
    expect(consoleLines()).toEqual([]);
  });

  // Ingest stored a key the routes must not sign: a fault someone has to find, so it is logged,
  // by its event and the route alone (pre-flight B17).
  it.each([
    ["another render's poster", `dev-test/assets/${ASSET_ID}/renders/${OTHER_RENDER_ID}/posters/poster.0000000.jpg`],
    ["a segment in the render's hls/ folder", `${RENDER_PREFIX}hls/master_720p_00001.ts`],
  ])("gives null for %s, and logs only the event and the route: no key, id or folder", (_, posterKey) => {
    expect(posterKeyOrWarn(TEST_MEDIA_CONFIG, live(posterKey), "poster")).toBeNull();
    expect(onlyLine()).toEqual({ event: "media_poster_key_refused", route: "poster" });
    expect(consoleLines().join("\n")).not.toMatch(new RegExp(`${ASSET_ID}|${RENDER_ID}|${OTHER_RENDER_ID}|posters/|hls/|dev-test`));
  });

  it("refuses a route name it does not know, before it checks the key", () => {
    const call = () => posterKeyOrWarn(TEST_MEDIA_CONFIG, live(`${RENDER_PREFIX}hls/x.ts`), loose<MediaRoute>("thumbnail"));
    expect(isRefusalOf(thrownBy(call), "route")).toBe(true);
    expect(consoleLines()).toEqual([]);
  });

  it("refuses a live video that is not one", () => {
    expect(isRefusalOf(thrownBy(() => posterKeyOrWarn(TEST_MEDIA_CONFIG, loose<LiveMedia>(null), "poster")), "live")).toBe(true);
  });
});

// The residency rule's Auphonic and YouTube switches, enforced in the routes (plan task 3.3;
// ARCHITECTURE.md section 10, decision D18). While lecture video is on and MEDIA_RESIDENCY is at its
// default, us-only, the tidy-up routes report tidy-up off and refuse it, and videoDelivery() answers
// "download", so every YouTube posting path gives its existing switched-off answer. With
// MEDIA_RESIDENCY=off, with lecture video off, or in production (until task L11), nothing changes.
jest.mock("next-auth", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn() } }));
jest.mock("@/lib/server/rate-limit", () => ({
  createRateLimiter: () => ({ check: () => ({ limited: false, retryAfterMs: 0 }) }),
  rateLimitResponse: () => new Response(JSON.stringify({ error: "rate limited" }), { status: 429 }),
}));
jest.mock("@/lib/server/base-url", () => ({ getBaseUrl: () => "https://learning.example.com" }));
jest.mock("@/lib/video/auphonic", () => ({
  ...jest.requireActual("@/lib/video/auphonic"),
  forwardUpload: jest.fn(async () => undefined),
  startProduction: jest.fn(async () => ({ uuid: "prod-1", status: 1 })),
  createProduction: jest.fn(async () => "prod-1"),
}));

import { getServerSession } from "next-auth";
import { POST as upload } from "@/app/api/tutor/video-edits/[id]/upload/route";
import { POST as publish } from "@/app/api/tutor/video-edits/[id]/youtube/route";
import { GET as readEdits, POST as createEdit } from "@/app/api/tutor/video-edits/route";
import { GET as callback } from "@/app/api/tutor/youtube/callback/route";
import { GET as connect } from "@/app/api/tutor/youtube/connect/route";
import { DELETE as disconnect, GET as readConnection } from "@/app/api/tutor/youtube/route";
import { createUploadToken } from "@/lib/auth/upload-token";
import { db } from "@/lib/server/db";
import { createProduction, forwardUpload, startProduction } from "@/lib/video/auphonic";
import { buildDemoEditResult } from "@/lib/video/video-edit";
import type { VideoEditJobRow } from "@/lib/video/video-edit-jobs";
import { createOAuthState, videoDelivery } from "@/lib/video/youtube";

type Settings = Readonly<Record<string, string | undefined>>;

const mockedDb = db.query as jest.Mock;
const mockedSession = getServerSession as jest.Mock;
const fetchMock = jest.fn().mockRejectedValue(new Error("tests reach no network"));
const realFetch = global.fetch;
global.fetch = fetchMock;

const SETTINGS = [
  "MEDIA_PIPELINE", "MEDIA_RESIDENCY", "NODE_ENV", "AUPHONIC_API_KEY", "AUPHONIC_API_URL", "AUPHONIC_SUBTITLES", "VIDEO_EDIT_DEMO",
  "VIDEO_DELIVERY", "YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "NEXTAUTH_SECRET",
  "RECORDING_UPLOAD_URL", "VERCEL",
] as const;
const saved: Settings = Object.fromEntries(SETTINGS.map((name) => [name, process.env[name]]));
// process.env's NODE_ENV is typed readonly (next/types/global.d.ts), so settings go through a string-keyed view.
const setEnv = (name: string, value: string | undefined): void => {
  if (value === undefined) delete (process.env as Record<string, string | undefined>)[name];
  else (process.env as Record<string, string>)[name] = value;
};
const useSettings = (settings: Settings): void => {
  for (const [name, value] of Object.entries(settings)) setEnv(name, value);
};
/** Lecture video on with the rule at its default, the editing service connected, and posting to YouTube set up. */
const BASE: Settings = Object.freeze({
  MEDIA_PIPELINE: "on", NODE_ENV: "test", AUPHONIC_API_KEY: "key-1",
  VIDEO_DELIVERY: "youtube", YOUTUBE_CLIENT_ID: "client-1", YOUTUBE_CLIENT_SECRET: "secret-1", NEXTAUTH_SECRET: "test-secret",
});
const TUTOR = { user: { id: "5", role: "tutor", email: "t@example.com" } };

/** recording-upload.test.ts's job: an Auphonic edit waiting for its recording. */
const PROCESSING_JOB: VideoEditJobRow = {
  id: 7, owner_user_id: 5, title: "T", file_name: "lecture.mp4", source_seconds: 60, storage_key: null, provider: "auphonic",
  provider_job_id: "prod-1", status: "processing", result: null, youtube_video_id: null, error: null, created_at: "2026-12-04T09:00:00.000Z",
};
/** A finished Auphonic edit with its file at Auphonic, as in video-edit.test.ts's download test. */
const READY_JOB: VideoEditJobRow = {
  ...PROCESSING_JOB, status: "ready", result: buildDemoEditResult("T", 60), storage_key: "https://auphonic.com/api/download/x/lecture.mp4",
};

/** Answers each query by its SQL text. The course check and both job reads all name owner_user_id, so the texts are specific. */
function answerQueries(jobById: VideoEditJobRow = PROCESSING_JOB): void {
  mockedDb.mockImplementation(async (sql: string) => {
    if (sql.includes("FROM courses")) return { rows: [], rowCount: 0 };
    if (sql.includes("INSERT INTO video_edit_jobs")) return { rows: [PROCESSING_JOB], rowCount: 1 };
    if (sql.includes("video_edit_jobs WHERE id")) return { rows: [jobById], rowCount: 1 };
    if (sql.includes("video_edit_jobs WHERE owner_user_id")) return { rows: [PROCESSING_JOB], rowCount: 1 };
    // Before the read below, which names the same table.
    if (sql.includes("DELETE FROM youtube_connections")) return { rows: [], rowCount: 1 };
    if (sql.includes("FROM youtube_connections")) return { rows: [], rowCount: 0 };
    throw new Error(`unexpected query: ${sql}`);
  });
}
const queriesNaming = (text: string): readonly string[] =>
  mockedDb.mock.calls.map(([sql]) => String(sql)).filter((sql) => sql.includes(text));
const valuesOf = (text: string): readonly unknown[] =>
  mockedDb.mock.calls.filter(([sql]) => String(sql).includes(text)).map(([, values]) => values);

/** A response's JSON body, or its text when it isn't JSON, so a wrong answer fails an assertion rather than the parse. */
async function bodyOf(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
const answerOf = async (response: Response): Promise<readonly unknown[]> => [response.status, await bodyOf(response)];

const EDIT = JSON.stringify({ title: "Prompt Chaining", fileName: "lecture.mp4", sourceSeconds: 600, courseSlug: "prompt-engineering" });
const startRequest = (body: string): Request =>
  new Request("http://localhost/api/tutor/video-edits", { method: "POST", headers: { "Content-Type": "application/json" }, body });
const uploadRequest = (headers: Record<string, string> = {}): Request =>
  new Request("https://upload.example.com/api/tutor/video-edits/7/upload/", {
    method: "POST", body: "--b\r\ncontent\r\n--b--", duplex: "half",
    headers: { "content-type": "multipart/form-data; boundary=b", "content-length": "21", ...headers },
  } as RequestInit);
const job7 = () => ({ params: Promise.resolve({ id: "7" }) });

/** The tidy-up routes' own words when tidy-up isn't offered (video-edits/route.ts). */
const TIDY_UP_OFF = { error: "Automatic editing isn't set up on this server yet." };
const TIDY_UP_ROWS: readonly (readonly [string, Settings])[] = [
  ["the editing service connected", { AUPHONIC_SUBTITLES: "on" }],
  ["the demo", { AUPHONIC_API_KEY: undefined }],
];

beforeEach(() => {
  jest.clearAllMocks();
  useSettings(Object.fromEntries(SETTINGS.map((name) => [name, undefined])));
  useSettings(BASE);
  mockedSession.mockResolvedValue(TUTOR);
  answerQueries();
});
afterAll(() => {
  useSettings(saved);
  global.fetch = realFetch;
});

describe("under us-only, while lecture video is on", () => {
  it.each(TIDY_UP_ROWS)("GET /api/tutor/video-edits reports tidy-up and YouTube posting off: %s", async (_label, settings) => {
    useSettings(settings);
    const response = await readEdits();
    const body = (await bodyOf(response)) as { config?: unknown; jobs?: readonly unknown[] };
    expect([response.status, body.config, body.jobs?.length, queriesNaming("youtube_connections")]).toEqual([
      200,
      { configured: false, demo: false, subtitles: false, delivery: "download", youtube: { configured: true, connected: false, channelTitle: null } },
      1,
      [],
    ]);
  });

  it.each(TIDY_UP_ROWS)("POST /api/tutor/video-edits refuses after the sign-in check, before the body, the database or Auphonic: %s", async (_label, settings) => {
    useSettings(settings);
    const withBody = await answerOf(await createEdit(startRequest(EDIT) as never));
    const notJson = await answerOf(await createEdit(startRequest("{not json") as never));
    mockedSession.mockResolvedValue(null);
    const signedOut = await answerOf(await createEdit(startRequest(EDIT) as never));
    expect([withBody, notJson, signedOut]).toEqual([[503, TIDY_UP_OFF], [503, TIDY_UP_OFF], [401, { error: "Unauthorized" }]]);
    expect(mockedDb).not.toHaveBeenCalled();
    expect(createProduction).not.toHaveBeenCalled();
  });

  it("POST /api/tutor/video-edits/[id]/upload refuses after the sign-in or token check, before anything goes to Auphonic", async () => {
    const sent = async (request: Request): Promise<readonly unknown[]> => {
      const response = await upload(request as never, job7());
      return [...(await answerOf(response)), response.headers.get("access-control-allow-origin")];
    };
    const bySession = await sent(uploadRequest());
    const notMultipart = await sent(uploadRequest({ "content-type": "text/plain" }));
    mockedSession.mockResolvedValue(null);
    const byToken = await sent(uploadRequest({ "x-upload-token": createUploadToken(7, 5) }));
    const anonymous = await sent(uploadRequest());
    const refused = [503, TIDY_UP_OFF, "*"];
    expect([bySession, byToken, notMultipart, anonymous]).toEqual([refused, refused, refused, [401, { error: "Unauthorized" }, "*"]]);
    expect(mockedDb).not.toHaveBeenCalled();
    expect(forwardUpload).not.toHaveBeenCalled();
    expect(startProduction).not.toHaveBeenCalled();
  });

  it("POST /api/tutor/video-edits/[id]/youtube answers its switched-off 409 before looking anything up", async () => {
    answerQueries(READY_JOB);
    const response = await publish(new Request("http://localhost/api/tutor/video-edits/7/youtube/", { method: "POST" }) as never, job7());
    expect([...(await answerOf(response)), mockedDb.mock.calls.length, fetchMock.mock.calls.length]).toEqual([
      409, { error: "Posting to YouTube isn't switched on. Download the video and upload it to YouTube yourself." }, 0, 0,
    ]);
  });

  it("GET /api/tutor/youtube/connect answers its switched-off 409 instead of sending the tutor to Google", async () => {
    const response = await connect();
    expect([...(await answerOf(response)), response.headers.get("location")]).toEqual([
      409, { error: "Posting to YouTube isn't switched on for this server." }, null,
    ]);
  });

  it("GET /api/tutor/youtube/callback sends the tutor back with youtube=off, exchanging and saving nothing", async () => {
    const query = new URLSearchParams({ code: "c", state: createOAuthState(5) });
    const response = await callback(new Request(`https://learning.example.com/api/tutor/youtube/callback/?${query}`) as never);
    expect([response.headers.get("location"), fetchMock.mock.calls.length, mockedDb.mock.calls.length]).toEqual([
      "https://learning.example.com/app/tutor/?youtube=off", 0, 0,
    ]);
  });

  it("GET /api/tutor/youtube reports delivery download, and DELETE still disconnects", async () => {
    const status = await answerOf(await readConnection());
    const removed = await answerOf(await disconnect());
    expect([status, removed, valuesOf("DELETE FROM youtube_connections")]).toEqual([
      [200, { configured: true, delivery: "download", connected: false, channelTitle: null }],
      [200, { connected: false }],
      [[5]],
    ]);
  });
});

describe("nothing changes with MEDIA_RESIDENCY=off, with lecture video off, or in production (L11)", () => {
  const OUTSIDE_THE_RULE: readonly (readonly [string, Settings])[] = [
    ["MEDIA_RESIDENCY=off", { MEDIA_RESIDENCY: "off" }],
    ["lecture video off", { MEDIA_PIPELINE: undefined }],
    ["production (L11)", { NODE_ENV: "production" }],
  ];

  it.each(OUTSIDE_THE_RULE)("offers tidy-up and YouTube posting as before: %s", async (_label, settings) => {
    useSettings(settings);
    expect(videoDelivery()).toBe("youtube");

    const { config } = (await bodyOf(await readEdits())) as { config?: { configured?: unknown; delivery?: unknown } };
    expect([config?.configured, config?.delivery, queriesNaming("youtube_connections").length]).toEqual([true, "youtube", 1]);

    expect((await createEdit(startRequest(EDIT) as never)).status).toBe(201);
    expect(createProduction).toHaveBeenCalledTimes(1);

    expect((await upload(uploadRequest() as never, job7())).status).toBe(200);
    expect(forwardUpload).toHaveBeenCalledTimes(1);

    const redirect = await connect();
    expect([redirect.status, new URL(redirect.headers.get("location") ?? "about:blank").origin]).toEqual([307, "https://accounts.google.com"]);
  });

  // GET's whole config, in a setup that turns each tidy-up answer on, so demo and subtitles are held
  // here too and not only under us-only. The demo is asked for by name, since a production build
  // shows it only then (video-edit.ts). Kept apart from the test above, whose POST needs the key.
  const YOUTUBE_READY = { configured: true, connected: false, channelTitle: null };
  const SETUPS: readonly (readonly [string, Settings, unknown])[] = [
    ["the editing service connected, with subtitles", { AUPHONIC_SUBTITLES: "on" },
      { configured: true, demo: false, subtitles: true, delivery: "youtube", youtube: YOUTUBE_READY }],
    ["the demo, asked for by name", { AUPHONIC_API_KEY: undefined, VIDEO_EDIT_DEMO: "on" },
      { configured: false, demo: true, subtitles: true, delivery: "youtube", youtube: YOUTUBE_READY }],
  ];
  it.each(OUTSIDE_THE_RULE.flatMap(([rule, settings]) =>
    SETUPS.map(([setup, more, config]): readonly [string, string, Settings, unknown] => [rule, setup, { ...settings, ...more }, config]),
  ))("GET /api/tutor/video-edits reports tidy-up as before: %s, %s", async (_rule, _setup, settings, config) => {
    useSettings(settings);
    const response = await readEdits();
    const body = (await bodyOf(response)) as { config?: unknown };
    expect([response.status, body.config]).toEqual([200, config]);
  });
});

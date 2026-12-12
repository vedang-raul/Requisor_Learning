// PUT /api/media/lessons/<lessonId>/caption-settings/ (FB-LANGS C3; design 3.3, 3.6 and 7.1): a tutor who may change the
// live video's captions ticks or unticks a caption language. The checks run in 7.1's order: the dev guard, a tutor's or
// admin's session, the lesson id, the settings, the captions switch, its auto mode and translation's own, who may manage
// the lesson, the shared write limit, the body (at most 1 KiB, exactly the spoken language and the ticked languages), the
// live video and who may manage it; then changeSettings' transaction refuses another spoken language, a tick past 10
// languages and an untick of captions made by machine. Each refusal writes nothing, schedules nothing after its answer
// and sends nothing to AWS. A saved change answers 200 with the caption languages built by the state order from the data
// the change committed; the translation step decides before the answer and schedules what it decided with after(), so a
// tick with English present answers translating and starts it right after. The pool is scripted and keeps the settings
// row as the transaction commits it; the translation records are stand-ins writing their step on the timeline (their own
// tests pin them); the real clients.ts gets made-up credentials and a scripted handler, so nothing can reach AWS.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));
jest.mock("next/server", () => ({ ...jest.requireActual("next/server"), after: jest.fn() }));
jest.mock("@/lib/server/media/caption-jobs", () => ({
  ...jest.requireActual<typeof import("@/lib/server/media/caption-jobs")>("@/lib/server/media/caption-jobs"),
  latestCaptionJob: jest.fn(),
}));
jest.mock("@/lib/server/media/caption-translations", () => ({
  ...jest.requireActual<typeof import("@/lib/server/media/caption-translations")>("@/lib/server/media/caption-translations"),
  createTranslation: jest.fn(), restartTranslation: jest.fn(), deferRestart: jest.fn(), endStoppedTranslation: jest.fn(), dropDue: jest.fn(),
  latestTranslations: jest.fn(), daySum: jest.fn(), refreshLease: jest.fn(),
}));

import { createHash } from "node:crypto";
import { after } from "next/server";
import { getServerSession } from "next-auth/next";
import { PUT } from "@/app/api/media/lessons/[lessonId]/caption-settings/route";
import type { StaticCredentials } from "@/lib/media/client-options";
import { captionKey } from "@/lib/media/keys";
import type { MediaConfig, MediaEnv } from "@/lib/media/types";
import { latestCaptionJob, type CaptionJobRecord } from "@/lib/server/media/caption-jobs";
import { markInFlight, resetTranslateCacheForTests, useStepClockForTests } from "@/lib/server/media/caption-translate-cache";
import * as stepModule from "@/lib/server/media/caption-translate-step";
import {
  createTranslation, daySum, deferRestart, dropDue, endStoppedTranslation, latestTranslations, refreshLease, restartTranslation,
  type LanguageTranslations, type TranslationStart,
} from "@/lib/server/media/caption-translations";
import { resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { readCaptionLanguages } from "@/lib/uploads/lesson-status";
import { assetRow, colleague, courseRow, learner, otherTutor, owner, uniAdmin } from "./fixtures/authorization";
import { jobRecord } from "./fixtures/caption-job";
import { CAPTION_SETTINGS_SQL, settingsRow } from "./fixtures/caption-settings";
import { ATTEMPT, CAPTION_LINEAGE_SQL, CAPTION_TRANSLATION_SQL, SOURCE_FILE, SPANISH_FILE, TUTOR_FILE } from "./fixtures/caption-translation";
import { CAPTION_SQL, captionRow, fileIdOf } from "./fixtures/captions";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { ASSET_ID } from "./fixtures/hls-playlists";
import { attempt, entry, FAILED } from "./fixtures/language-facts";
import { LESSON, SQL, captureConsole, liveRow, signIn, useRouteEnvironment } from "./fixtures/playback";
import { callWith, fakeClient, fold, poolConnect, poolQuery, resetPool, type Answer, type FakeClient, type Row } from "./fixtures/repository";
import { TEST_CREDENTIALS, isolateAwsEnvironment, type CannedResponse, type CapturingHandler } from "./fixtures/s3";
import { restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";
import { SOURCE_TEXT } from "./fixtures/translate";
import { awsScript, SOURCE_CHARS, sourceReply, type AwsScript } from "./fixtures/translate-step";

const mockClientOptions: { current: { credentials?: StaticCredentials; requestHandler?: CapturingHandler["handler"] } } = { current: {} };
jest.mock("@/lib/media/s3-client", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/s3-client")>("@/lib/media/s3-client");
  return { ...actual, createS3Client: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createS3Client(cfg, mockClientOptions.current)) };
});
jest.mock("@/lib/media/jobs", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/jobs")>("@/lib/media/jobs");
  return { ...actual, createMediaConvertClient: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createMediaConvertClient(cfg, mockClientOptions.current)) };
});
jest.mock("@/lib/media/transcribe", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/transcribe")>("@/lib/media/transcribe");
  return { ...actual, createTranscribeClient: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createTranscribeClient(cfg, mockClientOptions.current)) };
});
jest.mock("@/lib/media/translate", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/translate")>("@/lib/media/translate");
  return { ...actual, createTranslateClient: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createTranslateClient(cfg, mockClientOptions.current)) };
});

isolateAwsEnvironment();
restoreSettingsVariables();
useRouteEnvironment();
const output = captureConsole();

const TRANSLATION_ON: MediaEnv = { MEDIA_CAPTIONS: "auto", MEDIA_CAPTION_TRANSLATE: "on" };
const NO_STORE = "private, no-store";
const SPANISH_NAME = `Espa${String.fromCodePoint(0xf1)}ol`;
const NO_SUCH_LESSON = { error: "No such lesson." };
const CAPTIONS_OFF = { error: "Captions are switched off.", code: "captions_off" };
const AUTO_OFF = { error: "Automatic captions are switched off.", code: "auto_captions_off" };
const TRANSLATION_OFF = { error: "Translated captions are switched off.", code: "translation_off" };
const NOT_JSON = { error: "The request must be JSON." };
const NOT_A_SETTINGS_BODY = { error: "The request must be a JSON object with exactly a spokenLanguage and a list of languages holding it." };
const TOO_LARGE = { error: "The request is too large." };
const NOT_READY = { error: "Caption languages can be changed once the lesson's video is ready.", code: "wrong_state" };
const NOT_THE_UPLOADER = { error: "Only the video's uploader or a university admin can change its captions.", code: "caption_not_uploader" };
const SPOKEN_FIXED = { error: "The spoken language can't be changed yet." };
const TOO_MANY = { error: "A video can have captions in at most 10 languages.", code: "caption_too_many_languages" };
const MADE_BY_MACHINE = { error: "These captions were changed somewhere else. Reload them, then change the languages again.", code: "stale" };
const UNAVAILABLE = { error: "Lecture video is not available right now." };

// The automatic English, the source; Spanish a translation made from it; the tutor's own Spanish.
const ENGLISH_ROW = captionRow({ file_id: SOURCE_FILE, source: "transcribe" });
const SPANISH_ROW = captionRow({ language: "es", label: SPANISH_NAME, file_id: SPANISH_FILE, source: "transcribe" });
const TUTOR_SPANISH_ROW = captionRow({ language: "es", label: SPANISH_NAME, file_id: TUTOR_FILE, source: "upload" });
const NINE_ROWS: readonly Row[] = ["ar", "de", "fr", "hi", "it", "ja", "ko", "pt-BR", "zh-Hans"].map((language, index) =>
  captionRow({ language, label: language, file_id: fileIdOf(index) }));
/** translationMarks' row for the translation that made SPANISH_FILE from English's SOURCE_FILE. */
const MARK_ROW: Row = Object.freeze({ language: "es", source_language: "en", source_file_id: SOURCE_FILE, file_id: SPANISH_FILE, saved_file_id: null });
const MADE_JOB = jobRecord({ status: "complete", claimable: false });
const ONLY_ENGLISH = settingsRow({ languages: ["en"], due: [] });
const READY: Row = Object.freeze({ status: "ready", deleted_at: null });
const MOVED: readonly Row[] = [{ asset_id: ASSET_ID }];
const CREATED: TranslationStart = Object.freeze({
  kind: "created", translation: attempt({ assetId: ASSET_ID, status: "starting", fileId: null, charCount: SOURCE_CHARS, sentChars: 0 }),
});
const READ_SOURCE = `s3:GET test-delivery ${captionKey(TEST_MEDIA_CONFIG, ASSET_ID, SOURCE_FILE)}`;

/** A substring of each statement the route runs, under the name its timeline step takes; the settings lock before its read, which it holds. */
const STATEMENTS = Object.freeze({
  manageLesson: "SELECT c.owner_user_id, c.university_id FROM course_lessons",
  limit: SQL.limit,
  retry: SQL.retry,
  live: SQL.live,
  manageAsset: "SELECT owner_user_id, university_id, deleted_at FROM media_assets",
  lock: CAPTION_SQL.lockAsset,
  settings: CAPTION_SETTINGS_SQL.lock,
  find: CAPTION_SETTINGS_SQL.find,
  anyJob: CAPTION_SQL.anyJob,
  list: CAPTION_SQL.list,
  marks: CAPTION_LINEAGE_SQL.marks,
  insert: CAPTION_SETTINGS_SQL.insert,
  save: CAPTION_SETTINGS_SQL.save,
  endRunning: CAPTION_LINEAGE_SQL.endRunning,
  refresh: CAPTION_TRANSLATION_SQL.refresh,
});
/** Every request that passes the gates: the lesson, the limiter, the live video, who may manage it. */
const GATES_PASSED: readonly string[] = ["manageLesson", "limit", "live", "manageAsset"];
/** What a saved change's answer reads once it committed: the files, the newest job, the settings, the translations. */
const READ_BACK: readonly string[] = ["list", "latestCaptionJob", "find", "db:latestTranslations"];

const wire = (state: string, due: boolean) => ({ language: "es", state, due, canTryAgain: false, noTries: false });
const TRANSLATING = wire("translating", true);
const WAITING = wire("waiting", true);
const NONE = wire("none", false);
const part = (ticked: readonly string[], translations: readonly unknown[], fromSound = true) =>
  ({ captionLanguages: { spoken: "en", ticked, fromSound, canChangeSpoken: false, translations } });

/** The database and the records as the request finds them. */
type World = {
  readonly course: Row | null;
  readonly limited: boolean;
  readonly live: Row | null;
  readonly owned: Row | null;
  readonly locked: Row;
  /** The settings row as committed; null for a video with no row. */
  readonly stored: Row | null;
  /** Whether the video has a caption job row (hasCaptionJob). */
  readonly anyJob: boolean;
  readonly files: readonly Row[];
  readonly marks: readonly Row[];
  /** Whether a translation into Spanish is running: its attempt starting. */
  readonly running: boolean;
  readonly job: CaptionJobRecord | null;
  readonly translations: readonly LanguageTranslations[] | Error;
};
type Run = { readonly timeline: string[]; readonly client: FakeClient; readonly aws: AwsScript };

const BASE: World = Object.freeze({
  course: courseRow(), limited: false, live: liveRow(), owned: assetRow(), locked: READY, stored: ONLY_ENGLISH, anyJob: true,
  files: [ENGLISH_ROW], marks: [], running: false, job: MADE_JOB, translations: [],
});
const NAMED: readonly (readonly [string, string])[] = Object.entries(STATEMENTS);
const rowsOf = (row: Row | null): readonly Row[] => (row === null ? [] : [row]);
const listOf = (value: unknown): unknown => JSON.parse(String(value));

let scripts: AwsScript[] = [];

/** One world for a test: the pool keeps the settings row as the transaction commits it, and the attempt as its statements leave it. */
function setUp(changes: Partial<World> = {}, replies: readonly CannedResponse[] = []): Run {
  const world: World = { ...BASE, ...changes };
  const timeline: string[] = [];
  let committed = world.stored;
  let pending = committed;
  let status = world.running ? "starting" : "held";
  const write = (row: Row): readonly Row[] => {
    pending = row;
    return MOVED;
  };
  const inserted: Answer = (params) => write({ spoken_language: params[1], languages: listOf(params[2]), due: listOf(params[3]), spoken_removed: params[4] });
  const saved: Answer = (params) => write({ ...pending, languages: listOf(params[1]), due: listOf(params[2]) });
  const ended: Answer = () => {
    const was = status;
    status = "held";
    return was === "starting" ? [{ id: ATTEMPT }] : [];
  };
  const client = fakeClient([
    [STATEMENTS.manageLesson, rowsOf(world.course)], [STATEMENTS.limit, world.limited ? [] : [{ allowed: true, retry_ms: 0 }]],
    [STATEMENTS.retry, [{ retry_ms: 42_000 }]], [STATEMENTS.live, rowsOf(world.live)], [STATEMENTS.manageAsset, rowsOf(world.owned)],
    [STATEMENTS.lock, [world.locked]], [STATEMENTS.settings, () => rowsOf(pending)], [STATEMENTS.find, () => rowsOf(committed)],
    [STATEMENTS.anyJob, world.anyJob ? [{ "?column?": 1 }] : []], [STATEMENTS.list, world.files], [STATEMENTS.marks, world.marks],
    [STATEMENTS.insert, inserted], [STATEMENTS.save, saved], [STATEMENTS.endRunning, ended],
    [STATEMENTS.refresh, () => (status === "starting" ? [{ id: ATTEMPT }] : [])],
    ["COMMIT", () => ((committed = pending), [])], ["ROLLBACK", () => ((pending = committed), [])],
  ]);
  const query = async (sql: string, params?: readonly unknown[]) => {
    const text = fold(sql);
    timeline.push(NAMED.find(([, key]) => text.includes(key))?.[0] ?? text);
    return client.query(sql, params);
  };
  poolQuery.mockImplementation(query);
  poolConnect.mockResolvedValue({ query, release: client.release });
  const step = (name: string): void => {
    timeline.push(name);
  };
  const answer = <T>(value: T | Error): T => {
    if (value instanceof Error) throw value;
    return value;
  };
  jest.mocked(latestCaptionJob).mockImplementation(async () => (step("latestCaptionJob"), world.job));
  jest.mocked(latestTranslations).mockImplementation(async () => (step("db:latestTranslations"), answer(world.translations)));
  jest.mocked(daySum).mockImplementation(async () => (step("db:daySum"), 0));
  jest.mocked(createTranslation).mockImplementation(async () => (step("db:createTranslation"), CREATED));
  jest.mocked(restartTranslation).mockImplementation(async () => (step("db:restartTranslation"), { kind: "moved" }));
  jest.mocked(deferRestart).mockImplementation(async () => (step("db:deferRestart"), true));
  jest.mocked(endStoppedTranslation).mockImplementation(async () => (step("db:endStoppedTranslation"), true));
  jest.mocked(dropDue).mockImplementation(async () => (step("db:dropDue"), true));
  // The run stops at its first lease refresh, sending nothing: what it does after is caption-translate-run.test.ts's.
  jest.mocked(refreshLease).mockImplementation(async () => (step("db:refreshLease"), false));
  const script = awsScript(timeline, replies);
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: script.handler };
  scripts.push(script);
  // clients.ts builds its clients once per settings object, so the settings are read afresh and this world's handler gets the requests.
  resetMediaSettingsForTests();
  return { timeline, client, aws: script };
}

const steps = (run: Run): readonly string[] => run.timeline;
const BODY = Object.freeze({ spokenLanguage: "en", languages: ["en", "es"] });
const ORIGIN = "http://localhost:3000";
type Target = { readonly lessonId?: string; readonly host?: string; readonly type?: string };

/** The PUT with its body as JSON, or as the text given. */
const put = (body: unknown = BODY, { lessonId = LESSON, host = "localhost:3000", type = "application/json" }: Target = {}): Promise<Response> =>
  PUT(new Request(`${ORIGIN}/api/media/lessons/${lessonId}/caption-settings/`, {
    method: "PUT", headers: { host, "content-type": type }, body: typeof body === "string" ? body : JSON.stringify(body),
  }), { params: Promise.resolve({ lessonId }) });
const answerOf = async (response: Response): Promise<readonly unknown[]> =>
  [response.status, response.headers.get("Cache-Control"), await response.json()];
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);
const accountKey = (userId: number): string => createHash("sha256").update(String(userId)).digest("hex");
/** The body as JSON, padded with spaces before its closing brace to the given size in bytes. */
const sized = (bytes: number): string => {
  const json = JSON.stringify(BODY);
  return `${json.slice(0, -1)}${" ".repeat(bytes - json.length)}}`;
};

/** Runs the tasks after() was given, in order, as Next.js would once the answer was sent; how many there were. */
async function runScheduled(): Promise<number> {
  const tasks = jest.mocked(after).mock.calls.map(([task]) => task as () => Promise<void>);
  jest.mocked(after).mockClear();
  for (const task of tasks) await task();
  return tasks.length;
}

/** What a refusal must leave as it was: no write, nothing scheduled after its answer, no AWS request. */
function expectNothingDone(run: Run): void {
  expect(steps(run).filter((name) => ["insert", "save", "endRunning", "COMMIT"].includes(name))).toEqual([]);
  expect(after).not.toHaveBeenCalled();
  expect(run.aws.requests).toEqual([]);
}

beforeEach(() => {
  scripts = [];
  resetPool();
  resetTranslateCacheForTests();
  useStepClockForTests({ now: () => 1_000_000, sleep: async () => undefined });
  (getServerSession as jest.Mock).mockReset();
  signIn(owner);
  useSettingsInProcessEnv(TRANSLATION_ON);
  jest.mocked(after).mockReset();
  for (const standIn of [latestCaptionJob, latestTranslations, daySum, createTranslation, restartTranslation, deferRestart, endStoppedTranslation,
    dropDue, refreshLease]) jest.mocked(standIn).mockReset();
});

afterEach(() => {
  // Every script got exactly as many requests as it had replies, and no log line holds caption text or an account.
  expect(scripts.map((script) => script.requests.length)).toEqual(scripts.map((script) => script.expected));
  const lines = output.lines().join("\n");
  for (const text of SOURCE_TEXT.split("\n")) expect(lines).not.toContain(text);
  expect(lines).not.toMatch(/\d{12}/);
});

afterAll(() => resetTranslateCacheForTests());

describe("PUT .../caption-settings/: the checks, in design 7.1's order, each before anything after it runs", () => {
  type Arranged = { readonly world?: Partial<World>; readonly body?: unknown; readonly target?: Target };
  // The status, Cache-Control, Retry-After and body: requireAccess's answers and the app's 429 carry no Cache-Control.
  type GateRow = readonly [string, () => Arranged, readonly unknown[], readonly string[]];
  const bodyRow = (body: unknown): GateRow =>
    [`the body ${typeof body === "string" ? body : JSON.stringify(body)}`, () => ({ body }), [400, NO_STORE, null, NOT_A_SETTINGS_BODY], ["manageLesson", "limit"]];
  const GATES: readonly GateRow[] = [
    ["a request the dev guard refuses", () => ({ target: { host: "evil.example:3000" } }),
      [503, NO_STORE, null, { error: "Lecture video is not available on this server." }], []],
    ["no session", () => (signIn(null), {}), [401, null, null, { error: "Unauthorized" }], []],
    // Design 7.10: a signed-in learner gets requireAccess's 403 (access.ts:42) before anything is read.
    ["a learner", () => (signIn(learner), {}), [403, null, null, { error: "Forbidden" }], []],
    ["a lesson id that isn't one", () => ({ target: { lessonId: "x/y" } }), [400, NO_STORE, null, { error: "Invalid lesson id." }], []],
    ["the pipeline switched off", () => (useSettingsInProcessEnv({ MEDIA_PIPELINE: "off" }), {}),
      [503, NO_STORE, null, { error: "Lecture video is switched off." }], []],
    ["captions off", () => (useSettingsInProcessEnv({ MEDIA_CAPTIONS: "off", MEDIA_CAPTION_TRANSLATE: undefined }), {}), [503, NO_STORE, null, CAPTIONS_OFF], []],
    ["captions upload", () => (useSettingsInProcessEnv({ MEDIA_CAPTIONS: "upload", MEDIA_CAPTION_TRANSLATE: undefined }), {}),
      [409, NO_STORE, null, AUTO_OFF], []],
    ["translation switched off", () => (useSettingsInProcessEnv({ MEDIA_CAPTIONS: "auto", MEDIA_CAPTION_TRANSLATE: undefined }), {}),
      [409, NO_STORE, null, TRANSLATION_OFF], []],
    ["a lesson in no course", () => ({ world: { course: null } }), [404, NO_STORE, null, NO_SUCH_LESSON], ["manageLesson"]],
    // Design 7.10: a tutor of another university gets the lesson check's 404, the same as for a lesson that isn't there.
    ["a tutor of another university", () => (signIn(otherTutor), {}), [404, NO_STORE, null, NO_SUCH_LESSON], ["manageLesson"]],
    ["a person over the limit", () => ({ world: { limited: true } }),
      [429, null, "42", { error: "Too many requests. Please wait a moment before trying again." }], ["manageLesson", "limit", "retry"]],
    ["a body sent as text/plain", () => ({ target: { type: "text/plain" } }), [400, NO_STORE, null, NOT_JSON], ["manageLesson", "limit"]],
    ["a body that isn't JSON", () => ({ body: "{" }), [400, NO_STORE, null, NOT_JSON], ["manageLesson", "limit"]],
    ...[
      "[]", "null", '"x"', {}, { spokenLanguage: "en" }, { languages: ["en"] }, { ...BODY, extra: true },
      // Part E's key for the switch is refused until Part E (design 7.1).
      { ...BODY, removesAutomatic: true }, '{"spokenLanguage":"en","languages":["en"],"__proto__":{}}',
      { spokenLanguage: "fr", languages: ["en", "fr"] }, { spokenLanguage: "EN", languages: ["EN"] }, { spokenLanguage: 1, languages: [1] },
      { spokenLanguage: "en", languages: "en" }, { spokenLanguage: "en", languages: [] }, { spokenLanguage: "en", languages: ["en", "en"] },
      { spokenLanguage: "en", languages: ["es"] }, { spokenLanguage: "en", languages: ["en", "fr"] }, { spokenLanguage: "en", languages: ["en", "es", "en"] },
    ].map(bodyRow),
    ["no playable live video", () => ({ world: { live: null } }), [409, NO_STORE, null, NOT_READY], ["manageLesson", "limit", "live"]],
    // Design 7.10: a co-tutor, a course's other manager who didn't upload the video, gets canManageAsset's 403.
    ["a co-tutor", () => (signIn(colleague), { world: { course: courseRow({ owner_user_id: colleague.userId }) } }),
      [403, NO_STORE, null, NOT_THE_UPLOADER], GATES_PASSED],
  ];

  it.each<GateRow>(GATES)("refuses %s: nothing written, nothing scheduled, nothing sent", async (_label, arrange, answer, ran) => {
    const { world, body, target } = arrange();
    const run = setUp(world);
    const response = await put(body, target);
    const headers = [response.headers.get("Cache-Control"), response.headers.get("Retry-After")];
    expect([response.status, ...headers, await response.json()]).toEqual(answer);
    expect(steps(run)).toEqual(ran);
    expectNothingDone(run);
  });

  type LockRow = readonly [string, Partial<World>, unknown, readonly unknown[], readonly string[]];
  const UNDER_THE_LOCK: readonly LockRow[] = [
    ["a video no longer ready under the lock", { locked: { status: "deleting", deleted_at: null } }, BODY, [409, NO_STORE, NOT_READY], ["BEGIN", "lock", "ROLLBACK"]],
    // Until Part E, the switch, the spoken language is the video's own: another is the body's fault (design 7.1).
    ["another spoken language than the video's", {}, { spokenLanguage: "es", languages: ["en", "es"] }, [400, NO_STORE, SPOKEN_FIXED],
      ["BEGIN", "lock", "settings", "ROLLBACK"]],
    ["a tick of Spanish, which holds no file, on a video with 10 other languages", { files: [ENGLISH_ROW, ...NINE_ROWS] }, BODY,
      [409, NO_STORE, TOO_MANY], ["BEGIN", "lock", "settings", "list", "ROLLBACK"]],
    // Design 3.3: a settings change never removes captions; the view that sent it was out of date, since a machine-made
    // row's untick goes as Remove after L3 b's question.
    ["an untick of Spanish a translation made", { stored: settingsRow({ due: [] }), files: [ENGLISH_ROW, SPANISH_ROW], marks: [MARK_ROW] },
      { spokenLanguage: "en", languages: ["en"] }, [409, NO_STORE, MADE_BY_MACHINE], ["BEGIN", "lock", "settings", "list", "marks", "ROLLBACK"]],
  ];

  it.each<LockRow>(UNDER_THE_LOCK)("refuses %s under the asset's lock and rolls back: nothing written, scheduled or sent", async (
    _label, world, body, answer, ran,
  ) => {
    const run = setUp(world);
    expect(await answerOf(await put(body))).toEqual(answer);
    expect(steps(run)).toEqual([...GATES_PASSED, ...ran]);
    expectNothingDone(run);
  });

  it("limits each person to 10 caption writes a minute, in the scope the caption PUT, DELETE and Try again share, keyed by a hash of the user id", async () => {
    const run = setUp({ limited: true });
    await put();
    expect(callWith(run.client, STATEMENTS.limit).params).toEqual(["media:caption-write", accountKey(owner.userId), 10, 60_000]);
    expect(steps(run)).toEqual(["manageLesson", "limit", "retry"]);
  });

  it("reads a body of exactly 1024 bytes, and answers 413 to one byte more, before reading the live video", async () => {
    const run = setUp({ files: [] });
    expect((await put(sized(1024))).status).toBe(200);
    expect(steps(run).slice(0, 5)).toEqual([...GATES_PASSED, "BEGIN"]);
    const over = setUp();
    expect(await answerOf(await put(sized(1025)))).toEqual([413, NO_STORE, TOO_LARGE]);
    expect(steps(over)).toEqual(["manageLesson", "limit"]);
  });
});

describe("PUT .../caption-settings/: a saved change answers the caption languages it committed", () => {
  it("ticks Spanish with English there: translating, with no S3 request or locked transaction before the answer; the one task then starts it", async () => {
    const run = setUp({}, [sourceReply()]);
    expect(await answerOf(await put())).toEqual([200, NO_STORE, part(["en", "es"], [TRANSLATING])]);
    expect(steps(run)).toEqual([...GATES_PASSED, "BEGIN", "lock", "settings", "list", "save", "COMMIT", ...READ_BACK]);
    // Q3, L3: a tick of a language that holds no file puts it on due, by the person who ticked it.
    expect(callWith(run.client, STATEMENTS.save).params).toEqual([ASSET_ID, '["en","es"]', '["es"]', owner.userId]);
    expect(after).toHaveBeenCalledTimes(1);
    expect(await runScheduled()).toBe(1);
    expect(steps(run).slice(-3)).toEqual([READ_SOURCE, "db:createTranslation", "db:refreshLease"]);
    expect(jest.mocked(createTranslation).mock.calls).toEqual([[{
      assetId: ASSET_ID, language: "es", sourceFileId: SOURCE_FILE, charCount: SOURCE_CHARS, startedBy: null, replacesFileId: null,
    }]]);
  });

  it("is read back exactly by the browser's reader (D2), the part alone", async () => {
    setUp({ files: [] });
    const body = (await (await put()).json()) as { readonly captionLanguages: unknown };
    expect(Object.keys(body)).toEqual(["captionLanguages"]);
    expect(readCaptionLanguages(body.captionLanguages)).toStrictEqual(body.captionLanguages);
  });

  it("ticks Spanish with no English yet: waiting, and nothing is scheduled", async () => {
    setUp({ files: [], job: jobRecord({ status: "submitted" }) });
    expect(await answerOf(await put())).toEqual([200, NO_STORE, part(["en", "es"], [WAITING])]);
    expect(after).not.toHaveBeenCalled();
  });

  it("ticks Spanish that holds the tutor's own file: kept off due, read as made, and nothing is scheduled", async () => {
    const run = setUp({ files: [ENGLISH_ROW, TUTOR_SPANISH_ROW] });
    expect(await answerOf(await put())).toEqual([200, NO_STORE, part(["en", "es"], [NONE])]);
    expect(callWith(run.client, STATEMENTS.save).params).toEqual([ASSET_ID, '["en","es"]', "[]", owner.userId]);
    expect(steps(run)).toContain("COMMIT");
    expect(after).not.toHaveBeenCalled();
  });

  it("unticks Spanish while its translation runs: ended held in the change's transaction, and the run's next lease refresh finds no starting row", async () => {
    const run = setUp({ stored: settingsRow({ due: [] }), running: true });
    expect(await answerOf(await put({ spokenLanguage: "en", languages: ["en"] }))).toEqual([200, NO_STORE, part(["en"], [])]);
    expect(steps(run)).toEqual([...GATES_PASSED, "BEGIN", "lock", "settings", "list", "save", "endRunning", "COMMIT", ...READ_BACK]);
    expect(callWith(run.client, STATEMENTS.endRunning).params).toEqual([ASSET_ID, "es"]);
    const { refreshLease: realRefresh } = jest.requireActual<typeof import("@/lib/server/media/caption-translations")>("@/lib/server/media/caption-translations");
    expect(await realRefresh(ATTEMPT, 400)).toBe(false);
    expect(after).not.toHaveBeenCalled();
  });

  it("unticks Spanish that holds the tutor's own file and keeps it: nothing removed, deleted or scheduled", async () => {
    const run = setUp({ stored: settingsRow({ due: [] }), files: [ENGLISH_ROW, TUTOR_SPANISH_ROW] });
    expect(await answerOf(await put({ spokenLanguage: "en", languages: ["en"] }))).toEqual([200, NO_STORE, part(["en"], [])]);
    expect(steps(run)).toEqual([...GATES_PASSED, "BEGIN", "lock", "settings", "list", "marks", "save", "endRunning", "COMMIT", ...READ_BACK]);
    expect(run.aws.requests).toEqual([]);
    expect(after).not.toHaveBeenCalled();
  });

  // Design 3.3: a video with no row reads as the defaults while it has no caption job, else English alone, and its first
  // change writes the row, the change applied; the answer is built from the row as written.
  it("writes a new video's first row, the defaults with Spanish unticked, and answers from it", async () => {
    const run = setUp({ stored: null, anyJob: false, job: null, files: [] });
    expect(await answerOf(await put({ spokenLanguage: "en", languages: ["en"] }))).toEqual([200, NO_STORE, part(["en"], [])]);
    expect(steps(run)).toEqual([...GATES_PASSED, "BEGIN", "lock", "settings", "anyJob", "list", "insert", "endRunning", "COMMIT", ...READ_BACK]);
    expect(callWith(run.client, STATEMENTS.insert).params).toEqual([ASSET_ID, "en", '["en"]', "[]", false, owner.userId]);
  });

  it("writes the first row of a video made before translation, English alone, with Spanish ticked and due, and starts it", async () => {
    const run = setUp({ stored: null }, [sourceReply()]);
    expect(await answerOf(await put())).toEqual([200, NO_STORE, part(["en", "es"], [TRANSLATING])]);
    expect(callWith(run.client, STATEMENTS.insert).params).toEqual([ASSET_ID, "en", '["en","es"]', '["es"]', false, owner.userId]);
    expect(await runScheduled()).toBe(1);
    expect(steps(run).slice(-3)).toEqual([READ_SOURCE, "db:createTranslation", "db:refreshLease"]);
  });

  // Design 3.4, In flight: a start the step scheduled for an earlier answer hasn't settled, so nothing more is scheduled.
  it("answers translating for a change while Spanish's start is in flight, and schedules nothing more for it", async () => {
    setUp({ stored: settingsRow() });
    markInFlight(ASSET_ID, "es");
    expect(await answerOf(await put())).toEqual([200, NO_STORE, part(["en", "es"], [TRANSLATING])]);
    expect(after).not.toHaveBeenCalled();
  });

  // The caller passed canManageAsset, so a standing failure with a try left offers L5 a's Try again (design 3.6, rule 5).
  it("answers a failed translation with Try again to the caller, who may change the captions", async () => {
    setUp({ stored: settingsRow({ due: [] }), translations: [entry(FAILED)] });
    expect(await answerOf(await put())).toEqual([200, NO_STORE, part(["en", "es"], [
      { language: "es", state: "failed", due: false, canTryAgain: true, noTries: false },
    ])]);
    expect(after).not.toHaveBeenCalled();
  });

  it("lets a university admin change the languages of a video someone else uploaded", async () => {
    signIn(uniAdmin);
    setUp({ files: [] });
    expect((await put()).status).toBe(200);
  });
});

describe("PUT .../caption-settings/: a failure after the change committed", () => {
  it("answers the generic 500, logged by the error's name alone, when a damaged translation row stops the answer's part", async () => {
    const run = setUp({ translations: new TypeError("status must be a translation status") });
    expect(await answerOf(await put())).toEqual([500, NO_STORE, UNAVAILABLE]);
    expect(steps(run)).toContain("COMMIT");
    expect(logged()).toEqual([{ event: "media_route_failed", route: "caption_settings", error: "TypeError" }]);
    expect(after).not.toHaveBeenCalled();
  });

  it("answers the generic 500 if the step reads nothing for the ready video while translation is on", async () => {
    setUp();
    const spy = jest.spyOn(stepModule, "translationStep").mockResolvedValueOnce(null);
    expect(await answerOf(await put())).toEqual([500, NO_STORE, UNAVAILABLE]);
    expect(logged()).toEqual([{ event: "media_route_failed", route: "caption_settings", error: "Error" }]);
    spy.mockRestore();
  });

  it("is a Node route with PUT alone", async () => {
    const route = await import("@/app/api/media/lessons/[lessonId]/caption-settings/route");
    expect(Object.keys(route).sort()).toEqual(["PUT", "runtime"]);
    expect(route.runtime).toBe("nodejs");
  });
});

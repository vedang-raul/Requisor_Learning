// POST /api/media/lessons/<lessonId>/captions/<language>/translate/ (FB-LANGS C3; design 3.4, 3.6 and 7.2): Try again, {},
// after a failed translation into a language with no file, and Translate again, { revision }, on a stale translated row.
// The checks run in 7.2's order: the dev guard, a tutor's or admin's session, the lesson id, the path's language, the
// settings, the captions switch, its auto mode and translation's own, who may manage the lesson, the shared write limit,
// the body (at most 1 KiB), the live video and who may manage it; then, from the video's own data and before any S3
// read, the language ticked and not the spoken one, a source, what the body may press, a translation running, a source
// too long for a day, a full video and the caps. Each of those refusals writes nothing, schedules nothing and sends
// nothing to AWS. A press that passes reads the source once, whatever its backoff says, and createTranslation's locked
// checks start it or refuse it by the same codes; a started one answers 202 translating and runs after the answer. The
// pool is scripted; the translation records are stand-ins writing their step on the timeline (their own tests pin them);
// the real clients.ts gets made-up credentials and a scripted handler, so nothing can reach AWS.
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
  createTranslation: jest.fn(), latestTranslations: jest.fn(), daySum: jest.fn(), refreshLease: jest.fn(),
}));

import { createHash } from "node:crypto";
import { after } from "next/server";
import { getServerSession } from "next-auth/next";
import { POST } from "@/app/api/media/lessons/[lessonId]/captions/[language]/translate/route";
import type { StaticCredentials } from "@/lib/media/client-options";
import { captionKey } from "@/lib/media/keys";
import type { MediaConfig, MediaEnv } from "@/lib/media/types";
import { latestCaptionJob, type CaptionJobRecord } from "@/lib/server/media/caption-jobs";
import { backOff, inBackoff, isInFlight, keepCount, markInFlight, resetTranslateCacheForTests } from "@/lib/server/media/caption-translate-cache";
import {
  createTranslation, daySum, latestTranslations, refreshLease, type LanguageTranslations, type TranslationRecord, type TranslationStart,
} from "@/lib/server/media/caption-translations";
import { resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { readLanguageTranslation } from "@/lib/uploads/lesson-status";
import { assetRow, colleague, courseRow, learner, otherTutor, owner, uniAdmin } from "./fixtures/authorization";
import { jobRecord } from "./fixtures/caption-job";
import { CAPTION_SETTINGS_SQL, settingsRow } from "./fixtures/caption-settings";
import { CAPTION_LINEAGE_SQL, NEWER_SOURCE, SAVED_FILE, SOURCE_FILE, SPANISH_FILE, TUTOR_FILE } from "./fixtures/caption-translation";
import { CAPTION_SQL, captionRow, fileIdOf } from "./fixtures/captions";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { ASSET_ID, RENDER_ID } from "./fixtures/hls-playlists";
import { attempt, entry, FAILED, FAILED_AGAIN, TOO_LONG } from "./fixtures/language-facts";
import { LESSON, SQL, captureConsole, editedLiveRow, liveRow, signIn, useRouteEnvironment } from "./fixtures/playback";
import { callWith, fakeClient, fold, poolConnect, poolQuery, resetPool, type FakeClient, type Row } from "./fixtures/repository";
import { TEST_CREDENTIALS, isolateAwsEnvironment, s3ErrorReply, type CannedResponse, type CapturingHandler } from "./fixtures/s3";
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
const INVALID_LANGUAGE = { error: "Invalid language." };
const CAPTIONS_OFF = { error: "Captions are switched off.", code: "captions_off" };
const AUTO_OFF = { error: "Automatic captions are switched off.", code: "auto_captions_off" };
const TRANSLATION_OFF = { error: "Translated captions are switched off.", code: "translation_off" };
const NOT_JSON = { error: "The request must be JSON." };
const NOT_A_PRESS = { error: "The request must be an empty JSON object, or one with exactly a revision." };
const TOO_LARGE = { error: "The request is too large." };
const NOT_READY = { error: "Captions can be translated once the lesson's video is ready.", code: "wrong_state" };
const NOT_THE_UPLOADER = { error: "Only the video's uploader or a university admin can change its captions.", code: "caption_not_uploader" };
const NOT_TRANSLATED = { error: "Captions in this language aren't translated for this video.", code: "translation_exists" };
const NO_SOURCE = { error: "This video has no captions in its spoken language to translate from.", code: "translation_exists" };
const OWN_CAPTIONS = { error: "These captions are the tutor's own, which are never translated over.", code: "translation_exists" };
const STALE = { error: "These captions were changed somewhere else. Reload them, then try again.", code: "stale" };
const EDITED = { error: "An edited video's captions can't be translated again yet.", code: "caption_edited_video" };
const ACTIVE = { error: "These captions are being translated.", code: "translation_active" };
const TOO_LONG_TODAY = { error: "These captions are too long to translate in one day.", code: "translation_refused" };
const TOO_MANY = { error: "A video can have captions in at most 10 languages.", code: "caption_too_many_languages" };
const NOT_TODAY = { error: "These captions can't be translated again today.", code: "translation_limit" };
const UNAVAILABLE = { error: "Lecture video is not available right now." };
/** The 202's body: the language as the next read shows it, being translated. */
const TRANSLATING = { translation: { language: "es", state: "translating", due: true, canTryAgain: false, noTries: false } };

// English, the source; English saved again since Spanish was translated; Spanish a translation made from the first; the
// tutor's own Spanish; Spanish the tutor saved from the translation in the editor (class 2).
const ENGLISH_ROW = captionRow({ file_id: SOURCE_FILE, source: "transcribe" });
const NEW_ENGLISH_ROW = captionRow({ file_id: NEWER_SOURCE, source: "upload" });
const SPANISH_ROW = captionRow({ language: "es", label: SPANISH_NAME, file_id: SPANISH_FILE, source: "transcribe" });
const TUTOR_SPANISH_ROW = captionRow({ language: "es", label: SPANISH_NAME, file_id: TUTOR_FILE, source: "upload" });
const SAVED_SPANISH_ROW = captionRow({ language: "es", label: SPANISH_NAME, file_id: SAVED_FILE, source: "upload" });
const NINE_ROWS: readonly Row[] = ["ar", "de", "fr", "hi", "it", "ja", "ko", "pt-BR", "zh-Hans"].map((language, index) =>
  captionRow({ language, label: language, file_id: fileIdOf(index) }));
/** translationMarks' row for the translation that made SPANISH_FILE from English's SOURCE_FILE, and its editor save. */
const MARK_ROW: Row = Object.freeze({ language: "es", source_language: "en", source_file_id: SOURCE_FILE, file_id: SPANISH_FILE, saved_file_id: null });
const SAVED_MARK_ROW: Row = Object.freeze({ ...MARK_ROW, saved_file_id: SAVED_FILE });
const OFF_DUE = settingsRow({ due: [] });
const CREATED: TranslationStart = Object.freeze({
  kind: "created", translation: attempt({ assetId: ASSET_ID, status: "starting", fileId: null, charCount: SOURCE_CHARS, sentChars: 0 }),
});
/** An attempt of Translate again of the translated Spanish, from English saved again. */
const AGAIN = (changes: Partial<TranslationRecord>): TranslationRecord => attempt({ ...changes, sourceFileId: NEWER_SOURCE, replacesFileId: SPANISH_FILE });
/** An English file between the two: an attempt from it is from an older English than the current one. */
const OLDER_ENGLISH = fileIdOf(8);

/** A substring of each statement the route runs, under the name its timeline step takes. */
const STATEMENTS = Object.freeze({
  manageLesson: "SELECT c.owner_user_id, c.university_id FROM course_lessons",
  limit: SQL.limit,
  retry: SQL.retry,
  live: SQL.live,
  manageAsset: "SELECT owner_user_id, university_id, deleted_at FROM media_assets",
  find: CAPTION_SETTINGS_SQL.find,
  list: CAPTION_SQL.list,
  marks: CAPTION_LINEAGE_SQL.marks,
});
const GATES_PASSED: readonly string[] = ["manageLesson", "limit", "live", "manageAsset"];
/** Try again's reads before the source: the settings, the files and the translations. */
const TRY_READS: readonly string[] = ["find", "list", "db:latestTranslations"];
/** Translate again's: the settings, the files, the marks and the translations. */
const AGAIN_READS: readonly string[] = ["find", "list", "marks", "db:latestTranslations"];
const readOf = (fileId: string): string => `s3:GET test-delivery ${captionKey(TEST_MEDIA_CONFIG, ASSET_ID, fileId)}`;

/** The database and the records as the request finds them. */
type World = {
  readonly course: Row | null;
  readonly limited: boolean;
  readonly live: Row | null;
  readonly owned: Row | null;
  /** The settings row; null for a video with no row. */
  readonly stored: Row | null;
  readonly files: readonly Row[];
  readonly marks: readonly Row[];
  readonly job: CaptionJobRecord | null;
  readonly translations: readonly LanguageTranslations[];
  readonly sum: number;
  readonly created: TranslationStart | Error;
};
type Run = { readonly timeline: string[]; readonly client: FakeClient; readonly aws: AwsScript };

// By default Try again's case: Spanish ticked, off due and holding no file after its first translation failed.
const BASE: World = Object.freeze({
  course: courseRow(), limited: false, live: liveRow(), owned: assetRow(), stored: OFF_DUE, files: [ENGLISH_ROW], marks: [MARK_ROW],
  job: jobRecord({ status: "complete", claimable: false }), translations: [entry(FAILED)], sum: 0, created: CREATED,
});
/** Translate again's case: English saved again since Spanish was translated from it, so the Spanish row is stale. */
const STALE_ROW: Partial<World> = { files: [NEW_ENGLISH_ROW, SPANISH_ROW], translations: [entry(attempt(), { fromSource: null })] };
const NAMED: readonly (readonly [string, string])[] = Object.entries(STATEMENTS);
const rowsOf = (row: Row | null): readonly Row[] => (row === null ? [] : [row]);

let scripts: AwsScript[] = [];

/** One world for a test: the pool, the stand-ins and AWS's replies, all writing on one timeline. */
function setUp(changes: Partial<World> = {}, replies: readonly CannedResponse[] = []): Run {
  const world: World = { ...BASE, ...changes };
  const timeline: string[] = [];
  const client = fakeClient([
    [STATEMENTS.manageLesson, rowsOf(world.course)], [STATEMENTS.limit, world.limited ? [] : [{ allowed: true, retry_ms: 0 }]],
    [STATEMENTS.retry, [{ retry_ms: 42_000 }]], [STATEMENTS.live, rowsOf(world.live)], [STATEMENTS.manageAsset, rowsOf(world.owned)],
    [STATEMENTS.find, rowsOf(world.stored)], [STATEMENTS.list, world.files], [STATEMENTS.marks, world.marks],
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
  jest.mocked(latestCaptionJob).mockImplementation(async () => (step("latestCaptionJob"), world.job));
  jest.mocked(latestTranslations).mockImplementation(async () => (step("db:latestTranslations"), world.translations));
  jest.mocked(daySum).mockImplementation(async () => (step("db:daySum"), world.sum));
  jest.mocked(createTranslation).mockImplementation(async () => {
    step("db:createTranslation");
    if (world.created instanceof Error) throw world.created;
    return world.created;
  });
  // The run stops at its first lease refresh, sending nothing: what it does after is caption-translate-run.test.ts's.
  jest.mocked(refreshLease).mockImplementation(async () => (step("db:refreshLease"), false));
  const script = awsScript(timeline, replies);
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: script.handler };
  scripts.push(script);
  // clients.ts builds its clients once per settings object, so the settings are read afresh and this world's handler gets the requests.
  resetMediaSettingsForTests();
  return { timeline, client, aws: script };
}

const ORIGIN = "http://localhost:3000";
type Target = { readonly lessonId?: string; readonly language?: string; readonly host?: string; readonly type?: string };

/** The POST with its body as JSON, or as the text given: {} unless a test says. */
const post = (body: unknown = {}, { lessonId = LESSON, language = "es", host = "localhost:3000", type = "application/json" }: Target = {}) =>
  POST(new Request(`${ORIGIN}/api/media/lessons/${lessonId}/captions/${language}/translate/`, {
    method: "POST", headers: { host, "content-type": type }, body: typeof body === "string" ? body : JSON.stringify(body),
  }), { params: Promise.resolve({ lessonId, language }) });
const answerOf = async (response: Response): Promise<readonly unknown[]> =>
  [response.status, response.headers.get("Cache-Control"), await response.json()];
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);
const accountKey = (userId: number): string => createHash("sha256").update(String(userId)).digest("hex");
/** captionVersion's value, computed here: the first 16 hex characters of SHA-256 over media-caption:<file>:<render>. */
const revisionOf = (fileId: string, renderId: string = RENDER_ID): string =>
  createHash("sha256").update(`media-caption:${fileId}:${renderId}`, "utf8").digest("hex").slice(0, 16);
const again = (fileId: string = SPANISH_FILE) => ({ revision: revisionOf(fileId) });

/** Runs the tasks after() was given, in order, as Next.js would once the answer was sent; how many there were. */
async function runScheduled(): Promise<number> {
  const tasks = jest.mocked(after).mock.calls.map(([task]) => task as () => Promise<void>);
  jest.mocked(after).mockClear();
  for (const task of tasks) await task();
  return tasks.length;
}

/** What a refusal before the source's read must leave as it was: nothing started, scheduled or sent. */
function expectNothingDone(run: Run): void {
  expect(createTranslation).not.toHaveBeenCalled();
  expect(after).not.toHaveBeenCalled();
  expect(run.aws.requests).toEqual([]);
}

beforeEach(() => {
  scripts = [];
  resetPool();
  resetTranslateCacheForTests();
  (getServerSession as jest.Mock).mockReset();
  signIn(owner);
  useSettingsInProcessEnv(TRANSLATION_ON);
  jest.mocked(after).mockReset();
  for (const standIn of [latestCaptionJob, latestTranslations, daySum, createTranslation, refreshLease]) jest.mocked(standIn).mockReset();
});

afterEach(() => {
  // Every script got exactly as many requests as it had replies, and no log line holds caption text or an account.
  expect(scripts.map((script) => script.requests.length)).toEqual(scripts.map((script) => script.expected));
  const lines = output.lines().join("\n");
  for (const text of SOURCE_TEXT.split("\n")) expect(lines).not.toContain(text);
  expect(lines).not.toMatch(/\d{12}/);
});

afterAll(() => resetTranslateCacheForTests());

describe("POST .../translate/: the checks, in design 7.2's order, each before anything after it runs", () => {
  type Arranged = { readonly world?: Partial<World>; readonly body?: unknown; readonly target?: Target };
  // The status, Cache-Control, Retry-After and body: requireAccess's answers and the app's 429 carry no Cache-Control.
  type GateRow = readonly [string, () => Arranged, readonly unknown[], readonly string[]];
  const bodyRow = (body: unknown): GateRow =>
    [`the body ${typeof body === "string" ? body : JSON.stringify(body)}`, () => ({ body }), [400, NO_STORE, null, NOT_A_PRESS], ["manageLesson", "limit"]];
  const languageRow = (language: string): GateRow =>
    [`the language ${language}`, () => ({ target: { language } }), [400, NO_STORE, null, INVALID_LANGUAGE], []];
  const GATES: readonly GateRow[] = [
    ["a request the dev guard refuses", () => ({ target: { host: "evil.example:3000" } }),
      [503, NO_STORE, null, { error: "Lecture video is not available on this server." }], []],
    ["no session", () => (signIn(null), {}), [401, null, null, { error: "Unauthorized" }], []],
    // Design 7.10: a signed-in learner gets requireAccess's 403 (access.ts:42) before anything is read.
    ["a learner", () => (signIn(learner), {}), [403, null, null, { error: "Forbidden" }], []],
    ["a lesson id that isn't one", () => ({ target: { lessonId: "x/y" } }), [400, NO_STORE, null, { error: "Invalid lesson id." }], []],
    // Only an automatic language is translated: a tag the caption route takes, but not one of en and es, is refused too.
    ...["x/y", "EN", "es-419", "fr", "constructor"].map(languageRow),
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
      "[]", "null", '"x"', { retry: true }, { revision: "x" }, { revision: revisionOf(SPANISH_FILE).toUpperCase() }, { revision: 5 },
      { revision: null }, { ...again(), extra: true }, '{"__proto__":{}}',
    ].map(bodyRow),
    ["no playable live video", () => ({ world: { live: null } }), [409, NO_STORE, null, NOT_READY], ["manageLesson", "limit", "live"]],
    // Design 7.10: a co-tutor, a course's other manager who didn't upload the video, gets canManageAsset's 403.
    ["a co-tutor", () => (signIn(colleague), { world: { course: courseRow({ owner_user_id: colleague.userId }) } }),
      [403, NO_STORE, null, NOT_THE_UPLOADER], GATES_PASSED],
  ];

  it.each<GateRow>(GATES)("refuses %s: nothing read of the captions, started, scheduled or sent", async (_label, arrange, answer, ran) => {
    const { world, body, target } = arrange();
    const run = setUp(world);
    const response = await post(body, target);
    const headers = [response.headers.get("Cache-Control"), response.headers.get("Retry-After")];
    expect([response.status, ...headers, await response.json()]).toEqual(answer);
    expect(run.timeline).toEqual(ran);
    expectNothingDone(run);
  });

  // From the video's own data, before any S3 read: [label, world, body, answer, the reads after the gates].
  type PressRow = readonly [string, Partial<World>, unknown, unknown, readonly string[]];
  const PRESSES: readonly PressRow[] = [
    ["a language that isn't ticked", { stored: settingsRow({ languages: ["en"], due: [] }) }, {}, NOT_TRANSLATED, ["find"]],
    ["a video with no settings row beside its caption job, which reads as English alone", { stored: null }, {}, NOT_TRANSLATED,
      ["find", "latestCaptionJob"]],
    ["a video with no English to translate from", { files: [] }, {}, NO_SOURCE, ["find", "list"]],
    // Try again, {}: only after a failed newest attempt, while the language holds no file.
    ["{} while Spanish holds a file", { files: [ENGLISH_ROW, TUTOR_SPANISH_ROW] }, {}, STALE, ["find", "list"]],
    ["{} with no attempt yet", { translations: [] }, {}, STALE, TRY_READS],
    ["{} after an attempt that didn't fail", { translations: [entry(attempt({ status: "held", fileId: null }))] }, {}, STALE, TRY_READS],
    ["{} while an attempt runs", { translations: [entry(attempt({ status: "starting", fileId: null, sentChars: 0 }))] }, {}, STALE, TRY_READS],
    // Translate again, { revision }: never on an edited video (U7 a); only on a stale row a translation made or the tutor
    // saved from one, whose revision is the one sent; never on the tutor's own file.
    ["{ revision } on an edited video", { ...STALE_ROW, live: editedLiveRow() }, again(), EDITED, ["find", "list"]],
    ["{ revision } while Spanish holds no file", {}, again(), STALE, ["find", "list"]],
    ["{ revision } on the tutor's own file", { ...STALE_ROW, files: [NEW_ENGLISH_ROW, TUTOR_SPANISH_ROW] }, again(TUTOR_FILE), OWN_CAPTIONS,
      ["find", "list", "marks"]],
    ["{ revision } naming another revision", STALE_ROW, again(fileIdOf(7)), STALE, ["find", "list", "marks"]],
    ["{ revision } on a row whose translation the read doesn't find", { ...STALE_ROW, translations: [] }, again(), STALE, AGAIN_READS],
    ["{ revision } on a row that isn't stale: English is the one it was translated from", { ...STALE_ROW, files: [ENGLISH_ROW, SPANISH_ROW] },
      again(), STALE, ["find", "list", "marks"]],
    ["{ revision } while a Translate again runs", { ...STALE_ROW, translations: [entry(AGAIN({ status: "starting", fileId: null, sentChars: 0 }))] },
      again(), ACTIVE, AGAIN_READS],
    // Too long from this same English: every press would be refused before anything is sent (U3).
    ["{} after too_long from this English", { translations: [entry(TOO_LONG)] }, {}, TOO_LONG_TODAY, TRY_READS],
    ["{ revision } after too_long from this English", { ...STALE_ROW, translations: [entry(AGAIN(TOO_LONG), { fromSource: AGAIN(TOO_LONG) })] },
      again(), TOO_LONG_TODAY, AGAIN_READS],
    ["a language with no file on a video with 10", { files: [ENGLISH_ROW, ...NINE_ROWS] }, {}, TOO_MANY, TRY_READS],
    ["the language's 3 tries for today used", { translations: [entry(FAILED, { attemptsToday: 3 })] }, {}, NOT_TODAY, TRY_READS],
  ];

  it.each<PressRow>(PRESSES)("refuses %s from the video's own data: no S3 read, nothing started or scheduled", async (
    _label, world, body, answer, reads,
  ) => {
    const run = setUp(world);
    expect(await answerOf(await post(body))).toEqual([409, NO_STORE, answer]);
    expect(run.timeline).toEqual([...GATES_PASSED, ...reads]);
    expectNothingDone(run);
  });

  // Design 7.2: never into the spoken language, which is what the others are translated from, though it is ticked.
  it("refuses a press for the spoken language itself from the settings alone", async () => {
    const run = setUp();
    expect(await answerOf(await post({}, { language: "en" }))).toEqual([409, NO_STORE, NOT_TRANSLATED]);
    expect(run.timeline).toEqual([...GATES_PASSED, "find"]);
    expectNothingDone(run);
  });

  // The source's count is cached once a read counted it, so the read can tell without it.
  it.each<readonly [string, number, number, unknown]>([
    ["a source over the day's characters on its own", 500_001, 0, TOO_LONG_TODAY],
    ["the day's characters by the cached count", 1_000, 499_001, NOT_TODAY],
  ])("refuses %s before any S3 read", async (_label, count, sum, answer) => {
    keepCount(SOURCE_FILE, count);
    const run = setUp({ sum });
    expect(await answerOf(await post())).toEqual([409, NO_STORE, answer]);
    expectNothingDone(run);
  });

  it("limits each person to 10 caption writes a minute, in the scope the caption PUT, DELETE and Try again share, keyed by a hash of the user id", async () => {
    const run = setUp({ limited: true });
    await post();
    expect(callWith(run.client, STATEMENTS.limit).params).toEqual(["media:caption-write", accountKey(owner.userId), 10, 60_000]);
    expect(run.timeline).toEqual(["manageLesson", "limit", "retry"]);
  });

  it("reads a body of exactly 1024 bytes, and answers 413 to one byte more, before reading the live video", async () => {
    const run = setUp({ translations: [] });
    expect(await answerOf(await post(`{${" ".repeat(1022)}}`))).toEqual([409, NO_STORE, STALE]);
    expect(run.timeline.slice(0, 4)).toEqual(GATES_PASSED);
    const over = setUp();
    expect(await answerOf(await post(`{${" ".repeat(1023)}}`))).toEqual([413, NO_STORE, TOO_LARGE]);
    expect(over.timeline).toEqual(["manageLesson", "limit"]);
  });
});

describe("POST .../translate/: a press that passes reads its source once and starts", () => {
  it("Try again after a failed translation: 202 translating, the source's one S3 read and no Translate request before the run", async () => {
    const run = setUp({}, [sourceReply()]);
    expect(await answerOf(await post())).toEqual([202, NO_STORE, TRANSLATING]);
    expect(run.timeline).toEqual([...GATES_PASSED, ...TRY_READS, readOf(SOURCE_FILE), "db:createTranslation"]);
    expect(jest.mocked(createTranslation).mock.calls).toEqual([[{
      assetId: ASSET_ID, language: "es", sourceFileId: SOURCE_FILE, charCount: SOURCE_CHARS, startedBy: owner.userId, replacesFileId: null,
    }]]);
    expect(run.aws.requests.map((request) => request.method)).toEqual(["GET"]);
    expect(after).toHaveBeenCalledTimes(1);
    expect(await runScheduled()).toBe(1);
    expect(run.timeline.slice(-1)).toEqual(["db:refreshLease"]);
  });

  it("is read back exactly by the browser's reader (D2): the language asked, being translated", async () => {
    setUp({}, [sourceReply()]);
    const body = (await (await post()).json()) as { readonly translation: unknown };
    expect(Object.keys(body)).toEqual(["translation"]);
    expect(readLanguageTranslation(body.translation)).toStrictEqual(body.translation);
    await runScheduled();
  });

  it.each<readonly [string, Partial<World>, unknown, string, string | null]>([
    ["Try again after a too_long from an older English file, the source since changed",
      { translations: [entry(attempt({ ...TOO_LONG, sourceFileId: OLDER_ENGLISH }))] }, {}, SOURCE_FILE, null],
    ["Try again after output_refused while tries are left (L5's note)", { translations: [entry({ ...FAILED, errorCode: "output_refused" })] }, {},
      SOURCE_FILE, null],
    ["Translate again of a stale row a translation made", STALE_ROW, again(), NEWER_SOURCE, SPANISH_FILE],
    ["Translate again of a stale row the tutor saved from a translation in the editor", {
      ...STALE_ROW, files: [NEW_ENGLISH_ROW, SAVED_SPANISH_ROW], marks: [SAVED_MARK_ROW],
    }, again(SAVED_FILE), NEWER_SOURCE, SAVED_FILE],
    ["Translate again after output_refused while tries are left", { ...STALE_ROW, translations: [entry(AGAIN(FAILED_AGAIN), { fromSource: AGAIN(FAILED_AGAIN) })] },
      again(), NEWER_SOURCE, SPANISH_FILE],
    ["Translate again once English changed again after a too_long",
      { ...STALE_ROW, translations: [entry(attempt({ ...TOO_LONG, sourceFileId: OLDER_ENGLISH, replacesFileId: SPANISH_FILE }))] }, again(),
      NEWER_SOURCE, SPANISH_FILE],
    ["a press on an edited video's Spanish with no file", { live: editedLiveRow() }, {}, SOURCE_FILE, null],
  ])("starts %s", async (_label, world, body, source, replaces) => {
    const run = setUp(world, [sourceReply()]);
    expect(await answerOf(await post(body))).toEqual([202, NO_STORE, TRANSLATING]);
    expect(run.timeline.slice(-2)).toEqual([readOf(source), "db:createTranslation"]);
    expect(jest.mocked(createTranslation).mock.calls[0][0]).toEqual(expect.objectContaining({ sourceFileId: source, replacesFileId: replaces }));
    expect(await runScheduled()).toBe(1);
  });

  it("lets a university admin press for a video someone else uploaded, as its starter", async () => {
    signIn(uniAdmin);
    setUp({}, [sourceReply()]);
    expect((await post()).status).toBe(202);
    expect(jest.mocked(createTranslation).mock.calls[0][0]).toEqual(expect.objectContaining({ startedBy: uniAdmin.userId }));
    await runScheduled();
  });

  // Design 3.4: a press is the tutor's own, so it reads the source whatever the backoff says, and it neither sets nor
  // waits for the step's in-flight mark; createTranslation's checks refuse whichever start comes second.
  it("reads the source inside a backoff and beside a start in flight, leaving the mark as it was", async () => {
    backOff(SOURCE_FILE);
    markInFlight(ASSET_ID, "es");
    const run = setUp({}, [sourceReply()]);
    expect((await post()).status).toBe(202);
    expect(run.aws.requests).toHaveLength(1);
    expect(isInFlight(ASSET_ID, "es")).toBe(true);
    await runScheduled();
  });

  // At the caps' edges: a source of exactly the day's characters, and a day's sum that this source takes exactly to them.
  it.each<readonly [string, number, number]>([
    ["a source of exactly 500,000 characters on a day with none reserved", 500_000, 0],
    ["a source that takes the day's characters to exactly 500,000", 1_000, 499_000],
  ])("with the source's count cached, checks the day's characters before its one S3 read, and starts %s", async (_label, count, sum) => {
    keepCount(SOURCE_FILE, count);
    const run = setUp({ sum }, [sourceReply()]);
    expect((await post()).status).toBe(202);
    expect(run.timeline.slice(-3)).toEqual(["db:daySum", readOf(SOURCE_FILE), "db:createTranslation"]);
    await runScheduled();
  });
});

describe("POST .../translate/: createTranslation's locked checks, and failures after the source's read", () => {
  it.each<readonly [TranslationStart, unknown]>([
    [{ kind: "not_ready" }, NOT_READY],
    [{ kind: "not_ticked" }, NOT_TRANSLATED],
    [{ kind: "source_gone" }, NO_SOURCE],
    [{ kind: "not_due" }, STALE],
    [{ kind: "source_changed" }, STALE],
    [{ kind: "file_changed" }, STALE],
    [{ kind: "active" }, ACTIVE],
    [{ kind: "too_long" }, TOO_LONG_TODAY],
    [{ kind: "too_many" }, TOO_MANY],
    [{ kind: "tries", retryAfterMs: 3_600_000 }, NOT_TODAY],
    [{ kind: "characters" }, NOT_TODAY],
  ])("answers a start refused under the lock, %p, by its code, after the one read and with nothing scheduled", async (created, answer) => {
    const run = setUp({ created }, [sourceReply()]);
    const response = await post();
    expect([response.headers.get("Retry-After"), ...(await answerOf(response))]).toEqual([null, 409, NO_STORE, answer]);
    expect(run.timeline.slice(-2)).toEqual([readOf(SOURCE_FILE), "db:createTranslation"]);
    expect(after).not.toHaveBeenCalled();
  });

  it("answers 502 when S3 refuses the source's read, logged by the error's name and S3's status, the source backed off", async () => {
    const run = setUp({}, [s3ErrorReply(403, "AccessDenied")]);
    expect(await answerOf(await post())).toEqual([502, NO_STORE, UNAVAILABLE]);
    expect(logged()).toEqual([{ event: "media_aws_failed", route: "caption_translate", error: "AccessDenied", httpStatus: 403 }]);
    expect(inBackoff(SOURCE_FILE)).toBe(true);
    expect(createTranslation).not.toHaveBeenCalled();
    expect(after).not.toHaveBeenCalled();
    expect(run.aws.requests).toHaveLength(1);
  });

  it.each<readonly [string, Partial<World>, readonly CannedResponse[], string]>([
    ["the source's object missing from the bucket", {}, [s3ErrorReply(404, "NoSuchKey")], "SourceMissingError"],
    ["a database fault in createTranslation", { created: new Error("connection to db.internal:5432 refused") }, [sourceReply()], "Error"],
  ])("answers the generic 500 for %s, logged by the error's name alone, the source backed off", async (_label, world, replies, name) => {
    setUp(world, replies);
    expect(await answerOf(await post())).toEqual([500, NO_STORE, UNAVAILABLE]);
    expect(logged()).toEqual([{ event: "media_route_failed", route: "caption_translate", error: name }]);
    expect(output.lines().join("\n")).not.toContain("db.internal");
    expect(inBackoff(SOURCE_FILE)).toBe(true);
    expect(after).not.toHaveBeenCalled();
  });

  it("is a Node route with POST alone", async () => {
    const route = await import("@/app/api/media/lessons/[lessonId]/captions/[language]/translate/route");
    expect(Object.keys(route).sort()).toEqual(["POST", "runtime"]);
    expect(route.runtime).toBe("nodejs");
  });
});

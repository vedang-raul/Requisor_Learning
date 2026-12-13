// GET /api/media/lessons/<lessonId>/ with caption translation (FB-LANGS C2, design 3.6). Once the caption part's rows
// are read, the translation step decides from the same data, before the answer, and schedules what it decided with
// after(); the part then shows what the step does next, as captionLanguages, only while translation is on. Each
// translated file carries its mark whenever captions are on, auto or upload, whatever translation's switch says. No
// answer waits for S3 or a locked transaction, and a damaged settings or translation row costs only the new part, never
// the list.
// The read's own statements run against a scripted pool; the step's records are stand-ins (their own tests and
// caption-translate-step.test.ts pin them), each writing its step on the timeline; the real clients.ts gets made-up
// credentials and a scripted handler, so nothing can reach AWS. RS-1's test runs the real job step, job read and
// settings read instead, over a small database its fake keeps. The browser's readers (D2) and the area's rules (D3)
// read each answer, so a key renamed on either side fails here.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));
jest.mock("next/server", () => ({ ...jest.requireActual("next/server"), after: jest.fn() }));
jest.mock("@/lib/server/media/caption-reconcile", () => ({
  ...jest.requireActual<typeof import("@/lib/server/media/caption-reconcile")>("@/lib/server/media/caption-reconcile"),
  reconcileCaptions: jest.fn(),
}));
jest.mock("@/lib/server/media/caption-jobs", () => ({
  ...jest.requireActual<typeof import("@/lib/server/media/caption-jobs")>("@/lib/server/media/caption-jobs"),
  latestCaptionJob: jest.fn(),
}));
jest.mock("@/lib/server/media/caption-settings", () => ({
  ...jest.requireActual<typeof import("@/lib/server/media/caption-settings")>("@/lib/server/media/caption-settings"),
  captionSettingsFor: jest.fn(),
}));
jest.mock("@/lib/server/media/caption-translations", () => ({
  ...jest.requireActual<typeof import("@/lib/server/media/caption-translations")>("@/lib/server/media/caption-translations"),
  createTranslation: jest.fn(), restartTranslation: jest.fn(), deferRestart: jest.fn(), endStoppedTranslation: jest.fn(), dropDue: jest.fn(),
  latestTranslations: jest.fn(), daySum: jest.fn(), refreshLease: jest.fn(),
}));

import { after } from "next/server";
import { getServerSession } from "next-auth/next";
import { GET } from "@/app/api/media/lessons/[lessonId]/route";
import { emptyCaptionsArea, stepCaptionsArea, type AreaRead } from "@/lib/captions/captions-area";
import { readsTooLong, translatePress, type TranslateButton } from "@/lib/captions/captions-area-languages";
import { captionsAreaView } from "@/lib/captions/captions-area-view";
import type { StaticCredentials } from "@/lib/media/client-options";
import { captionKey } from "@/lib/media/keys";
import type { MediaConfig, MediaEnv } from "@/lib/media/types";
import { latestCaptionJob, type CaptionJobRecord } from "@/lib/server/media/caption-jobs";
import { reconcileCaptions } from "@/lib/server/media/caption-reconcile";
import { captionSettingsFor, readCaptionSettings, type CaptionSettings } from "@/lib/server/media/caption-settings";
import { resetTranslateCacheForTests, useStepClockForTests } from "@/lib/server/media/caption-translate-cache";
import {
  createTranslation, daySum, deferRestart, dropDue, endStoppedTranslation, latestTranslations, refreshLease, restartTranslation,
  type LanguageTranslations, type TranslationStart,
} from "@/lib/server/media/caption-translations";
import { readCaptionLanguages, readLessonStatus } from "@/lib/uploads/lesson-status";
import type { CaptionFile, CaptionLanguages, CaptionLanguageTranslation } from "@/lib/uploads/types";
import { colleague, owner } from "./fixtures/authorization";
import { JOB_CREATED, jobRecord } from "./fixtures/caption-job";
import { CAPTION_SETTINGS_SQL, settingsRow } from "./fixtures/caption-settings";
import { NEWER_SOURCE, SOURCE_FILE, SPANISH_FILE, TUTOR_FILE } from "./fixtures/caption-translation";
import { CAPTION_SQL, captionRow, fileIdOf } from "./fixtures/captions";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { attempt, entry, FAILED, FAILED_AGAIN, settingsOf, STOPPED, TOO_LONG } from "./fixtures/language-facts";
import { CAPTIONS, MANAGE_ASSET, MARKS, NO_PENDING, OWNED, STATE, paramsFor, stateRow, statusRequest } from "./fixtures/lesson-status";
import { captureConsole, signIn, useRouteEnvironment } from "./fixtures/playback";
import { SQL } from "./fixtures/reconcile";
import { LIVE_ASSET, OTHER_RENDER, OWNER, UNI, fakeClient, fold, poolConnect, poolQuery, resetPool, type Row } from "./fixtures/repository";
import { TEST_CREDENTIALS, isolateAwsEnvironment, type CannedResponse, type CapturingHandler } from "./fixtures/s3";
import { restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";
import { CAPTION_JOB_SQL, READY } from "./fixtures/transcribe";
import { SOURCE_TEXT } from "./fixtures/translate";
import { awsScript, gate, settle, SOURCE_CHARS, sourceReply, stillClock, type AwsScript } from "./fixtures/translate-step";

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
const SPANISH_NAME = `Espa${String.fromCodePoint(0xf1)}ol`;
// The automatic English, the source; a translation that made Spanish from it; the tutor's own Spanish; English since
// an editor save or a Replace.
const ENGLISH_ROW = captionRow({ file_id: SOURCE_FILE, source: "transcribe" });
const SPANISH_ROW = captionRow({ language: "es", label: SPANISH_NAME, file_id: SPANISH_FILE, source: "transcribe" });
const TUTOR_SPANISH_ROW = captionRow({ language: "es", label: SPANISH_NAME, file_id: TUTOR_FILE, source: "upload" });
const NEW_ENGLISH_ROW = captionRow({ file_id: NEWER_SOURCE, source: "upload" });
const NINE_ROWS: readonly Row[] = ["ar", "de", "fr", "hi", "it", "ja", "ko", "pt-BR", "zh-Hans"].map((language, index) =>
  captionRow({ language, label: language, file_id: fileIdOf(index) }));
/** translationMarks' row for the translation that made SPANISH_FILE from English's SOURCE_FILE. */
const MARK_ROW: Row = Object.freeze({ language: "es", source_language: "en", source_file_id: SOURCE_FILE, file_id: SPANISH_FILE, saved_file_id: null });
const SETTLED: Row = stateRow({ ...NO_PENDING, render_claimable: false, live_render_claimable: false });
const MADE_JOB = jobRecord({ status: "complete", claimable: false });
const OFF_DUE = settingsOf({ due: [] });
const CREATED: TranslationStart = Object.freeze({
  kind: "created", translation: attempt({ status: "starting", fileId: null, charCount: SOURCE_CHARS, sentChars: 0 }),
});
const READ_SOURCE = `s3:GET test-delivery ${captionKey(TEST_MEDIA_CONFIG, LIVE_ASSET, SOURCE_FILE)}`;
/** The read's own steps before its caption part, with captions auto: the lesson, the limiter, the state, the job step, who may edit. */
const READ = ["COURSE", "LIMIT", "STATE", "reconcileCaptions", "MANAGE_ASSET"];
const STEP_READS = ["db:captionSettingsFor", "db:latestTranslations"];
const LIVE_KEYS = [
  "status", "source", "fileName", "durationMs", "assetId", "newVersion", "edited", "canEdit", "editWaits", "captions", "captionLengthMs",
  "canChangeCaptions", "autoCaptions",
];
const ENTRY_KEYS = ["language", "label", "cueCount", "updatedAt", "revision", "source"];
const MACHINE_MARK = { from: "en", machine: true, stale: false };
// The area's words for a row (the approved mocks' A2, A8 c, C5 a and L3 a), written out, never read from the modules under test.
const NUDGE = "Made from the video's sound, so names and terms can be wrong. Check them in the editor.";
const REMINDER = "Translated by machine from the English captions, so names and terms can be wrong. Check them in the editor.";
const FIRST = "Learners who open the lesson from now on won't see them.";
const NOT_AGAIN = "Automatic captions won't be made for this video again.";

const wire = (state: string, due: boolean, canTryAgain = false, noTries = false) => ({ language: "es", state, due, canTryAgain, noTries });
const TRANSLATING = wire("translating", true);
const WAITING = wire("waiting", true);
const NONE = wire("none", false);
const TITLE_ONLY = wire("failed", false);
const L5_A = wire("failed", false, true, false);
const L5_B_DUE = wire("failed", true, false, true);

/** The database and the records as one read finds them; each stand-in reads it when it runs, so a test can change it between reads. */
type World = {
  readonly course: Row;
  readonly captions: readonly Row[];
  readonly marks: readonly Row[];
  readonly job: CaptionJobRecord | null | Error;
  readonly stored: CaptionSettings | null | (() => CaptionSettings | null);
  readonly translations: readonly LanguageTranslations[] | Error;
  readonly sum: number;
  readonly created: TranslationStart;
};
type Run = { readonly timeline: string[]; readonly aws: AwsScript };

const BASE: World = Object.freeze({
  course: { owner_user_id: OWNER, university_id: UNI }, captions: [ENGLISH_ROW], marks: [], job: MADE_JOB, stored: settingsOf(), translations: [],
  sum: 0, created: CREATED,
});
const NAMES: readonly (readonly [string, string])[] = [
  [SQL.lessonCourse, "COURSE"], [SQL.limit, "LIMIT"], [STATE, "STATE"], [MANAGE_ASSET, "MANAGE_ASSET"], [CAPTIONS, "CAPTIONS"], [MARKS, "MARKS"],
];

let world: World = BASE;
let now = 1_000_000;
let scripts: AwsScript[] = [];

const answer = <T>(value: T | Error | (() => T)): T => {
  if (value instanceof Error) throw value;
  return typeof value === "function" ? (value as () => T)() : value;
};

/** One world for a test: the pool, the stand-ins and AWS's replies, all writing on one timeline. */
function setUp(changes: Partial<World> = {}, replies: readonly CannedResponse[] = [], holds?: ReadonlyMap<number, Promise<void>>): Run {
  world = { ...BASE, ...changes };
  const timeline: string[] = [];
  const client = fakeClient([
    [SQL.lessonCourse, () => [world.course]], [SQL.limit, [{ allowed: true, retry_ms: 0 }]], [STATE, [SETTLED]], [MANAGE_ASSET, [OWNED]],
    [CAPTIONS, () => world.captions], [MARKS, () => world.marks],
  ]);
  const query = async (sql: string, params?: readonly unknown[]) => {
    const text = fold(sql);
    timeline.push(NAMES.find(([key]) => text.includes(key))?.[1] ?? text);
    return client.query(sql, params);
  };
  poolQuery.mockImplementation(query);
  poolConnect.mockResolvedValue({ query, release: client.release });
  const step = (name: string): void => {
    timeline.push(name);
  };
  jest.mocked(reconcileCaptions).mockImplementation(async () => (step("reconcileCaptions"), { changed: false }));
  jest.mocked(latestCaptionJob).mockImplementation(async () => (step("latestCaptionJob"), answer(world.job)));
  jest.mocked(captionSettingsFor).mockImplementation(async () => (step("db:captionSettingsFor"), answer(world.stored)));
  jest.mocked(latestTranslations).mockImplementation(async () => (step("db:latestTranslations"), answer(world.translations)));
  jest.mocked(daySum).mockImplementation(async () => (step("db:daySum"), world.sum));
  jest.mocked(createTranslation).mockImplementation(async () => (step("db:createTranslation"), world.created));
  jest.mocked(restartTranslation).mockImplementation(async () => (step("db:restartTranslation"), { kind: "moved" }));
  jest.mocked(deferRestart).mockImplementation(async () => (step("db:deferRestart"), true));
  jest.mocked(endStoppedTranslation).mockImplementation(async () => (step("db:endStoppedTranslation"), true));
  jest.mocked(dropDue).mockImplementation(async () => (step("db:dropDue"), true));
  // The run stops at its first lease refresh, sending nothing: what it does after is caption-translate-run.test.ts's.
  jest.mocked(refreshLease).mockImplementation(async () => (step("db:refreshLease"), false));
  const script = awsScript(timeline, replies, holds);
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: script.handler };
  scripts.push(script);
  return { timeline, aws: script };
}

/** The world from here on, for the next read. */
const change = (changes: Partial<World>): void => {
  world = { ...world, ...changes };
};

type Entry = Readonly<Record<string, unknown>> & { readonly translation?: unknown };
type Live = Readonly<Record<string, unknown>> & {
  readonly captions?: readonly Entry[] | null;
  readonly captionLanguages?: Readonly<Record<string, unknown>> & { readonly translations: readonly unknown[] };
};
const body = async (): Promise<unknown> => (await GET(statusRequest(), paramsFor())).json();
const liveOf = async (): Promise<Live> => ((await body()) as { readonly live: Live }).live;
const spanish = async (): Promise<unknown> => (await liveOf()).captionLanguages?.translations[0];
/** The live part as the uploads provider reads it (D2). */
const readLive = async () => {
  const read = readLessonStatus(await body())?.live;
  if (read === null || read === undefined) throw new Error("the status didn't read");
  return read;
};
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line));

/** Runs the tasks after() was given, in order, as Next.js would once the answers were sent; how many there were. */
async function runScheduled(): Promise<number> {
  const tasks = jest.mocked(after).mock.calls.map(([task]) => task as () => Promise<void>);
  jest.mocked(after).mockClear();
  for (const task of tasks) await task();
  return tasks.length;
}

beforeEach(() => {
  now = 1_000_000;
  scripts = [];
  resetPool();
  resetTranslateCacheForTests();
  useStepClockForTests(stillClock(() => now));
  (getServerSession as jest.Mock).mockReset();
  signIn(owner);
  useSettingsInProcessEnv(TRANSLATION_ON);
  jest.mocked(after).mockReset();
  for (const standIn of [reconcileCaptions, latestCaptionJob, captionSettingsFor, latestTranslations, daySum, createTranslation, restartTranslation,
    deferRestart, endStoppedTranslation, dropDue, refreshLease]) jest.mocked(standIn).mockReset();
});

afterEach(() => {
  // Every script got exactly as many requests as it had replies, and no log line holds caption text or an account.
  expect(scripts.map((script) => script.requests.length)).toEqual(scripts.map((script) => script.expected));
  const lines = output.lines().join("\n");
  for (const text of SOURCE_TEXT.split("\n")) expect(lines).not.toContain(text);
  expect(lines).not.toMatch(/\d{12}/);
});

afterAll(() => resetTranslateCacheForTests());

describe("translation off: the answer is today's, and a translated file keeps its mark (U1)", () => {
  it("answers no caption languages and reads and schedules nothing for them, while a translated row carries its mark", async () => {
    useSettingsInProcessEnv({ MEDIA_CAPTIONS: "auto", MEDIA_CAPTION_TRANSLATE: undefined });
    const run = setUp({ captions: [ENGLISH_ROW, SPANISH_ROW], marks: [MARK_ROW] });
    const live = await liveOf();
    expect(Object.keys(live)).toEqual(LIVE_KEYS);
    expect(live.captions?.map((file) => Object.keys(file))).toEqual([ENTRY_KEYS, [...ENTRY_KEYS, "translation"]]);
    expect(live.captions?.[1].translation).toEqual(MACHINE_MARK);
    expect(run.timeline).toEqual([...READ, "CAPTIONS", "latestCaptionJob", "MARKS"]);
    expect(after).not.toHaveBeenCalled();
  });

  // Changed on purpose (the staged review's fact-check, 12 Dec): with captions upload this read sent no marks, so a
  // machine translation reached the tutor as "Automatic", with the nudge that it was made from the video's sound and
  // A8 c's Remove sentence, none of it true of a translation, while learners see it as translated (the owner's decision
  // of 12 Dec). The marks are now read under any captions setting but off, as the playback session reads them; still no
  // job read, no step and no caption languages.
  it("reads the marks with captions upload too, so a translated file keeps its mark, and reads nothing more", async () => {
    useSettingsInProcessEnv({ MEDIA_CAPTIONS: "upload", MEDIA_CAPTION_TRANSLATE: undefined });
    const run = setUp({ captions: [ENGLISH_ROW, SPANISH_ROW], marks: [MARK_ROW] });
    const live = await liveOf();
    expect(live.captions?.map((file) => Object.keys(file))).toEqual([ENTRY_KEYS, [...ENTRY_KEYS, "translation"]]);
    expect(live.captions?.[1].translation).toEqual(MACHINE_MARK);
    expect([live.autoCaptions, live.captionLanguages]).toEqual([null, undefined]);
    expect(run.timeline).toEqual(["COURSE", "LIMIT", "STATE", "MANAGE_ASSET", "CAPTIONS", "MARKS"]);
    expect(after).not.toHaveBeenCalled();
  });

  // The answer through the browser's reader (D2) and the area's rules and view (D3, D4), as the tutor's page reads it: the
  // translation keeps its Translated chip and reminder, and its Remove question stops after its first sentence, as while
  // the switch is off (U1), while the automatic English keeps its own chip, nudge and A8 c's sentence.
  it("draws a translated row under captions upload with its Translated chip and reminder, and Remove's first sentence alone", async () => {
    useSettingsInProcessEnv({ MEDIA_CAPTIONS: "upload", MEDIA_CAPTION_TRANSLATE: undefined });
    setUp({ captions: [ENGLISH_ROW, SPANISH_ROW], marks: [MARK_ROW] });
    const live = await readLive();
    const read: AreaRead = {
      assetId: live.assetId, captions: live.captions, canChangeCaptions: live.canChangeCaptions, autoCaptions: live.autoCaptions,
      captionLengthMs: live.captionLengthMs, durationMs: live.durationMs, versionBeingMade: false, sentAt: now,
    };
    const view = captionsAreaView(stepCaptionsArea(emptyCaptionsArea(), { type: "read", read }).state, now);
    const rows = "rows" in view ? view.rows : [];
    expect(rows.map(({ language, chip, nudge, question }) => [language, chip, nudge, question.message])).toEqual([
      ["en", "Automatic", NUDGE, `${FIRST} ${NOT_AGAIN}`], ["es", "Translated", REMINDER, FIRST],
    ]);
  });
});

describe("translation on: the caption languages, as the browser reads them", () => {
  it("is read whole by the uploads provider: the part and each translated file's mark, through D2's readers", async () => {
    setUp({ captions: [ENGLISH_ROW, SPANISH_ROW], marks: [MARK_ROW], stored: OFF_DUE, translations: [entry(attempt())] });
    const sent = (await body()) as { readonly live: Live };
    const read = readLessonStatus(sent)?.live;
    expect(read?.captionLanguages).toStrictEqual({ spoken: "en", ticked: ["en", "es"], fromSound: true, canChangeSpoken: false, translations: [NONE] });
    expect(read?.captions?.map((file) => [file.language, file.source, file.translation])).toStrictEqual([
      ["en", "transcribe", undefined], ["es", "transcribe", MACHINE_MARK],
    ]);
    // Nothing the route sent was dropped or renamed on the way.
    expect(readCaptionLanguages(sent.live.captionLanguages)).toStrictEqual(sent.live.captionLanguages);
    expect(Object.keys(sent.live)).toEqual([...LIVE_KEYS, "captionLanguages"]);
  });

  it("shows a video with no job row and no settings row as the defaults, Spanish ticked and waiting, with no marks read for no files", async () => {
    const run = setUp({ captions: [], job: null, stored: null });
    expect((await liveOf()).captionLanguages).toEqual({ spoken: "en", ticked: ["en", "es"], fromSound: true, canChangeSpoken: false, translations: [WAITING] });
    expect(run.timeline).toEqual([...READ, "CAPTIONS", "latestCaptionJob", ...STEP_READS]);
    expect(after).not.toHaveBeenCalled();
  });

  it("shows a video with a job row and no settings row as English alone", async () => {
    setUp({ stored: null });
    expect((await liveOf()).captionLanguages).toEqual({ spoken: "en", ticked: ["en"], fromSound: true, canChangeSpoken: false, translations: [] });
  });

  it("after no speech, a default-due Spanish reads none with no line, and the line under the boxes drops its first sentence (brief item 1, U22)", async () => {
    setUp({ captions: [], job: jobRecord({ status: "no_speech", claimable: false }) });
    expect((await liveOf()).captionLanguages).toEqual({ spoken: "en", ticked: ["en", "es"], fromSound: false, canChangeSpoken: false, translations: [NONE] });
  });

  it("offers Try again only to someone who may change the captions: a manager who didn't upload the video sees the line alone", async () => {
    setUp({ stored: OFF_DUE, translations: [entry(FAILED)] });
    expect(await spanish()).toEqual(L5_A);
    signIn(colleague);
    change({ course: { owner_user_id: colleague.userId, university_id: UNI } });
    const live = await liveOf();
    expect([live.canChangeCaptions, live.captionLanguages?.translations]).toEqual([false, [TITLE_ONLY]]);
  });
});

// RS-1, 12 Dec, option (a): back to the approved Q3 default and decision 11. A ready video whose
// English is the tutor's own, there before translation was switched on, with no caption job row and no settings row
// yet: English uploaded while captions were upload, or a lesson no tutor opened since auto went on. Its first read's
// job transaction leaves the skipped row beside that English and writes no settings row, so the same read's step
// already finds a job row and reads English alone, as every later read does: nothing is translated by itself, and a
// tutor's tick starts Spanish (caption-settings-change.test.ts). The job step, the job read and the settings read are
// the real ones here, over a small database the fake keeps, so the step reads exactly what the transaction wrote.
describe("a video whose English was there before translation, with no job row and no settings row (RS-1)", () => {
  const actualReconcile = jest.requireActual<typeof import("@/lib/server/media/caption-reconcile")>("@/lib/server/media/caption-reconcile");
  const actualJobs = jest.requireActual<typeof import("@/lib/server/media/caption-jobs")>("@/lib/server/media/caption-jobs");
  const actualSettings = jest.requireActual<typeof import("@/lib/server/media/caption-settings")>("@/lib/server/media/caption-settings");
  const TUTOR_ENGLISH_ROW = captionRow({ file_id: SOURCE_FILE, source: "upload" });
  /** markCaptionsSkipped's own lock on the asset's row, as caption-jobs.test.ts names it. */
  const SKIP_LOCK = "SELECT 1 FROM media_assets WHERE id = $1 FOR UPDATE";
  const STATEMENTS: readonly (readonly [string, string])[] = [
    ...NAMES, [CAPTION_SQL.lockAsset, "LOCK_ASSET"], [CAPTION_SQL.anyJob, "ANY_JOB"], [CAPTION_JOB_SQL.copy, "COPY"], [CAPTION_SQL.find, "FIND"],
    [SKIP_LOCK, "SKIP_LOCK"], [CAPTION_JOB_SQL.skip, "SKIP"], [CAPTION_SETTINGS_SQL.insert, "DEFAULTS"], [CAPTION_JOB_SQL.latest, "JOB"],
    [CAPTION_SETTINGS_SQL.find, "SETTINGS"],
  ];
  /** A read's steps before the job step's transaction (the job step's own read last), and after it. */
  const OPENING = ["COURSE", "LIMIT", "STATE", "JOB"];
  const CLOSING = ["MANAGE_ASSET", "CAPTIONS", "JOB", "MARKS", "SETTINGS", "db:latestTranslations"];
  const ENGLISH_ALONE = { spoken: "en", ticked: ["en"], fromSound: false, canChangeSpoken: false, translations: [] };

  type Tables = { readonly jobs: readonly Row[]; readonly settings: readonly Row[] };

  // The skipped row as the job read gives it back: no starter, no claim and no try counted.
  const skippedRow = (params: readonly unknown[]): Row => Object.freeze({
    id: params[0], asset_id: params[1], render_id: params[2], language: params[3], status: "skipped", error_code: null, started_by: null,
    created_at: JOB_CREATED, claimable: false, starting_too_long: false, submitted_too_long: false, attempts_today: "0", copy_duration_ms: 754_000,
  });
  // A settings row as the insert's parameters write it, its lists parsed as pg gives JSONB back.
  const storedRow = (params: readonly unknown[]): Row => settingsRow({
    spoken_language: params[1], languages: JSON.parse(String(params[2])), due: JSON.parse(String(params[3])), spoken_removed: params[4],
  });

  /**
   * The read's world, with the job step, the job read and the settings read the real ones, over a database whose job
   * and settings tables the fake keeps: an insert writes a row the later reads find, and does nothing over one there.
   */
  function captionedBefore(): Run & { readonly tables: () => Tables } {
    const run = setUp({ captions: [TUTOR_ENGLISH_ROW], job: null, stored: null });
    let tables: Tables = { jobs: [], settings: [] };
    const client = fakeClient([
      [SQL.lessonCourse, () => [world.course]], [SQL.limit, [{ allowed: true, retry_ms: 0 }]], [STATE, [SETTLED]], [MANAGE_ASSET, [OWNED]],
      [CAPTIONS, [TUTOR_ENGLISH_ROW]], [MARKS, []], [CAPTION_SQL.lockAsset, [READY]],
      [CAPTION_SQL.anyJob, () => tables.jobs.map(() => ({ "?column?": 1 }))], [CAPTION_JOB_SQL.copy, [{ id: OTHER_RENDER, duration_ms: 754_000 }]],
      [CAPTION_SQL.find, (params) => (params[1] === "en" ? [TUTOR_ENGLISH_ROW] : [])], [SKIP_LOCK, [{ "?column?": 1 }]],
      [CAPTION_JOB_SQL.skip, (params) => {
        if (tables.jobs.length > 0) return [];
        tables = { ...tables, jobs: [skippedRow(params)] };
        return [{ id: params[0] }];
      }],
      [CAPTION_SETTINGS_SQL.insert, (params) => {
        if (tables.settings.length > 0) return [];
        tables = { ...tables, settings: [storedRow(params)] };
        return [{ asset_id: params[0] }];
      }],
      [CAPTION_JOB_SQL.latest, () => tables.jobs.slice(-1)], [CAPTION_SETTINGS_SQL.find, () => tables.settings],
    ]);
    const query = async (sql: string, params?: readonly unknown[]) => {
      const text = fold(sql);
      run.timeline.push(STATEMENTS.find(([key]) => text.includes(key))?.[1] ?? text);
      return client.query(sql, params);
    };
    poolQuery.mockImplementation(query);
    poolConnect.mockResolvedValue({ query, release: client.release });
    jest.mocked(reconcileCaptions).mockImplementation(actualReconcile.reconcileCaptions);
    jest.mocked(latestCaptionJob).mockImplementation(actualJobs.latestCaptionJob);
    jest.mocked(captionSettingsFor).mockImplementation(actualSettings.captionSettingsFor);
    return { ...run, tables: () => tables };
  }

  it("its first read leaves the skipped row and no settings row and reads English alone, scheduling nothing; so does every later read", async () => {
    const run = captionedBefore();
    const first = await liveOf();
    // English alone beside the tutor's own file, and nothing scheduled: no Spanish start, and Spanish not due.
    expect([first.captions?.map((file) => file.source), first.captionLanguages]).toEqual([["upload"], ENGLISH_ALONE]);
    expect(after).not.toHaveBeenCalled();
    // The job step's transaction checked the video and left the skipped row beside the tutor's English, and no settings row.
    expect(run.timeline).toEqual([...OPENING, "BEGIN", "LOCK_ASSET", "ANY_JOB", "COPY", "FIND", "SKIP_LOCK", "SKIP", "COMMIT", ...CLOSING]);
    expect(run.tables()).toEqual({ jobs: [expect.objectContaining({ status: "skipped", asset_id: LIVE_ASSET })], settings: [] });
    const steps = run.timeline.length;
    for (const _read of [1, 2]) {
      expect((await liveOf()).captionLanguages).toEqual(ENGLISH_ALONE);
      expect(after).not.toHaveBeenCalled();
    }
    // The job row is there, so no later read opens a transaction, and nothing writes a settings row.
    expect(run.timeline.slice(steps)).toEqual([...OPENING, ...CLOSING, ...OPENING, ...CLOSING]);
    expect(run.tables().settings).toEqual([]);
    expect(logged()).toEqual([]);
  });
});

describe("the step decides before the answer and does its work after it", () => {
  it("answers translating with no S3 request and no locked transaction, one task scheduled; the task then reads the source and starts it", async () => {
    const run = setUp({}, [sourceReply()]);
    expect(await spanish()).toEqual(TRANSLATING);
    expect(run.timeline).toEqual([...READ, "CAPTIONS", "latestCaptionJob", "MARKS", ...STEP_READS]);
    expect(after).toHaveBeenCalledTimes(1);
    expect(await runScheduled()).toBe(1);
    expect(run.timeline.slice(-3)).toEqual([READ_SOURCE, "db:createTranslation", "db:refreshLease"]);
  });

  it("hands the step the listed files: a due Spanish holding the tutor's own file reads made, and comes off due after the answer, no S3 read", async () => {
    const run = setUp({ captions: [ENGLISH_ROW, TUTOR_SPANISH_ROW] });
    expect(await spanish()).toEqual(NONE);
    expect(await runScheduled()).toBe(1);
    expect(run.timeline.slice(-1)).toEqual(["db:dropDue"]);
    expect(jest.mocked(dropDue).mock.calls).toEqual([[LIVE_ASSET, "es", TUTOR_FILE]]);
  });

  it("logs the task failing after the answer by the error's name alone", async () => {
    setUp({ stored: OFF_DUE, translations: [entry(STOPPED, { attemptsToday: 3 })] });
    jest.mocked(endStoppedTranslation).mockRejectedValue(new Error("connection lost to the database host"));
    // The stopped run with no try left reads as the step leaves it: ended, L5 b, not due.
    expect(await spanish()).toEqual(wire("failed", false, false, true));
    expect(await runScheduled()).toBe(1);
    expect(logged()).toEqual([{ event: "media_after_response_failed", error: "Error" }]);
    expect(output.lines().join("\n")).not.toContain("connection lost");
  });
});

describe("a damaged row costs only the new part, never the list", () => {
  it("a damaged settings row: no caption languages, logged by name, nothing scheduled; the list and its marks stay", async () => {
    setUp({ captions: [ENGLISH_ROW, SPANISH_ROW], marks: [MARK_ROW], stored: () => readCaptionSettings(settingsRow({ languages: ["es"] })) });
    const live = await liveOf();
    expect(Object.keys(live)).toEqual(LIVE_KEYS);
    expect(live.captions?.map((file) => file.translation)).toEqual([undefined, MACHINE_MARK]);
    expect(logged()).toEqual([{ event: "media_caption_languages_failed", route: "lesson_status", error: "TypeError" }]);
    expect(after).not.toHaveBeenCalled();
  });

  it("a damaged newest attempt in the step's read: no caption languages, logged by name, nothing scheduled", async () => {
    setUp({ translations: new TypeError("status must be a translation status") });
    const live = await liveOf();
    expect([live.captions?.length, live.captionLanguages]).toEqual([1, undefined]);
    expect(logged()).toEqual([{ event: "media_caption_languages_failed", route: "lesson_status", error: "TypeError" }]);
    expect(after).not.toHaveBeenCalled();
  });

  it("a damaged complete translation: no marks and no caption languages, logged by name, and the step reads nothing", async () => {
    const run = setUp({ captions: [ENGLISH_ROW, SPANISH_ROW], marks: [{ ...MARK_ROW, source_language: "fr" }] });
    const live = await liveOf();
    expect(Object.keys(live)).toEqual(LIVE_KEYS);
    expect(live.captions?.map((file) => Object.keys(file))).toEqual([ENTRY_KEYS, ENTRY_KEYS]);
    expect(logged()).toEqual([{ event: "media_translation_marks_failed", route: "lesson_status", error: "TypeError" }]);
    expect(run.timeline).toEqual([...READ, "CAPTIONS", "latestCaptionJob", "MARKS"]);
  });

  it("a job read that fails costs the automatic part and the caption languages, logged once; the list and its marks stay", async () => {
    const run = setUp({ captions: [ENGLISH_ROW, SPANISH_ROW], marks: [MARK_ROW], job: new TypeError("status must be a caption job status") });
    const live = await liveOf();
    expect([live.autoCaptions, live.captionLanguages, live.captions?.[1].translation]).toEqual([null, undefined, MACHINE_MARK]);
    expect(logged()).toEqual([{ event: "media_caption_job_read_failed", route: "lesson_status", error: "TypeError" }]);
    expect(run.timeline).toEqual([...READ, "CAPTIONS", "latestCaptionJob", "MARKS"]);
  });
});

describe("a start in flight, through the status read (brief item 8 of 12 Dec)", () => {
  it("three reads 5 s apart while the start's GET hangs each answer translating and schedule nothing; the next shows what refused it", async () => {
    const held = gate();
    const run = setUp({ created: { kind: "characters" } }, [sourceReply()], new Map([[0, held.until]]));
    expect(await spanish()).toEqual(TRANSLATING);
    const first = runScheduled();
    await settle();
    for (const _read of [1, 2, 3]) {
      now += 5_000;
      expect(await spanish()).toEqual(TRANSLATING);
      expect(after).not.toHaveBeenCalled();
    }
    held.open();
    await first;
    // The start counted the source, so this read has the count and sums the day, unlocked: the day's characters are short.
    change({ sum: 499_990 });
    now += 5_000;
    expect(await spanish()).toEqual(L5_B_DUE);
    expect(after).not.toHaveBeenCalled();
    expect(run.timeline.filter((step) => step === READ_SOURCE || step === "db:createTranslation")).toEqual([READ_SOURCE, "db:createTranslation"]);
  });

  it("the tutor's own Spanish saved meanwhile: translating beside their row until the start is refused, then made", async () => {
    const held = gate();
    setUp({ created: { kind: "file_changed" } }, [sourceReply()], new Map([[0, held.until]]));
    expect(await spanish()).toEqual(TRANSLATING);
    const first = runScheduled();
    await settle();
    change({ captions: [ENGLISH_ROW, TUTOR_SPANISH_ROW] });
    now += 5_000;
    const beside = await liveOf();
    expect(beside.captions?.map((file) => [file.language, file.source, file.translation])).toEqual([["en", "transcribe", undefined], ["es", "upload", undefined]]);
    expect(beside.captionLanguages?.translations).toEqual([TRANSLATING]);
    expect(after).not.toHaveBeenCalled();
    held.open();
    await first;
    // createTranslation found their file under the lock and took Spanish off due.
    change({ stored: OFF_DUE });
    now += 5_000;
    expect(await spanish()).toEqual(NONE);
    expect(after).not.toHaveBeenCalled();
  });

  it.each<readonly [string, TranslationStart, Partial<World>, unknown]>([
    ["the day's characters, the count not cached before", { kind: "characters" }, { sum: 499_990 }, L5_B_DUE],
    ["10 languages: a language added between the read and the lock", { kind: "too_many" }, { captions: [ENGLISH_ROW, ...NINE_ROWS] }, NONE],
  ])("a start the read allows but a locked check refuses: translating in that answer, and what refused it on the next (U2): %s", async (
    _label, refusal, next, expected,
  ) => {
    setUp({ created: refusal }, [sourceReply()]);
    expect(await spanish()).toEqual(TRANSLATING);
    await runScheduled();
    change(next);
    expect(await spanish()).toEqual(expected);
    expect(after).not.toHaveBeenCalled();
  });
});

describe("a stale translated row and Translate again, as the area's rules read the answer (D3)", () => {
  const press = (live: { readonly captions: readonly CaptionFile[] | null; readonly captionLanguages?: CaptionLanguages }, button: TranslateButton) =>
    translatePress(live.captionLanguages as CaptionLanguages, live.captions ?? [], "es", button, false);

  it("marks a row stale once English holds another file, and offers Translate again with its revision", async () => {
    setUp({ captions: [NEW_ENGLISH_ROW, SPANISH_ROW], marks: [MARK_ROW], stored: OFF_DUE, translations: [entry(attempt(), { fromSource: null })] });
    const live = await readLive();
    expect(live.captions?.[1].translation).toEqual({ from: "en", machine: true, stale: true });
    expect(live.captionLanguages?.translations).toEqual([NONE]);
    expect(press(live, "translate_again")).toEqual({ revision: live.captions?.[1].revision });
  });

  it("hides Translate again while the new English reads too long, its stale line kept (U3)", async () => {
    const refused = attempt({ ...TOO_LONG, sourceFileId: NEWER_SOURCE, replacesFileId: SPANISH_FILE });
    setUp({ captions: [NEW_ENGLISH_ROW, SPANISH_ROW], marks: [MARK_ROW], stored: OFF_DUE, translations: [entry(refused, { fromSource: refused })] });
    const live = await readLive();
    expect(live.captions?.[1].translation).toEqual({ from: "en", machine: true, stale: true });
    expect(live.captionLanguages?.translations).toEqual([TITLE_ONLY]);
    expect(readsTooLong(live.captionLanguages?.translations[0] as CaptionLanguageTranslation)).toBe(true);
    expect([press(live, "translate_again"), press(live, "try_again")]).toEqual([null, null]);
  });

  it("a failed Translate again keeps the row's stale line and button, and L5 a's Try again sends the same request", async () => {
    const failedAgain = attempt({ ...FAILED_AGAIN, sourceFileId: NEWER_SOURCE });
    setUp({ captions: [NEW_ENGLISH_ROW, SPANISH_ROW], marks: [MARK_ROW], stored: OFF_DUE, translations: [entry(failedAgain, { fromSource: failedAgain })] });
    const live = await readLive();
    const revision = live.captions?.[1].revision;
    expect([live.captions?.[1].translation, live.captionLanguages?.translations]).toEqual([{ from: "en", machine: true, stale: true }, [L5_A]]);
    expect([press(live, "translate_again"), press(live, "try_again")]).toEqual([{ revision }, { revision }]);
  });
});

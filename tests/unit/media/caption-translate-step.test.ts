// The translation step (FB-LANGS C1, design 3.4 and 3.6): a status read or a saved settings change decides from
// its own data, before its answer, what the step does next, and schedules all of it with after(), so no answer
// waits for S3 and no locked transaction runs before one. A start reads the source once, keeps its count, and
// creates the attempt; a start that fails from its source read on backs that file off about a minute; and a
// start or restart in flight holds its language's later reads back in this process. The records are B6's and
// B7's modules, mocked here with stand-ins that write their step on the timeline, since their own tests pin their
// statements; S3 and Translate run through the real clients with made-up credentials, so nothing reaches AWS.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));
jest.mock("next/server", () => ({ ...jest.requireActual("next/server"), after: jest.fn() }));
jest.mock("@/lib/server/media/caption-settings", () => ({
  ...jest.requireActual<typeof import("@/lib/server/media/caption-settings")>("@/lib/server/media/caption-settings"),
  captionSettingsFor: jest.fn(),
}));
jest.mock("@/lib/server/media/caption-translations", () => ({
  ...jest.requireActual<typeof import("@/lib/server/media/caption-translations")>("@/lib/server/media/caption-translations"),
  createTranslation: jest.fn(), restartTranslation: jest.fn(), deferRestart: jest.fn(), endStoppedTranslation: jest.fn(), dropDue: jest.fn(),
  latestTranslations: jest.fn(), daySum: jest.fn(), refreshLease: jest.fn(), failTranslation: jest.fn(), finishTranslation: jest.fn(),
}));
jest.mock("@/lib/server/media/full-length-copy", () => ({ fullLengthCopy: jest.fn() }));

import { after } from "next/server";
import type { StaticCredentials } from "@/lib/media/client-options";
import { createTranslateClient } from "@/lib/media/translate";
import type { MediaConfig, MediaEnv } from "@/lib/media/types";
import type { CaptionSettings } from "@/lib/server/media/caption-settings";
import { captionSettingsFor } from "@/lib/server/media/caption-settings";
import {
  backOff, cachedCount, IN_FLIGHT_LAPSE_MS, inBackoff, isInFlight, keepCount, markInFlight, resetTranslateCacheForTests, SOURCE_BACKOFF_MS,
  useStepClockForTests,
} from "@/lib/server/media/caption-translate-cache";
import { SourceMissingError, startTranslation, translationStep, type StepVideo } from "@/lib/server/media/caption-translate-step";
import {
  createTranslation, daySum, deferRestart, dropDue, endStoppedTranslation, finishTranslation, latestTranslations, refreshLease, restartTranslation,
  type LanguageTranslations, type TranslationFinish, type TranslationRecord, type TranslationRestart, type TranslationStart,
} from "@/lib/server/media/caption-translations";
import { fullLengthCopy, type FullLengthCopy } from "@/lib/server/media/full-length-copy";
import { resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { SOURCE_FILE, TRANSLATION_CREATED, TUTOR_FILE } from "./fixtures/caption-translation";
import { loose } from "./fixtures/errors";
import {
  attempt, ENGLISH, entry, FAILED, LIVE, NINE_HELD, settingsOf, STOPPED, TOO_LONG, TUTOR_SPANISH,
} from "./fixtures/language-facts";
import { captureConsole } from "./fixtures/playback";
import { NO_SUCH_KEY, SQL } from "./fixtures/reconcile";
import { ASSET, OWNER, poolQuery, RENDER, resetPool } from "./fixtures/repository";
import { isolateAwsEnvironment, s3ErrorReply, TEST_CREDENTIALS, type CannedResponse, type CapturingHandler } from "./fixtures/s3";
import { restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";
import { SOURCE_TEXT, TRANSLATED_TEXT } from "./fixtures/translate";
import {
  awsScript, DELETE_DONE, gate, PUT_DONE, READ_SOURCE, settle, SOURCE_CHARS, sourceReply, TRANSLATE, translatedReply, type AwsScript,
} from "./fixtures/translate-step";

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
const output = captureConsole();

const TRANSLATION_ON: MediaEnv = { MEDIA_CAPTIONS: "auto", MEDIA_CAPTION_TRANSLATE: "on" };
const VIDEO: StepVideo = Object.freeze({ assetId: ASSET, status: "ready", currentRenderId: RENDER, captions: [ENGLISH], jobStatus: "complete" });
const STARTED: TranslationRecord = attempt({ status: "starting", fileId: null, charCount: SOURCE_CHARS, sentChars: 0, createdAt: TRANSLATION_CREATED.toISOString() });
const CREATED: TranslationStart = Object.freeze({ kind: "created", translation: STARTED });
const RESTARTED: TranslationRestart = Object.freeze({ kind: "restarted", translation: STARTED });
const SAVED: TranslationFinish = Object.freeze({ kind: "saved", replacedFileId: null });
const HELD: TranslationFinish = Object.freeze({ kind: "held" });
const COPY: FullLengthCopy = Object.freeze({ renderId: RENDER, durationMs: 600_000 });
const FULL = Object.freeze([ENGLISH, ...NINE_HELD]);
const STEP_READS: readonly string[] = ["db:captionSettingsFor", "db:latestTranslations"];
const RUN_ONE_BATCH: readonly string[] = [
  `db:refreshLease ${SOURCE_CHARS}`, "limit", TRANSLATE, "db:fullLengthCopy", `db:refreshLease ${SOURCE_CHARS}`, "s3:PUT", `db:refreshLease ${SOURCE_CHARS}`,
  "db:finishTranslation",
];
const RUN_REPLIES: readonly CannedResponse[] = [translatedReply(), PUT_DONE];

let now = 1_000_000;
let aws: AwsScript[] = [];

type World = {
  readonly stored?: CaptionSettings | null;
  readonly translations?: readonly LanguageTranslations[];
  readonly sum?: number;
  readonly created?: TranslationStart | Error;
  readonly restarted?: TranslationRestart | Error;
};
type Run = { readonly timeline: string[]; readonly aws: AwsScript };

// Each stand-in writes its step on the timeline first, then answers as the test set it up.
function standIns(timeline: string[], { stored = settingsOf(), translations = [], sum = 0, created = CREATED, restarted }: World): void {
  const step = (name: string): void => {
    timeline.push(`db:${name}`);
  };
  const answer = <T>(value: T | Error): T => {
    if (value instanceof Error) throw value;
    return value;
  };
  jest.mocked(captionSettingsFor).mockImplementation(async () => (step("captionSettingsFor"), stored));
  jest.mocked(latestTranslations).mockImplementation(async () => (step("latestTranslations"), translations));
  jest.mocked(daySum).mockImplementation(async () => (step("daySum"), sum));
  jest.mocked(createTranslation).mockImplementation(async () => (step("createTranslation"), answer(created)));
  jest.mocked(restartTranslation).mockImplementation(async () => (step("restartTranslation"), answer(restarted ?? RESTARTED)));
  jest.mocked(deferRestart).mockImplementation(async () => (step("deferRestart"), true));
  jest.mocked(endStoppedTranslation).mockImplementation(async () => (step("endStoppedTranslation"), true));
  jest.mocked(dropDue).mockImplementation(async () => (step("dropDue"), true));
  jest.mocked(refreshLease).mockImplementation(async (_id, sent) => (step(`refreshLease ${sent}`), true));
  jest.mocked(finishTranslation).mockImplementation(async () => (step("finishTranslation"), SAVED));
  jest.mocked(fullLengthCopy).mockImplementation(async () => (step("fullLengthCopy"), COPY));
}

/** The world for one test: the stand-ins, the limiter's statements and AWS's replies, all on one timeline. */
function setUp(replies: readonly CannedResponse[] = [], world: World = {}, holds?: ReadonlyMap<number, Promise<void>>): Run {
  const timeline: string[] = [];
  standIns(timeline, world);
  poolQuery.mockImplementation(async (sql: string) => {
    timeline.push("limit");
    return { rows: sql.includes(SQL.limit) ? [{ allowed: true, retry_ms: 0 }] : [{ retry_ms: 400 }] };
  });
  const script = awsScript(timeline, replies, holds);
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: script.handler };
  aws.push(script);
  resetMediaSettingsForTests();
  return { timeline, aws: script };
}

/** Runs the tasks after() was given, in order, as Next.js would once the answers were sent; how many there were. */
async function runScheduled(): Promise<number> {
  const tasks = jest.mocked(after).mock.calls.map(([task]) => task as () => Promise<void>);
  jest.mocked(after).mockClear();
  for (const task of tasks) await task();
  return tasks.length;
}

const statesOf = async (video: StepVideo = VIDEO) => (await translationStep(video))?.states ?? null;
const shortSteps = (timeline: readonly string[]): readonly string[] => timeline.map((step) => (step.startsWith("s3:PUT") ? "s3:PUT" : step));
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line));
const TRANSLATING = [{ language: "es", state: "translating", rule: "translating", room: true }];

beforeEach(() => {
  now = 1_000_000;
  aws = [];
  resetPool();
  resetTranslateCacheForTests();
  useStepClockForTests({ now: () => now, sleep: async () => undefined });
  jest.mocked(after).mockReset();
  jest.mocked(createTranslateClient).mockClear();
  for (const standIn of [captionSettingsFor, latestTranslations, daySum, createTranslation, restartTranslation, deferRestart, endStoppedTranslation,
    dropDue, refreshLease, finishTranslation, fullLengthCopy]) jest.mocked(standIn).mockReset();
  useSettingsInProcessEnv(TRANSLATION_ON);
});

afterEach(() => {
  // Every script got exactly as many requests as it had replies, and no log line holds caption text or an account.
  expect(aws.map((script) => script.requests.length)).toEqual(aws.map((script) => script.expected));
  const lines = output.lines().join("\n");
  for (const text of [...SOURCE_TEXT.split("\n"), ...TRANSLATED_TEXT.split("\n")]) expect(lines).not.toContain(text);
  expect(lines).not.toMatch(/\d{12}/);
});

afterAll(() => {
  resetTranslateCacheForTests();
  resetMediaSettingsForTests();
});

describe("translationStep: nothing while translation is off or the video can't take it", () => {
  it.each<readonly [string, MediaEnv]>([
    ["translation unset", { MEDIA_CAPTIONS: "auto", MEDIA_CAPTION_TRANSLATE: undefined }],
    ["on beside captions upload, which reads as off", { MEDIA_CAPTIONS: "upload", MEDIA_CAPTION_TRANSLATE: "on" }],
    ["the pipeline off", { ...TRANSLATION_ON, MEDIA_PIPELINE: undefined }],
  ])("gives no part, reads nothing, builds no client and schedules nothing: %s", async (_label, env) => {
    const run = setUp();
    useSettingsInProcessEnv(env);
    resetMediaSettingsForTests();
    expect(await translationStep(VIDEO)).toBeNull();
    expect(run.timeline).toEqual([]);
    expect(after).not.toHaveBeenCalled();
    expect(createTranslateClient).not.toHaveBeenCalled();
  });

  it.each<readonly [string, Partial<StepVideo>]>([
    ["a video that isn't ready", { status: "processing" }],
    ["a video with no current render", { currentRenderId: null }],
  ])("gives no part and reads nothing for %s", async (_label, changes) => {
    const run = setUp();
    expect(await translationStep({ ...VIDEO, ...changes })).toBeNull();
    expect(run.timeline).toEqual([]);
  });

  it.each<readonly [string, unknown, string]>([
    ["no object", null, "video"],
    ["an asset id that isn't a UUID", { ...VIDEO, assetId: "nope" }, "video.assetId"],
    ["a status that isn't one", { ...VIDEO, status: "lost" }, "video.status"],
    ["a render id that isn't a UUID", { ...VIDEO, currentRenderId: "nope" }, "video.currentRenderId"],
    ["captions that aren't a list", { ...VIDEO, captions: "en" }, "video.captions"],
    ["a caption whose file id isn't a UUID", { ...VIDEO, captions: [{ language: "en", fileId: "nope" }] }, "video.captions"],
    ["a caption that isn't an object", { ...VIDEO, captions: ["en"] }, "video.captions"],
    ["a caption whose language isn't a tag", { ...VIDEO, captions: [{ language: "english!", fileId: SOURCE_FILE }] }, "video.captions"],
    ["a job status that isn't one", { ...VIDEO, jobStatus: "done" }, "video.jobStatus"],
  ])("refuses %s before reading anything", async (_label, video, field) => {
    const run = setUp();
    await expect(translationStep(loose<StepVideo>(video))).rejects.toThrow(TypeError);
    await expect(translationStep(loose<StepVideo>(video))).rejects.toThrow(new RegExp(`^${field.replace(".", "\\.")}`));
    expect(run.timeline).toEqual([]);
  });
});

describe("translationStep: it decides before the answer and does all its work after it", () => {
  it("answers translating with no S3 request and no transaction, then reads the source, starts the attempt and runs it", async () => {
    const run = setUp([sourceReply(), ...RUN_REPLIES]);
    expect(await statesOf()).toEqual(TRANSLATING);
    expect(run.timeline).toEqual(STEP_READS);
    expect(after).toHaveBeenCalledTimes(1);
    expect(isInFlight(ASSET, "es")).toBe(true);
    expect(await runScheduled()).toBe(1);
    expect(shortSteps(run.timeline)).toEqual([...STEP_READS, READ_SOURCE, "db:createTranslation", ...RUN_ONE_BATCH]);
    expect(jest.mocked(createTranslation).mock.calls).toEqual([[{
      assetId: ASSET, language: "es", sourceFileId: SOURCE_FILE, charCount: SOURCE_CHARS, startedBy: null, replacesFileId: null,
    }]]);
    expect(cachedCount(SOURCE_FILE)).toBe(SOURCE_CHARS);
    expect(isInFlight(ASSET, "es")).toBe(false);
    expect(output.lines()).toEqual([]);
  });

  it("reads a video with no settings row as the defaults while it has no caption job: Spanish ticked and due", async () => {
    const run = setUp([sourceReply(), ...RUN_REPLIES], { stored: null });
    expect(await statesOf({ ...VIDEO, jobStatus: null })).toEqual(TRANSLATING);
    await runScheduled();
    expect(run.timeline).toContain("db:createTranslation");
  });

  it("reads a video with no settings row and a caption job as English alone: nothing to translate", async () => {
    const run = setUp([], { stored: null });
    expect(await statesOf()).toEqual([]);
    expect(run.timeline).toEqual(STEP_READS);
    expect(after).not.toHaveBeenCalled();
  });

  it("schedules at most one start or restart per read: a stopped run on due restarts, with no start beside it", async () => {
    const run = setUp([sourceReply(), ...RUN_REPLIES], { translations: [entry(STOPPED)] });
    await statesOf();
    await runScheduled();
    expect(run.timeline.filter((step) => step === "db:createTranslation" || step === "db:restartTranslation")).toEqual(["db:restartTranslation"]);
    expect(run.timeline.filter((step) => step === READ_SOURCE)).toHaveLength(1);
  });
});

describe("translationStep: no S3 read for what the read's own data refuses", () => {
  it.each<readonly [string, () => void, Partial<StepVideo>, World, readonly string[], unknown]>([
    ["no source: Spanish waits", () => undefined, { captions: [] }, {}, [], [{ language: "es", state: "waiting", rule: "no_source", room: true }]],
    ["a full video, due kept", () => undefined, { captions: FULL }, {}, [], [{ language: "es", state: "none", rule: "full", room: true }]],
    ["3 tries used today", () => undefined, {}, { translations: [entry(FAILED, { attemptsToday: 3 })] }, [],
      [{ language: "es", state: "failed", rule: "held_by_cap", room: false }]],
    ["an attempt running with a live lease", () => undefined, {}, { stored: settingsOf({ due: [] }), translations: [entry(LIVE)] }, [], TRANSLATING],
    ["the source's file id in a backoff", () => backOff(SOURCE_FILE), {}, {}, [], TRANSLATING],
    ["the newest attempt from this source failed too_long", () => undefined, {}, { translations: [entry(TOO_LONG)] }, [],
      [{ language: "es", state: "failed", rule: "too_long", room: true }]],
    ["a start already in flight for the language", () => void markInFlight(ASSET, "es"), {}, {}, [], TRANSLATING],
    ["a due language that holds another file: taken off due in a short transaction, no attempt", () => undefined,
      { captions: [ENGLISH, TUTOR_SPANISH] }, {}, ["db:dropDue"], [{ language: "es", state: "none", rule: "catch_all", room: true }]],
  ])("%s", async (_label, before, video, world, after_, states) => {
    before();
    const run = setUp([], world);
    expect(await statesOf({ ...VIDEO, ...video })).toEqual(states);
    expect(run.timeline).toEqual(STEP_READS);
    await runScheduled();
    expect(run.timeline).toEqual([...STEP_READS, ...after_]);
  });

  it("the unlocked day's sum with the cached count over the cap: no transaction either", async () => {
    keepCount(SOURCE_FILE, 1_001);
    const run = setUp([], { sum: 499_000 });
    expect(await statesOf()).toEqual([{ language: "es", state: "failed", rule: "held_by_cap", room: false }]);
    expect(await runScheduled()).toBe(0);
    expect(run.timeline).toEqual([...STEP_READS, "db:daySum"]);
  });

  it("too long from the persisted row also after a server restart forgot every count", async () => {
    keepCount(SOURCE_FILE, 600_000);
    resetTranslateCacheForTests();
    useStepClockForTests({ now: () => now, sleep: async () => undefined });
    const run = setUp([], { translations: [entry(TOO_LONG)] });
    expect(await statesOf()).toEqual([{ language: "es", state: "failed", rule: "too_long", room: true }]);
    expect(await runScheduled()).toBe(0);
    expect(run.timeline).toEqual(STEP_READS);
  });

  it("reads no day's sum when no language needs its room", async () => {
    keepCount(SOURCE_FILE, 1_000);
    const run = setUp([], { stored: settingsOf({ due: [] }), translations: [entry(attempt())] });
    await statesOf({ ...VIDEO, captions: [ENGLISH, { language: "es", fileId: attempt().fileId as string }] });
    expect(run.timeline).toEqual(STEP_READS);
  });
});

describe("translationStep: a start a locked check refuses", () => {
  it.each<readonly [string, TranslationStart]>([
    ["the day's characters, once counted", { kind: "characters" }],
    ["10 languages", { kind: "too_many" }],
    ["the language off due", { kind: "not_due" }],
  ])("%s: no starting row, no run and no backoff; the count is kept", async (_label, refusal) => {
    const run = setUp([sourceReply()], { created: refusal });
    await statesOf();
    await runScheduled();
    expect(run.timeline).toEqual([...STEP_READS, READ_SOURCE, "db:createTranslation"]);
    expect([cachedCount(SOURCE_FILE), inBackoff(SOURCE_FILE), isInFlight(ASSET, "es")]).toEqual([SOURCE_CHARS, false, false]);
  });

  it("a later read of the same file makes no S3 request while the cached count refuses it, and shows L5 b", async () => {
    setUp([sourceReply()], { created: { kind: "characters" } });
    await statesOf();
    await runScheduled();
    const later = setUp([], { sum: 499_990 });
    expect(await statesOf()).toEqual([{ language: "es", state: "failed", rule: "held_by_cap", room: false }]);
    expect(await runScheduled()).toBe(0);
    expect(later.timeline).toEqual([...STEP_READS, "db:daySum"]);
  });
});

describe("translationStep: a start that fails from its source read on", () => {
  it.each<readonly [string, readonly CannedResponse[], World, string, readonly string[]]>([
    ["the read fails", [s3ErrorReply(403, "AccessDenied")], {}, "AccessDenied", [READ_SOURCE]],
    ["the file is missing", [NO_SUCH_KEY], {}, "SourceMissingError", [READ_SOURCE]],
    ["the bytes aren't UTF-8", [sourceReply(Buffer.from([0x57, 0x45, 0xff]))], {}, "DeliveryTextError", [READ_SOURCE]],
    ["the cues won't parse: no cue at all", [sourceReply("WEBVTT\n\nno cue here\n")], {}, "TypeError", [READ_SOURCE]],
    ["the batches can't be built: a cue with no length", [sourceReply("WEBVTT\n\n00:00:02.000 --> 00:00:02.000\nNothing.\n")], {}, "TypeError", [READ_SOURCE]],
    ["createTranslation throws", [sourceReply()], { created: new Error("connection lost") }, "Error", [READ_SOURCE, "db:createTranslation"]],
  ])("%s: writes nothing, keeps the language due, logs the name and backs the file off", async (_label, replies, world, name, steps) => {
    const run = setUp(replies, world);
    await statesOf();
    await runScheduled();
    expect(run.timeline).toEqual([...STEP_READS, ...steps]);
    expect(logged()).toEqual([{ event: "media_translate_failed", step: "start", error: name }]);
    expect([inBackoff(SOURCE_FILE), isInFlight(ASSET, "es")]).toEqual([true, false]);
    now += SOURCE_BACKOFF_MS - 1;
    const inside = setUp([]);
    expect(await statesOf()).toEqual(TRANSLATING);
    expect(await runScheduled()).toBe(0);
    // After a read that succeeded, the count is cached, so a due language's read also sums the day, unlocked.
    expect(inside.timeline.filter((step) => step !== "db:daySum")).toEqual(STEP_READS);
    now += 1;
    const past = setUp([sourceReply(), ...RUN_REPLIES]);
    await statesOf();
    await runScheduled();
    expect(past.timeline).toContain(READ_SOURCE);
  });
});

describe("startTranslation: the POST's start, inside its own request", () => {
  const PRESS = Object.freeze({ assetId: ASSET, language: "es", sourceFileId: SOURCE_FILE, startedBy: OWNER, replacesFileId: null });

  it("reads the source whatever the backoff says, counts it and creates the tutor's attempt", async () => {
    backOff(SOURCE_FILE);
    const run = setUp([sourceReply()]);
    const outcome = await startTranslation(loose(PRESS));
    expect(run.timeline).toEqual([READ_SOURCE, "db:createTranslation"]);
    expect(jest.mocked(createTranslation).mock.calls).toEqual([[{ ...PRESS, charCount: SOURCE_CHARS }]]);
    expect(outcome).toEqual({ kind: "created", run: { translation: STARTED, prepared: { cues: expect.any(Array), batches: expect.any(Array), chars: SOURCE_CHARS } } });
    expect(after).not.toHaveBeenCalled();
  });

  it("gives a refusal back as createTranslation answered it", async () => {
    setUp([sourceReply()], { created: { kind: "tries", retryAfterMs: 5_000 } });
    expect(await startTranslation(loose(PRESS))).toEqual({ kind: "tries", retryAfterMs: 5_000 });
  });

  it("backs the file off when it fails after its GET too, and throws for the route to answer", async () => {
    setUp([s3ErrorReply(403, "AccessDenied")]);
    await expect(startTranslation(loose(PRESS))).rejects.toMatchObject({ name: "AccessDenied" });
    expect(inBackoff(SOURCE_FILE)).toBe(true);
    expect(output.lines()).toEqual([]);
  });

  it("names a missing source file by its own error", async () => {
    setUp([NO_SUCH_KEY]);
    await expect(startTranslation(loose(PRESS))).rejects.toBeInstanceOf(SourceMissingError);
  });

  it.each<readonly [string, Readonly<Record<string, unknown>>, string]>([
    ["an asset id that isn't a UUID", { assetId: "nope" }, "request.assetId"],
    ["a language that isn't automatic", { language: "fr" }, "request.language"],
    ["a source file id that isn't a UUID", { sourceFileId: "nope" }, "request.sourceFileId"],
    ["a starter that isn't a user id", { startedBy: 0 }, "request.startedBy"],
    ["a file to replace that isn't a UUID", { replacesFileId: "nope" }, "request.replacesFileId"],
  ])("refuses %s before any S3 read", async (_label, changes, field) => {
    const run = setUp();
    await expect(startTranslation(loose({ ...PRESS, ...changes }))).rejects.toThrow(new RegExp(`^${field.replace(".", "\\.")}`));
    expect(run.timeline).toEqual([]);
  });

  it("refuses a request that isn't an object before any S3 read", async () => {
    const run = setUp();
    await expect(startTranslation(loose(null))).rejects.toThrow(new TypeError("request must name the attempt to start"));
    expect(run.timeline).toEqual([]);
  });

  it("throws, reading nothing, with the pipeline switched off", async () => {
    const run = setUp();
    useSettingsInProcessEnv({ ...TRANSLATION_ON, MEDIA_PIPELINE: undefined });
    resetMediaSettingsForTests();
    await expect(startTranslation(loose(PRESS))).rejects.toThrow(/^The translation step needs the media settings$/);
    expect(run.timeline).toEqual([]);
  });
});

describe("translationStep: the in-flight mark", () => {
  it("two reads 5 s apart while the first GET hangs make one GET: the second schedules nothing and reads translating", async () => {
    const held = gate();
    const run = setUp([sourceReply(), ...RUN_REPLIES], {}, new Map([[0, held.until]]));
    await statesOf();
    const first = runScheduled();
    await settle();
    expect(run.timeline).toEqual([...STEP_READS, READ_SOURCE]);
    now += 5_000;
    expect(await statesOf()).toEqual(TRANSLATING);
    expect(after).not.toHaveBeenCalled();
    held.open();
    await first;
    expect(run.timeline.filter((step) => step === READ_SOURCE)).toHaveLength(1);
    expect(run.timeline.filter((step) => step === "db:createTranslation")).toHaveLength(1);
  });

  it("three reads 5 s apart each read translating and schedule nothing; the read after the refusal shows what refused it", async () => {
    const held = gate();
    setUp([sourceReply()], { created: { kind: "characters" } }, new Map([[0, held.until]]));
    await statesOf();
    const first = runScheduled();
    for (const _read of [1, 2, 3]) {
      now += 5_000;
      expect(await statesOf()).toEqual(TRANSLATING);
      expect(after).not.toHaveBeenCalled();
    }
    held.open();
    await first;
    const next = setUp([], { sum: 499_990 });
    expect(await statesOf()).toEqual([{ language: "es", state: "failed", rule: "held_by_cap", room: false }]);
    expect(next.timeline).toEqual([...STEP_READS, "db:daySum"]);
  });

  it("the tutor's own Spanish saved meanwhile: translating beside the row until the start settles, then made", async () => {
    const held = gate();
    setUp([sourceReply()], { created: { kind: "file_changed" } }, new Map([[0, held.until]]));
    await statesOf();
    const first = runScheduled();
    await settle();
    const withTheirs = { ...VIDEO, captions: [ENGLISH, TUTOR_SPANISH] };
    setUp([], { stored: settingsOf({ due: [] }), created: { kind: "file_changed" } });
    expect(await statesOf(withTheirs)).toEqual(TRANSLATING);
    held.open();
    await first;
    expect(await statesOf(withTheirs)).toEqual([{ language: "es", state: "none", rule: "catch_all", room: true }]);
  });

  it.each<readonly [string, readonly CannedResponse[], World, World, unknown]>([
    ["the start commits its row: the next read finds it running", [sourceReply(), ...RUN_REPLIES], {},
      { stored: settingsOf({ due: [] }), translations: [entry(LIVE)] }, TRANSLATING],
    ["a locked check refuses it: the next read decides again", [sourceReply()], { created: { kind: "not_due" } }, { stored: settingsOf({ due: [] }) },
      [{ language: "es", state: "none", rule: "catch_all", room: true }]],
    ["it fails: the backoff then holds the next read", [s3ErrorReply(403, "AccessDenied")], {}, {}, TRANSLATING],
  ])("clears when %s", async (_label, replies, world, nextWorld, states) => {
    setUp(replies, world);
    await statesOf();
    await runScheduled();
    expect(isInFlight(ASSET, "es")).toBe(false);
    const next = setUp([], nextWorld);
    expect(await statesOf()).toEqual(states);
    expect(await runScheduled()).toBe(0);
    expect(next.timeline).toEqual(STEP_READS);
  });

  it("lapses after 4 minutes, so a task cut before it settled can't hold its language at translating", async () => {
    setUp([]);
    await statesOf();
    jest.mocked(after).mockClear();
    now += IN_FLIGHT_LAPSE_MS - 1;
    expect(await statesOf()).toEqual(TRANSLATING);
    expect(after).not.toHaveBeenCalled();
    now += 1;
    await statesOf();
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("keeps a newer mark: mark A lapses, a read sets mark B, then A's start settles; B stays and the next read schedules nothing", async () => {
    const held = gate();
    setUp([sourceReply()], { created: { kind: "active" } }, new Map([[0, held.until]]));
    await statesOf();
    const first = runScheduled();
    await settle();
    now += IN_FLIGHT_LAPSE_MS;
    await statesOf();
    jest.mocked(after).mockClear();
    held.open();
    await first;
    expect(isInFlight(ASSET, "es")).toBe(true);
    expect(await statesOf()).toEqual(TRANSLATING);
    expect(after).not.toHaveBeenCalled();
  });
});

describe("translationStep: a stopped run", () => {
  const stopped = (changes: Partial<World> = {}, attemptsToday = 1): World =>
    ({ stored: settingsOf({ due: [] }), translations: [entry(STOPPED, { attemptsToday })], ...changes });

  it("restarts it after the answer with one source read, then runs the new attempt", async () => {
    const run = setUp([sourceReply(), ...RUN_REPLIES], stopped());
    expect(await statesOf()).toEqual(TRANSLATING);
    expect(run.timeline).toEqual(STEP_READS);
    await runScheduled();
    expect(shortSteps(run.timeline)).toEqual([...STEP_READS, READ_SOURCE, "db:restartTranslation", ...RUN_ONE_BATCH]);
    expect(jest.mocked(restartTranslation).mock.calls).toEqual([[{ id: STOPPED.id, sourceFileId: SOURCE_FILE, charCount: SOURCE_CHARS }]]);
  });

  it.each<readonly [string, TranslationRestart]>([
    ["deferred by createTranslation's locked checks", { kind: "deferred", refusal: { kind: "too_many" } }],
    ["only ended by them", { kind: "ended", refusal: { kind: "characters" } }],
    ["moved: its lease was refreshed since the read", { kind: "moved" }],
  ])("runs nothing when the restart is %s", async (_label, restarted) => {
    const run = setUp([sourceReply()], { ...stopped(), restarted });
    await statesOf();
    await runScheduled();
    expect(run.timeline).toEqual([...STEP_READS, READ_SOURCE, "db:restartTranslation"]);
    expect(isInFlight(ASSET, "es")).toBe(false);
  });

  it.each<readonly [string, () => void, Partial<StepVideo>, World, string]>([
    ["another file: the tutor's own, saved while it was stopped", () => undefined, { captions: [ENGLISH, TUTOR_SPANISH] }, stopped(), "db:endStoppedTranslation"],
    ["too long", () => keepCount(SOURCE_FILE, 600_000), {}, stopped(), "db:endStoppedTranslation"],
    ["no try left", () => undefined, {}, stopped({}, 3), "db:endStoppedTranslation"],
    ["no try left with its source in a backoff (the caps come first)", () => backOff(SOURCE_FILE), {}, stopped({}, 3), "db:endStoppedTranslation"],
    ["a full video", () => undefined, { captions: FULL }, stopped(), "db:deferRestart"],
    ["English gone", () => undefined, { captions: [] }, stopped(), "db:deferRestart"],
    ["its source in a backoff", () => backOff(SOURCE_FILE), {}, stopped(), "db:deferRestart"],
  ])("decides from the read's data with no S3 read: %s", async (_label, before, video, world, write) => {
    before();
    const run = setUp([], world);
    await statesOf({ ...VIDEO, ...video });
    await runScheduled();
    expect(run.timeline.filter((step) => step !== "db:daySum")).toEqual([...STEP_READS, write]);
    const calls = write === "db:deferRestart" ? jest.mocked(deferRestart).mock.calls : jest.mocked(endStoppedTranslation).mock.calls;
    expect(calls).toEqual([[STOPPED.id]]);
  });

  it("ends a stopped run of a language no longer ticked", async () => {
    const run = setUp([], stopped({ stored: settingsOf({ languages: ["en"], due: [] }) }));
    expect(await statesOf()).toEqual([]);
    await runScheduled();
    expect(run.timeline).toEqual([...STEP_READS, "db:endStoppedTranslation"]);
  });

  it.each<readonly [string, readonly CannedResponse[], World, readonly string[], string]>([
    ["its source read fails", [s3ErrorReply(403, "AccessDenied")], stopped(), [READ_SOURCE], "AccessDenied"],
    ["restartTranslation throws", [sourceReply()], { ...stopped(), restarted: new Error("connection lost") }, [READ_SOURCE, "db:restartTranslation"], "Error"],
  ])("defers it, back on due, and backs the file off when %s; its mark settles before the deferral", async (_label, replies, world, steps, name) => {
    const run = setUp(replies, world);
    const markAtDeferral: boolean[] = [];
    await statesOf();
    jest.mocked(deferRestart).mockImplementation(async () => (markAtDeferral.push(isInFlight(ASSET, "es")), run.timeline.push("db:deferRestart"), true));
    await runScheduled();
    expect(run.timeline).toEqual([...STEP_READS, ...steps, "db:deferRestart"]);
    expect(markAtDeferral).toEqual([false]);
    expect(inBackoff(SOURCE_FILE)).toBe(true);
    expect(logged()).toEqual([{ event: "media_translate_failed", step: "restart", error: name }]);
  });

  it("logs a write that fails by its name alone, after the answer", async () => {
    setUp([], stopped({}, 3));
    jest.mocked(endStoppedTranslation).mockRejectedValue(new Error("connection lost"));
    await statesOf();
    await runScheduled();
    expect(logged()).toEqual([{ event: "media_after_response_failed", error: "Error" }]);
  });

  it("starts a deferred Translate again again by the step's own start, whose kind the lock finds (B7)", async () => {
    const timedOut = attempt({ status: "failed", errorCode: "timed_out", fileId: null, charCount: 400, sentChars: 400, replacesFileId: TUTOR_FILE });
    const run = setUp([sourceReply(), ...RUN_REPLIES], { translations: [entry(timedOut)] });
    expect(await statesOf({ ...VIDEO, captions: [ENGLISH, TUTOR_SPANISH] })).toEqual(TRANSLATING);
    await runScheduled();
    expect(run.timeline).toContain("db:createTranslation");
    expect(jest.mocked(createTranslation).mock.calls[0][0]).toMatchObject({ startedBy: null, replacesFileId: null });
  });
});

describe("the S3 deletes after a run", () => {
  it("are on the run's own timeline: a held finish deletes the new object", async () => {
    const run = setUp([sourceReply(), translatedReply(), PUT_DONE, DELETE_DONE]);
    jest.mocked(finishTranslation).mockImplementation(async () => (run.timeline.push("db:finishTranslation"), HELD));
    await statesOf();
    await runScheduled();
    expect(run.timeline.slice(-2).map((step) => step.split(" ")[0])).toEqual(["db:finishTranslation", "s3:DELETE"]);
  });
});

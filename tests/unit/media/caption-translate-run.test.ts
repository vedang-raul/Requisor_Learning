// A translation's run (FB-LANGS C1, design 3.4, Run and Finish), after the answer: each batch of caption lines goes
// to Amazon Translate once, its lease refreshed with the characters sent so far before every call, retries
// included, before the put and before the finish; throttling is retried at most 3 times; a reply that isn't the
// batch's lines fails output_unexpected; long lines split inside their own caption's time; output past the file's
// caps stops at that batch; the cleaned file is put under a new id and the finish lists it, or the object goes. The
// records are B7's, mocked with stand-ins on the timeline; S3 and Translate run through the real clients with
// made-up credentials, so nothing reaches AWS.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));
jest.mock("@/lib/server/media/caption-translations", () => ({
  ...jest.requireActual<typeof import("@/lib/server/media/caption-translations")>("@/lib/server/media/caption-translations"),
  refreshLease: jest.fn(), failTranslation: jest.fn(), finishTranslation: jest.fn(),
}));
jest.mock("@/lib/server/media/full-length-copy", () => ({ fullLengthCopy: jest.fn() }));

import { readCaptionCues, type CaptionCue } from "@/lib/media/caption-cues";
import { translationChars } from "@/lib/media/caption-translation";
import type { StaticCredentials } from "@/lib/media/client-options";
import type { MediaConfig, MediaEnv } from "@/lib/media/types";
import { resetTranslateCacheForTests, useStepClockForTests } from "@/lib/server/media/caption-translate-cache";
import { runTranslation, type PreparedSource } from "@/lib/server/media/caption-translate-run";
import { failTranslation, finishTranslation, refreshLease, type TranslationFinish, type TranslationRecord } from "@/lib/server/media/caption-translations";
import { fullLengthCopy, type FullLengthCopy } from "@/lib/server/media/full-length-copy";
import { resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { NEW_FILE, SPANISH_FILE } from "./fixtures/caption-translation";
import { loose } from "./fixtures/errors";
import { attempt } from "./fixtures/language-facts";
import { captureConsole } from "./fixtures/playback";
import { SQL } from "./fixtures/reconcile";
import { poolQuery, RENDER, resetPool } from "./fixtures/repository";
import { isolateAwsEnvironment, s3ErrorReply, TEST_CREDENTIALS, type CannedResponse, type CapturingHandler } from "./fixtures/s3";
import { restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";
import { TRANSLATED_TEXT, wireError } from "./fixtures/translate";
import {
  askedOf, awsScript, batchesOf, cuesOf, DELETE_DONE, keyOf, PUT_DONE, SOURCE_CHARS, SOURCE_CUES, TRANSLATE, translatedReply, type AwsScript,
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
const SAVED: TranslationFinish = Object.freeze({ kind: "saved", replacedFileId: null });
const COPY: FullLengthCopy = Object.freeze({ renderId: RENDER, durationMs: 600_000 });
// Spanish's one letter outside ASCII, built here so this file stays plain ASCII.
const N_TILDE = String.fromCodePoint(0xf1);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The source's lines as one attempt prepares them: cues, batches and their characters, the attempt reserving them all. */
function prepared(cues: readonly CaptionCue[] = SOURCE_CUES): { readonly translation: TranslationRecord; readonly prepared: PreparedSource } {
  const batches = batchesOf(cues);
  const chars = translationChars(batches);
  return { translation: attempt({ status: "starting", fileId: null, charCount: chars, sentChars: 0 }), prepared: { cues, batches, chars } };
}

// 150 lines of about 72 characters, about 10,800 bytes: two batches.
const LONG_LINES: readonly string[] = Array.from({ length: 150 }, (_, index) => `Line ${index} of the lecture, with a few more words to fill the caption out.`);
const TWO_BATCHES = cuesOf(LONG_LINES);
const replyFor = (lines: readonly string[]): CannedResponse => translatedReply(lines.map((line) => `es ${line}`).join("\n"));
const repliesFor = (cues: readonly CaptionCue[]): readonly CannedResponse[] =>
  batchesOf(cues).map((batch) => replyFor(cues.slice(batch.first, batch.first + batch.count).map((cue) => cue.text)));

type World = {
  /** refreshLease's answer for each call, by the characters it was given and how many refreshes came before. */
  readonly refresh?: (sent: number, call: number) => boolean;
  readonly finished?: TranslationFinish | Error;
  readonly copy?: FullLengthCopy | null;
  /** How many limiter turns are refused before one is allowed. */
  readonly limited?: number;
};
type Run = { readonly timeline: string[]; readonly aws: AwsScript; readonly waits: number[] };

let scripts: AwsScript[] = [];

function setUp(replies: readonly CannedResponse[], { refresh = () => true, finished = SAVED, copy = COPY, limited = 0 }: World = {}): Run {
  const timeline: string[] = [];
  const waits: number[] = [];
  let refreshes = 0;
  let turns = 0;
  jest.mocked(refreshLease).mockImplementation(async (_id, sent) => {
    timeline.push(`db:refreshLease ${sent}`);
    refreshes += 1;
    return refresh(sent, refreshes - 1);
  });
  jest.mocked(failTranslation).mockImplementation(async (_id, code) => (timeline.push(`db:failTranslation ${code}`), true));
  jest.mocked(finishTranslation).mockImplementation(async () => {
    timeline.push("db:finishTranslation");
    if (finished instanceof Error) throw finished;
    return finished;
  });
  jest.mocked(fullLengthCopy).mockImplementation(async () => (timeline.push("db:fullLengthCopy"), copy));
  poolQuery.mockImplementation(async (sql: string) => {
    timeline.push("limit");
    if (!sql.includes(SQL.limit)) return { rows: [{ retry_ms: 400 }] };
    turns += 1;
    return { rows: turns <= limited ? [] : [{ allowed: true, retry_ms: 0 }] };
  });
  useStepClockForTests({ now: () => 1_000_000, sleep: async (ms) => void waits.push(ms) });
  const script = awsScript(timeline, replies);
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: script.handler };
  scripts.push(script);
  resetMediaSettingsForTests();
  return { timeline, aws: script, waits };
}

const putOf = (run: Run) => run.aws.requests.find((request) => request.method === "PUT");
const shortSteps = (timeline: readonly string[]): readonly string[] => timeline.map((step) => step.replace(/^(s3:[A-Z]+) .*$/, "$1"));
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line));

beforeEach(() => {
  scripts = [];
  resetPool();
  for (const standIn of [refreshLease, failTranslation, finishTranslation, fullLengthCopy]) jest.mocked(standIn).mockReset();
  useSettingsInProcessEnv(TRANSLATION_ON);
});

afterEach(() => {
  expect(scripts.map((script) => script.requests.length)).toEqual(scripts.map((script) => script.expected));
  const lines = output.lines().join("\n");
  for (const text of [...LONG_LINES, ...TRANSLATED_TEXT.split("\n")]) expect(lines).not.toContain(text);
  expect(lines).not.toMatch(/\d{12}/);
});

afterAll(() => {
  resetTranslateCacheForTests();
  resetMediaSettingsForTests();
});

describe("runTranslation: the batches", () => {
  it("sends each batch in order with the right codes, refreshing the lease with the characters sent so far before every call", async () => {
    const { translation, prepared: source } = prepared(TWO_BATCHES);
    const [first, second] = source.batches;
    expect(source.batches).toHaveLength(2);
    const run = setUp([...repliesFor(TWO_BATCHES), PUT_DONE]);
    await runTranslation({ translation, prepared: source });
    expect(shortSteps(run.timeline)).toEqual([
      `db:refreshLease ${first.chars}`, "limit", TRANSLATE, `db:refreshLease ${source.chars}`, "limit", TRANSLATE, "db:fullLengthCopy",
      `db:refreshLease ${source.chars}`, "s3:PUT", `db:refreshLease ${source.chars}`, "db:finishTranslation",
    ]);
    expect(first.chars + second.chars).toBe(translation.charCount);
    expect(askedOf(run.aws.requests)).toEqual(source.batches.map((batch) => ({ Text: batch.text, SourceLanguageCode: "en", TargetLanguageCode: "es" })));
    const [finish] = jest.mocked(finishTranslation).mock.calls;
    expect(finish).toEqual([{ id: translation.id, assetId: translation.assetId, fileId: expect.stringMatching(UUID), cueCount: 150 }]);
    expect(putOf(run)?.path).toBe(`/${keyOf(finish[0].fileId)}`);
    const saved = readCaptionCues(putOf(run)?.body ?? "");
    expect(saved.map((cue) => [cue.start, cue.end])).toEqual(TWO_BATCHES.map((cue) => [cue.start, cue.end]));
    expect(saved[7].text).toBe(`es ${LONG_LINES[7]}`);
    expect(output.lines()).toEqual([]);
  });

  it("refreshes three times with the same characters for a batch throttled twice and then sent, waiting a little longer each time", async () => {
    const { translation, prepared: source } = prepared();
    const run = setUp([wireError("TooManyRequestsException"), wireError("TooManyRequestsException"), translatedReply(), PUT_DONE]);
    await runTranslation({ translation, prepared: source });
    expect(run.timeline.filter((step) => step.startsWith("db:refreshLease"))).toEqual(Array(5).fill(`db:refreshLease ${SOURCE_CHARS}`));
    expect(run.waits).toEqual([1_000, 2_000]);
    expect(run.timeline.filter((step) => step === TRANSLATE)).toHaveLength(3);
    expect(run.timeline).toContain("db:finishTranslation");
  });

  it("retries a ThrottlingException as throttling too", async () => {
    const { translation, prepared: source } = prepared();
    const run = setUp([wireError("ThrottlingException"), translatedReply(), PUT_DONE]);
    await runTranslation({ translation, prepared: source });
    expect(run.waits).toEqual([1_000]);
  });

  it("retries throttling at most 3 times, then fails translate_failed, logged by the error's name", async () => {
    const { translation, prepared: source } = prepared();
    const run = setUp(Array(4).fill(wireError("TooManyRequestsException")));
    await runTranslation({ translation, prepared: source });
    expect(run.waits).toEqual([1_000, 2_000, 4_000]);
    expect(run.timeline.slice(-1)).toEqual(["db:failTranslation translate_failed"]);
    expect(logged()).toEqual([{ event: "media_translate_failed", step: "translate", error: "TooManyRequestsException" }]);
  });

  it("stops before the next call and sends nothing more once a refresh finds no starting row", async () => {
    const { translation, prepared: source } = prepared(TWO_BATCHES);
    const run = setUp(repliesFor(TWO_BATCHES).slice(0, 1), { refresh: (_sent, call) => call === 0 });
    await runTranslation({ translation, prepared: source });
    expect(run.timeline.filter((step) => step === TRANSLATE)).toHaveLength(1);
    expect(run.timeline.slice(-1)).toEqual([`db:refreshLease ${source.chars}`]);
    expect(failTranslation).not.toHaveBeenCalled();
  });

  it("fails an AccessDeniedException on the first batch translate_failed after that batch's refresh, logging its name alone", async () => {
    const { translation, prepared: source } = prepared(TWO_BATCHES);
    const run = setUp([wireError("AccessDeniedException")]);
    await runTranslation({ translation, prepared: source });
    expect(run.timeline).toEqual([`db:refreshLease ${source.batches[0].chars}`, "limit", TRANSLATE, "db:failTranslation translate_failed"]);
    expect(output.lines()).toEqual([JSON.stringify({ event: "media_translate_failed", step: "translate", error: "AccessDeniedException" })]);
  });

  it("waits a limited turn's retry time, then sends", async () => {
    const { translation, prepared: source } = prepared();
    const run = setUp([translatedReply(), PUT_DONE], { limited: 2 });
    await runTranslation({ translation, prepared: source });
    expect(run.waits).toEqual([400, 400]);
    expect(run.timeline.slice(0, 7)).toEqual([`db:refreshLease ${SOURCE_CHARS}`, "limit", "limit", "limit", "limit", "limit", TRANSLATE]);
  });

  it("fails translate_failed after 10 waits for a turn, with nothing sent", async () => {
    const { translation, prepared: source } = prepared();
    const run = setUp([], { limited: 11 });
    await runTranslation({ translation, prepared: source });
    expect(run.waits).toHaveLength(10);
    expect(run.timeline.slice(-1)).toEqual(["db:failTranslation translate_failed"]);
    expect(logged()).toEqual([{ event: "media_translate_failed", step: "translate_limit" }]);
  });
});

describe("runTranslation: the reply", () => {
  it.each<readonly [string, CannedResponse, string, unknown]>([
    ["a line short", translatedReply("Buenos dias a todos."), "output_unexpected", { event: "media_translate_output_refused", reason: "lines" }],
    ["a line too many", translatedReply(`${TRANSLATED_TEXT}\nY algo mas.`), "output_unexpected", { event: "media_translate_output_refused", reason: "lines" }],
    ["an empty line", translatedReply("Buenos dias a todos.\n\n"), "output_unexpected", { event: "media_translate_output_refused", reason: "lines" }],
    ["a line that cleans to nothing", translatedReply(`Buenos dias a todos.\n${String.fromCodePoint(0x1e)}`), "output_unexpected",
      { event: "media_translate_output_refused", reason: "lines" }],
    ["a reply with no TranslatedText of its own", translatedReply(42), "output_unexpected",
      { event: "media_translate_failed", step: "translate", error: "TranslateReplyError" }],
    ["a reply in another language", translatedReply(TRANSLATED_TEXT, { TargetLanguageCode: "fr" }), "output_unexpected",
      { event: "media_translate_failed", step: "translate", error: "TranslateReplyError" }],
  ])("fails %s %s with no re-send", async (_label, reply, code, log) => {
    const { translation, prepared: source } = prepared();
    const run = setUp([reply]);
    await runTranslation({ translation, prepared: source });
    expect(run.timeline.filter((step) => step === TRANSLATE)).toHaveLength(1);
    expect(run.timeline.slice(-1)).toEqual([`db:failTranslation ${code}`]);
    expect(logged()).toEqual([log]);
  });

  it("accepts one line break at the end and reads CRLF as LF", async () => {
    const { translation, prepared: source } = prepared();
    const run = setUp([translatedReply(`${TRANSLATED_TEXT.replace("\n", "\r\n")}\n`), PUT_DONE]);
    await runTranslation({ translation, prepared: source });
    expect(readCaptionCues(putOf(run)?.body ?? "").map((cue) => cue.text)).toEqual(TRANSLATED_TEXT.split("\n"));
  });

  it("splits a translated line of 501 characters into two captions inside its source caption's time, and saves the file", async () => {
    const { translation, prepared: source } = prepared();
    const long = `${"palabra ".repeat(62)}a${N_TILDE}ejo`;
    expect(Array.from(long)).toHaveLength(501);
    const run = setUp([translatedReply(`${long}\nHoy vemos como se dividen las celulas.`), PUT_DONE]);
    await runTranslation({ translation, prepared: source });
    const saved = readCaptionCues(putOf(run)?.body ?? "");
    expect(saved).toHaveLength(3);
    expect(saved[0].start).toBe(1);
    expect(saved[1].end).toBe(4);
    expect(saved[0].end).toBe(saved[1].start);
    expect(saved.slice(0, 2).every((cue) => Array.from(cue.text).length <= 500)).toBe(true);
    expect(jest.mocked(finishTranslation).mock.calls[0][0]).toMatchObject({ cueCount: 3 });
  });

  it("fails output_refused when a caption is too short to share among its pieces", async () => {
    const short = Object.freeze([Object.freeze({ start: 1, end: 1.001, text: "Hi." })]);
    const { translation, prepared: source } = prepared(short);
    const run = setUp([translatedReply("a".repeat(501))]);
    await runTranslation({ translation, prepared: source });
    expect(run.timeline.slice(-1)).toEqual(["db:failTranslation output_refused"]);
    expect(logged()).toEqual([{ event: "media_translate_output_refused", reason: "pieces" }]);
  });
});

describe("runTranslation: the file's caps stop the run at the batch that passes them", () => {
  it("1 MiB: stops sending at the first batch, which passes it, and fails output_refused", async () => {
    const cues = cuesOf(Array.from({ length: 700 }, (_, index) => `hello world ${index % 10}`));
    const { translation, prepared: source } = prepared(cues);
    expect(source.batches.length).toBeGreaterThan(1);
    const wide = String.fromCodePoint(0x1f600).repeat(500);
    const run = setUp([translatedReply(Array(source.batches[0].count).fill(wide).join("\n"))]);
    await runTranslation({ translation, prepared: source });
    expect(run.timeline.filter((step) => step === TRANSLATE)).toHaveLength(1);
    expect(run.timeline.slice(-1)).toEqual(["db:failTranslation output_refused"]);
    expect(logged()).toEqual([{ event: "media_translate_output_refused", reason: "size" }]);
  });

  it("20,000 captions: a 20,000-caption source whose last batch splits one line passes it there, and fails output_refused", async () => {
    const cues = cuesOf(Array(20_000).fill("a"));
    const { translation, prepared: source } = prepared(cues);
    const replies = source.batches.map((batch, index) => {
      const lines = Array(batch.count).fill("b");
      if (index === source.batches.length - 1) lines[0] = "c".repeat(501);
      return translatedReply(lines.join("\n"));
    });
    const run = setUp(replies);
    await runTranslation({ translation, prepared: source });
    expect(run.timeline.filter((step) => step === TRANSLATE)).toHaveLength(source.batches.length);
    expect(run.timeline.slice(-1)).toEqual(["db:failTranslation output_refused"]);
  });
});

describe("runTranslation: the file and the finish", () => {
  it("cuts the cleaned file to the full-length copy's length, the original's time", async () => {
    const { translation, prepared: source } = prepared();
    const run = setUp([translatedReply(), PUT_DONE], { copy: { renderId: RENDER, durationMs: 5_000 } });
    await runTranslation({ translation, prepared: source });
    expect(readCaptionCues(putOf(run)?.body ?? "").map((cue) => [cue.start, cue.end])).toEqual([[1, 4], [4.5, 5]]);
  });

  it("keeps every caption with no full-length copy known, as the longest video", async () => {
    const { translation, prepared: source } = prepared();
    const run = setUp([translatedReply(), PUT_DONE], { copy: null });
    await runTranslation({ translation, prepared: source });
    expect(readCaptionCues(putOf(run)?.body ?? "").map((cue) => cue.end)).toEqual([4, 7.25]);
  });

  it("fails output_refused when the cleaning refuses the file, logging the check's code", async () => {
    const { translation, prepared: source } = prepared();
    const run = setUp([translatedReply()], { copy: { renderId: RENDER, durationMs: 500 } });
    await runTranslation({ translation, prepared: source });
    expect(run.timeline.slice(-1)).toEqual(["db:failTranslation output_refused"]);
    expect(logged()).toEqual([{ event: "media_translate_output_refused", reason: "caption_none_inside" }]);
  });

  it("fails store_failed when the put fails, logging its name", async () => {
    const { translation, prepared: source } = prepared();
    const run = setUp([translatedReply(), s3ErrorReply(403, "AccessDenied")]);
    await runTranslation({ translation, prepared: source });
    expect(shortSteps(run.timeline).slice(-2)).toEqual(["s3:PUT", "db:failTranslation store_failed"]);
    expect(logged()).toEqual([{ event: "media_translate_failed", step: "put_caption", error: "AccessDenied" }]);
  });

  it("puts nothing when the refresh before the put finds no starting row", async () => {
    const { translation, prepared: source } = prepared();
    const run = setUp([translatedReply()], { refresh: (_sent, call) => call === 0 });
    await runTranslation({ translation, prepared: source });
    expect(run.timeline.slice(-1)).toEqual([`db:refreshLease ${SOURCE_CHARS}`]);
    expect(failTranslation).not.toHaveBeenCalled();
  });

  it("deletes the new object and finishes nothing when the refresh before the finish finds no starting row", async () => {
    const { translation, prepared: source } = prepared();
    const run = setUp([translatedReply(), PUT_DONE, DELETE_DONE], { refresh: (_sent, call) => call < 2 });
    await runTranslation({ translation, prepared: source });
    expect(shortSteps(run.timeline).slice(-3)).toEqual(["s3:PUT", `db:refreshLease ${SOURCE_CHARS}`, "s3:DELETE"]);
    expect(finishTranslation).not.toHaveBeenCalled();
  });

  it("deletes the object a Translate again replaced, after the finish", async () => {
    const { translation, prepared: source } = prepared();
    const run = setUp([translatedReply(), PUT_DONE, DELETE_DONE], { finished: { kind: "saved", replacedFileId: SPANISH_FILE } });
    await runTranslation({ translation, prepared: source });
    expect(run.timeline.slice(-2)).toEqual(["db:finishTranslation", `s3:DELETE test-delivery ${keyOf(SPANISH_FILE)}`]);
  });

  it.each<readonly [TranslationFinish["kind"]]>([["held"], ["too_many"], ["video_gone"], ["moved"]])("deletes the new object when the finish answers %s", async (kind) => {
    const { translation, prepared: source } = prepared();
    const run = setUp([translatedReply(), PUT_DONE, DELETE_DONE], { finished: loose<TranslationFinish>({ kind }) });
    await runTranslation({ translation, prepared: source });
    const fileId = jest.mocked(finishTranslation).mock.calls[0][0].fileId;
    expect(run.timeline.slice(-2)).toEqual(["db:finishTranslation", `s3:DELETE test-delivery ${keyOf(fileId)}`]);
  });

  it("deletes the new object and throws when the finish throws", async () => {
    const { translation, prepared: source } = prepared();
    const failure = new Error("connection lost");
    const run = setUp([translatedReply(), PUT_DONE, DELETE_DONE], { finished: failure });
    await expect(runTranslation({ translation, prepared: source })).rejects.toBe(failure);
    expect(shortSteps(run.timeline).slice(-1)).toEqual(["s3:DELETE"]);
  });

  it("logs a delete that fails by its name and goes on", async () => {
    const { translation, prepared: source } = prepared();
    setUp([translatedReply(), PUT_DONE, s3ErrorReply(403, "AccessDenied")], { finished: { kind: "held" } });
    await runTranslation({ translation, prepared: source });
    expect(logged()).toEqual([{ event: "media_translate_cleanup_failed", step: "delete_caption", error: "AccessDenied" }]);
  });

  it("names the new object by a fresh id, never the attempt's or another file's", async () => {
    const { translation, prepared: source } = prepared();
    setUp([translatedReply(), PUT_DONE]);
    await runTranslation({ translation, prepared: source });
    const { fileId } = jest.mocked(finishTranslation).mock.calls[0][0];
    expect([translation.id, NEW_FILE, SPANISH_FILE]).not.toContain(fileId);
  });

  it("throws, sending nothing, with the pipeline switched off", async () => {
    const { translation, prepared: source } = prepared();
    const run = setUp([]);
    useSettingsInProcessEnv({ ...TRANSLATION_ON, MEDIA_PIPELINE: undefined });
    resetMediaSettingsForTests();
    await expect(runTranslation({ translation, prepared: source })).rejects.toThrow(/^The translation run needs the media settings$/);
    expect(run.timeline).toEqual([]);
  });
});

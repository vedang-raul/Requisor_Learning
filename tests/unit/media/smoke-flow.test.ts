import { uploadRules } from "@/lib/media/uploads";
import { batchesOf, planParts, pollJob, runMediaSmoke } from "../../smoke/smoke-flow";
import { SMOKE_ORIGIN } from "../../smoke/smoke-http";
import { SmokeFailure } from "../../smoke/smoke-report";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { thrownBy } from "./fixtures/errors";
import { ASSET_ID, RENDER_ID } from "./fixtures/hls-playlists";
import { fakeMediaConvert, JOB_ID } from "./fixtures/mediaconvert";
import { isolateAwsEnvironment } from "./fixtures/s3";
import {
  ABORTED,
  CLIP_CHECK,
  completeJob,
  COMPLETED,
  CONTENT_KEY,
  CREATED,
  failureOf,
  fakeVideo,
  job,
  leaksIn,
  listed,
  OBJECT_LOCK,
  ORIGINALS_HOST,
  PASSING_STEPS,
  s3Error,
  s3ErrorBody,
  sdkError,
  SECRET_MESSAGE,
  smokeFakes,
  SNIFFED,
  SOURCE_KEY,
  UPLOAD_ID,
  VIDEO_BYTES,
} from "./fixtures/smoke";
import { MIB } from "./fixtures/uploads";

// The smoke run's flow (plan task 1.13): the local checks, steps 1 to 4 and the cleanup, run
// offline against the stand-ins in fixtures/smoke.ts. The real run is never started here.

isolateAwsEnvironment();

const RULES = uploadRules(TEST_MEDIA_CONFIG, "recording");
const passed = (labels: readonly string[]): readonly string[] => labels.map((label) => `  ${label}: pass`);

const HAPPY_LINES: readonly string[] = [
  "0 check the local file: pass (0.0 s)",
  `asset ${ASSET_ID}, render ${RENDER_ID}`,
  "1 create upload: pass (0.0 s)",
  "2 upload parts: pass (0.0 s)",
  "3 complete the upload: pass (0.0 s)",
  "3 sniff the original: pass (0.0 s)",
  "4 start the job: pass (0.0 s)",
  `job ${JOB_ID}`,
  "4 transcode: pass (10.0 s)",
  ...passed([CLIP_CHECK]),
  ...PASSING_STEPS.flatMap(([name, checks]) => [`${name}: pass (0.0 s)`, ...passed(checks)]),
  "done: 27 checks, 0 failed",
];

const refusedPut = (code: string, status: number, message?: string) => () =>
  new Response(s3ErrorBody(code, message), { status });
const cleanupLines = (lines: readonly string[]): readonly string[] => lines.filter((line) => line.startsWith("cleanup"));
const sentNames = (sent: readonly { readonly name: string }[]): readonly string[] => sent.map(({ name }) => name);

describe("runMediaSmoke when every step works", () => {
  it("logs each step with its time, the ids and the checks, in order", async () => {
    const fakes = smokeFakes();
    const result = await runMediaSmoke(fakes.deps);
    expect(fakes.lines).toEqual(HAPPY_LINES);
    expect(result).toMatchObject({ assetId: ASSET_ID, renderId: RENDER_ID, jobId: JOB_ID, failed: [] });
    expect(result.checks).toHaveLength(27);
  });

  it("puts the whole video in 8 MiB parts, each from the app's origin", async () => {
    const fakes = smokeFakes();
    await runMediaSmoke(fakes.deps);
    const puts = fakes.web.calls.filter(({ method }) => method === "PUT");
    expect(puts.map(({ host, key, bodyBytes }) => [host, key, bodyBytes])).toEqual([
      [ORIGINALS_HOST, SOURCE_KEY, 8 * MIB],
      [ORIGINALS_HOST, SOURCE_KEY, 8 * MIB],
      [ORIGINALS_HOST, SOURCE_KEY, 1234],
    ]);
    expect(puts.map(({ query }) => query.get("partNumber"))).toEqual(["1", "2", "3"]);
    expect(puts.every(({ query }) => query.get("uploadId") === UPLOAD_ID && query.get("X-Amz-Expires") === "900")).toBe(true);
    // Each URL signs its part's length (K5e), so S3 refuses a body of any other size.
    expect(puts.every(({ query }) => query.get("X-Amz-SignedHeaders") === "content-length;host")).toBe(true);
    expect(puts.every(({ headers }) => headers.get("origin") === SMOKE_ORIGIN)).toBe(true);
    expect(fakes.video.reads).toEqual([[0, 64], [0, 8 * MIB], [8 * MIB, 8 * MIB], [16 * MIB, 1234]]);
  });

  it("sends S3 the create, the part check, the complete and the 64-byte sniff, in that order", async () => {
    const fakes = smokeFakes();
    await runMediaSmoke(fakes.deps);
    const requests = fakes.capture.requests;
    expect(requests.map(({ method, hostname, path }) => [method, hostname, path])).toEqual([
      ["POST", ORIGINALS_HOST, `/${SOURCE_KEY}`],
      ["GET", ORIGINALS_HOST, `/${SOURCE_KEY}`],
      ["POST", ORIGINALS_HOST, `/${SOURCE_KEY}`],
      ["GET", ORIGINALS_HOST, `/${SOURCE_KEY}`],
    ]);
    expect(Object.keys(requests[0].query)).toContain("uploads");
    expect(requests[1].query).toMatchObject({ uploadId: UPLOAD_ID });
    expect(requests[2].query).toMatchObject({ uploadId: UPLOAD_ID });
    expect(requests[2].body?.match(/<Part>/g)).toHaveLength(3);
    expect(requests[3].headers.range).toBe("bytes=0-63");
  });

  it("starts lecture-v1 with the render's own key and a 5-minute cap, clipped a second past it, then polls every 10 seconds", async () => {
    const fakes = smokeFakes();
    await runMediaSmoke(fakes.deps);
    expect(sentNames(fakes.mc.sent)).toEqual(["CreateJobCommand", "GetJobCommand", "GetJobCommand"]);
    expect(fakes.mc.sent[0].input).toMatchObject({
      ClientRequestToken: RENDER_ID,
      UserMetadata: { assetId: ASSET_ID, renderId: RENDER_ID },
      Settings: { Inputs: [{ FileInput: `s3://test-originals/${SOURCE_KEY}`, InputClippings: [{ EndTimecode: "00:05:01:00" }] }] },
    });
    expect(JSON.stringify(fakes.mc.sent[0].input)).toContain(`"StaticKeyValue":"${CONTENT_KEY.toString("hex")}"`);
    expect(fakes.mc.sent[1].input).toEqual({ Id: JOB_ID });
    expect(fakes.sleeps).toEqual([10_000]);
  });

  it("caps the clip at the settings' maximum plus the margin when that is under 5 minutes, and checks the output against it", async () => {
    const fakes = smokeFakes({ cfg: { ...TEST_MEDIA_CONFIG, maxDurationSeconds: 120 } });
    const result = await runMediaSmoke(fakes.deps);
    expect(JSON.stringify(fakes.mc.sent[0].input)).toContain('"EndTimecode":"00:02:01:00"');
    expect(result.checks[0]).toMatchObject({ ok: true, detail: "output 70.0 s, clip end 121 s" });
  });

  it("prints no URL, header value, bucket, ARN, upload id, key or key material", async () => {
    const fakes = smokeFakes();
    await runMediaSmoke(fakes.deps);
    expect(leaksIn(fakes.lines)).toEqual([]);
    expect(cleanupLines(fakes.lines)).toEqual([]);
  });
});

// K8: whether MediaConvert accepts a clip end past the end of a shorter input, as every lecture
// shorter than the cap will have. Only a test video shorter than the clip end asks the question.
describe("runMediaSmoke's check of a clip end past a shorter input", () => {
  const CLIP = "4 the clip ended past a shorter input and the job completed";
  const endingWith = (complete: unknown) => smokeFakes({ jobs: [job("PROGRESSING"), complete] });

  it("passes a 70-second output under the clip end a second past 5 minutes, and logs both lengths under step 4", async () => {
    const fakes = endingWith(completeJob(70_000));
    const result = await runMediaSmoke(fakes.deps);
    expect(result.failed).toEqual([]);
    expect(result.checks[0]).toEqual({ name: CLIP, ok: true, detail: "output 70.0 s, clip end 301 s" });
    const transcoded = fakes.lines.indexOf("4 transcode: pass (10.0 s)");
    expect(fakes.lines[transcoded + 1]).toBe(`  ${CLIP} (output 70.0 s, clip end 301 s): pass`);
  });

  it.each([
    ["as long as the clip, as a test video of 5 minutes and a second or more gives", completeJob(301_000), false, "output 301.0 s"],
    ["within a second of the clip end, as an output padded to it would be", completeJob(300_000), false, "output 300.0 s"],
    ["just over a second short of the clip end", completeJob(299_999), true, "output 300.0 s"],
    ["with no length, which the Phase 2 length guard would need", job("COMPLETE"), false, "output length unknown"],
  ])("judges an output %s", async (_label, complete, ok, output) => {
    const result = await runMediaSmoke(endingWith(complete).deps);
    expect(result.checks[0]).toEqual({ name: CLIP, ok, detail: `${output}, clip end 301 s` });
    expect(result.failed).toEqual(ok ? [] : [`${CLIP} (${output}, clip end 301 s)`]);
  });
});

describe("runMediaSmoke before it calls AWS", () => {
  it.each([
    ["a name without a container's extension", fakeVideo("clip.avi").file, "end in .webm, .mp4, .mov or .mkv"],
    ["16 MiB or less", fakeVideo("clip.webm", 16 * MIB).file, "over 16 MiB"],
    ["more bytes than the upload cap", fakeVideo("clip.webm", TEST_MEDIA_CONFIG.maxUploadBytes + 1).file, "MEDIA_MAX_UPLOAD_BYTES"],
    ["first bytes that do not fit its name", fakeVideo("clip.mp4").file, "do not match its .mp4 name"],
  ])("refuses a test video with %s, before any request", async (_label, file, rule) => {
    const fakes = smokeFakes({ file });
    const error = await failureOf(runMediaSmoke(fakes.deps));
    expect(error).toBeInstanceOf(SmokeFailure);
    expect(error.message).toMatch(/^0 check the local file failed: MEDIA_SMOKE_FILE/);
    expect(error.message).toContain(rule);
    expect(fakes.capture.requests).toEqual([]);
    expect(fakes.web.calls).toEqual([]);
    expect(fakes.mc.sent).toEqual([]);
  });

  it.each([
    ["an id that is not a lowercase UUID", ["not-a-uuid", RENDER_ID]],
    ["the same id twice", [ASSET_ID, ASSET_ID]],
  ])("refuses %s, before any request", async (_label, ids) => {
    const fakes = smokeFakes({ ids });
    const error = await failureOf(runMediaSmoke(fakes.deps));
    expect(error).toBeInstanceOf(SmokeFailure);
    expect(error.message).toContain("newId");
    expect(fakes.capture.requests).toEqual([]);
  });
});

describe("runMediaSmoke when the upload fails", () => {
  it("names the part, its status and S3's code when a PUT is refused, then aborts the upload", async () => {
    const fakes = smokeFakes({ s3Replies: [CREATED, ABORTED], routes: { put: refusedPut("AccessDenied", 403) } });
    const error = await failureOf(runMediaSmoke(fakes.deps));
    expect(error.message).toBe("2 upload parts failed: part 1 PUT: HTTP 403, AccessDenied");
    expect(fakes.capture.requests.map(({ method }) => method)).toEqual(["POST", "DELETE"]);
    expect(fakes.capture.requests[1].query).toMatchObject({ uploadId: UPLOAD_ID });
    expect(fakes.lines.slice(-2)).toEqual(["2 upload parts: FAIL (0.0 s): part 1 PUT: HTTP 403, AccessDenied", "cleanup: aborted the upload"]);
    expect(leaksIn([...fakes.lines, error.message])).toEqual([]);
    expect(fakes.mc.sent).toEqual([]);
  });

  it("says so when S3 asks for Content-MD5 or a checksum, as Object Lock with a default retention would", async () => {
    const fakes = smokeFakes({ s3Replies: [CREATED, ABORTED], routes: { put: refusedPut("InvalidRequest", 400, OBJECT_LOCK) } });
    const error = await failureOf(runMediaSmoke(fakes.deps));
    expect(error.message).toBe("2 upload parts failed: part 1 PUT: HTTP 400, InvalidRequest, asks for Content-MD5 or a checksum");
    expect(cleanupLines(fakes.lines)).toEqual(["cleanup: aborted the upload"]);
  });

  it("stops when the test video gives fewer bytes than its size, then aborts the upload", async () => {
    const { file } = fakeVideo();
    const shrinking = { ...file, read: (offset: number, length: number) => file.read(offset, offset === 0 ? length : length - 1) };
    const fakes = smokeFakes({ s3Replies: [CREATED, ABORTED], file: shrinking });
    const error = await failureOf(runMediaSmoke(fakes.deps));
    expect(error.message).toBe("2 upload parts failed: MEDIA_SMOKE_FILE gave fewer bytes than its size: it changed during the run");
    expect(fakes.web.calls).toHaveLength(1);
    expect(cleanupLines(fakes.lines)).toEqual(["cleanup: aborted the upload"]);
  });

  it("refuses a part reply without an ETag, then aborts the upload", async () => {
    const fakes = smokeFakes({ s3Replies: [CREATED, ABORTED], routes: { put: () => new Response(null, { status: 200 }) } });
    const error = await failureOf(runMediaSmoke(fakes.deps));
    expect(error.message).toBe("2 upload parts failed: part 1 PUT: the reply has no ETag");
    expect(cleanupLines(fakes.lines)).toEqual(["cleanup: aborted the upload"]);
  });

  it("reports an abort that fails by S3's code and status alone", async () => {
    const fakes = smokeFakes({ s3Replies: [CREATED, s3Error(403, "AccessDenied")], routes: { put: refusedPut("AccessDenied", 403) } });
    const error = await failureOf(runMediaSmoke(fakes.deps));
    expect(cleanupLines(fakes.lines)).toEqual(["cleanup: could not abort the upload: AccessDenied, HTTP 403"]);
    expect(leaksIn([...fakes.lines, error.message])).toEqual([]);
  });

  it("reports a refused CreateMultipartUpload by its code and status alone, with nothing to clean up", async () => {
    const fakes = smokeFakes({ s3Replies: [s3Error(403, "AccessDenied")] });
    const error = await failureOf(runMediaSmoke(fakes.deps));
    expect(error.message).toBe("1 create upload failed: AccessDenied, HTTP 403");
    expect(fakes.capture.requests).toHaveLength(1);
    expect(fakes.web.calls).toEqual([]);
    expect(cleanupLines(fakes.lines)).toEqual([]);
    expect(leaksIn([...fakes.lines, error.message])).toEqual([]);
  });

  it("stops when the part check refuses the parts, and leaves the one abort to completeUpload", async () => {
    const fakes = smokeFakes({ s3Replies: [CREATED, listed(["other-1", "other-2", "other-3"]), ABORTED] });
    const error = await failureOf(runMediaSmoke(fakes.deps));
    expect(error.message).toBe(
      "3 complete the upload failed: the part check refused the upload (etag_mismatch), and completeUpload aborted it",
    );
    expect(fakes.capture.requests.map(({ method }) => method)).toEqual(["POST", "GET", "DELETE"]);
    expect(cleanupLines(fakes.lines)).toEqual([]);
  });

  // completeUpload holds the parts to the test video's size (C7), so it aborts, as for any refusal.
  it("stops when S3 holds another number of bytes than the test video has, and leaves the one abort to completeUpload", async () => {
    const fakes = smokeFakes({ s3Replies: [CREATED, listed(undefined, [8 * MIB, 8 * MIB, 1000]), ABORTED] });
    const error = await failureOf(runMediaSmoke(fakes.deps));
    expect(error.message).toBe(
      "3 complete the upload failed: the part check refused the upload (size_mismatch), and completeUpload aborted it",
    );
    expect(fakes.capture.requests.map(({ method }) => method)).toEqual(["POST", "GET", "DELETE"]);
    expect(fakes.mc.sent).toEqual([]);
    expect(cleanupLines(fakes.lines)).toEqual([]);
  });

  it("stops when the stored original's first bytes show another container", async () => {
    const ftyp = Uint8Array.from({ length: 64 }, (_, index) => [0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70][index] ?? 0);
    const fakes = smokeFakes({ s3Replies: [CREATED, listed(), COMPLETED, { ...SNIFFED, body: ftyp }] });
    const error = await failureOf(runMediaSmoke(fakes.deps));
    expect(error.message).toBe("3 sniff the original failed: the stored original's first bytes do not match its .webm name");
    expect(fakes.mc.sent).toEqual([]);
  });
});

describe("runMediaSmoke when the job fails", () => {
  const polls = (count: number) => Array.from({ length: count }, () => job("PROGRESSING"));

  it("reports a refused CreateJob by its name and status alone, with nothing to cancel", async () => {
    const fakes = smokeFakes({ creates: [sdkError("AccessDeniedException", 403)] });
    const error = await failureOf(runMediaSmoke(fakes.deps));
    expect(error.message).toBe("4 start the job failed: AccessDeniedException, HTTP 403");
    expect(sentNames(fakes.mc.sent)).toEqual(["CreateJobCommand"]);
    expect(cleanupLines(fakes.lines)).toEqual([]);
    expect(leaksIn([...fakes.lines, error.message])).toEqual([]);
  });

  it.each([
    ["ERROR", { ErrorCode: 1401, ErrorMessage: SECRET_MESSAGE }, "the job ended ERROR with error code 1401"],
    ["CANCELED", {}, "the job ended CANCELED"],
  ])("stops when the job ends %s, without the job's message and with nothing to cancel", async (status, extra, detail) => {
    const fakes = smokeFakes({ jobs: [job("PROGRESSING"), job(status, extra)] });
    const error = await failureOf(runMediaSmoke(fakes.deps));
    expect(error.message).toBe(`4 transcode failed: ${detail}`);
    expect(sentNames(fakes.mc.sent)).not.toContain("CancelJobCommand");
    expect(cleanupLines(fakes.lines)).toEqual([]);
    expect(leaksIn([...fakes.lines, error.message])).toEqual([]);
  });

  it("gives up after 15 minutes of polls and cancels the job", async () => {
    const fakes = smokeFakes({ jobs: polls(91) });
    const error = await failureOf(runMediaSmoke(fakes.deps));
    expect(error.message).toBe("4 transcode failed: the job did not finish within 15 minutes");
    const names = sentNames(fakes.mc.sent);
    expect(names.filter((name) => name === "GetJobCommand")).toHaveLength(91);
    expect(names[names.length - 1]).toBe("CancelJobCommand");
    expect(fakes.mc.sent[names.length - 1].input).toEqual({ Id: JOB_ID });
    expect(fakes.sleeps).toHaveLength(90);
    expect(fakes.lines.slice(-2)).toEqual(["4 transcode: FAIL (900.0 s): the job did not finish within 15 minutes", "cleanup: canceled the job"]);
  });

  it("cancels the job when a poll fails", async () => {
    const fakes = smokeFakes({ jobs: [job("PROGRESSING"), sdkError("TooManyRequestsException", 429)] });
    const error = await failureOf(runMediaSmoke(fakes.deps));
    expect(error.message).toBe("4 transcode failed: TooManyRequestsException, HTTP 429");
    expect(cleanupLines(fakes.lines)).toEqual(["cleanup: canceled the job"]);
  });

  it("reports a cancel that fails by its name and status alone", async () => {
    const fakes = smokeFakes({ jobs: polls(91), cancels: [sdkError("AccessDeniedException", 403)] });
    const error = await failureOf(runMediaSmoke(fakes.deps));
    expect(cleanupLines(fakes.lines)).toEqual(["cleanup: could not cancel the job: AccessDeniedException, HTTP 403"]);
    expect(leaksIn([...fakes.lines, error.message])).toEqual([]);
  });
});

describe("pollJob", () => {
  function poller(replies: readonly unknown[]) {
    const mc = fakeMediaConvert({ GetJobCommand: replies });
    const sleeps: number[] = [];
    let clock = 0;
    const sleep = async (ms: number): Promise<void> => {
      sleeps.push(ms);
      clock += ms;
    };
    return { run: { mc: mc.client, now: () => clock, sleep }, sent: mc.sent, sleeps };
  }

  it("returns the first finished snapshot, 10 seconds after the poll before it", async () => {
    const { run, sleeps } = poller([job("SUBMITTED"), job("PROGRESSING"), job("COMPLETE")]);
    await expect(pollJob(run, JOB_ID)).resolves.toMatchObject({ jobId: JOB_ID, status: "COMPLETE" });
    expect(sleeps).toEqual([10_000, 10_000]);
  });

  it("returns an ERROR snapshot for the caller to report", async () => {
    const { run } = poller([job("ERROR", { ErrorCode: 1010 })]);
    await expect(pollJob(run, JOB_ID)).resolves.toMatchObject({ status: "ERROR", errorCode: 1010 });
  });

  it("gives up once 15 minutes have passed: 91 polls and 90 sleeps", async () => {
    const { run, sent, sleeps } = poller(Array.from({ length: 100 }, () => job("PROGRESSING")));
    const error = await failureOf(pollJob(run, JOB_ID));
    expect(error).toBeInstanceOf(SmokeFailure);
    expect(error.message).toBe("the job did not finish within 15 minutes");
    expect(sent).toHaveLength(91);
    expect(sleeps).toHaveLength(90);
  });
});

describe("planParts", () => {
  it("cuts the video into the rules' part size, with a shorter last part", () => {
    expect(planParts(VIDEO_BYTES, RULES)).toEqual([
      { partNumber: 1, offset: 0, length: 8 * MIB },
      { partNumber: 2, offset: 8 * MIB, length: 8 * MIB },
      { partNumber: 3, offset: 16 * MIB, length: 1234 },
    ]);
  });

  it("gives no empty part when the size is a whole number of parts", () => {
    expect(planParts(16 * MIB, RULES).map(({ length }) => length)).toEqual([8 * MIB, 8 * MIB]);
  });

  it("returns frozen slices", () => {
    const plan = planParts(VIDEO_BYTES, RULES);
    expect(Object.isFrozen(plan)).toBe(true);
    expect(plan.every((slice) => Object.isFrozen(slice))).toBe(true);
  });

  it.each([
    ["no bytes", 0, RULES],
    ["a size that is not whole", 1.5, RULES],
    ["more bytes than the cap", RULES.maxBytes + 1, RULES],
    ["more parts than the cap", 3 * 8 * MIB, { ...RULES, maxParts: 2 }],
  ])("refuses %s", (_label, size, rules) => {
    expect(thrownBy(() => planParts(size, rules))).toBeInstanceOf(SmokeFailure);
  });
});

describe("batchesOf", () => {
  it("groups items in order", () => {
    expect(batchesOf([1, 2, 3], 2)).toEqual([[1, 2], [3]]);
    expect(batchesOf([1, 2], 2)).toEqual([[1, 2]]);
    expect(batchesOf([], 2)).toEqual([]);
  });

  it.each([0, -1, 1.5])("refuses a batch size of %p", (size) => {
    expect(thrownBy(() => batchesOf([1], size))).toBeInstanceOf(SmokeFailure);
  });
});

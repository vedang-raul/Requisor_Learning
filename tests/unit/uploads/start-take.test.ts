// What "Use this take for the lesson" does (plan task 3.3a, decision 7): U6 m's question for a lesson that already
// has a video, then the start from the recorder tab's own uploads provider, as a recording, then the create's answer
// mapped to what the recorder draws. Nothing goes on once the recorder has closed. 3.3c refuses a take over either of
// the server's caps before the question and before anything starts. The steps are stand-ins that write down each
// call, so the order is checked as a list, as choose-video.test.ts does for a file.
import { startTake, takeOverCap, type Take, type TakeDeps } from "@/lib/uploads/start-take";
import type { CreateRefusal, StartJob, StartResult } from "@/lib/uploads/types";
import { openUploadsLines, tooBigLines, tooLongLines } from "@/lib/uploads/upload-words";

const LESSON = "intro-course-1764936000000";
const ASSET = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
const OTHER_ASSET = "8e7d6c5b-4a39-4281-9f0e-1d2c3b4a5968";
const ENDED_ASSET = "0b1c2d3e-4f50-4a61-8b72-c3d4e5f60718";
/** Takes named as the recorder names them (video-recorder.tsx's onstop): MP4 where the browser records it, else WebM. */
const MP4 = { file: new File([new Uint8Array(3000)], "pricing-bread-recording.mp4", { type: "video/mp4" }), seconds: 761 };
const WEBM = { file: new File([new Uint8Array(3000)], "lesson-recording.webm", { type: "video/webm" }), seconds: 42 };
const LESSONS = [
  { title: "Demand planning", courseTitle: "Supply chains" },
  { title: "Inventory basics", courseTitle: "Supply chains" },
  { title: "Course welcome", courseTitle: "Operations" },
];
/** The server's two caps as the dev account's settings give them: 16 GB and 30 minutes. */
const LIMITS = Object.freeze({ maxUploadBytes: 16 * 1024 ** 3, maxDurationSeconds: 1800 });

const refusal = (httpStatus: number, error: string, code: string | null = null, extra: Record<string, unknown> = {}): CreateRefusal =>
  ({ httpStatus, error, code, retryAfterMs: null, extra });

/** Stand-ins for every step, each writing down its call; the recorder is open until close() is called. */
function setUp(over: Partial<TakeDeps> = {}) {
  const calls: string[] = [];
  let open = true;
  const close = (): void => {
    open = false;
  };
  const askReplace = jest.fn(async (): Promise<boolean> => {
    calls.push("ask");
    return true;
  });
  const start = jest.fn(async (job: StartJob): Promise<StartResult> => {
    calls.push(`start ${job.source}`);
    return { ok: true, assetId: ASSET };
  });
  // trim added on purpose for the TK design's T11: null is a take the tutor didn't trim, which every older case presses.
  const deps: TakeDeps = { lessonId: LESSON, limits: LIMITS, askReplace: null, replaces: null, trim: null, isOpen: () => open, start, ...over };
  return { deps, calls, close, askReplace, start };
}

describe("using a take for the lesson", () => {
  it("asks U6 m first, and Keep the current video starts nothing", async () => {
    const asked = setUp();
    await expect(startTake(MP4, { ...asked.deps, askReplace: asked.askReplace })).resolves.toEqual({ kind: "started", assetId: ASSET });
    expect(asked.calls).toEqual(["ask", "start recording"]);
    const kept = setUp();
    kept.askReplace.mockImplementationOnce(async () => {
      kept.calls.push("ask");
      return false;
    });
    await expect(startTake(MP4, { ...kept.deps, askReplace: kept.askReplace })).resolves.toEqual({ kind: "kept" });
    expect(kept.calls).toEqual(["ask"]);
    // No question for a lesson with no video, or once a card has asked (R2's conflict card, the ended card's Try again).
    const plain = setUp();
    await expect(startTake(MP4, plain.deps)).resolves.toEqual({ kind: "started", assetId: ASSET });
    expect(plain.calls).toEqual(["start recording"]);
  });

  it("starts a recording for the lesson, with its container and the replaces it is given", async () => {
    for (const [take, container] of [[MP4, "mp4"], [WEBM, "webm"]] as const) {
      for (const replaces of [null, ENDED_ASSET]) {
        const run = setUp({ replaces });
        await startTake(take, run.deps);
        expect(run.start.mock.calls).toEqual([[{ lessonId: LESSON, file: take.file, container, source: "recording", replaces }]]);
      }
    }
    // The recorder names every take .mp4 or .webm, so a take naming no container can't happen; if it did, nothing starts
    // and nothing is asked.
    const odd = setUp();
    const take = { file: new File([new Uint8Array(10)], "take.bin", { type: "application/octet-stream" }), seconds: 5 };
    await expect(startTake(take, { ...odd.deps, askReplace: odd.askReplace })).resolves.toEqual({ kind: "start_failed", refusal: null });
    expect(odd.calls).toEqual([]);
  });

  it("maps the create's answer to started, the conflict card, U6 f's lines or the refusal", async () => {
    const answer = async (result: StartResult) => {
      const run = setUp();
      run.start.mockResolvedValueOnce(result);
      return startTake(WEBM, run.deps);
    };
    await expect(answer({ ok: true, assetId: ASSET })).resolves.toEqual({ kind: "started", assetId: ASSET });
    // R2's first card: another upload for the lesson waits, named by the 409's own extra.assetId (uploads/route.ts:89-94).
    const exists = refusal(409, "This lesson already has an upload waiting.", "upload_exists", { assetId: OTHER_ASSET, createdAt: "2026-12-05T10:42:00.000Z" });
    await expect(answer({ ok: false, refusal: exists })).resolves.toEqual({ kind: "conflict", otherAssetId: OTHER_ASSET });
    // A card needs an id Use this take can send: a missing, non-UUID or inherited one gives the red line, as does any other 409.
    const unusable: readonly CreateRefusal[] = [
      refusal(409, "Conflict", "upload_exists"),
      refusal(409, "Conflict", "upload_exists", { assetId: "not-a-uuid" }),
      refusal(409, "Conflict", "upload_exists", { assetId: 42 }),
      { ...exists, extra: Object.create({ assetId: OTHER_ASSET }) as Record<string, unknown> },
      refusal(409, "Conflict", "wrong_state", { assetId: OTHER_ASSET }),
    ];
    for (const given of unusable) await expect(answer({ ok: false, refusal: given })).resolves.toEqual({ kind: "start_failed", refusal: given });
    // U6 f's lines, from the lessons the route named; a list that names none gives the red line.
    const tooMany = refusal(409, "Too many uploads.", "too_many_uploads", { lessons: LESSONS });
    await expect(answer({ ok: false, refusal: tooMany })).resolves.toEqual({ kind: "too_many", lines: openUploadsLines(LESSONS) });
    const unnamed = refusal(409, "Too many uploads.", "too_many_uploads", { lessons: [] });
    await expect(answer({ ok: false, refusal: unnamed })).resolves.toEqual({ kind: "start_failed", refusal: unnamed });
    // Any other refusal, and a start the provider couldn't make at all.
    const off = refusal(503, "Lecture video is switched off.");
    await expect(answer({ ok: false, refusal: off })).resolves.toEqual({ kind: "start_failed", refusal: off });
    await expect(answer({ ok: false, refusal: null })).resolves.toEqual({ kind: "start_failed", refusal: null });
  });

  it("a recorder closed while it waits is told nothing", async () => {
    // Closed while U6 m is up: nothing starts.
    const asking = setUp();
    asking.askReplace.mockImplementationOnce(async () => {
      asking.calls.push("ask");
      asking.close();
      return true;
    });
    await expect(startTake(MP4, { ...asking.deps, askReplace: asking.askReplace })).resolves.toEqual({ kind: "closed" });
    expect(asking.calls).toEqual(["ask"]);
    // Closed while the create is out: a start that went through runs on in the provider, and the recorder is told nothing.
    for (const result of [{ ok: true, assetId: ASSET }, { ok: false, refusal: refusal(409, "Conflict", "upload_exists", { assetId: OTHER_ASSET }) }] as const) {
      const starting = setUp();
      starting.start.mockImplementationOnce(async () => {
        starting.close();
        return result;
      });
      await expect(startTake(MP4, starting.deps)).resolves.toEqual({ kind: "closed" });
    }
  });

  it("puts the take's trim on the start it makes, and no trim key at all for a take not trimmed (the TK design's T11)", async () => {
    // R2's trim of the mock's take (recorder-trim.html:396), and the start only, to the end of the take.
    for (const trim of [Object.freeze({ startMs: 4000, endMs: 751_000 }), Object.freeze({ startMs: 4000, endMs: null })]) {
      const trimmed = setUp({ trim });
      await expect(startTake(MP4, trimmed.deps)).resolves.toEqual({ kind: "started", assetId: ASSET });
      expect(trimmed.start.mock.calls).toEqual([[{ lessonId: LESSON, file: MP4.file, container: "mp4", source: "recording", replaces: null, trim }]]);
      expect(trimmed.start.mock.calls[0][0].trim).toBe(trim);
    }
    // Not trimmed: today's start exactly, with no trim key, so the run's complete sends today's body (D4).
    const whole = setUp({ replaces: ENDED_ASSET });
    await startTake(WEBM, whole.deps);
    expect(whole.start.mock.calls[0][0]).toStrictEqual({ lessonId: LESSON, file: WEBM.file, container: "webm", source: "recording", replaces: ENDED_ASSET });
  });

  it("a trim never lets a take over the length cap through: the whole take must be within it (D7, the owner's 11 Dec answer)", async () => {
    // 30 minutes and a second on the clock, trimmed to its first minute: refused before U6 m, as untrimmed, and nothing starts.
    const over = { file: MP4.file, seconds: 1801 };
    const trimmed = setUp({ trim: Object.freeze({ startMs: 0, endMs: 60_000 }) });
    await expect(startTake(over, { ...trimmed.deps, askReplace: trimmed.askReplace }))
      .resolves.toEqual({ kind: "over_cap", lines: tooLongLines(1801, LIMITS) });
    expect(trimmed.calls).toEqual([]);
  });

  it("a take over a cap is refused before U6 m and before anything starts", async () => {
    // Caps a few bytes long, so a take can be a byte over the size cap; the length cap is the dev account's 30 minutes.
    const caps = { maxUploadBytes: 3000, maxDurationSeconds: 1800 };
    const take = (bytes: number, seconds: number): Take => ({ file: new File([new Uint8Array(bytes)], "pricing-bread-recording.webm", { type: "video/webm" }), seconds });
    // Each press here would ask U6 m first, so a refusal that came after the question would show in the calls.
    const press = async (given: Take) => {
      const run = setUp({ limits: caps });
      const outcome = await startTake(given, { ...run.deps, askReplace: run.askReplace });
      return { outcome, calls: run.calls };
    };
    const STARTED = { outcome: { kind: "started", assetId: ASSET }, calls: ["ask", "start recording"] };
    // A byte over the size cap: U6 c's lines (C-R15), and nothing is asked or started. Exactly the cap goes on.
    await expect(press(take(3001, 60))).resolves.toEqual({ outcome: { kind: "over_cap", lines: tooBigLines(3001, caps) }, calls: [] });
    await expect(press(take(3000, 60))).resolves.toEqual(STARTED);
    // The take's own size, rounded up, not the cap's: 2 MiB and a byte reads 3 MB, where the cap reads 1 MB.
    const big = 2 * 1024 ** 2 + 1;
    expect(tooBigLines(big, caps)).not.toEqual(tooBigLines(caps.maxUploadBytes, caps));
    await expect(press(take(big, 60))).resolves.toEqual({ outcome: { kind: "over_cap", lines: tooBigLines(big, caps) }, calls: [] });
    // The length on the recorder's clock: half a second past the cap goes on, as the server allows; past that, U6 b's lines.
    await expect(press(take(3000, 1800.5))).resolves.toEqual(STARTED);
    await expect(press(take(3000, 1800.6))).resolves.toEqual({ outcome: { kind: "over_cap", lines: tooLongLines(1800.6, caps) }, calls: [] });
    // Over both, the size is told first, as the Upload tab checks a file.
    await expect(press(take(3001, 1801))).resolves.toEqual({ outcome: { kind: "over_cap", lines: tooBigLines(3001, caps) }, calls: [] });
    // An empty take, which onstop never makes, starts nothing and asks nothing, as a take naming no container.
    await expect(press({ file: new File([], "take.webm", { type: "video/webm" }), seconds: 0 })).resolves.toEqual({ outcome: { kind: "start_failed", refusal: null }, calls: [] });
  });

  // TK's fix (the spec review of 11 Dec): R1 opens no trim for a take the press will refuse over a cap, since a trim can't
  // rescue it (D7), so the trim reads the press's own check rather than a copy of it.
  it("takeOverCap is the press's own cap check: true exactly for a take the press refuses before asking or starting anything", async () => {
    const caps = { maxUploadBytes: 3000, maxDurationSeconds: 1800 };
    const take = (bytes: number, seconds: number): Take => ({ file: new File([new Uint8Array(bytes)], "pricing-bread-recording.webm", { type: "video/webm" }), seconds });
    const empty: Take = { file: new File([], "take.webm", { type: "video/webm" }), seconds: 4 };
    // Each cap's edge and a step past it, both caps at once, and the empty take, which onstop never makes.
    const takes = [take(3000, 60), take(3001, 60), take(3000, 1800.5), take(3000, 1800.6), take(3000, 1801), take(3001, 1801), empty];
    expect(takes.map((each) => takeOverCap(each, caps))).toEqual([false, true, false, true, true, true, true]);
    // The same answer as the press: refused before U6 m with nothing started, or asked and started.
    const refusedByPress = await Promise.all(takes.map(async (each) => {
      const run = setUp({ limits: caps });
      await startTake(each, { ...run.deps, askReplace: run.askReplace });
      return run.calls.length === 0;
    }));
    expect(refusedByPress).toEqual(takes.map((each) => takeOverCap(each, caps)));
  });
});

// The part uploader against what the upload routes really send (plan task 3.1). The refusals are
// built with the routes' own helpers, so a change to a helper's shape fails here rather than in a
// tutor's browser. The uploader's limits per call are pinned to the route's, and how long it keeps
// a part URL to what signPartUrls signs, which it must read as the parts route sends it.
// Presigning runs offline with made-up credentials. The mocks are those every test that loads
// upload-gate.ts needs (upload-step-gate.test.ts:6-8): it loads access.ts, which loads next-auth
// and auth.ts.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { REPORTS_PER_CALL, URL_FRESH_MS, URLS_PER_CALL } from "@/lib/media/part-uploader";
import { createS3Client } from "@/lib/media/s3-client";
import { readSignedParts, refusalOf, retryAfterMsOf } from "@/lib/media/upload-answers";
import { partPlan, signPartUrls } from "@/lib/media/uploads";
import { refusal } from "@/lib/server/media/route-gates";
import { replacedRefusal } from "@/lib/server/media/upload-gate";
import { MAX_REPORTS, MAX_WANTED, readStepBody } from "@/lib/server/media/upload-reports";
import { NO_SUCH_UPLOAD } from "@/lib/server/media/upload-steps";
import { rateLimitResponse } from "@/lib/server/rate-limit";
import { openTakeTrim, wireTrim } from "@/lib/video/take-trim-frame";
import { moveTrim } from "@/lib/video/trim-input";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { COMPLETED, reportOf, settle, start } from "./fixtures/part-uploader-run";
import { isolateAwsEnvironment, TEST_CREDENTIALS } from "./fixtures/s3";
import { RULES, UPLOAD } from "./fixtures/uploads";

isolateAwsEnvironment();

/** What the uploader makes of a route's refusal, read as it reads one: the status and the JSON body. */
const readRefusal = async (response: Response): Promise<unknown> => refusalOf(response.status, await response.json());
const plain = (reason: string): unknown => ({ reason, rejectReason: null });

describe("the part uploader and the upload routes", () => {
  it("reads the refusals the routes build with their own helpers, and the Retry-After of the app's 429", async () => {
    // As parts/route.ts:57, 67 and 75, complete/route.ts:144, and upload-gate.ts:113, 117 and 148 build them.
    const answers: readonly (readonly [Response, unknown])[] = [
      [replacedRefusal(), plain("replaced")],
      [refusal(409, "This upload was started 3 days ago or more. Start it again.", { code: "expired" }), plain("expired")],
      [refusal(409, "This upload is no longer taking parts.", { code: "wrong_state" }), plain("wrong_state")],
      [refusal(409, "This upload is no longer in storage. Start it again.", { code: "upload_gone" }), plain("upload_gone")],
      [refusal(409, "The upload broke the upload rules and was stopped.", { code: "rejected", reason: "part_too_large" }),
        { reason: "rejected", rejectReason: "part_too_large" }],
      [refusal(403, "You can no longer upload for this lesson."), plain("forbidden")],
      [refusal(404, NO_SUCH_UPLOAD), plain("not_found")],
      // The routes' own mistakes, and a code these two routes never send, stop the run as unexpected.
      [refusal(400, "A part report doesn't match the upload's parts."), plain("unexpected")],
      [refusal(413, "The request is too large."), plain("unexpected")],
      [refusal(409, "This video is live on a lesson and can't be cancelled.", { code: "live" }), plain("unexpected")],
    ];
    for (const [response, read] of answers) expect(await readRefusal(response)).toEqual(read);
    // The parts and complete routes' 429 (route-gates.ts:153): the wait rounds up to whole seconds.
    const limited = rateLimitResponse(42_500, { json: true });
    expect(limited.status).toBe(429);
    expect(retryAfterMsOf(limited.headers.get("Retry-After"))).toBe(43_000);
  });

  it("pins the uploader's limits per call to the route's, URL_FRESH_MS below a signed part URL's lifetime, and reads a signed part", async () => {
    expect([REPORTS_PER_CALL, URLS_PER_CALL]).toEqual([MAX_REPORTS, MAX_WANTED]);
    // PART_URL_SECONDS (uploads.ts:82) isn't exported, so this signs a part and reads its lifetime.
    const s3 = createS3Client(TEST_MEDIA_CONFIG, { credentials: TEST_CREDENTIALS });
    const plan = partPlan(RULES.partSize, RULES);
    const [signed] = await signPartUrls(TEST_MEDIA_CONFIG, s3, UPLOAD, plan, RULES);
    const lifetimeSeconds = Number(new URL(signed.url).searchParams.get("X-Amz-Expires"));
    expect(lifetimeSeconds).toBeGreaterThan(0);
    expect(URL_FRESH_MS).toBeLessThan(lifetimeSeconds * 1000);
    // The parts route sends signPartUrls' own objects (parts/route.ts:82), and the uploader takes
    // them as they come.
    expect(readSignedParts({ parts: [signed] }, plan)).toEqual([signed]);
  });

  it("sends complete a body the route reads as its reports and the recorder's trim (the TK design's T11)", async () => {
    // R2's trim of the mock's take (recorder-trim.html:396), made by the recorder's own moves and wired as the press does.
    const opened = openTakeTrim(761, 1800);
    const trim = opened === null ? null : wireTrim(moveTrim(moveTrim(opened, "start", 4), "end", 751), 1800);
    expect(trim).toEqual({ startMs: 4000, endMs: 751_000 });
    jest.useFakeTimers();
    try {
      const run = start({ parts: 2, completeFields: { trim } });
      await settle();
      expect(run.outcome()).toEqual(COMPLETED);
      const [sent] = run.router.of("complete");
      expect(readStepBody(JSON.parse(String(sent.init.body)), "complete"))
        .toEqual({ ok: true, body: { reports: run.transport.puts.map(reportOf), want: [], trim } });
    } finally {
      jest.useRealTimers();
    }
  });
});

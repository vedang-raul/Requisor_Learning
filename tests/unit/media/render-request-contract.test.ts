// The renders route's answers, as the server's own helpers build them, read by the client (plan task 3.2d2;
// E1's client tests 12 to 14): each refusal refusal() builds, the session check's 401 and 403, the limiter's
// 429 and the retry's two 200s as renders/route.ts:59-60 writes them. The four 409 codes are typed as both
// the server's RefusalCode and the client's RenderRefusal, so tsc fails if either side renames one. The route
// itself answers {} on a live video and on a video no lesson waits for, on renders-route.test.ts's fake
// database: E1's server piece 3 makes the live video's answer not_retryable rather than edit_not_available;
// both read here as a code that has the status read again, and that piece re-runs this file. The
// route's daily limit of new versions (E2a) is read as version_limit, for an edit and for Try again,
// and for the body requestRender sends with the editor's state (PTb), which the route takes.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));

import { getServerSession } from "next-auth/next";
import { POST } from "@/app/api/media/assets/[assetId]/renders/route";
import { RENDER_CONFLICTS, requestRender, type RenderOutcome, type RenderRefusal } from "@/lib/media/render-request";
import type { FetchFn } from "@/lib/media/upload-answers";
import { requireAccess } from "@/lib/server/access";
import { RENDER_ERROR_MESSAGES } from "@/lib/server/media/repository";
import { NO_STORE, refusal, type RefusalCode, type RefusalStatus } from "@/lib/server/media/route-gates";
import { rateLimitResponse } from "@/lib/server/rate-limit";
import { owner } from "./fixtures/authorization";
import { captureConsole, signIn, useRouteEnvironment } from "./fixtures/playback";
import { ASSET, RENDER, resetPool } from "./fixtures/repository";
import { isolateAwsEnvironment } from "./fixtures/s3";
import { restoreSettingsVariables } from "./fixtures/settings";
import { renderState } from "./fixtures/upload-renders";
import { assetState, liveFor, paramsOf, rendersRequest, startState, useWorld, type WorldState } from "./fixtures/upload-routes";
import { E1_STATE } from "../video/fixtures/editor-frames";

isolateAwsEnvironment();

const PATH = "/api/media/assets/3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607/renders/";
const NOT_YOURS = { user: { id: "60", email: "person60@example.edu", role: "employee", superAdmin: false, universityId: 1, pending: false } };

/** What the client makes of a server's answer, read through the one call it makes. */
const read = (response: Response): Promise<RenderOutcome> => requestRender(PATH, {}, new AbortController().signal, async () => response);

/** requireAccess's refusal for the session the stand-in gives. */
async function accessRefusal(session: unknown): Promise<Response> {
  (getServerSession as jest.Mock).mockResolvedValue(session);
  const access = await requireAccess("tutor");
  if (!(access instanceof Response)) throw new Error("requireAccess let the request through");
  return access;
}

describe("the client against the renders route's own answers", () => {
  it("reads each refusal refusal() builds, the four 409 codes, and requireAccess's 401 and 403", async () => {
    const statuses: ReadonlyArray<readonly [RefusalStatus, RenderRefusal]> = [[400, "invalid"], [403, "forbidden"], [404, "not_found"], [413, "too_large"], [503, "off"]];
    for (const [status, reason] of statuses) {
      await expect(read(refusal(status, "Refused."))).resolves.toEqual({ kind: "refused", reason, httpStatus: status });
    }
    const codes: ReadonlyArray<RefusalCode & RenderRefusal> = ["render_in_progress", "not_pending", "edit_not_available", "not_retryable"];
    for (const code of codes) {
      await expect(read(refusal(409, "Refused.", { code }))).resolves.toEqual({ kind: "refused", reason: code, httpStatus: 409 });
    }
    // A code the other media routes send is no answer of this route's.
    await expect(read(refusal(409, "Refused.", { code: "upload_exists" }))).resolves.toEqual({ kind: "refused", reason: "unexpected", httpStatus: 409 });
    await expect(read(await accessRefusal(null))).resolves.toEqual({ kind: "refused", reason: "signed_out", httpStatus: 401 });
    await expect(read(await accessRefusal(NOT_YOURS))).resolves.toEqual({ kind: "refused", reason: "forbidden", httpStatus: 403 });
  });

  it("reads the limiter's 429 with its wait", async () => {
    await expect(read(rateLimitResponse(42_500, { json: true }))).resolves.toEqual({ kind: "rate_limited", retryAfterMs: 43_000 });
  });

  it("reads the retry's 200 answers, written as the route writes them", async () => {
    const processing = Response.json({ status: "processing" }, { headers: { "Cache-Control": NO_STORE } });
    const failed = Response.json({ status: "failed", error: RENDER_ERROR_MESSAGES.create_job_failed }, { headers: { "Cache-Control": NO_STORE } });
    await expect(Promise.all([read(processing), read(failed)])).resolves.toEqual([{ kind: "started" }, { kind: "failed" }]);
  });
});

describe("the client against the renders route itself", () => {
  restoreSettingsVariables();
  useRouteEnvironment();
  captureConsole();
  beforeEach(() => {
    resetPool();
    signIn(owner);
  });

  it("reads {} on a live video, and on a video no lesson waits for, as codes that have the status read again", async () => {
    // The live video's code is edit_not_available today and not_retryable once E1's server piece 3 lands: either is read.
    const answers: ReadonlyArray<readonly [label: string, state: WorldState, codes: readonly RenderRefusal[]]> = [
      ["a live video", startState({ assets: [assetState(ASSET, "ready")], links: [liveFor(ASSET)] }), ["edit_not_available", "not_retryable"]],
      ["a video no lesson waits for", startState({ assets: [assetState(ASSET, "failed")] }), ["not_pending"]],
    ];
    for (const [label, state, codes] of answers) {
      useWorld(state);
      const outcome = await read(await POST(rendersRequest(ASSET), paramsOf(ASSET)));
      expect([label, codes.map((reason) => ({ kind: "refused", reason, httpStatus: 409 }))]).toEqual([label, expect.arrayContaining([outcome])]);
      expect([label, codes.filter((code) => !RENDER_CONFLICTS.includes(code))]).toEqual([label, []]);
    }
  });

  const kept = [{ startMs: 0, endMs: 61_500 }];

  /** A live video at the daily limit: a complete first transcode made two days ago, then ten new versions that failed, aged 22 down to 4 hours. */
  function useDailyLimitWorld(): void {
    const HOUR_MS = 3_600_000;
    const wrapped = Buffer.alloc(45, 7);
    const first = renderState(RENDER, ASSET, wrapped, { status: "complete", durationMs: 600_000, ageMs: 48 * HOUR_MS });
    const versions = [22, 20, 18, 16, 14, 12, 10, 8, 6, 4].map((hours, index) =>
      renderState(`${String(index).padStart(8, "0")}-0000-4000-8000-000000000000`, ASSET, wrapped, {
        kind: "edit", status: "error", edit: { kept }, ageMs: hours * HOUR_MS,
      }));
    useWorld(startState({
      assets: [assetState(ASSET, "ready", { uploadId: null, currentRenderId: RENDER })], links: [liveFor(ASSET)], renders: [first, ...versions],
    }));
  }

  it("reads the route's own daily limit as version_limit with its wait, for an edit and for Try again", async () => {
    useDailyLimitWorld();
    const edit = await read(await POST(rendersRequest(ASSET, { kept }), paramsOf(ASSET)));
    const again = await read(await POST(rendersRequest(ASSET), paramsOf(ASSET)));
    expect([edit, again]).toEqual([{ kind: "version_limit", retryAfterMs: 7_200_000 }, { kind: "version_limit", retryAfterMs: 7_200_000 }]);
  });

  // The daily limit is read inside the transaction, after every check of the body, so reaching it
  // shows the route took the body the client sent.
  it("RC1 the route takes the body requestRender sends with the editor's state", async () => {
    useDailyLimitWorld();
    const fetchFn: FetchFn = async (_url, init) => POST(rendersRequest(ASSET, JSON.parse(String(init.body))), paramsOf(ASSET));
    const outcome = await requestRender(PATH, { kept, editor: E1_STATE }, new AbortController().signal, fetchFn);
    expect(outcome).toEqual({ kind: "version_limit", retryAfterMs: 7_200_000 });
  });
});

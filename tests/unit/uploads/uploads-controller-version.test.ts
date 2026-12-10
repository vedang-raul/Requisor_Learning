// A new version of a lesson's live video, in the uploads controller (plan task E2d). Try again on a live video's
// failed version, and Make the new version, are one POST each to the asset's renders route; a version that started
// is followed until a read sent since shows none being made, watched or not (uploads-store-versions.test.ts pins
// that rule). Every lesson read answers the status the test shows, through the real status reader, so each live part
// holds all eleven fields. The stand-ins are the controller tests' own, shared through fixtures/controller.ts, and
// the clock is Jest's.
import { join } from "node:path";
import { renderAnswerOf, type EditRequestBody } from "@/lib/media/render-request";
import type { CaptionFile, LessonStatus, LiveVideo, NewVersion, UploadsController } from "@/lib/uploads/types";
import { READ_LIMIT_MS } from "@/lib/uploads/uploads-controller";
import { POLL_MS } from "@/lib/uploads/uploads-store";
import { loadsFrom, SRC } from "../media/fixtures/module-graph";
import { ASSET, LESSON, LESSON_PATH, T, settle, setUp, type Answer } from "./fixtures/controller";

const RENDERS_PATH = `/api/media/assets/${ASSET}/renders/`;
const STARTED = (): Response => Response.json({ status: "processing" });
const COULD_NOT_START = (): Response => Response.json({ status: "failed", error: "The video couldn't be sent for processing. Try again." });
const ENGLISH: CaptionFile = { language: "en", label: "English", cueCount: 812, updatedAt: "2026-12-04T11:00:00.000Z", revision: "0123456789abcdef", source: "upload" };
/** An edit's kept parts: three spans of the 10:02 video. */
const BODY: EditRequestBody = { kept: [{ startMs: 4_000, endMs: 192_000 }, { startMs: 245_000, endMs: 520_000 }, { startMs: 545_000, endMs: 751_000 }] };

/** The lesson's live video, ready with no new version: 10:02, the frame's own length. */
const LIVE: LiveVideo = {
  status: "ready", source: "file", fileName: "lecture.mp4", durationMs: 602_000, assetId: ASSET, newVersion: null, edited: false, canEdit: true,
  captions: null, captionLengthMs: null, canChangeCaptions: null, autoCaptions: null,
};
/** A new version keeping 9:37, asked for a second after noon. */
const version = (renderStatus: NewVersion["renderStatus"]): NewVersion => ({ renderStatus, keptMs: 577_000, createdAt: "2026-12-04T12:00:01.000Z" });
const statusOf = (live: LiveVideo | null): LessonStatus => ({ lesson: { title: "Week 1", courseTitle: "Intro" }, live, pending: null });
const making = (renderStatus: NewVersion["renderStatus"] = "submitted"): LessonStatus => statusOf({ ...LIVE, newVersion: version(renderStatus) });
/** The video once its new version is live: an edit, at the new length, its captions listed for the edit's render with no length. */
const nowLive = (): LessonStatus =>
  statusOf({ ...LIVE, durationMs: 577_000, edited: true, captions: [ENGLISH], captionLengthMs: null, canChangeCaptions: true });

/** A controller whose lesson reads answer the status shown, first the one given; the renders route answers as given. */
function setUpShowing(first: LessonStatus, renders: () => Answer) {
  const view = { shown: first };
  const made = setUp({ answer: (url: string): Answer => (url === RENDERS_PATH ? renders() : Response.json(view.shown)) });
  const show = (status: LessonStatus): void => {
    view.shown = status;
  };
  return { ...made, show };
}

type Shown = ReturnType<typeof setUpShowing>;

/** The lesson is read while the wizard shows it, then the wizard closes, and a second passes. */
async function readOnceThenClose(controller: UploadsController): Promise<void> {
  const unwatch = controller.watchLesson(LESSON);
  await settle();
  unwatch();
  await jest.advanceTimersByTimeAsync(1000);
}

/** The lesson is watched and read, and a second passes. */
async function watchAndRead(controller: UploadsController): Promise<void> {
  controller.watchLesson(LESSON);
  await settle();
  await jest.advanceTimersByTimeAsync(1000);
}

/**
 * After a version started at T + 1000 with nothing watching: the lesson is read at once and every 5 seconds while
 * the version is made, until a read since shows it live, which keeps the length from before; then nothing reads it.
 */
async function followedToLive({ controller, net, show }: Shown): Promise<void> {
  const followed = { [ASSET]: { lessonId: LESSON, requestedAt: T + 1000 } };
  expect(controller.getSnapshot().renders).toEqual(followed);
  await settle();
  expect(net.urls()).toEqual([LESSON_PATH, RENDERS_PATH, LESSON_PATH]);
  await jest.advanceTimersByTimeAsync(POLL_MS);
  expect([net.urls().length, controller.getSnapshot().renders]).toEqual([4, followed]);
  show(nowLive());
  await jest.advanceTimersByTimeAsync(POLL_MS);
  expect([net.urls().length, controller.getSnapshot().renders]).toEqual([5, {}]);
  expect(controller.getSnapshot().lessons[LESSON])
    .toEqual({ status: nowLive(), sentAt: T + 11_000, nextReadAt: T + 16_000, missing: false, wentLive: { beforeMs: 602_000 } });
  await jest.advanceTimersByTimeAsync(60_000);
  expect([net.urls().length, jest.getTimerCount()]).toEqual([5, 0]);
}

beforeEach(() => {
  jest.useFakeTimers({ now: T });
});

afterEach(() => {
  jest.useRealTimers();
});

describe("a new version in the uploads controller (plan task E2d)", () => {
  it("Try again on a live video's failed version is followed until a read since shows it live", async () => {
    const shown = setUpShowing(making("error"), STARTED);
    await readOnceThenClose(shown.controller);
    shown.show(making("queued"));
    await expect(shown.controller.retryRender(ASSET, LESSON)).resolves.toEqual({ kind: "started" });
    expect(shown.net.calls[1].init.body).toBe("{}");
    await followedToLive(shown);
    shown.controller.dispose();
  });

  it("makeVersion posts the kept parts to the asset's renders route and follows the version that started", async () => {
    const shown = setUpShowing(statusOf(LIVE), STARTED);
    await readOnceThenClose(shown.controller);
    shown.show(making("queued"));
    await expect(shown.controller.makeVersion(ASSET, LESSON, BODY)).resolves.toEqual({ kind: "started" });
    // One POST of the kept parts as JSON, on a signal of its own, with no uploader loaded for it.
    const post = shown.net.calls[1];
    expect([post.url, post.init.method, post.init.body, post.init.headers])
      .toEqual([RENDERS_PATH, "POST", JSON.stringify(BODY), { "Content-Type": "application/json" }]);
    expect([post.init.signal === shown.net.calls[0].init.signal, post.init.signal?.aborted, shown.loadRunner.mock.calls.length]).toEqual([false, false, 0]);
    await followedToLive(shown);
    shown.controller.dispose();
  });

  it("a version that failed ends the follow, and no length is kept", async () => {
    const { controller, net, show } = setUpShowing(statusOf(LIVE), STARTED);
    await readOnceThenClose(controller);
    show(making("error"));
    await expect(controller.makeVersion(ASSET, LESSON, BODY)).resolves.toEqual({ kind: "started" });
    await settle();
    const entry = controller.getSnapshot().lessons[LESSON];
    expect([net.urls().length, controller.getSnapshot().renders, Object.hasOwn(entry, "wentLive"), jest.getTimerCount()]).toEqual([3, {}, false, 0]);
    controller.dispose();
  });

  it("a version whose job could not start has the lesson read at once, and nothing is followed", async () => {
    // The route has left a failed version behind, so the box shows it from this read, before the next poll.
    const watching = setUpShowing(statusOf(LIVE), COULD_NOT_START);
    await watchAndRead(watching.controller);
    watching.show(making("error"));
    await expect(watching.controller.makeVersion(ASSET, LESSON, BODY)).resolves.toEqual({ kind: "failed" });
    await settle();
    expect([watching.net.urls(), watching.controller.getSnapshot().renders]).toEqual([[LESSON_PATH, RENDERS_PATH, LESSON_PATH], {}]);
    watching.controller.dispose();
    // With the wizard closed, nothing reads the lesson for it.
    const closed = setUpShowing(statusOf(LIVE), COULD_NOT_START);
    await readOnceThenClose(closed.controller);
    await expect(closed.controller.makeVersion(ASSET, LESSON, BODY)).resolves.toEqual({ kind: "failed" });
    await settle();
    expect([closed.net.urls(), closed.controller.getSnapshot().renders, jest.getTimerCount()]).toEqual([[LESSON_PATH, RENDERS_PATH], {}, 0]);
    closed.controller.dispose();
  });

  it("the answers that mean the video has moved on read the lesson at once; every other answer goes back as it came", async () => {
    for (const code of ["not_pending", "render_in_progress", "not_retryable", "edit_not_available"] as const) {
      const { controller, net } = setUpShowing(statusOf(LIVE), () => Response.json({ error: "Refused.", code }, { status: 409 }));
      await watchAndRead(controller);
      await expect(controller.makeVersion(ASSET, LESSON, BODY)).resolves.toEqual({ kind: "refused", reason: code, httpStatus: 409 });
      await settle();
      expect([code, net.urls(), controller.getSnapshot().renders]).toEqual([code, [LESSON_PATH, RENDERS_PATH, LESSON_PATH], {}]);
      controller.dispose();
    }
    // The renders route's daily limit of new versions, as E2a sends it: only its code is read.
    const daily = { error: "This video has had 10 new versions in the last 24 hours.", code: "version_limit" };
    const refusal = (status: number) => (): Response => Response.json({ error: "Refused." }, { status });
    const others: ReadonlyArray<readonly [label: string, answer: () => Answer, outcome: unknown]> = [
      ["400", refusal(400), { kind: "refused", reason: "invalid", httpStatus: 400 }],
      ["401", refusal(401), { kind: "refused", reason: "signed_out", httpStatus: 401 }],
      ["403", refusal(403), { kind: "refused", reason: "forbidden", httpStatus: 403 }],
      ["404", refusal(404), { kind: "refused", reason: "not_found", httpStatus: 404 }],
      ["413", refusal(413), { kind: "refused", reason: "too_large", httpStatus: 413 }],
      ["500", refusal(500), { kind: "refused", reason: "unexpected", httpStatus: 500 }],
      ["503", refusal(503), { kind: "refused", reason: "off", httpStatus: 503 }],
      ["429", () => Response.json({ error: "Too many requests." }, { status: 429, headers: { "Retry-After": "30" } }), { kind: "rate_limited", retryAfterMs: 30_000 }],
      ["the daily limit", () => Response.json(daily, { status: 429, headers: { "Retry-After": "3600" } }), renderAnswerOf(429, daily, "3600")],
      ["no answer", () => new TypeError("Failed to fetch"), { kind: "offline" }],
    ];
    for (const [label, answer, outcome] of others) {
      const { controller, net } = setUpShowing(statusOf(LIVE), answer);
      await watchAndRead(controller);
      await expect(controller.makeVersion(ASSET, LESSON, BODY)).resolves.toEqual(outcome);
      await settle();
      expect([label, net.urls(), controller.getSnapshot().renders]).toEqual([label, [LESSON_PATH, RENDERS_PATH], {}]);
      await jest.advanceTimersByTimeAsync(POLL_MS - 1000);
      expect([label, net.urls()]).toEqual([label, [LESSON_PATH, RENDERS_PATH, LESSON_PATH]]);
      controller.dispose();
    }
    // makeVersion checks nothing in the body: one the route refuses is sent as given, and the route's 400 comes back.
    const sentAsGiven = setUpShowing(statusOf(LIVE), refusal(400));
    await expect(sentAsGiven.controller.makeVersion(ASSET, LESSON, { kept: [] })).resolves.toEqual({ kind: "refused", reason: "invalid", httpStatus: 400 });
    expect(sentAsGiven.net.calls.map((call) => [call.url, call.init.body])).toEqual([[RENDERS_PATH, JSON.stringify({ kept: [] })]]);
    sentAsGiven.controller.dispose();
  });

  it("gives up on a version not answered within 20 seconds, as no answer", async () => {
    const { controller, net } = setUpShowing(statusOf(LIVE), () => null);
    const outcome = controller.makeVersion(ASSET, LESSON, BODY);
    await settle();
    const [post] = net.calls;
    await jest.advanceTimersByTimeAsync(READ_LIMIT_MS - 1);
    expect([post.url, post.init.signal?.aborted]).toEqual([RENDERS_PATH, false]);
    await jest.advanceTimersByTimeAsync(1);
    // The limit, not a dispose, cut it off, so the editor hears no answer came; nothing is followed or read.
    await expect(outcome).resolves.toEqual({ kind: "offline" });
    expect([post.init.signal?.aborted, controller.getSnapshot().renders, net.urls(), jest.getTimerCount()]).toEqual([true, {}, [RENDERS_PATH], 0]);
    controller.dispose();
  });

  it("a disposed controller or a bad id sends nothing", async () => {
    const { controller, net } = setUp();
    controller.dispose();
    await expect(controller.makeVersion(ASSET, LESSON, BODY)).resolves.toEqual({ kind: "aborted" });
    expect(net.calls).toEqual([]);
    // Nor does a bad id: an asset id that isn't a canonical UUID, or a lesson id the status path refuses.
    const live = setUp();
    for (const [assetId, lessonId] of [["not-a-uuid", LESSON], [ASSET.toUpperCase(), LESSON], [ASSET, ""], [ASSET, ".."]] as const) {
      await expect(live.controller.makeVersion(assetId, lessonId, BODY)).resolves.toEqual({ kind: "aborted" });
    }
    expect([live.net.calls, live.controller.getSnapshot().renders]).toEqual([[], {}]);
    live.controller.dispose();
    // A dispose while the POST is out aborts it, and its answer changes nothing and tells no one.
    const held = setUpShowing(statusOf(LIVE), () => null);
    const listener = jest.fn();
    held.controller.subscribe(listener);
    const outcome = held.controller.makeVersion(ASSET, LESSON, BODY);
    await settle();
    const [post] = held.net.calls;
    held.controller.dispose();
    expect(post.init.signal?.aborted).toBe(true);
    await expect(outcome).resolves.toEqual({ kind: "aborted" });
    await settle();
    expect([listener.mock.calls.length, held.controller.getSnapshot().renders, jest.getTimerCount()]).toEqual([0, {}, 0]);
  });
});

describe("what Make the new version loads (plan task E2d)", () => {
  it("the controller never loads the span rules: makeVersion checks nothing in its body, so clips.ts stays out of every member's shell chunk", () => {
    const { files } = loadsFrom(join(SRC, "lib", "uploads", "uploads-controller.ts"));
    // The walk reaches the renders route's client, which names clips.ts for a type alone.
    expect(files).toContain(join(SRC, "lib", "media", "render-request.ts"));
    expect(files).not.toContain(join(SRC, "lib", "media", "clips.ts"));
  });
});

// Try again on a failed video, in the uploads controller (plan task 3.2d2): it posts {} to the asset's renders
// route, then follows the lesson until a read sent since the request shows the render settled, watched or not
// (uploads-store.test.ts pins that rule). The four answers that leave the status to say what happened have the
// lesson read at once; every other answer goes back to the wizard, which words it. The stand-ins are the
// controller tests' own, shared through fixtures/controller.ts, and the clock is Jest's.
import type { PendingUpload } from "@/lib/uploads/types";
import { READ_LIMIT_MS } from "@/lib/uploads/uploads-controller";
import { POLL_MS } from "@/lib/uploads/uploads-store";
import { ASSET, LESSON, LESSON_PATH, PENDING, T, settle, setUp, statusWith, type Answer } from "./fixtures/controller";

const RENDERS_PATH = `/api/media/assets/${ASSET}/renders/`;
// U6 g: the lesson's pending upload, failed to process.
const FAILED: PendingUpload = { ...PENDING, status: "failed", renderStatus: "error", error: "The video couldn't be sent for processing. Try again." };

/** The renders route answers as given; every lesson read shows the failed upload. */
const rendersAnswer = (answer: () => Answer) => (url: string): Answer => (url === RENDERS_PATH ? answer() : Response.json(statusWith(FAILED)));

beforeEach(() => {
  jest.useFakeTimers({ now: T });
});

afterEach(() => {
  jest.useRealTimers();
});

describe("Try again in the uploads controller", () => {
  it("Try again posts {} and follows", async () => {
    let shown: PendingUpload | null = FAILED;
    const answer = (url: string): Answer => (url === RENDERS_PATH ? Response.json({ status: "processing" }) : Response.json(statusWith(shown)));
    const { controller, net, loadRunner } = setUp({ answer });
    // U6 g's lesson is read while the wizard shows it, then the wizard closes.
    const unwatch = controller.watchLesson(LESSON);
    await settle();
    unwatch();
    await jest.advanceTimersByTimeAsync(1000);
    shown = { ...PENDING, status: "processing" };
    await expect(controller.retryRender(ASSET, LESSON)).resolves.toEqual({ kind: "started" });
    // One POST of {} as JSON, on a signal of its own, with no uploader loaded for it.
    const post = net.calls[1];
    expect([post.url, post.init.method, post.init.body, post.init.headers]).toEqual([RENDERS_PATH, "POST", "{}", { "Content-Type": "application/json" }]);
    expect([post.init.signal === net.calls[0].init.signal, post.init.signal?.aborted, loadRunner.mock.calls.length]).toEqual([false, false, 0]);
    // The render is followed from the answer, and the lesson read at once, though no one watches it...
    expect(controller.getSnapshot().renders).toEqual({ [ASSET]: { lessonId: LESSON, requestedAt: T + 1000 } });
    await settle();
    expect(net.urls()).toEqual([LESSON_PATH, RENDERS_PATH, LESSON_PATH]);
    // ... and every 5 seconds while it processes...
    await jest.advanceTimersByTimeAsync(POLL_MS);
    expect(net.urls()).toHaveLength(4);
    // ... until a read sent since shows it settled: here ready, so the lesson has no pending upload.
    shown = null;
    await jest.advanceTimersByTimeAsync(POLL_MS);
    expect([net.urls().length, controller.getSnapshot().renders]).toEqual([5, {}]);
    await jest.advanceTimersByTimeAsync(60_000);
    expect([net.urls().length, jest.getTimerCount()]).toEqual([5, 0]);
    controller.dispose();
  });

  it("follows the render from the answer, so a read sent while Try again was out never ends the follow", async () => {
    // Such a read may still show the video failed, from before the route moved it on. Followed from the send, its answer
    // would end the follow at once, and U6 g would come back while the render runs.
    let holding = false;
    const { controller, net } = setUp({ answer: (url) => (url === RENDERS_PATH || holding ? null : Response.json(statusWith(FAILED))) });
    controller.watchLesson(LESSON);
    await settle();
    await jest.advanceTimersByTimeAsync(1000);
    holding = true;
    const outcome = controller.retryRender(ASSET, LESSON);
    await settle();
    // The lesson's next read goes while the POST is out, and its answer waits too.
    await jest.advanceTimersByTimeAsync(POLL_MS - 1000);
    expect(net.urls()).toEqual([LESSON_PATH, RENDERS_PATH, LESSON_PATH]);
    // The POST answers a second later: the render started, and is followed from then.
    await jest.advanceTimersByTimeAsync(1000);
    net.held[0](Response.json({ status: "processing" }));
    await expect(outcome).resolves.toEqual({ kind: "started" });
    const followed = { [ASSET]: { lessonId: LESSON, requestedAt: T + POLL_MS + 1000 } };
    expect(controller.getSnapshot().renders).toEqual(followed);
    // The read sent before that answer shows the video failed: the render is still followed.
    net.held[1](Response.json(statusWith(FAILED)));
    await settle();
    expect([controller.getSnapshot().lessons[LESSON].sentAt, controller.getSnapshot().renders]).toEqual([T + POLL_MS, followed]);
    controller.dispose();
  });

  it("its refusals read again", async () => {
    // The four answers that mean the status already moved on: the lesson is read at once, before its next poll.
    for (const code of ["not_pending", "render_in_progress", "not_retryable", "edit_not_available"] as const) {
      const { controller, net } = setUp({ answer: rendersAnswer(() => Response.json({ error: "Refused.", code }, { status: 409 })) });
      controller.watchLesson(LESSON);
      await settle();
      await jest.advanceTimersByTimeAsync(1000);
      await expect(controller.retryRender(ASSET, LESSON)).resolves.toEqual({ kind: "refused", reason: code, httpStatus: 409 });
      await settle();
      expect([code, net.urls(), controller.getSnapshot().renders]).toEqual([code, [LESSON_PATH, RENDERS_PATH, LESSON_PATH], {}]);
      controller.dispose();
    }
    // Any other answer leaves the reads as they were, for the wizard to word: a refusal, a 429, a fault on the
    // server, no answer, or a job the route couldn't start.
    const others: ReadonlyArray<readonly [label: string, answer: () => Answer, outcome: unknown]> = [
      ["403", () => Response.json({ error: "You can no longer upload for this lesson." }, { status: 403 }), { kind: "refused", reason: "forbidden", httpStatus: 403 }],
      ["401", () => Response.json({ error: "Unauthorized" }, { status: 401 }), { kind: "refused", reason: "signed_out", httpStatus: 401 }],
      ["429", () => Response.json({ error: "Too many requests." }, { status: 429, headers: { "Retry-After": "30" } }), { kind: "rate_limited", retryAfterMs: 30_000 }],
      ["500", () => Response.json({ error: "Lecture video is not available right now." }, { status: 500 }), { kind: "refused", reason: "unexpected", httpStatus: 500 }],
      ["no answer", () => new TypeError("Failed to fetch"), { kind: "offline" }],
      ["200 failed", () => Response.json({ status: "failed", error: "The video couldn't be sent for processing. Try again." }), { kind: "failed" }],
    ];
    for (const [label, answer, outcome] of others) {
      const { controller, net } = setUp({ answer: rendersAnswer(answer) });
      controller.watchLesson(LESSON);
      await settle();
      await jest.advanceTimersByTimeAsync(1000);
      await expect(controller.retryRender(ASSET, LESSON)).resolves.toEqual(outcome);
      await settle();
      expect([label, net.urls(), controller.getSnapshot().renders]).toEqual([label, [LESSON_PATH, RENDERS_PATH], {}]);
      await jest.advanceTimersByTimeAsync(POLL_MS - 1000);
      expect([label, net.urls()]).toEqual([label, [LESSON_PATH, RENDERS_PATH, LESSON_PATH]]);
      controller.dispose();
    }
  });

  it("gives up on a Try again not answered within 20 seconds, as no answer", async () => {
    const { controller, net } = setUp({ answer: rendersAnswer(() => null) });
    const outcome = controller.retryRender(ASSET, LESSON);
    await settle();
    const [post] = net.calls;
    await jest.advanceTimersByTimeAsync(READ_LIMIT_MS - 1);
    expect([post.url, post.init.signal?.aborted]).toEqual([RENDERS_PATH, false]);
    await jest.advanceTimersByTimeAsync(1);
    // The limit, not a dispose, cut it off, so the wizard hears no answer came; nothing is followed or read.
    await expect(outcome).resolves.toEqual({ kind: "offline" });
    expect([post.init.signal?.aborted, controller.getSnapshot().renders, net.urls(), jest.getTimerCount()]).toEqual([true, {}, [RENDERS_PATH], 0]);
    controller.dispose();
  });

  it("a disposed controller sends nothing", async () => {
    const { controller, net } = setUp();
    controller.dispose();
    await expect(controller.retryRender(ASSET, LESSON)).resolves.toEqual({ kind: "aborted" });
    expect(net.calls).toEqual([]);
    // Nor does a bad id: an asset id that isn't a canonical UUID, or a lesson id the status path refuses.
    const live = setUp();
    for (const [assetId, lessonId] of [["not-a-uuid", LESSON], [ASSET.toUpperCase(), LESSON], [ASSET, ""], [ASSET, ".."]] as const) {
      await expect(live.controller.retryRender(assetId, lessonId)).resolves.toEqual({ kind: "aborted" });
    }
    expect([live.net.calls, live.controller.getSnapshot().renders]).toEqual([[], {}]);
    live.controller.dispose();
    // A dispose while the POST is out aborts it, and its answer changes nothing and tells no one.
    const held = setUp({ answer: rendersAnswer(() => null) });
    const listener = jest.fn();
    held.controller.subscribe(listener);
    const outcome = held.controller.retryRender(ASSET, LESSON);
    await settle();
    const [post] = held.net.calls;
    held.controller.dispose();
    expect(post.init.signal?.aborted).toBe(true);
    await expect(outcome).resolves.toEqual({ kind: "aborted" });
    await settle();
    expect([listener.mock.calls.length, held.controller.getSnapshot().renders, jest.getTimerCount()]).toEqual([0, {}, 0]);
  });
});

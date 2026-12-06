// Reading a lesson's status for the uploads provider (plan task 3.2a, decision 7): the route
// GET /api/media/lessons/<lessonId>/, polled for each lesson that needs it. The module takes fetch
// as an argument, so these tests hand it a stand-in that writes down each call, answers with
// Node's own Response objects and, as fetch does, rejects once its signal aborts. The answer below
// is copied from the route's test (lesson-status-route.test.ts:162-169), with mine set to true:
// route.ts itself isn't run here, so the route test's pin of its keys is what keeps the two alike.
// How Retry-After reads is 3.1's retryAfterMsOf, which upload-answers.test.ts covers. The time
// limit is a setTimeout, so its tests run on Jest's fake timers and count the live ones.
import { readLessonStatus, rendersPath, requestLessonStatus, statusPath } from "@/lib/uploads/lesson-status";
import type { FetchFn, LessonRead, LessonStatus } from "@/lib/uploads/types";

const LESSON = "intro-course-lesson-1";
const ASSET_ID = "e8a11fbb-9bfd-4d0d-9e81-d007c5eb6c37";
const CREATED = new Date("2026-11-19T10:00:00.000Z");
const LIMIT_MS = 20_000;

type Body = Readonly<Record<string, unknown>>;

/** Freezes a value and everything in it. */
function deepFreeze<V>(value: V): V {
  if (typeof value === "object" && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** The route's answer, as its test pins it, for the owner of the pending upload. */
const ANSWER: LessonStatus = deepFreeze({
  lesson: { title: "Week 1", courseTitle: "Intro" },
  live: { status: "ready", source: "recording", fileName: "take 2.webm", durationMs: 754_000 },
  pending: {
    assetId: ASSET_ID, status: "processing", renderStatus: "submitted", error: null, source: "file", fileName: "lecture.mp4",
    sizeBytes: 6_442_450_944, uploadedBytes: 6_442_450_944, createdAt: CREATED.toISOString(), expired: false, mine: true,
  },
});

const FIELDS: Readonly<Record<string, readonly string[]>> = {
  lesson: ["title", "courseTitle"],
  live: ["status", "source", "fileName", "durationMs"],
  pending: ["assetId", "status", "renderStatus", "error", "source", "fileName", "sizeBytes", "uploadedBytes", "createdAt", "expired", "mine"],
};

/** The answer with one field set: a top-level one, or one inside lesson, live or pending, as "pending.status". */
function answerWith(path: string, value: unknown): Body {
  const [outer, inner] = path.split(".");
  if (inner === undefined) return { ...ANSWER, [outer]: value };
  return { ...ANSWER, [outer]: { ...((ANSWER as Body)[outer] as Body), [inner]: value } };
}

/** The answer without one field, named as for answerWith. */
function answerWithout(path: string): Body {
  const [outer, inner] = path.split(".");
  const drop = (body: Body, name: string): Body => Object.fromEntries(Object.entries(body).filter(([key]) => key !== name));
  if (inner === undefined) return drop(ANSWER, outer);
  return { ...ANSWER, [outer]: drop((ANSWER as Body)[outer] as Body, inner) };
}

type FetchCall = readonly [url: string, init: RequestInit];

/**
 * A stand-in for fetch that writes down each call and answers with a fresh Response. It throws
 * when called on an object, as the window's fetch does, so a call through another object fails.
 */
function answering(respond: () => Response): { readonly fetchFn: FetchFn; readonly calls: readonly FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchFn = function (this: unknown, url: string, init: RequestInit): Promise<Response> {
    if (this !== undefined) throw new TypeError("Illegal invocation");
    calls.push([url, init]);
    return Promise.resolve(respond());
  };
  return { fetchFn, calls };
}

/** A stand-in for fetch that never answers, and rejects with its signal's reason once that aborts. */
function unanswered(): { readonly fetchFn: FetchFn; readonly calls: readonly FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchFn: FetchFn = (url, init) => {
    calls.push([url, init]);
    return new Promise<Response>((_resolve, reject) => {
      if (init.signal?.aborted) reject(init.signal.reason);
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    });
  };
  return { fetchFn, calls };
}

/** A stand-in for fetch whose answer comes at once but whose body never ends, and fails once the signal aborts. */
const stalledBody: FetchFn = (_url, init) => Promise.resolve(new Response(new ReadableStream<Uint8Array>({
  start(stream) {
    stream.enqueue(new TextEncoder().encode('{"lesson":'));
    init.signal?.addEventListener("abort", () => stream.error(init.signal?.reason));
  },
})));

/** A stand-in for fetch that holds its one request until the test answers it. */
function answerLater(): { readonly fetchFn: FetchFn; readonly answer: (response: Response) => void } {
  let answer: (response: Response) => void = () => undefined;
  const fetchFn: FetchFn = () => new Promise<Response>((resolve) => {
    answer = resolve;
  });
  return { fetchFn, answer: (response) => answer(response) };
}

/** The request's result without waiting for it: undefined while it is out, { threw } if it ever rejects. */
function resultOf(request: Promise<LessonRead>): () => unknown {
  let result: unknown;
  void request.then(
    (settled) => {
      result = settled;
    },
    (error: unknown) => {
      result = { threw: error };
    },
  );
  return () => result;
}

const anySignal = (): AbortSignal => new AbortController().signal;
const FAILED: LessonRead = { kind: "failed" };

describe("reading the lesson status route's answer", () => {
  it("reads the route's full answer", () => {
    const read = readLessonStatus(ANSWER);
    expect(read).toStrictEqual({
      lesson: { ...ANSWER.lesson }, live: { ...ANSWER.live }, pending: { ...ANSWER.pending },
    });
    expect([read === ANSWER, read?.lesson === ANSWER.lesson, read?.live === ANSWER.live, read?.pending === ANSWER.pending])
      .toEqual([false, false, false, false]);
  });

  it("reads a lesson with neither a live video nor an upload", () => {
    const body = { lesson: { title: "Week 2", courseTitle: "Intro" }, live: null, pending: null };
    expect(readLessonStatus(body)).toStrictEqual(body);
    // Nullable fields at null, and counts at 0.
    const nulls = {
      ...ANSWER,
      live: { ...ANSWER.live, fileName: null, durationMs: null },
      pending: { ...ANSWER.pending, renderStatus: null, error: "The video could not be processed.", fileName: null, sizeBytes: null, uploadedBytes: 0 },
    };
    expect(readLessonStatus(nulls)).toStrictEqual(nulls);
  });

  it("refuses an answer with any missing or wrong field", () => {
    const wrong: ReadonlyArray<readonly [path: string, value: unknown]> = [
      ["lesson", null], ["lesson", "Week 1"], ["lesson.title", 1], ["lesson.courseTitle", null],
      ["live", "ready"], ["live", []], ["live.status", "READY"], ["live.status", "live"], ["live.status", "constructor"],
      ["live.source", "youtube"], ["live.fileName", 7], ["live.durationMs", -1], ["live.durationMs", 1.5], ["live.durationMs", "754000"],
      ["live.durationMs", 2 ** 53],
      ["pending", "processing"], ["pending.assetId", ASSET_ID.toUpperCase()], ["pending.assetId", ASSET_ID.slice(0, 35)], ["pending.assetId", null],
      ["pending.status", "transcoding"], ["pending.status", "__proto__"], ["pending.renderStatus", "done"], ["pending.renderStatus", "constructor"],
      ["pending.error", 500], ["pending.source", "screen"], ["pending.fileName", false], ["pending.sizeBytes", -1], ["pending.sizeBytes", 6.5],
      ["pending.uploadedBytes", null], ["pending.uploadedBytes", -1], ["pending.uploadedBytes", 0.5],
      ["pending.createdAt", "2026-11-19"], ["pending.createdAt", "2026-11-19T10:00:00Z"], ["pending.createdAt", "2026-11-19T10:00:00.000+00:00"],
      ["pending.createdAt", "not a date"], ["pending.createdAt", CREATED.getTime()], ["pending.createdAt", null],
      ["pending.expired", "false"], ["pending.expired", null], ["pending.mine", 1],
    ];
    expect(wrong.map(([path, value]) => [path, value, readLessonStatus(answerWith(path, value))]))
      .toEqual(wrong.map(([path, value]) => [path, value, null]));
    const missing = Object.entries(FIELDS).flatMap(([outer, inner]) => [outer, ...inner.map((name) => `${outer}.${name}`)]);
    expect(missing.map((path) => [path, readLessonStatus(answerWithout(path))])).toEqual(missing.map((path) => [path, null]));
    expect([null, undefined, [], [ANSWER], "text", 42, true].map((body) => readLessonStatus(body))).toEqual([null, null, null, null, null, null, null]);
    // A createdAt that isn't a date gives null rather than the RangeError new Date(bad).toISOString() throws.
    expect(() => readLessonStatus(answerWith("pending.createdAt", "not a date"))).not.toThrow();
  });

  it("keeps only the named fields", () => {
    const extra = {
      ...ANSWER,
      ownerUserId: 7,
      lesson: { ...ANSWER.lesson, id: LESSON },
      live: { ...ANSWER.live, renderId: "c8679fca-e325-470d-a65d-e863c47e6d93" },
      pending: { ...ANSWER.pending, ownerUserId: 7, errorCode: "job_error", sourceKey: "dev-test/assets/x/source.mp4" },
    };
    const read = readLessonStatus(extra);
    expect(read).toStrictEqual({ lesson: { ...ANSWER.lesson }, live: { ...ANSWER.live }, pending: { ...ANSWER.pending } });
    expect(Object.keys(read ?? {})).toEqual(["lesson", "live", "pending"]);
    expect(Object.keys(read?.lesson ?? {})).toEqual(FIELDS.lesson);
    expect(Object.keys(read?.live ?? {})).toEqual(FIELDS.live);
    expect(Object.keys(read?.pending ?? {})).toEqual(FIELDS.pending);
  });
});

describe("the lesson status path", () => {
  it("builds the status path with the id encoded, and refuses ids that change the path or can't be encoded", () => {
    expect(statusPath(LESSON)).toBe("/api/media/lessons/intro-course-lesson-1/");
    expect(statusPath("a b/c?d#e")).toBe("/api/media/lessons/a%20b%2Fc%3Fd%23e/");
    expect(statusPath("...")).toBe("/api/media/lessons/.../");
    for (const lessonId of ["", ".", ".."]) expect(() => statusPath(lessonId)).toThrow(TypeError);
    // Built from its code, so this file stays ASCII.
    expect(() => statusPath(String.fromCharCode(0xd800))).toThrow(URIError);
  });
});

describe("the renders path", () => {
  it("rendersPath", () => {
    // Try again's route for the asset (plan task 3.2d2), with the app's trailing slash.
    expect(rendersPath(ASSET_ID)).toBe(`/api/media/assets/${ASSET_ID}/renders/`);
    // Only a canonical UUID becomes the path segment, so nothing needs encoding.
    for (const assetId of ["", "not-a-uuid", ASSET_ID.toUpperCase(), `${ASSET_ID}/`, "../renders", "constructor"]) {
      expect(() => rendersPath(assetId)).toThrow(new TypeError("assetId must be a canonical lowercase UUID"));
    }
  });
});

describe("requesting a lesson's status", () => {
  it("asks once with the player's options and never throws", async () => {
    const { fetchFn, calls } = answering(() => Response.json(ANSWER));
    const caller = new AbortController();
    await expect(requestLessonStatus(LESSON, caller.signal, fetchFn)).resolves.toEqual({ kind: "ok", status: ANSWER });
    expect(calls).toHaveLength(1);
    const [[url, { signal: sent, ...settings }]] = calls;
    expect(url).toBe("/api/media/lessons/intro-course-lesson-1/");
    expect(settings).toStrictEqual({ method: "GET", cache: "no-store", credentials: "same-origin", redirect: "error" });
    // Compared in a boolean: two signals look alike to toEqual.
    expect(sent === caller.signal).toBe(true);

    const limit = { error: "Too many requests. Please wait a moment before trying again." };
    const answers: ReadonlyArray<readonly [label: string, respond: () => Response, read: LessonRead]> = [
      ["a 404", () => Response.json({ error: "No such lesson." }, { status: 404 }), { kind: "missing" }],
      ["a 429 with its wait", () => Response.json(limit, { status: 429, headers: { "Retry-After": "7" } }), { kind: "limited", waitMs: 7000 }],
      ["a 429 whose wait doesn't read", () => Response.json(limit, { status: 429, headers: { "Retry-After": "soon" } }), { kind: "limited", waitMs: null }],
      ["a 401", () => Response.json({ error: "Unauthorized" }, { status: 401 }), FAILED],
      ["a 403", () => Response.json({ error: "Forbidden" }, { status: 403 }), FAILED],
      ["a 500", () => Response.json({ error: "Lecture video is not available right now." }, { status: 500 }), FAILED],
      ["a 503", () => Response.json({ error: "Lecture video is not set up." }, { status: 503 }), FAILED],
      ["a 200 that isn't JSON", () => new Response("<html></html>", { status: 200 }), FAILED],
      ["a 200 that isn't a status", () => Response.json({ ...ANSWER, live: "ready" }), FAILED],
    ];
    const results = await Promise.all(answers.map(async ([label, respond]) =>
      [label, await requestLessonStatus(LESSON, anySignal(), answering(respond).fetchFn)]));
    expect(results).toEqual(answers.map(([label, , read]) => [label, read]));

    const rejecting: FetchFn = () => Promise.reject(new TypeError("Failed to fetch"));
    const throwing: FetchFn = () => {
      throw new TypeError("Failed to fetch");
    };
    await expect(requestLessonStatus(LESSON, anySignal(), rejecting)).resolves.toEqual(FAILED);
    await expect(requestLessonStatus(LESSON, anySignal(), throwing)).resolves.toEqual(FAILED);
    // An id the path refuses is never asked for.
    const refused = answering(() => Response.json(ANSWER));
    const lessonIds = ["", ".", "..", String.fromCharCode(0xd800)];
    const reads = await Promise.all(lessonIds.map((lessonId) => requestLessonStatus(lessonId, anySignal(), refused.fetchFn, LIMIT_MS)));
    expect(reads).toEqual(lessonIds.map(() => FAILED));
    expect(refused.calls).toEqual([]);
  });

  describe("with a signal and a time limit", () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it("gives failed when its signal aborts, before the answer or while the body is read", async () => {
      const before = new AbortController();
      const asked = resultOf(requestLessonStatus(LESSON, before.signal, unanswered().fetchFn));
      await jest.advanceTimersByTimeAsync(0);
      expect(asked()).toBeUndefined();
      before.abort();
      await jest.advanceTimersByTimeAsync(0);
      expect(asked()).toEqual(FAILED);

      const reading = new AbortController();
      const body = resultOf(requestLessonStatus(LESSON, reading.signal, stalledBody));
      await jest.advanceTimersByTimeAsync(0);
      expect(body()).toBeUndefined();
      reading.abort();
      await jest.advanceTimersByTimeAsync(0);
      expect(body()).toEqual(FAILED);

      // With a time limit, the caller's abort ends it as well, and a signal aborted already ends it at once.
      const limited = new AbortController();
      const capped = resultOf(requestLessonStatus(LESSON, limited.signal, unanswered().fetchFn, LIMIT_MS));
      limited.abort();
      await jest.advanceTimersByTimeAsync(0);
      expect(capped()).toEqual(FAILED);
      const { fetchFn, calls } = unanswered();
      const early = resultOf(requestLessonStatus(LESSON, limited.signal, fetchFn, LIMIT_MS));
      await jest.advanceTimersByTimeAsync(0);
      expect(early()).toEqual(FAILED);
      expect(calls[0]?.[1].signal?.aborted).toBe(true);
      expect(jest.getTimerCount()).toBe(0);
    });

    it("gives failed when the time limit passes before the answer or before the body, and leaves no timer once it settles", async () => {
      const { fetchFn, calls } = unanswered();
      const caller = new AbortController();
      const result = resultOf(requestLessonStatus(LESSON, caller.signal, fetchFn, LIMIT_MS));
      expect(jest.getTimerCount()).toBe(1);
      await jest.advanceTimersByTimeAsync(LIMIT_MS - 1);
      expect(result()).toBeUndefined();
      await jest.advanceTimersByTimeAsync(1);
      expect(result()).toEqual(FAILED);
      expect(jest.getTimerCount()).toBe(0);
      // The request went out on a signal of its own, which the limit aborted; the caller's is untouched.
      const [[, { signal: sent }]] = calls;
      expect([sent === caller.signal, sent?.aborted, caller.signal.aborted]).toEqual([false, true, false]);

      const stalled = resultOf(requestLessonStatus(LESSON, caller.signal, stalledBody, LIMIT_MS));
      await jest.advanceTimersByTimeAsync(LIMIT_MS - 1);
      expect(stalled()).toBeUndefined();
      await jest.advanceTimersByTimeAsync(1);
      expect(stalled()).toEqual(FAILED);
      expect(jest.getTimerCount()).toBe(0);

      // Answered in time, whether the body is read or not: no timer, and its listener off the caller's signal.
      const answers: ReadonlyArray<readonly [response: Response, read: LessonRead]> = [
        [Response.json(ANSWER), { kind: "ok", status: ANSWER }],
        [Response.json({ error: "No such lesson." }, { status: 404 }), { kind: "missing" }],
        [Response.json({ error: "Too many requests." }, { status: 429, headers: { "Retry-After": "1" } }), { kind: "limited", waitMs: 1000 }],
      ];
      for (const [response, read] of answers) {
        const later = answerLater();
        const owner = new AbortController();
        const added = jest.spyOn(owner.signal, "addEventListener");
        const removed = jest.spyOn(owner.signal, "removeEventListener");
        const request = requestLessonStatus(LESSON, owner.signal, later.fetchFn, LIMIT_MS);
        expect(jest.getTimerCount()).toBe(1);
        await jest.advanceTimersByTimeAsync(LIMIT_MS - 1);
        later.answer(response);
        await expect(request).resolves.toEqual(read);
        expect(jest.getTimerCount()).toBe(0);
        expect(added.mock.calls).toHaveLength(1);
        expect(removed.mock.calls).toEqual(added.mock.calls);
      }
    });
  });
});

// Reading a lesson's status for the uploads provider (plan task 3.2a, decision 7): the route
// GET /api/media/lessons/<lessonId>/, polled for each lesson that needs it. The module takes fetch
// as an argument, so these tests hand it a stand-in that writes down each call, answers with
// Node's own Response objects and, as fetch does, rejects once its signal aborts. The answer below
// follows the route's test as E2a left it (lesson-status-route.test.ts, "answers the lesson, its
// live video and its pending upload"), with mine set to true and two caption files. Its new version
// is null, as there, and the reader keeps it, with edited and canEdit (plan task E2d): route.ts
// itself isn't run here, so the route test's pin of its keys is what keeps the two alike, and
// lesson-status-captions.test.ts reads the route's real answer with this reader (plan task 5.1g).
// How Retry-After reads is 3.1's retryAfterMsOf,
// which upload-answers.test.ts covers. The time limit is a setTimeout, so its tests run on Jest's
// fake timers and count the live ones.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CAPTION_CUES_MAX, CAPTION_LABEL_MAX, CAPTION_LANGUAGES_MAX, isCaptionLanguage } from "@/lib/server/media/fields";
import {
  readAutoCaptions, readCaptionLanguages, readLanguageTranslation, readLessonStatus, rendersPath, requestLessonStatus, statusPath,
} from "@/lib/uploads/lesson-status";
import type { CaptionFile, FetchFn, LessonRead, LessonStatus } from "@/lib/uploads/types";

const LESSON = "intro-course-lesson-1";
const ASSET_ID = "e8a11fbb-9bfd-4d0d-9e81-d007c5eb6c37";
const LIVE_ASSET_ID = "0b1c2d3e-4f50-4a61-8b72-c3d4e5f60718";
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

/** Two of the live video's caption files, as the route lists them (its CaptionEntry). */
const ENGLISH: CaptionFile = deepFreeze({
  language: "en", label: "English", cueCount: 812, updatedAt: "2026-12-05T10:00:00.000Z", revision: "0123456789abcdef", source: "upload",
});
const SPANISH: CaptionFile = deepFreeze({
  language: "es-419", label: "Spanish (Latin America)", cueCount: 798, updatedAt: "2026-12-03T12:00:00.000Z", revision: "fedcba9876543210", source: "upload",
});
/** The automatic captions' part as the status route answers it in auto mode (5.3b): a failed job with a try left. */
const AUTO_FAILED = deepFreeze({ state: "failed", language: "en", canTryAgain: true });

/** A new version an edit is making of the live video, as the route answers it (its liveBody's newVersion). */
const VERSION: Body = deepFreeze({ renderStatus: "submitted", keptMs: 577_000, createdAt: "2026-11-20T09:30:00.000Z" });

/** The route's answer, as its test pins it, for the owner of the pending upload. */
const ANSWER: LessonStatus = deepFreeze({
  lesson: { title: "Week 1", courseTitle: "Intro" },
  live: {
    status: "ready", source: "recording", fileName: "take 2.webm", durationMs: 754_000, assetId: LIVE_ASSET_ID, newVersion: null, edited: false,
    canEdit: true, captions: [ENGLISH, SPANISH], captionLengthMs: 754_000, canChangeCaptions: true, autoCaptions: null,
  },
  pending: {
    assetId: ASSET_ID, status: "processing", renderStatus: "submitted", error: null, source: "file", fileName: "lecture.mp4",
    sizeBytes: 6_442_450_944, uploadedBytes: 6_442_450_944, createdAt: CREATED.toISOString(), expired: false, mine: true,
  },
});

/** The fields whose loss fails the read. The live video's caption part never does: CAPTION_FIELDS. */
const FIELDS: Readonly<Record<string, readonly string[]>> = {
  lesson: ["title", "courseTitle"],
  live: ["status", "source", "fileName", "durationMs", "assetId", "newVersion", "edited", "canEdit"],
  pending: ["assetId", "status", "renderStatus", "error", "source", "fileName", "sizeBytes", "uploadedBytes", "createdAt", "expired", "mine"],
};
const CAPTION_FIELDS = ["captions", "captionLengthMs", "canChangeCaptions", "autoCaptions"];
const ENTRY_FIELDS = ["language", "label", "cueCount", "updatedAt", "revision", "source"];
/** The caption part the reader gives when there is none, or when the route's doesn't read. */
const NO_PART = { captions: null, captionLengthMs: null, canChangeCaptions: null, autoCaptions: null };
/** The live video's own fields, without its caption part. */
const VIDEO = {
  status: "ready", source: "recording", fileName: "take 2.webm", durationMs: 754_000, assetId: LIVE_ASSET_ID, newVersion: null, edited: false, canEdit: true,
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

/** The answer with the live video's caption part as given, beside the video's own fields. */
const withPart = (part: Body): Body => ({ ...ANSWER, live: { ...VIDEO, ...part } });
/** What the reader gives for a caption part that doesn't read: the whole status, with no caption part. */
const DROPPED = { lesson: { ...ANSWER.lesson }, live: { ...VIDEO, ...NO_PART }, pending: { ...ANSWER.pending } };
/** A caption entry without one of its keys. */
const entryWithout = (name: string): Body => Object.fromEntries(Object.entries(ENGLISH).filter(([key]) => key !== name));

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
      ["live.durationMs", 2 ** 53], ["live.assetId", null], ["live.assetId", LIVE_ASSET_ID.toUpperCase()],
      ["live.newVersion", "queued"], ["live.newVersion", { ...VERSION, renderStatus: "complete" }], ["live.edited", null], ["live.canEdit", 1],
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
      live: {
        ...ANSWER.live, renderId: "c8679fca-e325-470d-a65d-e863c47e6d93",
        newVersion: { ...VERSION, renderId: "c8679fca-e325-470d-a65d-e863c47e6d93" },
        captions: [{ ...ENGLISH, fileId: "5d6e7f80-9a1b-4c2d-8e3f-4a5b6c7d8e9f" }, SPANISH],
      },
      pending: { ...ANSWER.pending, ownerUserId: 7, errorCode: "job_error", sourceKey: "dev-test/assets/x/source.mp4" },
    };
    const read = readLessonStatus(extra);
    expect(read).toStrictEqual({ lesson: { ...ANSWER.lesson }, live: { ...ANSWER.live, newVersion: { ...VERSION } }, pending: { ...ANSWER.pending } });
    expect(Object.keys(read ?? {})).toEqual(["lesson", "live", "pending"]);
    expect(Object.keys(read?.lesson ?? {})).toEqual(FIELDS.lesson);
    expect(Object.keys(read?.live ?? {})).toEqual([...FIELDS.live, ...CAPTION_FIELDS]);
    expect(Object.keys(read?.pending ?? {})).toEqual(FIELDS.pending);
  });
});

describe("reading the live video's new version, edited and canEdit (plan task E2d)", () => {
  it("keeps the live video's new version, edited and canEdit, and refuses a live part without them", () => {
    const live = readLessonStatus(ANSWER)?.live;
    expect(live).toStrictEqual({ ...ANSWER.live });
    expect(Object.keys(live ?? {})).toEqual([...FIELDS.live, ...CAPTION_FIELDS]);
    // Each status the route answers a new version with: never complete, which is the live video itself.
    const versions = (["queued", "submitted", "error", "canceled"] as const).map((renderStatus) => deepFreeze({ ...VERSION, renderStatus }));
    const read = versions.map((version) => readLessonStatus(answerWith("live.newVersion", version))?.live?.newVersion);
    expect(read).toStrictEqual(versions.map((version) => ({ ...version })));
    // A new object each time, never the body's own.
    expect(read.map((version, index) => version === versions[index])).toEqual([false, false, false, false]);
    // A key the route never sends, such as the render's id, its job or its cut list, is left out.
    const extra = { ...VERSION, renderId: "c8679fca-e325-470d-a65d-e863c47e6d93", jobId: "1671476818694-live01", kept: [{ startMs: 0, endMs: 1000 }] };
    expect(Object.keys(readLessonStatus(answerWith("live.newVersion", extra))?.live?.newVersion ?? {})).toEqual(["renderStatus", "keptMs", "createdAt"]);
    expect(readLessonStatus(answerWith("live.newVersion", { ...VERSION, keptMs: 0 }))?.live?.newVersion).toStrictEqual({ ...VERSION, keptMs: 0 });
    const edited = readLessonStatus({ ...ANSWER, live: { ...ANSWER.live, edited: true, canEdit: false } })?.live;
    expect([edited?.edited, edited?.canEdit]).toEqual([true, false]);
    // While an edit renders, the route sends its new version beside the current render's caption list: both are kept...
    expect(readLessonStatus(answerWith("live.newVersion", VERSION))?.live).toStrictEqual({ ...ANSWER.live, newVersion: { ...VERSION } });
    // ... and a list that doesn't read beside it drops the caption part alone, never the new version.
    const broken = readLessonStatus({ ...ANSWER, live: { ...ANSWER.live, newVersion: VERSION, captions: [null] } });
    expect(broken).toStrictEqual({ ...DROPPED, live: { ...DROPPED.live, newVersion: { ...VERSION } } });
    // Each of the three is a field whose loss fails the read, and so is any value the route wouldn't send.
    expect(["live.newVersion", "live.edited", "live.canEdit"].map((path) => readLessonStatus(answerWithout(path)))).toEqual([null, null, null]);
    const versionWithout = (name: string): Body => Object.fromEntries(Object.entries(VERSION).filter(([key]) => key !== name));
    const wrong: ReadonlyArray<readonly [path: string, value: unknown]> = [
      ...["queued", [], {}, ...["complete", "done", "constructor"].map((renderStatus) => ({ ...VERSION, renderStatus }))]
        .map((value) => ["live.newVersion", value] as const),
      ...["renderStatus", "keptMs", "createdAt"].map((name) => ["live.newVersion", versionWithout(name)] as const),
      ...[-1, 1.5, "577000", null, 2 ** 53].map((keptMs) => ["live.newVersion", { ...VERSION, keptMs }] as const),
      ...["2026-11-20", null, 1763631000000].map((createdAt) => ["live.newVersion", { ...VERSION, createdAt }] as const),
      ...["false", null, 0].map((value) => ["live.edited", value] as const),
      ...["true", null, 1].map((value) => ["live.canEdit", value] as const),
    ];
    expect(wrong.map(([path, value]) => [path, value, readLessonStatus(answerWith(path, value))]))
      .toEqual(wrong.map(([path, value]) => [path, value, null]));
  });
});

describe("reading whether Edit video waits for the whole take's copy (the TK design's T13 and D14)", () => {
  it("keeps editWaits only when the route says true, after canEdit as the route places it", () => {
    const live = readLessonStatus(answerWith("live.editWaits", true))?.live;
    expect(live).toStrictEqual({ ...ANSWER.live, editWaits: true });
    expect(Object.keys(live ?? {})).toEqual([...FIELDS.live, "editWaits", ...CAPTION_FIELDS]);
  });

  it("reads absent, false and any other value as today: no key, and the status still reads", () => {
    const values: readonly unknown[] = [false, "true", 1, null, {}, [true]];
    expect(values.map((value) => [value, readLessonStatus(answerWith("live.editWaits", value))?.live]))
      .toEqual(values.map((value) => [value, { ...ANSWER.live }]));
    expect(values.map((value) => Object.hasOwn(readLessonStatus(answerWith("live.editWaits", value))?.live ?? {}, "editWaits")))
      .toEqual(values.map(() => false));
    expect(Object.hasOwn(readLessonStatus(ANSWER)?.live ?? {}, "editWaits")).toBe(false);
  });
});

describe("reading the live video's id and its caption part (plan task 5.1g)", () => {
  it("keeps the live video's id, and refuses a live part whose id is missing or isn't one", () => {
    expect(readLessonStatus(ANSWER)?.live?.assetId).toBe(LIVE_ASSET_ID);
    // The captions area tells one video from the next by it, so it is one of the fields whose loss fails the read.
    const bodies = [answerWithout("live.assetId"), ...[LIVE_ASSET_ID.toUpperCase(), LIVE_ASSET_ID.slice(0, 35), null, 7].map((id) => answerWith("live.assetId", id))];
    expect(bodies.map((body) => readLessonStatus(body))).toEqual([null, null, null, null, null]);
  });

  it("keeps the live video's caption files, the length an upload is cut at and whether this person may change them, as new objects with only the route's keys", () => {
    const live = readLessonStatus(ANSWER)?.live;
    expect(live).toStrictEqual({ ...ANSWER.live });
    expect(Object.keys(live ?? {})).toEqual([...FIELDS.live, ...CAPTION_FIELDS]);
    expect(live?.captions?.map((entry) => Object.keys(entry))).toEqual([ENTRY_FIELDS, ENTRY_FIELDS]);
    // Nothing the answer holds is handed on: neither its list nor any entry in it.
    expect([live?.captions === ANSWER.live?.captions, ...(live?.captions ?? []).map((entry, index) => entry === ANSWER.live?.captions?.[index])])
      .toEqual([false, false, false]);
    // A key the route never sends, such as the server's own record fields, is left out.
    const extra = { ...ENGLISH, fileId: "5d6e7f80-9a1b-4c2d-8e3f-4a5b6c7d8e9f", uploadedBy: 7 };
    expect(readLessonStatus(answerWith("live.captions", [extra, SPANISH]))?.live?.captions).toStrictEqual([{ ...ENGLISH }, { ...SPANISH }]);
    expect(readLessonStatus(answerWith("live.canChangeCaptions", false))?.live?.canChangeCaptions).toBe(false);
  });

  it("reads a ready video with no caption files as an empty list, captions off as no part, and an edited video's list with no length", () => {
    const parts = [
      { captions: [], captionLengthMs: 754_000, canChangeCaptions: true, autoCaptions: null },
      { captions: [], captionLengthMs: 754_000, canChangeCaptions: false, autoCaptions: null },
      // An edit's render: the route sends the list with no length, since the PUT then takes no upload.
      { captions: [ENGLISH, SPANISH], captionLengthMs: null, canChangeCaptions: true, autoCaptions: null },
    ];
    expect(parts.map((part) => readLessonStatus(withPart(part))?.live)).toStrictEqual(parts.map((part) => ({ ...VIDEO, ...part })));
    // Captions off, a video that isn't ready, or a list the server couldn't read: no part, whatever the other two say.
    const none = [NO_PART, { captions: null, captionLengthMs: 754_000, canChangeCaptions: true }];
    expect(none.map((part) => readLessonStatus(withPart(part))?.live)).toStrictEqual(none.map(() => ({ ...VIDEO, ...NO_PART })));
  });

  it("drops only the caption part, never the status, when its list is not exactly what the route sends", () => {
    const beside = (entry: unknown): readonly unknown[] => [entry, SPANISH];
    const valued = (name: string, values: readonly unknown[]): readonly (readonly unknown[])[] => values.map((value) => beside({ ...ENGLISH, [name]: value }));
    // Two-letter languages of their own, aa, ab, ac and on, each a good entry.
    const eleven = Array.from({ length: 11 }, (_, index) => ({ ...ENGLISH, language: `a${String.fromCharCode(0x61 + index)}`, label: `Track ${index + 1}` }));
    const lists: readonly unknown[] = [
      "en", 7, { en: ENGLISH }, [null], ["en"], [[ENGLISH]],
      ...ENTRY_FIELDS.map((name) => beside(entryWithout(name))),
      ...valued("language", ["EN", "en-us", "english", "", 7, null]),
      ...valued("label", ["", "x".repeat(41), 7, null, ["English"]]),
      ...valued("cueCount", [0, 20_001, 1.5, "812", -1, null]),
      ...valued("updatedAt", ["2026-12-05", "2026-12-05T10:00:00Z", 1_796_464_800_000, null]),
      ...valued("revision", ["0123456789abcde", "0123456789abcdef0", "0123456789ABCDEF", "0123456789abcdeg", null]),
      ...valued("source", ["Upload", "auto", "", null, 7]),
      eleven, [ENGLISH, { ...SPANISH, language: "en" }],
    ];
    const bodies = [answerWithout("live.captions"), ...lists.map((captions) => answerWith("live.captions", captions))];
    expect(bodies.map((body) => readLessonStatus(body))).toStrictEqual(bodies.map(() => DROPPED));
  });

  it("a length or a flag that doesn't read is null beside its list, which the area takes as the safe side", () => {
    const lengths = [...[0, -1, 1.5, "754000", 2 ** 53].map((length) => answerWith("live.captionLengthMs", length)), answerWithout("live.captionLengthMs")];
    expect(lengths.map((body) => readLessonStatus(body)?.live)).toStrictEqual(lengths.map(() => ({ ...ANSWER.live, captionLengthMs: null })));
    const flags = [...["true", 1, null].map((flag) => answerWith("live.canChangeCaptions", flag)), answerWithout("live.canChangeCaptions")];
    expect(flags.map((body) => readLessonStatus(body)?.live)).toStrictEqual(flags.map(() => ({ ...ANSWER.live, canChangeCaptions: null })));
  });

  // playback-session.test.ts's lists, from fields.test.ts. Whatever the server's rule says of a tag, the reader's copy must say too.
  it("takes a caption file's language exactly when the server's rule does, and copies that rule word for word", () => {
    const good = ["en", "fil", "en-US", "pt-BR", "zh-Hans", "zh-Hant-TW", "es-419"];
    const bad = [
      "EN", "en-us", "zh-hans", "en_US", "english", "e", "en-USA", "en-US-x", "", " en", "en ", "en\n", "abcd", "zh-Han",
      "zh-Hanss", "en-U", "es-41", "es-4190", "en-US-GB", "zh-Hans-Hant",
    ];
    expect([good.every(isCaptionLanguage), bad.some(isCaptionLanguage)]).toEqual([true, false]);
    const tags = [...good, ...bad];
    expect(tags.map((language) => [language, readLessonStatus(answerWith("live.captions", [{ ...ENGLISH, language }]))?.live?.captions]))
      .toStrictEqual(tags.map((language) => [language, isCaptionLanguage(language) ? [{ ...ENGLISH, language }] : null]));
    // The tags can't see a change to fields.ts's rule outside them, so the copy is held to the rule's own text as well.
    const ruleIn = (file: string): string | undefined =>
      /^const CAPTION_LANGUAGE = \/(.+)\/;$/m.exec(readFileSync(join(__dirname, "..", "..", "..", file), "utf8"))?.[1];
    const reader = ruleIn("src/lib/uploads/lesson-status.ts");
    expect(reader).toEqual(expect.any(String));
    expect(reader).toBe(ruleIn("src/lib/server/media/fields.ts"));
  });

  it("holds a list, a name and a count to the server's own limits", () => {
    const tracks = Array.from({ length: CAPTION_LANGUAGES_MAX + 1 }, (_, index) => ({ ...ENGLISH, language: `a${String.fromCharCode(0x61 + index)}` }));
    const allowed = tracks.slice(0, CAPTION_LANGUAGES_MAX);
    expect(readLessonStatus(answerWith("live.captions", allowed))?.live?.captions).toStrictEqual(allowed);
    expect(readLessonStatus(answerWith("live.captions", tracks))).toStrictEqual(DROPPED);
    // Counted as media_captions.label's VARCHAR(40) counts: an emoji outside the Basic Multilingual Plane is one character, two UTF-16 units.
    const longest = `${String.fromCodePoint(0x1f600)}${"x".repeat(CAPTION_LABEL_MAX - 1)}`;
    expect([Array.from(longest).length, longest.length]).toEqual([CAPTION_LABEL_MAX, CAPTION_LABEL_MAX + 1]);
    expect(readLessonStatus(answerWith("live.captions", [{ ...ENGLISH, label: longest }]))?.live?.captions).toStrictEqual([{ ...ENGLISH, label: longest }]);
    expect(readLessonStatus(answerWith("live.captions", [{ ...ENGLISH, label: `${longest}x` }]))).toStrictEqual(DROPPED);
    for (const cueCount of [1, CAPTION_CUES_MAX]) {
      expect(readLessonStatus(answerWith("live.captions", [{ ...ENGLISH, cueCount }]))?.live?.captions).toStrictEqual([{ ...ENGLISH, cueCount }]);
    }
    expect(readLessonStatus(answerWith("live.captions", [{ ...ENGLISH, cueCount: CAPTION_CUES_MAX + 1 }]))).toStrictEqual(DROPPED);
  });

  // Plan task 5.3d: each file's source and the automatic captions' part (5.3b's CaptionEntry.source and AutoCaptionsBody).
  it("keeps each file's source and the autoCaptions part, as new objects with only the route's keys, in each of the six states", () => {
    for (const state of ["none", "making", "made", "no_speech", "held", "failed"]) {
      const sent = { state, language: "en", canTryAgain: state === "failed", errorCode: "transcribe_failed", attemptsToday: 1 };
      const live = readLessonStatus(withPart({
        captions: [{ ...ENGLISH, source: "transcribe" }, SPANISH], captionLengthMs: 754_000, canChangeCaptions: true, autoCaptions: sent,
      }))?.live;
      expect(live).toStrictEqual({
        ...VIDEO, captions: [{ ...ENGLISH, source: "transcribe" }, { ...SPANISH }], captionLengthMs: 754_000, canChangeCaptions: true,
        autoCaptions: { state, language: "en", canTryAgain: state === "failed" },
      });
      expect([live?.autoCaptions === sent, Object.keys(live ?? {}).slice(-1)]).toEqual([false, ["autoCaptions"]]);
    }
  });

  it("an autoCaptions that doesn't read is null, and the list, the length and the flag stay", () => {
    const without = (name: string): Body => Object.fromEntries(Object.entries(AUTO_FAILED).filter(([key]) => key !== name));
    const values: readonly unknown[] = [
      "failed", 7, [], {}, { ...AUTO_FAILED, state: "done" }, { ...AUTO_FAILED, state: "FAILED" }, { ...AUTO_FAILED, language: "EN" },
      { ...AUTO_FAILED, language: "english" }, { ...AUTO_FAILED, language: 7 }, { ...AUTO_FAILED, canTryAgain: "true" }, { ...AUTO_FAILED, canTryAgain: 1 },
      ...["state", "language", "canTryAgain"].map(without),
    ];
    const bodies = [...values.map((value) => answerWith("live.autoCaptions", value)), answerWithout("live.autoCaptions")];
    expect(bodies.map((body) => readLessonStatus(body)?.live)).toStrictEqual(bodies.map(() => ({ ...ANSWER.live, autoCaptions: null })));
    expect(readLessonStatus(answerWith("live.autoCaptions", AUTO_FAILED))?.live).toStrictEqual({ ...ANSWER.live, autoCaptions: AUTO_FAILED });
  });

  it("a list that doesn't read drops its autoCaptions with it", () => {
    const bodies = [
      { ...ANSWER, live: { ...ANSWER.live, captions: [entryWithout("source"), SPANISH], autoCaptions: AUTO_FAILED } },
      { ...ANSWER, live: { ...ANSWER.live, captions: null, autoCaptions: AUTO_FAILED } },
    ];
    expect(bodies.map((body) => readLessonStatus(body))).toStrictEqual([{ ...DROPPED }, { ...DROPPED }]);
    // The reader's own answer ends with autoCaptions, as a list that reads does: toStrictEqual above doesn't weigh key order.
    expect(bodies.map((body) => Object.keys(readLessonStatus(body)?.live ?? {}).slice(-1))).toEqual([["autoCaptions"], ["autoCaptions"]]);
  });

  it("readAutoCaptions reads the shape alone, as Try again's answer is read", () => {
    const read = readAutoCaptions(AUTO_FAILED);
    expect([read, read === AUTO_FAILED]).toStrictEqual([{ ...AUTO_FAILED }, false]);
    expect([undefined, null, "failed", { ...AUTO_FAILED, canTryAgain: null }].map((value) => readAutoCaptions(value))).toEqual([null, null, null, null]);
  });
});

// Board row FB-LANGS, task D2 (design 3.6): a translated file's mark, and the caption part's languages while translation
// is on. Both are optional keys: an answer without them reads exactly as before. A mark is part of its entry, so one that
// doesn't read drops the list as any bad entry does; its from is any caption language tag, and keys it doesn't know are
// left out, so a language added later (FB-LANGS-MORE) never drops an open tab's list. The languages part is read on its
// own, as autoCaptions is: one that doesn't read is left out and the list stays.
describe("reading a translated file's mark and the caption languages (board row FB-LANGS, task D2)", () => {
  // Spanish's own name, its one letter outside ASCII built from its code, so this file stays ASCII.
  const SPANISH_NAME = `Espa${String.fromCharCode(0xf1)}ol`;
  /** Spanish translated by machine from the English, as the route lists it with its mark (design 3.2, class 1). */
  const MARK = deepFreeze({ from: "en", machine: true, stale: false });
  const TRANSLATED = deepFreeze({
    language: "es", label: SPANISH_NAME, cueCount: 642, updatedAt: "2026-12-11T09:00:00.000Z", revision: "00aa11bb22cc33dd", source: "transcribe",
    translation: MARK,
  });
  /** The languages part as the route answers it while translation is on: English spoken, both ticked, Spanish being translated (L2 b). */
  const TRANSLATING = deepFreeze({ language: "es", state: "translating", due: true, canTryAgain: false, noTries: false });
  const LANGUAGES = deepFreeze({ spoken: "en", ticked: ["en", "es"], fromSound: true, canChangeSpoken: false, translations: [TRANSLATING] });
  const MARK_FIELDS = ["from", "machine", "stale"];
  const LANGUAGES_FIELDS = ["spoken", "ticked", "fromSound", "canChangeSpoken", "translations"];
  const TRANSLATION_FIELDS = ["language", "state", "due", "canTryAgain", "noTries"];
  const without = (body: Body, name: string): Body => Object.fromEntries(Object.entries(body).filter(([key]) => key !== name));
  const withLanguages = (captionLanguages: unknown): Body => answerWith("live.captionLanguages", captionLanguages);

  it("absent keys read as today: no mark on any file and no languages part, not even an undefined one", () => {
    for (const body of [ANSWER, withPart({ captions: [ENGLISH, SPANISH], captionLengthMs: 754_000, canChangeCaptions: true, autoCaptions: AUTO_FAILED })]) {
      const live = readLessonStatus(body)?.live;
      expect(live?.captions?.map((entry) => Object.keys(entry))).toEqual([ENTRY_FIELDS, ENTRY_FIELDS]);
      expect(Object.keys(live ?? {})).toEqual([...FIELDS.live, ...CAPTION_FIELDS]);
    }
    // A mark the body holds as undefined, which JSON can't carry, is no mark either.
    const unmarked = readLessonStatus(answerWith("live.captions", [ENGLISH, { ...TRANSLATED, translation: undefined }]))?.live?.captions;
    expect(unmarked).toStrictEqual([{ ...ENGLISH }, without(TRANSLATED, "translation")]);
  });

  it("keeps a mark whose from is any caption language tag, as a new object with its three keys after the file's own", () => {
    const tags = ["en", "es", "fr", "es-419", "zh-Hant-TW"];
    const flags = [[true, false], [false, false], [true, true], [false, true]] as const;
    for (const from of tags) {
      for (const [machine, stale] of flags) {
        const sent = { ...TRANSLATED, translation: { from, machine, stale } };
        const read = readLessonStatus(answerWith("live.captions", [ENGLISH, sent]))?.live?.captions;
        expect(read).toStrictEqual([{ ...ENGLISH }, { ...TRANSLATED, translation: { from, machine, stale } }]);
        expect([Object.keys(read?.[1] ?? {}), read?.[1] === sent, read?.[1]?.translation === sent.translation]).toEqual([[...ENTRY_FIELDS, "translation"], false, false]);
      }
    }
    // Keys the mark doesn't know, such as the server's own ids or a field a later round adds, are left out, never refused.
    const extra = { ...MARK, fileId: "5d6e7f80-9a1b-4c2d-8e3f-4a5b6c7d8e9f", savedFileId: null, attempt: 3, to: "es" };
    const read = readLessonStatus(answerWith("live.captions", [ENGLISH, { ...TRANSLATED, translation: extra }]))?.live?.captions;
    expect(read).toStrictEqual([{ ...ENGLISH }, { ...TRANSLATED }]);
    expect(Object.keys(read?.[1]?.translation ?? {})).toEqual(MARK_FIELDS);
  });

  it("drops the list, as any entry that doesn't read does, when a mark doesn't read", () => {
    const marks: readonly unknown[] = [
      null, "en", 7, true, [], [MARK], {}, ...MARK_FIELDS.map((name) => without(MARK, name)),
      ...["EN", "english", "", "en_US", " en", 7, null].map((from) => ({ ...MARK, from })),
      ...["true", 1, 0, null].map((machine) => ({ ...MARK, machine })),
      ...["false", 0, 1, null, undefined].map((stale) => ({ ...MARK, stale })),
    ];
    const bodies = marks.map((translation) => answerWith("live.captions", [ENGLISH, { ...TRANSLATED, translation }]));
    expect(bodies.map((body) => readLessonStatus(body))).toStrictEqual(bodies.map(() => DROPPED));
  });

  it("keeps the caption languages, as new objects with only their keys, after autoCaptions", () => {
    const part = { captions: [ENGLISH, TRANSLATED], captionLengthMs: 754_000, canChangeCaptions: true, autoCaptions: null };
    const live = readLessonStatus(withPart({ ...part, captionLanguages: LANGUAGES }))?.live;
    expect(live).toStrictEqual({
      ...VIDEO, ...part, captions: [{ ...ENGLISH }, { ...TRANSLATED }], captionLanguages: { ...LANGUAGES, ticked: ["en", "es"], translations: [{ ...TRANSLATING }] },
    });
    expect(Object.keys(live ?? {}).slice(-2)).toEqual(["autoCaptions", "captionLanguages"]);
    const read = live?.captionLanguages;
    expect([read === LANGUAGES, read?.ticked === LANGUAGES.ticked, read?.translations === LANGUAGES.translations, read?.translations[0] === TRANSLATING])
      .toEqual([false, false, false, false]);
    // Keys the part or a language doesn't know are left out.
    const extra = { ...LANGUAGES, due: ["es"], spokenRemoved: false, translations: [{ ...TRANSLATING, attemptId: "c8679fca", charCount: 9000 }] };
    const kept = readLessonStatus(withLanguages(extra))?.live?.captionLanguages;
    expect([Object.keys(kept ?? {}), Object.keys(kept?.translations[0] ?? {})]).toEqual([LANGUAGES_FIELDS, TRANSLATION_FIELDS]);
    // Each state the route words a language in, each flag either way, only the spoken language ticked, and Spanish spoken.
    const parts: readonly Body[] = [
      ...["none", "waiting", "translating", "failed"].map((state) => ({ ...LANGUAGES, translations: [{ ...TRANSLATING, state }] })),
      { ...LANGUAGES, translations: [{ ...TRANSLATING, state: "failed", due: false, canTryAgain: true }] },
      { ...LANGUAGES, translations: [{ ...TRANSLATING, state: "failed", due: true, noTries: true }] },
      { ...LANGUAGES, fromSound: false, canChangeSpoken: true },
      { ...LANGUAGES, ticked: ["en"], translations: [] },
      { ...LANGUAGES, spoken: "es", ticked: ["es", "en"], translations: [{ ...TRANSLATING, language: "en" }] },
    ];
    expect(parts.map((sent) => readLessonStatus(withLanguages(sent))?.live?.captionLanguages)).toStrictEqual(parts);
  });

  it("leaves out a languages part that doesn't read, and keeps the list", () => {
    const eleven = Array.from({ length: CAPTION_LANGUAGES_MAX + 1 }, (_, index) => (index % 2 === 0 ? "en" : "es"));
    const entry = (over: Body): Body => ({ ...LANGUAGES, translations: [{ ...TRANSLATING, ...over }] });
    const values: readonly unknown[] = [
      "en", 7, true, [], [LANGUAGES], {}, ...LANGUAGES_FIELDS.map((name) => without(LANGUAGES, name)),
      // An unknown state, or a due, canTryAgain or noTries that isn't true or false.
      ...["made", "TRANSLATING", "", "held", null].map((state) => entry({ state })),
      ...["due", "canTryAgain", "noTries"].flatMap((name) => ["true", 1, null].map((value) => entry({ [name]: value }))),
      ...TRANSLATION_FIELDS.map((name) => ({ ...LANGUAGES, translations: [without(TRANSLATING, name)] })),
      // A ticked list without the spoken language, or over 10 entries.
      { ...LANGUAGES, ticked: ["es"] }, { ...LANGUAGES, ticked: [] }, { ...LANGUAGES, ticked: eleven },
      // A language outside en and es, wherever it is.
      { ...LANGUAGES, spoken: "fr", ticked: ["fr", "es"] }, { ...LANGUAGES, ticked: ["en", "fr"], translations: [{ ...TRANSLATING, language: "fr" }] },
      ...["fr", "es-419", "EN", "auto", "constructor", "__proto__", 7].map((language) => entry({ language })),
      ...["EN", "es-419", "auto", "constructor", null].map((spoken) => ({ ...LANGUAGES, spoken })),
      // Whatever else the route never sends: flags that aren't true or false, a list that isn't one, a language twice,
      // and translations that aren't exactly the ticked languages but the spoken one.
      ...["true", 1, null].flatMap((value) => [{ ...LANGUAGES, fromSound: value }, { ...LANGUAGES, canChangeSpoken: value }]),
      { ...LANGUAGES, ticked: "en,es" }, { ...LANGUAGES, translations: TRANSLATING }, { ...LANGUAGES, ticked: ["en", "es", "es"] },
      { ...LANGUAGES, translations: [] }, { ...LANGUAGES, translations: [TRANSLATING, TRANSLATING] }, { ...LANGUAGES, translations: [null] },
      { ...LANGUAGES, ticked: ["en"] }, { ...LANGUAGES, translations: [TRANSLATING, { ...TRANSLATING, language: "en" }] },
      { ...LANGUAGES, translations: [{ ...TRANSLATING, language: "en" }] },
    ];
    const bodies = [...values.map(withLanguages), withLanguages(null)];
    expect(bodies.map((body) => readLessonStatus(body)?.live)).toStrictEqual(bodies.map(() => ({ ...ANSWER.live })));
  });

  it("a list that doesn't read drops the languages part with it", () => {
    const bodies = [
      { ...ANSWER, live: { ...ANSWER.live, captions: [null], captionLanguages: LANGUAGES } },
      { ...ANSWER, live: { ...ANSWER.live, captions: null, captionLanguages: LANGUAGES } },
      { ...ANSWER, live: { ...ANSWER.live, captions: [ENGLISH, { ...TRANSLATED, translation: { ...MARK, stale: "no" } }], captionLanguages: LANGUAGES } },
    ];
    expect(bodies.map((body) => readLessonStatus(body))).toStrictEqual([DROPPED, DROPPED, DROPPED]);
  });

  it("readCaptionLanguages and readLanguageTranslation read their shapes alone, as the settings and translate answers will be read", () => {
    const part = readCaptionLanguages(LANGUAGES);
    const entry = readLanguageTranslation(TRANSLATING);
    expect([part, part === LANGUAGES, entry, entry === TRANSLATING]).toStrictEqual([{ ...LANGUAGES, translations: [{ ...TRANSLATING }] }, false, { ...TRANSLATING }, false]);
    expect([undefined, null, "en", { ...LANGUAGES, ticked: ["es"] }].map((value) => readCaptionLanguages(value))).toEqual([null, null, null, null]);
    expect([undefined, null, "es", { ...TRANSLATING, state: "made" }].map((value) => readLanguageTranslation(value))).toEqual([null, null, null, null]);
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

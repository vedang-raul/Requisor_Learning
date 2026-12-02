// The steps the upload routes share (build 2.5a, pre-flight C20, C21 and C24): reading the POST
// body before any database write or AWS call, each refusal a 400 with a fixed message; which
// displaced upload is aborted after a commit; and the soft cap on open uploads. The routes' own
// tests cover the gate GET and DELETE share and the abort itself, which needs the AWS clients;
// this file checks only what each takes.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { getServerSession } from "next-auth/next";
import type { AssetStatus, MediaConfig } from "@/lib/media/types";
import type { DisplacedUpload } from "@/lib/server/media/lesson-uploads";
import type { MediaRoute, ScopedLimiter } from "@/lib/server/media/route-gates";
import {
  ABORT_DISCARDED, ABORT_REPLACED, MAX_OPEN_UPLOADS, abortAfter, abortableOf, ownedUploadGate, readUploadRequest,
} from "@/lib/server/media/upload-steps";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { isRefusalOf, loose, thrownBy } from "./fixtures/errors";
import { ASSET, LESSON, OLD_ASSET } from "./fixtures/repository";

const MIB = 1024 * 1024;
const CAP = TEST_MEDIA_CONFIG.maxUploadBytes;
const FILE_RULES = { partSize: 16 * MIB, maxParts: 1024, maxBytes: CAP };
const body = (changes: Record<string, unknown> = {}): Record<string, unknown> => ({
  lessonId: LESSON, container: "mp4", size: 50 * MIB, source: "file", fileName: "lecture.mp4", replaces: null, ...changes,
});
const without = (key: string): Record<string, unknown> => Object.fromEntries(Object.entries(body()).filter(([name]) => name !== key));
const read = (value: unknown) => readUploadRequest(value, TEST_MEDIA_CONFIG);
const refusalOf = (value: unknown): string => {
  const result = read(value);
  if (result.ok) throw new Error("the request was accepted");
  return result.error;
};

const NOT_OBJECT = "The upload request must be a JSON object.";
const UNKNOWN_FIELD = "The upload request holds a field it can't have.";
const BAD_LESSON = "Invalid lesson id.";
const BAD_CONTAINER = "The video must be a webm, mp4, mov or mkv file.";
const BAD_SOURCE = "The upload must be a file or a recording.";
const BAD_SIZE = "The video's size is missing or over the limit.";
const BAD_FILE_NAME = "The file name must be text.";
const BAD_REPLACES = "replaces must be null or the id of the upload the lesson is waiting for.";

describe("readUploadRequest: what it accepts", () => {
  it("hands back the upload with its source's part rules and part count, frozen", () => {
    const result = read(body());
    expect(result).toEqual({
      ok: true,
      upload: { lessonId: LESSON, container: "mp4", size: 50 * MIB, source: "file", fileName: "lecture.mp4", replaces: null, rules: FILE_RULES, partCount: 4 },
    });
    expect(result.ok && Object.isFrozen(result.upload)).toBe(true);
  });

  it("cuts a recording into its own smaller parts", () => {
    const result = read(body({ source: "recording", container: "webm", size: 16 * MIB + 1 }));
    expect(result.ok && [result.upload.rules.partSize, result.upload.rules.maxParts, result.upload.partCount]).toEqual([8 * MIB, 2048, 3]);
  });

  it.each([[1, 1], [16 * MIB, 1], [16 * MIB + 1, 2], [CAP, 1024]])("accepts a size of %i bytes, in %i parts", (size, parts) => {
    const result = read(body({ size }));
    expect(result.ok && result.upload.partCount).toBe(parts);
  });

  it.each(["webm", "mp4", "mov", "mkv"])("accepts a %s file", (container) => {
    expect(read(body({ container })).ok).toBe(true);
  });

  it("names the upload being replaced", () => {
    const result = read(body({ replaces: OLD_ASSET }));
    expect(result.ok && result.upload.replaces).toBe(OLD_ASSET);
  });

  it.each<readonly [string, Record<string, unknown>, string | null]>([
    ["no file name", without("fileName"), null],
    ["a null file name", body({ fileName: null }), null],
    ["a path", body({ fileName: "C:\\Users\\me\\Week 1  talk.webm" }), "Week 1 talk.webm"],
    ["a blank name", body({ fileName: "   " }), null],
  ])("cleans %s as the stored name", (_label, value, fileName) => {
    const result = read(value);
    expect(result.ok && result.upload.fileName).toBe(fileName);
  });
});

describe("readUploadRequest: what it refuses, each with its own message", () => {
  it.each([[null], ["text"], [7], [[]], [[body()]]])("refuses the body %p", (value) => {
    expect(refusalOf(value)).toBe(NOT_OBJECT);
  });

  it.each([
    ["a course slug, which comes from the lesson", { courseSlug: "intro-course" }],
    ["an owner", { ownerUserId: 1 }],
    ["an own constructor field", { constructor: 1 }],
  ])("refuses %s", (_label, extra) => {
    expect(refusalOf(body(extra))).toBe(UNKNOWN_FIELD);
  });

  it.each([[undefined], ["a/b"], ["ab"], [7], [null]])("refuses the lesson id %p", (lessonId) => {
    expect(refusalOf(lessonId === undefined ? without("lessonId") : body({ lessonId }))).toBe(BAD_LESSON);
  });

  it.each([[undefined], ["avi"], ["MP4"], [".mp4"], [null]])("refuses the container %p", (container) => {
    expect(refusalOf(container === undefined ? without("container") : body({ container }))).toBe(BAD_CONTAINER);
  });

  it.each([[undefined], ["upload"], ["FILE"], [null]])("refuses the source %p", (source) => {
    expect(refusalOf(source === undefined ? without("source") : body({ source }))).toBe(BAD_SOURCE);
  });

  it.each([[undefined], [0], [-1], [1.5], ["100"], [CAP + 1], [Number.MAX_SAFE_INTEGER + 2], [Number.POSITIVE_INFINITY], [null]])(
    "refuses the size %p",
    (size) => {
      expect(refusalOf(size === undefined ? without("size") : body({ size }))).toBe(BAD_SIZE);
    },
  );

  it.each([[7], [{}], [["a.mp4"]], [true]])("refuses the file name %p", (fileName) => {
    expect(refusalOf(body({ fileName }))).toBe(BAD_FILE_NAME);
  });

  it.each([[undefined], ["x"], [ASSET.toUpperCase()], [7], [""]])("refuses replaces %p, which must be sent even when null", (replaces) => {
    expect(refusalOf(replaces === undefined ? without("replaces") : body({ replaces }))).toBe(BAD_REPLACES);
  });

  it("checks in a fixed order, so one request always gets the same message", () => {
    const allBad = { lessonId: "a/b", container: "avi", size: 0, source: "x", fileName: 7, replaces: "x" };
    expect(refusalOf({ ...allBad, extra: 1 })).toBe(UNKNOWN_FIELD);
    expect(refusalOf(allBad)).toBe(BAD_LESSON);
    expect(refusalOf({ ...allBad, lessonId: LESSON })).toBe(BAD_CONTAINER);
    expect(refusalOf({ ...allBad, lessonId: LESSON, container: "mp4" })).toBe(BAD_SOURCE);
    expect(refusalOf({ ...allBad, lessonId: LESSON, container: "mp4", source: "file" })).toBe(BAD_SIZE);
    expect(refusalOf({ ...allBad, lessonId: LESSON, container: "mp4", source: "file", size: 1 })).toBe(BAD_FILE_NAME);
    expect(refusalOf({ ...allBad, lessonId: LESSON, container: "mp4", source: "file", size: 1, fileName: null })).toBe(BAD_REPLACES);
  });

  it("holds the size to the settings' cap", () => {
    const small = { ...TEST_MEDIA_CONFIG, maxUploadBytes: 10 * MIB };
    expect(readUploadRequest(body({ size: 10 * MIB }), small).ok).toBe(true);
    expect(readUploadRequest(body({ size: 10 * MIB + 1 }), small)).toEqual({ ok: false, error: BAD_SIZE });
  });

  it.each<readonly [string, unknown]>([
    ["cfg", null],
    ["cfg", "settings"],
    ["maxUploadBytes", { maxUploadBytes: 0 }],
  ])("refuses settings with a bad %s, a fault rather than a bad request", (field, cfg) => {
    expect(isRefusalOf(thrownBy(() => readUploadRequest(body(), loose<MediaConfig>(cfg))), field)).toBe(true);
  });
});

describe("abortableOf", () => {
  const displaced = (status: AssetStatus, uploadId: string | null = "upload-1"): DisplacedUpload =>
    ({ assetId: OLD_ASSET, uploadId, sourceKey: `dev-test/assets/${OLD_ASSET}/source.mp4`, status });

  it("aborts only an upload that was still open when a new one replaced it", () => {
    expect(ABORT_REPLACED).toEqual(["awaiting_upload", "uploading"]);
    expect(abortableOf(displaced("uploading"), ABORT_REPLACED)).toEqual({ key: `dev-test/assets/${OLD_ASSET}/source.mp4`, uploadId: "upload-1" });
    expect(abortableOf(displaced("awaiting_upload"), ABORT_REPLACED)).not.toBeNull();
    for (const status of ["failed", "uploaded", "processing", "ready", "deleting", "rejected"] as const) {
      expect(abortableOf(displaced(status), ABORT_REPLACED)).toBeNull();
    }
  });

  it("for a discard, also retries the abort of an upload already deleting or rejected, which S3 may still hold", () => {
    expect(ABORT_DISCARDED).toEqual(["awaiting_upload", "uploading", "deleting", "rejected"]);
    for (const status of ABORT_DISCARDED) expect(abortableOf(displaced(status), ABORT_DISCARDED)).not.toBeNull();
    for (const status of ["failed", "uploaded", "processing", "ready", "deleted"] as const) {
      expect(abortableOf(displaced(status), ABORT_DISCARDED)).toBeNull();
    }
  });

  it("aborts nothing when there was no upload, or S3 never gave it an upload id", () => {
    expect(abortableOf(null, ABORT_DISCARDED)).toBeNull();
    expect(abortableOf(displaced("uploading", null), ABORT_DISCARDED)).toBeNull();
  });

  it("hands back a frozen reference, and keeps its lists frozen", () => {
    expect(Object.isFrozen(abortableOf(displaced("uploading"), ABORT_REPLACED))).toBe(true);
    expect([Object.isFrozen(ABORT_REPLACED), Object.isFrozen(ABORT_DISCARDED)]).toEqual([true, true]);
  });

  it.each<readonly [string, unknown, unknown]>([
    ["displaced", "upload-1", ABORT_REPLACED],
    ["displaced", 7, ABORT_REPLACED],
    ["statuses", null, null],
    ["statuses", null, "uploading"],
  ])("refuses a bad %s", (field, value, statuses) => {
    const call = () => abortableOf(loose<DisplacedUpload | null>(value), loose<readonly AssetStatus[]>(statuses));
    expect(isRefusalOf(thrownBy(call), field)).toBe(true);
  });
});

describe("abortAfter: its inputs", () => {
  const UPLOAD = { key: `dev-test/assets/${ASSET}/source.mp4`, uploadId: "upload-1" };

  it.each<readonly [string, unknown, unknown]>([
    ["route", "upload", ASSET],
    ["route", null, ASSET],
    ["assetId", "upload_create", "x"],
    ["assetId", "upload_create", ASSET.toUpperCase()],
  ])("refuses a bad %s before it builds any client", async (field, route, assetId) => {
    const call = abortAfter(TEST_MEDIA_CONFIG, UPLOAD, loose<MediaRoute>(route), loose<string>(assetId));
    expect(isRefusalOf(await call.catch((error: unknown) => error), field)).toBe(true);
  });
});

describe("ownedUploadGate: its inputs", () => {
  const LIMITER: ScopedLimiter = { check: async () => ({ limited: false, retryAfterMs: 0 }) };
  const REQUEST = new Request(`http://localhost:3000/api/media/uploads/${ASSET}/`, { headers: { host: "localhost:3000" } });
  const PARAMS = Promise.resolve({ assetId: ASSET });

  beforeEach(() => (getServerSession as jest.Mock).mockClear());

  it.each<readonly [string, unknown, unknown, unknown, unknown]>([
    ["request", null, PARAMS, "upload_read", LIMITER],
    ["request", { headers: {} }, PARAMS, "upload_read", LIMITER],
    ["params", REQUEST, null, "upload_read", LIMITER],
    ["params", REQUEST, { assetId: ASSET }, "upload_read", LIMITER],
    ["route", REQUEST, PARAMS, "upload", LIMITER],
    ["limiter", REQUEST, PARAMS, "upload_read", null],
    ["limiter", REQUEST, PARAMS, "upload_read", {}],
  ])("refuses a bad %s before it reads the session", async (field, request, params, route, limiter) => {
    const call = ownedUploadGate(
      loose<Request>(request), loose<Promise<{ assetId: string }>>(params), loose<MediaRoute>(route), loose<ScopedLimiter>(limiter),
    );
    expect(isRefusalOf(await call.catch((error: unknown) => error), field)).toBe(true);
    expect(getServerSession).not.toHaveBeenCalled();
  });
});

describe("the open-upload cap", () => {
  it("is 3, a soft cap for Phase 2 (C24)", () => {
    expect(MAX_OPEN_UPLOADS).toBe(3);
  });
});

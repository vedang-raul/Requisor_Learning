import { createS3Client, S3ReplyError, type S3Sender } from "@/lib/media/s3-client";
import {
  completeUpload,
  listParts,
  type StoredPart,
  UploadAbortError,
  type UploadRef,
  type UploadRules,
} from "@/lib/media/uploads";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { loose } from "./fixtures/errors";
import {
  capturingHandler,
  type FakeS3,
  fakeS3,
  isolateAwsEnvironment,
  noSuchUpload,
  rejectsField,
  S3_ERROR_MESSAGE,
  s3ErrorReply,
  s3Exception,
  TEST_CREDENTIALS,
} from "./fixtures/s3";
import { KEY, listPage, MIB, RULES, s3Part, TARGET, UPLOAD } from "./fixtures/uploads";

// listParts and completeUpload (plan task 1.8). The server completes with its own stored part
// list; ListParts is only the check, and any violation aborts the upload instead.

isolateAwsEnvironment();

const names = (fake: FakeS3): readonly string[] => fake.sent.map((command) => command.name);
const LIST_INPUT = Object.freeze({ ...TARGET, MaxParts: 1000 });

describe("listParts", () => {
  const listed = (pages: readonly unknown[]) => {
    const fake = fakeS3({ ListPartsCommand: pages });
    return { fake, parts: listParts(TEST_MEDIA_CONFIG, fake.client, UPLOAD) };
  };

  it("reads three pages, following the part number marker, and strips the ETag quotes", async () => {
    const { fake, parts } = listed([
      listPage([s3Part(1), s3Part(2)], "2"),
      listPage([s3Part(3), s3Part(4)], "4"),
      listPage([s3Part(5, MIB)]),
    ]);
    const full = [1, 2, 3, 4].map((partNumber) => ({ partNumber, etag: `etag-${partNumber}`, size: 16 * MIB }));
    await expect(parts).resolves.toStrictEqual([...full, { partNumber: 5, etag: "etag-5", size: MIB }]);
    expect(fake.sent).toStrictEqual([
      { name: "ListPartsCommand", input: LIST_INPUT },
      { name: "ListPartsCommand", input: { ...LIST_INPUT, PartNumberMarker: "2" } },
      { name: "ListPartsCommand", input: { ...LIST_INPUT, PartNumberMarker: "4" } },
    ]);
  });

  it("returns a frozen list", async () => {
    const parts = await listed([listPage([s3Part(1)])]).parts;
    expect(Object.isFrozen(parts)).toBe(true);
    expect(Object.isFrozen(parts[0])).toBe(true);
  });

  it("gives an empty list for an upload with no parts yet", async () => {
    await expect(listed([{ IsTruncated: false }]).parts).resolves.toEqual([]);
  });

  it("gives up after 11 pages, one more than 10,000 parts need", async () => {
    const pages = Array.from({ length: 12 }, (_, index) => listPage([s3Part(index + 1)], String(index + 1)));
    const { fake, parts } = listed(pages);
    await expect(parts).rejects.toThrow(S3ReplyError);
    expect(fake.sent).toHaveLength(11);
  });

  it.each([
    ["a truncated page with no marker", [{ IsTruncated: true, Parts: [s3Part(1)] }]],
    ["a marker that does not move on", [listPage([s3Part(1)], "1"), listPage([], "1")]],
    ["a marker that is not a number", [listPage([s3Part(1)], "one")]],
    ["a marker past part 10,000", [listPage([s3Part(1)], "10001")]],
    ["a part listed twice", [listPage([s3Part(1), s3Part(2)], "2"), listPage([s3Part(2)])]],
    ["parts out of order", [listPage([s3Part(2), s3Part(1)])]],
    ["a truncation flag that is not true or false", [{ IsTruncated: "true", Parts: [s3Part(1)] }]],
    ["a part list that is not a list", [{ IsTruncated: false, Parts: "parts" }]],
    ["part number 0", [listPage([s3Part(0)])]],
    ["a part with no ETag", [listPage([{ PartNumber: 1, Size: MIB }])]],
    ["a part with no size", [listPage([{ PartNumber: 1, ETag: '"e"' }])]],
    ["a negative size", [listPage([s3Part(1, -1)])]],
    ["an ETag with a space", [listPage([s3Part(1, MIB, '"a b"')])]],
    ["a part that is not an object", [listPage([null])]],
    ["no reply at all", [null]],
  ])("refuses a reply with %s", async (_label, pages) => {
    await expect(listed(pages).parts).rejects.toThrow(S3ReplyError);
  });

  it("lets an S3 error through", async () => {
    const failure = noSuchUpload();
    await expect(listed([failure]).parts).rejects.toBe(failure);
  });

  it("checks the upload and the client before calling S3", async () => {
    const fake = fakeS3();
    const badKey = loose<UploadRef>({ ...UPLOAD, key: "dev-test/other" });
    expect(await rejectsField(() => listParts(TEST_MEDIA_CONFIG, fake.client, badKey), "upload.key")).toBe(true);
    expect(await rejectsField(() => listParts(TEST_MEDIA_CONFIG, loose<S3Sender>({ send: 1 }), UPLOAD), "s3")).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  it("never puts a value from the reply or the upload in an error message", async () => {
    const error = await listed([listPage([s3Part(1, MIB, '"distinctive etag"')], "distinctive")]).parts
      .then(() => undefined, (failure: unknown) => failure);
    expect(error).toBeInstanceOf(S3ReplyError);
    for (const value of ["distinctive", "test-originals", KEY, "test-upload-id"]) {
      expect((error as Error).message).not.toContain(value);
    }
  });
});

describe("completeUpload", () => {
  const LISTED = [s3Part(1), s3Part(2), s3Part(3, MIB)];
  // The server's own list: out of order, and with whatever quotes the browser kept.
  const STORED: readonly StoredPart[] = Object.freeze([
    Object.freeze({ partNumber: 3, etag: "etag-3" }),
    Object.freeze({ partNumber: 1, etag: '"etag-1"' }),
    Object.freeze({ partNumber: 2, etag: "etag-2" }),
  ]);
  const MISMATCHED = STORED.map((entry) => (entry.partNumber === 2 ? { ...entry, etag: '"other"' } : entry));
  const replies = (pages: readonly unknown[], more: Readonly<Record<string, readonly unknown[]>> = {}) =>
    fakeS3({ ListPartsCommand: pages, CompleteMultipartUploadCommand: [{}], AbortMultipartUploadCommand: [{}], ...more });
  // The expected size is LISTED's 33 MiB unless a test says otherwise.
  const complete = (fake: FakeS3, stored: readonly unknown[] = STORED, rules: unknown = RULES, expected = 33 * MIB, upload: unknown = UPLOAD) =>
    completeUpload(TEST_MEDIA_CONFIG, fake.client, loose<UploadRef>(upload), loose<StoredPart[]>(stored), loose<UploadRules>(rules), expected);
  // n parts of 5 MiB, as S3 lists them and as the server stored them.
  const fiveMiB = (count: number) => Array.from({ length: count }, (_, index) => s3Part(index + 1, 5 * MIB));
  const storedOf = (count: number) => Array.from({ length: count }, (_, index) => ({ partNumber: index + 1, etag: `etag-${index + 1}` }));
  // HeadObject's reply for the object S3 made from LISTED: 33 MiB, and an ETag that counts 3 parts.
  const HEAD = Object.freeze({ ContentLength: 33 * MIB, ETag: '"0a1b2c3d4e5f60718293a4b5c6d7e8f9-3"' });

  it("checks with ListParts, then completes with the stored ETags in part order", async () => {
    const fake = replies([listPage(LISTED)]);
    await expect(complete(fake)).resolves.toStrictEqual({ ok: true, totalBytes: 33 * MIB });
    expect(names(fake)).toEqual(["ListPartsCommand", "CompleteMultipartUploadCommand"]);
    expect(fake.sent[1].input).toStrictEqual({
      ...TARGET,
      MultipartUpload: {
        Parts: [
          { PartNumber: 1, ETag: '"etag-1"' },
          { PartNumber: 2, ETag: '"etag-2"' },
          { PartNumber: 3, ETag: '"etag-3"' },
        ],
      },
    });
  });

  it("reads every ListParts page before it decides", async () => {
    const fake = replies([listPage(LISTED.slice(0, 2), "2"), listPage(LISTED.slice(2))]);
    await expect(complete(fake)).resolves.toMatchObject({ ok: true });
    expect(names(fake)).toEqual(["ListPartsCommand", "ListPartsCommand", "CompleteMultipartUploadCommand"]);
  });

  it("aborts on an ETag mismatch and sends no Complete", async () => {
    const fake = replies([listPage(LISTED)]);
    await expect(complete(fake, MISMATCHED)).resolves.toStrictEqual({ ok: false, reason: "etag_mismatch" });
    expect(fake.sent).toStrictEqual([
      { name: "ListPartsCommand", input: LIST_INPUT },
      { name: "AbortMultipartUploadCommand", input: TARGET },
    ]);
  });

  // The part check comes first, so each of these keeps its own reason, though no total is 33 MiB.
  it.each([
    ["missing_part", [listPage(LISTED)], STORED.slice(0, 2), RULES, 33 * MIB],
    ["gap", [listPage([s3Part(1), s3Part(3, MIB)])], storedOf(3).filter((entry) => entry.partNumber !== 2), RULES, 33 * MIB],
    ["part_too_large", [listPage([s3Part(1, 16 * MIB + 1)])], storedOf(1), RULES, 33 * MIB],
    ["part_too_small", [listPage([s3Part(1, MIB), s3Part(2, MIB)])], storedOf(2), RULES, 33 * MIB],
    ["too_many_parts", [listPage(fiveMiB(8))], storedOf(8), RULES, 33 * MIB],
    ["over_size_cap", [listPage(LISTED)], STORED, { ...RULES, maxBytes: 33 * MIB - 1 }, 33 * MIB - 1],
  ])("aborts on %s and sends no Complete", async (reason, pages, stored, rules, expected) => {
    const fake = replies(pages);
    await expect(complete(fake, stored, rules, expected)).resolves.toStrictEqual({ ok: false, reason });
    expect(names(fake)).toEqual(["ListPartsCommand", "AbortMultipartUploadCommand"]);
  });

  // C7: the parts must add up to the size the upload was planned for, so a browser that leaves
  // out its last part, or sends longer parts, cannot complete a shorter or longer original.
  it("aborts with size_mismatch when the last part is missing from both lists, and sends no Complete", async () => {
    const fake = replies([listPage(LISTED.slice(0, 2))]);
    await expect(complete(fake, STORED.filter((entry) => entry.partNumber !== 3))).resolves.toStrictEqual({ ok: false, reason: "size_mismatch" });
    expect(fake.sent).toStrictEqual([
      { name: "ListPartsCommand", input: LIST_INPUT },
      { name: "AbortMultipartUploadCommand", input: TARGET },
    ]);
  });

  it("aborts with size_mismatch when the parts add up to more than the expected size", async () => {
    const fake = replies([listPage(LISTED)]);
    await expect(complete(fake, STORED, RULES, 33 * MIB - 1)).resolves.toStrictEqual({ ok: false, reason: "size_mismatch" });
    expect(names(fake)).toEqual(["ListPartsCommand", "AbortMultipartUploadCommand"]);
  });

  it.each([
    ["no expected size", undefined],
    ["an expected size of 0", 0],
    ["an expected size one byte over rules.maxBytes", 100 * MIB + 1],
    ["a fractional expected size", 1.5],
    ["an expected size in text", String(33 * MIB)],
  ])("names expectedBytes for %s before calling S3", async (_label, expected) => {
    const fake = replies([listPage(LISTED)]);
    const call = () => completeUpload(TEST_MEDIA_CONFIG, fake.client, UPLOAD, STORED, RULES, loose<number>(expected));
    expect(await rejectsField(call, "expectedBytes")).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  it.each([
    ["stored", "stored parts that are not a list", "parts", RULES, UPLOAD],
    ["stored[0].etag", "a stored ETag with a quote inside", [{ partNumber: 1, etag: 'a"b' }], RULES, UPLOAD],
    // A retried PUT recorded twice is the server's own error: it must not abort the user's upload.
    ["stored[3].partNumber", "part 2 stored twice with one ETag", [...STORED, STORED[2]], RULES, UPLOAD],
    ["stored[3].partNumber", "part 2 stored twice with two ETags", [...STORED, { partNumber: 2, etag: "etag-2-retried" }], RULES, UPLOAD],
    ["rules", "no rules", STORED, null, UPLOAD],
    ["upload.uploadId", "no upload id", STORED, RULES, { key: KEY }],
  ])("names %s for %s before calling S3", async (field, _label, stored, rules, upload) => {
    const fake = replies([listPage(LISTED)]);
    expect(await rejectsField(() => complete(fake, loose<unknown[]>(stored), rules, 33 * MIB, upload), field)).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  // NoSuchUpload is the one ListParts error that leads to a HeadObject (see below).
  it.each([
    ["AccessDenied", 403],
    ["SlowDown", 503],
    ["InternalError", 500],
  ])("lets a ListParts error %s through and sends nothing more", async (name, status) => {
    const failure = s3Exception(name, status);
    const fake = replies([failure]);
    await expect(complete(fake)).rejects.toBe(failure);
    expect(names(fake)).toEqual(["ListPartsCommand"]);
  });

  // A failed abort must not hide why the parts were refused: the caller still rejects the asset.
  it.each([
    ["etag_mismatch", MISMATCHED, RULES, 33 * MIB],
    ["over_size_cap", STORED, { ...RULES, maxBytes: 33 * MIB - 1 }, 33 * MIB - 1],
    ["size_mismatch", STORED, RULES, 33 * MIB - 1],
  ])("keeps the reason %s when the abort fails, and copies nothing from the abort's error", async (reason, stored, rules, expected) => {
    const failure = s3Exception("AccessDenied", 403);
    const fake = replies([listPage(LISTED)], { AbortMultipartUploadCommand: [failure] });
    const error: unknown = await complete(fake, stored, rules, expected).then(() => undefined, (thrown: unknown) => thrown);
    expect(error).toMatchObject({ name: "UploadAbortError", reason });
    expect(error).toBeInstanceOf(UploadAbortError);
    expect((error as Error).cause).toBe(failure);
    const { message } = error as Error;
    expect(message).toContain(reason);
    for (const value of [S3_ERROR_MESSAGE, "AccessDenied", "test-originals", "111122223333", KEY, "test-upload-id"]) {
      expect(message).not.toContain(value);
    }
    expect(names(fake)).toEqual(["ListPartsCommand", "AbortMultipartUploadCommand"]);
  });

  // C9: an upload S3 no longer holds counts as aborted, so the refusal is returned, not thrown.
  it("returns the reason when the abort finds the upload already gone", async () => {
    const fake = replies([listPage(LISTED)], { AbortMultipartUploadCommand: [noSuchUpload()] });
    await expect(complete(fake, MISMATCHED)).resolves.toStrictEqual({ ok: false, reason: "etag_mismatch" });
    expect(names(fake)).toEqual(["ListPartsCommand", "AbortMultipartUploadCommand"]);
  });

  it.each([
    ["InvalidPart", 400],
    ["InvalidPartOrder", 400],
    ["InternalError", 500],
  ])("lets a Complete error %s through, with no HeadObject", async (name, status) => {
    const failure = s3Exception(name, status);
    const fake = replies([listPage(LISTED)], { CompleteMultipartUploadCommand: [failure] });
    await expect(complete(fake)).rejects.toBe(failure);
    expect(names(fake)).toEqual(["ListPartsCommand", "CompleteMultipartUploadCommand"]);
  });

  it("returns a frozen result and leaves the stored list as it was", async () => {
    const result = await complete(replies([listPage(LISTED)]));
    expect(Object.isFrozen(result)).toBe(true);
    expect(STORED.map((entry) => entry.partNumber)).toEqual([3, 1, 2]);
  });

  // S3 completed the upload, but its reply was lost, and the SDK's own retry was answered
  // NoSuchUpload. HeadObject then decides: the checked size, and an ETag that counts 3 parts.
  describe("after a lost Complete reply", () => {
    const ALL_SENT = ["ListPartsCommand", "CompleteMultipartUploadCommand", "HeadObjectCommand"];
    const retried = (head: unknown, failure: Error = noSuchUpload()) =>
      replies([listPage(LISTED)], { CompleteMultipartUploadCommand: [failure], HeadObjectCommand: [head] });

    it("returns the check when HeadObject shows the checked size and part count", async () => {
      const fake = retried(HEAD);
      await expect(complete(fake)).resolves.toStrictEqual({ ok: true, totalBytes: 33 * MIB });
      expect(names(fake)).toEqual(ALL_SENT);
      expect(fake.sent[2].input).toStrictEqual({ Bucket: "test-originals", Key: KEY });
    });

    it.each([
      ["no object is there", s3Exception("NotFound", 404)],
      ["HeadObject is refused", s3Exception("Unknown", 403)],
      ["the size is one byte short", { ...HEAD, ContentLength: 33 * MIB - 1 }],
      ["the size is text", { ...HEAD, ContentLength: String(33 * MIB) }],
      ["the ETag counts 2 parts", { ...HEAD, ETag: '"0a1b2c3d4e5f60718293a4b5c6d7e8f9-2"' }],
      ["the ETag counts 13 parts", { ...HEAD, ETag: '"0a1b2c3d4e5f60718293a4b5c6d7e8f9-13"' }],
      ["the ETag is a single PUT's", { ...HEAD, ETag: '"0a1b2c3d4e5f60718293a4b5c6d7e8f9"' }],
      ["there is no ETag", { ContentLength: 33 * MIB }],
      ["there is no reply", null],
    ])("lets the NoSuchUpload through when %s", async (_label, head) => {
      const failure = noSuchUpload();
      const fake = retried(head, failure);
      await expect(complete(fake)).rejects.toBe(failure);
      expect(names(fake)).toEqual(ALL_SENT);
    });

    it("reads S3's own replies: NoSuchUpload to the Complete, then HeadObject's headers", async () => {
      const parts = LISTED.map(({ PartNumber, Size }) =>
        `<Part><PartNumber>${PartNumber}</PartNumber><ETag>&quot;etag-${PartNumber}&quot;</ETag><Size>${Size}</Size></Part>`);
      const listing = '<?xml version="1.0" encoding="UTF-8"?><ListPartsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
        + `<IsTruncated>false</IsTruncated>${parts.join("")}</ListPartsResult>`;
      const capture = capturingHandler(
        { status: 200, headers: { "content-type": "application/xml" }, body: listing },
        s3ErrorReply(404, "NoSuchUpload"),
        { status: 200, headers: { "content-length": String(33 * MIB), etag: HEAD.ETag } },
      );
      const s3 = createS3Client(TEST_MEDIA_CONFIG, { credentials: TEST_CREDENTIALS, requestHandler: capture.handler });
      await expect(completeUpload(TEST_MEDIA_CONFIG, s3, UPLOAD, STORED, RULES, 33 * MIB)).resolves.toStrictEqual({ ok: true, totalBytes: 33 * MIB });
      expect(capture.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([`GET /${KEY}`, `POST /${KEY}`, `HEAD /${KEY}`]);
    });
  });

  // An earlier call completed the upload, but its reply never reached the caller, who calls
  // again: the browser retrying, or the sweep. S3 no longer lists the parts, so ListParts answers
  // NoSuchUpload, and HeadObject decides: the stored part count, and exactly the expected size,
  // which those parts must be able to add up to under the rules. The upload is gone either way,
  // so no Complete or Abort is sent.
  describe("after an earlier call completed the upload", () => {
    const SENT = ["ListPartsCommand", "HeadObjectCommand"];
    const gone = (head: unknown, failure: Error = noSuchUpload()) => replies([failure], { HeadObjectCommand: [head] });
    const counting = (parts: number) => `"0a1b2c3d4e5f60718293a4b5c6d7e8f9-${parts}"`;

    it.each([
      ["33 MiB", 33 * MIB],
      ["the least 3 parts can hold: two of 5 MiB and an empty last part", 10 * MIB],
      ["the most 3 parts of 16 MiB can hold", 48 * MIB],
    ])("returns the size when HeadObject shows the stored part count and the expected size, %s", async (_label, size) => {
      const fake = gone({ ...HEAD, ContentLength: size });
      const result = await complete(fake, STORED, RULES, size);
      expect(result).toStrictEqual({ ok: true, totalBytes: size });
      expect(Object.isFrozen(result)).toBe(true);
      expect(names(fake)).toEqual(SENT);
      expect(fake.sent[1].input).toStrictEqual({ Bucket: "test-originals", Key: KEY });
    });

    // The expected size is 33 MiB unless the row says otherwise. Where the object has exactly
    // the expected size, the stored parts must still be able to add up to it.
    it.each([
      ["no object is there", s3Exception("NotFound", 404), STORED, RULES, 33 * MIB],
      ["HeadObject is refused", s3Exception("Unknown", 403), STORED, RULES, 33 * MIB],
      ["the ETag counts 2 parts", { ...HEAD, ETag: counting(2) }, STORED, RULES, 33 * MIB],
      ["the ETag is a single PUT's", { ...HEAD, ETag: '"0a1b2c3d4e5f60718293a4b5c6d7e8f9"' }, STORED, RULES, 33 * MIB],
      ["the size is text", { ...HEAD, ContentLength: String(33 * MIB) }, STORED, RULES, 33 * MIB],
      ["there is no reply", null, STORED, RULES, 33 * MIB],
      ["the size is smaller than expected, though 3 parts can hold it", { ...HEAD, ContentLength: 10 * MIB }, STORED, RULES, 33 * MIB],
      ["the size is larger than expected, though 3 parts can hold it", { ...HEAD, ContentLength: 48 * MIB }, STORED, RULES, 33 * MIB],
      ["the expected size is one byte under what 3 parts can hold", { ...HEAD, ContentLength: 10 * MIB - 1 }, STORED, RULES, 10 * MIB - 1],
      ["the expected size is one byte over what 3 parts of 16 MiB can hold", { ...HEAD, ContentLength: 48 * MIB + 1 }, STORED, RULES, 48 * MIB + 1],
      ["the size is over the size cap, so not the expected size", HEAD, STORED, { ...RULES, maxBytes: 33 * MIB - 1 }, 33 * MIB - 1],
      ["more parts are stored than the part cap allows", { ContentLength: 40 * MIB, ETag: counting(8) }, storedOf(8), RULES, 40 * MIB],
      ["no parts are stored", HEAD, [], RULES, 33 * MIB],
    ])("lets the NoSuchUpload through when %s", async (_label, head, stored, rules, expected) => {
      const failure = noSuchUpload();
      const fake = gone(head, failure);
      await expect(complete(fake, stored, rules, expected)).rejects.toBe(failure);
      expect(names(fake)).toEqual(SENT);
    });

    it("reads S3's own replies: NoSuchUpload to ListParts, then HeadObject's headers", async () => {
      const capture = capturingHandler(
        s3ErrorReply(404, "NoSuchUpload"),
        { status: 200, headers: { "content-length": String(33 * MIB), etag: HEAD.ETag } },
      );
      const s3 = createS3Client(TEST_MEDIA_CONFIG, { credentials: TEST_CREDENTIALS, requestHandler: capture.handler });
      await expect(completeUpload(TEST_MEDIA_CONFIG, s3, UPLOAD, STORED, RULES, 33 * MIB)).resolves.toStrictEqual({ ok: true, totalBytes: 33 * MIB });
      expect(capture.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([`GET /${KEY}`, `HEAD /${KEY}`]);
    });
  });
});

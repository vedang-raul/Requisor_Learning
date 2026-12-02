import { createS3Client, type S3Sender } from "@/lib/media/s3-client";
import { completeUpload, type StoredPart } from "@/lib/media/uploads";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { loose } from "./fixtures/errors";
import {
  capturingHandler,
  type FakeS3,
  fakeS3,
  isolateAwsEnvironment,
  noSuchUpload,
  s3ErrorReply,
  s3Exception,
  TEST_CREDENTIALS,
} from "./fixtures/s3";
import { listPage, MIB, RULES, s3Part, UPLOAD } from "./fixtures/uploads";

// completeUpload's HeadObject (plan task 1.8). When S3 answers NoSuchUpload, to a Complete whose
// first reply was lost or to the ListParts of an upload an earlier call completed, HeadObject
// decides whether the object is there. Only S3's answer for no object, 404 or the 403 it gives
// without s3:ListBucket, lets the NoSuchUpload stand, which ends the upload. Throttling, a server
// error, a timeout or any other failure leaves the question open, so HeadObject's own error is
// thrown and the upload stays as it is, for the caller to try again. uploads-complete.test.ts
// covers the rest of completeUpload.

isolateAwsEnvironment();

const LISTED = [s3Part(1), s3Part(2), s3Part(3, MIB)];
const STORED: readonly StoredPart[] = Object.freeze([1, 2, 3].map((partNumber) => Object.freeze({ partNumber, etag: `etag-${partNumber}` })));

const complete = (s3: S3Sender) => completeUpload(TEST_MEDIA_CONFIG, s3, UPLOAD, STORED, RULES, 33 * MIB);
const names = (fake: FakeS3): readonly string[] => fake.sent.map((command) => command.name);

/** A failure as a socket timeout gives it: a name, and no $metadata, since no reply came. */
const timedOut = (): Error => Object.assign(new Error("socket timed out"), { name: "TimeoutError" });

type Path = (failure: Error, head: unknown) => FakeS3;
type Command = { readonly constructor: { readonly name: string } };

// The two ways to reach HeadObject: S3 answers the Complete NoSuchUpload, or the ListParts does.
const PATHS: readonly (readonly [string, Path, readonly string[]])[] = [
  [
    "after a lost Complete reply",
    (failure, head) => fakeS3({ ListPartsCommand: [listPage(LISTED)], CompleteMultipartUploadCommand: [failure], HeadObjectCommand: [head] }),
    ["ListPartsCommand", "CompleteMultipartUploadCommand", "HeadObjectCommand"],
  ],
  [
    "after an earlier call completed the upload",
    (failure, head) => fakeS3({ ListPartsCommand: [failure], HeadObjectCommand: [head] }),
    ["ListPartsCommand", "HeadObjectCommand"],
  ],
];

describe.each(PATHS)("completeUpload's HeadObject %s", (_path, reach, sent) => {
  it.each([
    ["S3 throttles it with 503 SlowDown", s3Exception("SlowDown", 503)],
    ["S3 answers 500 InternalError", s3Exception("InternalError", 500)],
    ["S3 answers 503 with no body to name it", s3Exception("Unknown", 503)],
    ["the request times out with no reply", timedOut()],
  ])("throws HeadObject's own error, not the NoSuchUpload, when %s", async (_label, headFailure) => {
    const fake = reach(noSuchUpload(), headFailure);
    await expect(complete(fake.client)).rejects.toBe(headFailure);
    expect(names(fake)).toEqual(sent);
  });

  it.each([
    ["404 NotFound, S3's answer to a HEAD for no object", s3Exception("NotFound", 404)],
    ["403, S3's answer for no object without s3:ListBucket", s3Exception("Unknown", 403)],
    ["404 under another name", s3Exception("Unknown", 404)],
    ["NoSuchKey with no status", Object.assign(new Error("no such key"), { name: "NoSuchKey" })],
  ])("lets the NoSuchUpload through when HeadObject answers %s", async (_label, headFailure) => {
    const failure = noSuchUpload();
    const fake = reach(failure, headFailure);
    await expect(complete(fake.client)).rejects.toBe(failure);
    expect(names(fake)).toEqual(sent);
  });

  // fakeS3 throws only an Error, so this sender rejects HeadObject itself.
  it("throws what HeadObject rejects with when that is no object at all", async () => {
    const fake = loose<{ readonly send: (command: Command) => Promise<unknown> }>(reach(noSuchUpload(), null).client);
    const send = (command: Command): Promise<unknown> =>
      (command.constructor.name === "HeadObjectCommand" ? Promise.reject("socket hang up") : fake.send(command));
    await expect(complete(loose<S3Sender>({ send }))).rejects.toBe("socket hang up");
  });
});

describe("completeUpload's HeadObject through the real client", () => {
  it("throws HeadObject's 503 once the SDK's 3 tries are spent, leaving the NoSuchUpload behind", async () => {
    const capture = capturingHandler(s3ErrorReply(404, "NoSuchUpload"), { status: 503 }, { status: 503 }, { status: 503 });
    const s3 = createS3Client(TEST_MEDIA_CONFIG, { credentials: TEST_CREDENTIALS, requestHandler: capture.handler });
    const error = await complete(s3).catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({ $metadata: { httpStatusCode: 503 } });
    expect((error as Error).name).not.toBe("NoSuchUpload");
    expect(capture.requests.map(({ method }) => method)).toEqual(["GET", "HEAD", "HEAD", "HEAD"]);
  });

  it("lets the NoSuchUpload through when HEAD answers 404 with no body", async () => {
    const capture = capturingHandler(s3ErrorReply(404, "NoSuchUpload"), { status: 404 });
    const s3 = createS3Client(TEST_MEDIA_CONFIG, { credentials: TEST_CREDENTIALS, requestHandler: capture.handler });
    await expect(complete(s3)).rejects.toMatchObject({ name: "NoSuchUpload" });
    expect(capture.requests.map(({ method }) => method)).toEqual(["GET", "HEAD"]);
  });
});

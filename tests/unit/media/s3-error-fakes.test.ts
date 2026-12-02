import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListPartsCommand,
  type S3Client,
  type S3ServiceException,
} from "@aws-sdk/client-s3";
import { createS3Client } from "@/lib/media/s3-client";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import {
  type CannedResponse,
  capturingHandler,
  isolateAwsEnvironment,
  noSuchUpload,
  S3_ERROR_MESSAGE,
  s3ErrorReply,
  s3Exception,
  TEST_CREDENTIALS,
} from "./fixtures/s3";
import { KEY, TARGET } from "./fixtures/uploads";

// The S3 error fakes of fixtures/s3.ts against the SDK's own error path. Each reply goes through
// a real client and a stand-in handler, and must come out as the fake does. A fake with the code
// in its message, or of the wrong class, lets a test pass that real S3 errors would fail.

isolateAwsEnvironment();

const OBJECT = Object.freeze({ Bucket: TARGET.Bucket, Key: KEY });
const abort = (s3: S3Client) => s3.send(new AbortMultipartUploadCommand(TARGET));
const complete = (s3: S3Client) =>
  s3.send(new CompleteMultipartUploadCommand({ ...TARGET, MultipartUpload: { Parts: [{ PartNumber: 1, ETag: '"etag-1"' }] } }));
const ranged = (s3: S3Client) => s3.send(new GetObjectCommand({ ...OBJECT, Range: "bytes=0-63" }));
const head = (s3: S3Client) => s3.send(new HeadObjectCommand(OBJECT));
const list = (s3: S3Client) => s3.send(new ListPartsCommand(TARGET));

// What the core and its tests may rely on: the class, the code as the name, the fault and the status.
const shapeOf = (error: unknown) => {
  const fields = error as Partial<S3ServiceException>;
  return { kind: fields.constructor, name: fields.name, fault: fields.$fault, status: fields.$metadata?.httpStatusCode };
};

async function errorFromWire(send: (s3: S3Client) => Promise<unknown>, reply: CannedResponse): Promise<unknown> {
  const capture = capturingHandler(reply);
  const s3 = createS3Client(TEST_MEDIA_CONFIG, { credentials: TEST_CREDENTIALS, requestHandler: capture.handler });
  try {
    await send(s3);
  } catch (error) {
    return error;
  } finally {
    s3.destroy();
  }
  throw new Error("expected the stand-in reply to fail the request");
}

describe("the S3 error fakes", () => {
  it.each([
    ["NoSuchUpload", 404, "an Abort", abort, s3ErrorReply(404, "NoSuchUpload")],
    ["NoSuchUpload", 404, "a ListParts, which the SDK does not list it for", list, s3ErrorReply(404, "NoSuchUpload")],
    ["AccessDenied", 403, "a ranged GetObject", ranged, s3ErrorReply(403, "AccessDenied")],
    ["InvalidPart", 400, "a Complete", complete, s3ErrorReply(400, "InvalidPart")],
    ["NotFound", 404, "a HeadObject, whose error reply has no body", head, { status: 404 }],
    ["Unknown", 403, "a HeadObject, whose error reply has no body", head, { status: 403 }],
  ] as const)("throw %s with HTTP %d as the SDK does for %s", async (name, status, _label, send, reply) => {
    const fake = s3Exception(name, status);
    expect(shapeOf(fake)).toStrictEqual(shapeOf(await errorFromWire(send, reply)));
    expect(fake.name).toBe(name);
    expect(fake.message).toBe(S3_ERROR_MESSAGE);
    expect(fake.message).not.toContain(name);
  });

  it("make noSuchUpload the SDK's NoSuchUpload, with a fresh error each call", () => {
    expect(shapeOf(noSuchUpload())).toStrictEqual(shapeOf(s3Exception("NoSuchUpload", 404)));
    expect(noSuchUpload()).not.toBe(noSuchUpload());
  });

  it("give a server error the server fault", () => {
    expect(shapeOf(s3Exception("SlowDown", 503))).toMatchObject({ name: "SlowDown", fault: "server", status: 503 });
  });
});

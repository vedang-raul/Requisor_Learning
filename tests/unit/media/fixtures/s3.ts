import { join } from "node:path";
import { Readable } from "node:stream";
import { AccessDenied, NoSuchUpload, NotFound, S3ServiceException } from "@aws-sdk/client-s3";
import type { S3Sender } from "@/lib/media/s3-client";
import { isRefusalOf, loose } from "./errors";

// Stand-ins for S3 in the media core's tests. Nothing here can reach AWS: the credentials are
// made up, the SDK's shared config files point at a path that does not exist, and every
// request goes to a recorder or a capturing handler instead of the network.

/** Made-up static credentials. Presigning signs locally, so no real key is ever needed. */
export const TEST_CREDENTIALS = Object.freeze({
  accessKeyId: "TESTACCESSKEYID",
  secretAccessKey: "test-secret-access-key",
});

const NO_SUCH_FILE = join(__dirname, "no-such-aws-file");

function restoreEnv(saved: Readonly<Record<string, string | undefined>>): void {
  for (const name of Object.keys(process.env)) {
    if (!Object.hasOwn(saved, name)) delete process.env[name];
  }
  Object.assign(process.env, saved);
}

/**
 * Around each test: clears every AWS_ variable, points ~/.aws/config and ~/.aws/credentials at
 * a missing file and turns off the instance metadata lookup, so a client can read nothing real
 * and cannot reach the network for credentials. It never sets AWS_PROFILE.
 */
export function isolateAwsEnvironment(): void {
  let saved: Readonly<Record<string, string | undefined>> = {};
  beforeEach(() => {
    saved = { ...process.env };
    for (const name of Object.keys(process.env)) {
      if (name.startsWith("AWS_")) delete process.env[name];
    }
    process.env.AWS_CONFIG_FILE = NO_SUCH_FILE;
    process.env.AWS_SHARED_CREDENTIALS_FILE = NO_SUCH_FILE;
    process.env.AWS_EC2_METADATA_DISABLED = "true";
  });
  afterEach(() => restoreEnv(saved));
}

/** One command a recorder received: the command's class name and a copy of its input. */
export type SentCommand = { readonly name: string; readonly input: unknown };

/** A recorder fake: send() keeps each command and answers from its class name's queue. */
export type FakeS3 = { readonly client: S3Sender; readonly sent: readonly SentCommand[] };

type Command = { readonly input: unknown; readonly constructor: { readonly name: string } };

/**
 * Replies are queued per command class name, such as "ListPartsCommand". A queued Error is
 * thrown instead of returned. A command with nothing queued fails the test loudly.
 */
export function fakeS3(replies: Readonly<Record<string, readonly unknown[]>> = {}): FakeS3 {
  const sent: SentCommand[] = [];
  const queues = new Map(Object.entries(replies).map(([name, list]) => [name, [...list]]));
  const send = async (command: Command): Promise<unknown> => {
    const name = command.constructor.name;
    sent.push({ name, input: structuredClone(command.input) });
    const queue = queues.get(name) ?? [];
    if (queue.length === 0) throw new Error(`no canned reply for ${name}`);
    const reply = queue.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { client: loose<S3Sender>({ send }), sent };
}

/**
 * The message of every fake S3 error. Like S3's own messages it names an ARN, the account and
 * the bucket, so a test can check that no core message repeats it. It never holds the code.
 */
export const S3_ERROR_MESSAGE =
  "User: arn:aws:iam::111122223333:user/test-uploader is not authorized to perform this request on bucket test-originals";

type ModeledError = new (options: {
  readonly message: string;
  readonly $metadata: { readonly httpStatusCode: number };
}) => S3ServiceException;

// The codes these tests use that the SDK has a class of its own for: a reply with one of these
// codes comes out as that class. Any other code, such as InvalidPart, comes out as an
// S3ServiceException named for the code. s3-error-fakes.test.ts checks both against the SDK.
const MODELED: Readonly<Record<string, ModeledError>> = { AccessDenied, NoSuchUpload, NotFound };

/**
 * An S3 error as the SDK throws it for an error reply: the code as its name, S3's prose as its
 * message, the status in $metadata. Queued in fakeS3, it makes that command fail.
 */
export function s3Exception(name: string, status: number): S3ServiceException {
  const $metadata = { httpStatusCode: status };
  if (Object.hasOwn(MODELED, name)) return new MODELED[name]({ message: S3_ERROR_MESSAGE, $metadata });
  return new S3ServiceException({ name, $fault: status < 500 ? "client" : "server", $metadata, message: S3_ERROR_MESSAGE });
}

/** S3's error for an upload id it does not hold: aborted, completed, or never created. */
export const noSuchUpload = (): S3ServiceException => s3Exception("NoSuchUpload", 404);

/** The parts of an outgoing HTTP request that the tests look at. */
export type CapturedRequest = {
  readonly method: string;
  readonly hostname: string;
  readonly path: string;
  readonly query: Readonly<Record<string, unknown>>;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | undefined;
};

/** A reply the capturing handler gives, in order, one per request. */
export type CannedResponse = {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
};

type HandledRequest = {
  readonly method: string;
  readonly hostname: string;
  readonly path: string;
  readonly query: Readonly<Record<string, unknown>>;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: unknown;
};

type CannedReply = {
  readonly response: { readonly statusCode: number; readonly headers: Record<string, string>; readonly body: Readable };
};

/** A stand-in for the SDK's HTTP handler: handle() records the real request and replies. */
export type CapturingHandler = {
  readonly handler: { readonly handle: (request: HandledRequest) => Promise<CannedReply> };
  readonly requests: readonly CapturedRequest[];
};

const bodyText = (body: unknown): string | undefined =>
  typeof body === "string" ? body : body instanceof Uint8Array ? Buffer.from(body).toString("utf8") : undefined;

export function capturingHandler(...responses: readonly CannedResponse[]): CapturingHandler {
  const requests: CapturedRequest[] = [];
  const queue = [...responses];
  const handle = async (request: HandledRequest): Promise<CannedReply> => {
    const { method, hostname, path, query, headers } = request;
    requests.push({ method, hostname, path, query: { ...query }, headers: { ...headers }, body: bodyText(request.body) });
    const next = queue.shift();
    if (next === undefined) throw new Error("no canned response left");
    const body = Readable.from([Buffer.from(next.body ?? "")]);
    return { response: { statusCode: next.status, headers: { ...next.headers }, body } };
  };
  return { handler: { handle }, requests };
}

/** An S3 error reply as it comes over the wire: the status, and an XML body with the code. */
export const s3ErrorReply = (status: number, code: string): CannedResponse => ({
  status,
  headers: { "content-type": "application/xml" },
  body: `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${S3_ERROR_MESSAGE}</Message><RequestId>R1</RequestId><HostId>H1</HostId></Error>`,
});

// refusesNaming of errors.ts, under the name the S3, upload and playback tests use. The message
// must start with the field: calling an export that does not exist yet throws "(0 ,
// s3_client_1.bucketOrigin) is not a function", a TypeError whose text holds "bucket" and "s3"
// by chance, so a looser check would pass before the code was written.
export { refusesNaming as refusesField } from "./errors";

/** The same for an async call: true when it rejects (or throws) a TypeError that starts with the field. */
export async function rejectsField(call: () => Promise<unknown>, field: string): Promise<boolean> {
  try {
    await call();
  } catch (error) {
    return isRefusalOf(error, field);
  }
  return false;
}

/** Query parameter or header names that ask S3 for a checksum. */
export const checksumNames = (names: Iterable<string>): readonly string[] =>
  [...names].filter((name) => {
    const lower = name.toLowerCase();
    return lower.startsWith("x-amz-checksum") || lower === "x-amz-sdk-checksum-algorithm";
  });

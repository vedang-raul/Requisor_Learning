import {
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  S3Client,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { MEDIA_REGIONS } from "@/lib/media/rules";
import {
  bucketOrigin,
  checkPresignedUrl,
  createS3Client,
  type S3ClientOptions,
  S3ReplyError,
} from "@/lib/media/s3-client";
import type { MediaConfig } from "@/lib/media/types";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { loose, thrownBy } from "./fixtures/errors";
import { handlerSettings } from "./fixtures/http-handler";
import { BAD_BUCKETS, GOOD_BUCKETS } from "./fixtures/rule-samples";
import { capturingHandler, checksumNames, isolateAwsEnvironment, refusesField, TEST_CREDENTIALS } from "./fixtures/s3";

// The one S3 client of the media core (plan task 1.7 and decision 8). Every request here is
// signed with made-up credentials and goes to a stand-in handler or nowhere: presigning is local.

isolateAwsEnvironment();

const ASSET = "3f2b8c1e-6d4a-4e7b-9c2d-1a5f0e8b7c6d";
const KEY = `dev-test/assets/${ASSET}/source.webm`;
const UPLOAD_ID = "test-upload-id";

const offline = (cfg: MediaConfig = TEST_MEDIA_CONFIG, options: S3ClientOptions = {}): S3Client =>
  createS3Client(cfg, { credentials: TEST_CREDENTIALS, ...options });

const presignedPart = async (client: S3Client, bucket = "test-originals"): Promise<URL> => {
  const command = new UploadPartCommand({ Bucket: bucket, Key: KEY, UploadId: UPLOAD_ID, PartNumber: 1 });
  return new URL(await getSignedUrl(client, command, { expiresIn: 900 }));
};

// The CreateMultipartUpload input that createUpload (uploads.ts) builds for a webm original.
const createInput = {
  Bucket: "test-originals",
  Key: KEY,
  ContentType: "video/webm",
  StorageClass: "INTELLIGENT_TIERING",
  ServerSideEncryption: "aws:kms",
  SSEKMSKeyId: TEST_MEDIA_CONFIG.kmsKeyArn,
  BucketKeyEnabled: true,
} as const;

const CREATE_REPLY = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<InitiateMultipartUploadResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">',
  `<Bucket>test-originals</Bucket><Key>${KEY}</Key><UploadId>reply-upload-id</UploadId>`,
  "</InitiateMultipartUploadResult>",
].join("");

describe("createS3Client", () => {
  it.each(MEDIA_REGIONS)("makes the client in %s", async (region) => {
    const client = createS3Client({ ...TEST_MEDIA_CONFIG, region });
    expect(client).toBeInstanceOf(S3Client);
    await expect(client.config.region()).resolves.toBe(region);
  });

  it("resolves both checksum settings to WHEN_REQUIRED", async () => {
    const client = createS3Client(TEST_MEDIA_CONFIG);
    await expect(client.config.requestChecksumCalculation()).resolves.toBe("WHEN_REQUIRED");
    await expect(client.config.responseChecksumValidation()).resolves.toBe("WHEN_REQUIRED");
  });

  it("keeps WHEN_REQUIRED when the environment asks for checksums whenever supported", async () => {
    process.env.AWS_REQUEST_CHECKSUM_CALCULATION = "WHEN_SUPPORTED";
    process.env.AWS_RESPONSE_CHECKSUM_VALIDATION = "WHEN_SUPPORTED";
    const client = createS3Client(TEST_MEDIA_CONFIG);
    await expect(client.config.requestChecksumCalculation()).resolves.toBe("WHEN_REQUIRED");
    await expect(client.config.responseChecksumValidation()).resolves.toBe("WHEN_REQUIRED");
  });

  it("makes a new client on every call", () => {
    expect(createS3Client(TEST_MEDIA_CONFIG)).not.toBe(createS3Client(TEST_MEDIA_CONFIG));
  });

  it("signs with the static credentials it is given", async () => {
    const identity = await offline().config.credentials();
    expect(identity).toMatchObject(TEST_CREDENTIALS);
  });

  it("keeps a session token", async () => {
    const credentials = { ...TEST_CREDENTIALS, sessionToken: "test-session-token" };
    const identity = await createS3Client(TEST_MEDIA_CONFIG, { credentials }).config.credentials();
    expect(identity).toMatchObject(credentials);
  });

  it("never writes into the caller's credentials, which the SDK would otherwise mark", async () => {
    const credentials = { ...TEST_CREDENTIALS };
    await presignedPart(createS3Client(TEST_MEDIA_CONFIG, { credentials }));
    expect(credentials).toStrictEqual({ ...TEST_CREDENTIALS });
  });

  it("takes a frozen configuration and leaves it unchanged", () => {
    const cfg = Object.freeze({ ...TEST_MEDIA_CONFIG });
    expect(() => createS3Client(cfg, Object.freeze({ credentials: TEST_CREDENTIALS }))).not.toThrow();
    expect(cfg).toEqual(TEST_MEDIA_CONFIG);
  });

  it.each([null, undefined, "us-east-2", 7])("refuses %p as the configuration", (cfg) => {
    expect(refusesField(() => createS3Client(loose<MediaConfig>(cfg)), "cfg")).toBe(true);
  });

  it.each(["eu-west-1", "us-gov-west-1", "US-EAST-2", "", undefined, 2])("refuses the Region %p", (region) => {
    expect(refusesField(() => createS3Client(loose<MediaConfig>({ ...TEST_MEDIA_CONFIG, region })), "region")).toBe(true);
  });

  it.each([null, "options", 3])("refuses %p as the options", (options) => {
    expect(refusesField(() => createS3Client(TEST_MEDIA_CONFIG, loose<S3ClientOptions>(options)), "options")).toBe(true);
  });

  it.each([
    ["not an object", "key"],
    ["no secret", { accessKeyId: "TESTACCESSKEYID" }],
    ["an empty key id", { accessKeyId: "", secretAccessKey: "s" }],
    ["a secret that is not text", { accessKeyId: "TESTACCESSKEYID", secretAccessKey: 5 }],
    ["a session token that is not text", { ...TEST_CREDENTIALS, sessionToken: 5 }],
  ])("refuses credentials with %s", (_label, credentials) => {
    const options = loose<S3ClientOptions>({ credentials });
    expect(refusesField(() => createS3Client(TEST_MEDIA_CONFIG, options), "credentials")).toBe(true);
  });

  it.each([["no handle method", { requestTimeout: 1000 }], ["not an object", "handler"]])(
    "refuses a requestHandler with %s",
    (_label, requestHandler) => {
      const options = loose<S3ClientOptions>({ requestHandler });
      expect(refusesField(() => createS3Client(TEST_MEDIA_CONFIG, options), "requestHandler")).toBe(true);
    },
  );

  it("never puts a value in an error message", () => {
    const region = "eu-distinctive-9";
    const secretAccessKey = "distinctive-secret-value";
    const errors = [
      thrownBy(() => createS3Client(loose<MediaConfig>({ ...TEST_MEDIA_CONFIG, region }))),
      thrownBy(() => createS3Client(TEST_MEDIA_CONFIG, loose<S3ClientOptions>({ credentials: { accessKeyId: "", secretAccessKey } }))),
    ];
    for (const error of errors) {
      expect(error).toBeInstanceOf(TypeError);
      expect((error as Error).message).not.toContain(region);
      expect((error as Error).message).not.toContain(secretAccessKey);
    }
  });
});

// C11: an S3 call that stalls must fail, not hold a route open; the SDK sets no timeouts itself.
// There is no cap on the whole request: S3 keeps a long CompleteMultipartUpload alive by sending
// whitespace, so only an idle socket is cut.
describe("createS3Client: network limits", () => {
  it("connects within 3 seconds, lets a socket idle 30 at most, caps no whole request, and keeps an injected handler", async () => {
    const settings = await handlerSettings(createS3Client(TEST_MEDIA_CONFIG));
    expect([settings.connectionTimeout, settings.socketTimeout, settings.requestTimeout]).toEqual([3_000, 30_000, undefined]);
    const capture = capturingHandler();
    expect(createS3Client(TEST_MEDIA_CONFIG, { requestHandler: capture.handler }).config.requestHandler).toBe(capture.handler);
  });

  it("tries a call 3 times at most, though AWS_MAX_ATTEMPTS moves a client made without the pin", async () => {
    process.env.AWS_MAX_ATTEMPTS = "10";
    const unpinned = new S3Client({ region: "us-east-2", credentials: { ...TEST_CREDENTIALS } });
    await expect(unpinned.config.maxAttempts()).resolves.toBe(10);
    await expect(createS3Client(TEST_MEDIA_CONFIG).config.maxAttempts()).resolves.toBe(3);
  });
});

describe("a presigned UploadPart URL", () => {
  it("uses https and the originals bucket's virtual-hosted host", async () => {
    const url = await presignedPart(offline());
    expect(url.protocol).toBe("https:");
    expect(url.host).toBe("test-originals.s3.us-east-2.amazonaws.com");
    expect(url.pathname).toBe(`/${KEY}`);
  });

  it.each(MEDIA_REGIONS)("uses the virtual-hosted host in %s", async (region) => {
    const url = await presignedPart(offline({ ...TEST_MEDIA_CONFIG, region }));
    expect(url.host).toBe(`test-originals.s3.${region}.amazonaws.com`);
  });

  it("lasts 900 seconds and names the part and the upload", async () => {
    const url = await presignedPart(offline());
    expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
    expect(url.searchParams.get("partNumber")).toBe("1");
    expect(url.searchParams.get("uploadId")).toBe(UPLOAD_ID);
  });

  it("carries no x-amz-checksum-* or x-amz-sdk-checksum-algorithm parameter", async () => {
    const url = await presignedPart(offline());
    expect(checksumNames(url.searchParams.keys())).toEqual([]);
  });

  it("signs only the host header, so the browser's PUT needs no other header", async () => {
    const url = await presignedPart(offline());
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("host");
  });

  it.each([
    ["AWS_USE_DUALSTACK_ENDPOINT", "true"],
    ["AWS_USE_FIPS_ENDPOINT", "true"],
    ["AWS_ENDPOINT_URL_S3", "https://example.invalid"],
    ["AWS_ENDPOINT_URL", "https://example.invalid"],
  ])("keeps the host when %s is set", async (name, value) => {
    process.env[name] = value;
    const url = await presignedPart(offline());
    expect(url.origin).toBe("https://test-originals.s3.us-east-2.amazonaws.com");
  });
});

describe("a presigned GetObject URL", () => {
  it("carries no checksum-mode parameter, because responses are checked only when required", async () => {
    const command = new GetObjectCommand({ Bucket: "test-delivery", Key: KEY });
    const url = new URL(await getSignedUrl(offline(), command, { expiresIn: 600 }));
    expect(checksumNames(url.searchParams.keys())).toEqual([]);
  });
});

describe("requests sent through the client, captured by a stand-in handler", () => {
  it("sends CreateMultipartUpload with the SSE-KMS headers and no checksum-algorithm header", async () => {
    const capture = capturingHandler({ status: 200, headers: { "content-type": "application/xml" }, body: CREATE_REPLY });
    const reply = await offline(TEST_MEDIA_CONFIG, { requestHandler: capture.handler })
      .send(new CreateMultipartUploadCommand(createInput));
    expect(reply.UploadId).toBe("reply-upload-id");
    expect(capture.requests).toHaveLength(1);
    const [request] = capture.requests;
    expect(request).toMatchObject({ method: "POST", hostname: "test-originals.s3.us-east-2.amazonaws.com", path: `/${KEY}` });
    expect(Object.keys(request.query)).toContain("uploads");
    expect(request.headers).toMatchObject({
      "x-amz-server-side-encryption": "aws:kms",
      "x-amz-server-side-encryption-aws-kms-key-id": TEST_MEDIA_CONFIG.kmsKeyArn,
      "x-amz-server-side-encryption-bucket-key-enabled": "true",
      "x-amz-storage-class": "INTELLIGENT_TIERING",
      "content-type": "video/webm",
    });
    expect(checksumNames(Object.keys(request.headers))).toEqual([]);
  });

  it("still gives DeleteObjects the checksum S3 requires for it", async () => {
    const body = '<?xml version="1.0" encoding="UTF-8"?><DeleteResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"></DeleteResult>';
    const capture = capturingHandler({ status: 200, headers: { "content-type": "application/xml" }, body });
    await offline(TEST_MEDIA_CONFIG, { requestHandler: capture.handler })
      .send(new DeleteObjectsCommand({ Bucket: "test-delivery", Delete: { Objects: [{ Key: KEY }] } }));
    const [request] = capture.requests;
    expect(request.headers["x-amz-checksum-crc32"]).toMatch(/^[A-Za-z0-9+/]{6}==$/);
  });
});

describe("bucketOrigin", () => {
  it("is the bucket's virtual-hosted https origin, the host the CSP lists", () => {
    expect(bucketOrigin(TEST_MEDIA_CONFIG, "test-originals")).toBe("https://test-originals.s3.us-east-2.amazonaws.com");
    expect(bucketOrigin(TEST_MEDIA_CONFIG, "test-delivery")).toBe("https://test-delivery.s3.us-east-2.amazonaws.com");
  });

  it.each(MEDIA_REGIONS)("matches the origin of a URL the client presigns in %s", async (region) => {
    const cfg = { ...TEST_MEDIA_CONFIG, region };
    expect((await presignedPart(offline(cfg))).origin).toBe(bucketOrigin(cfg, "test-originals"));
  });

  it.each(["Test-Originals", "test.originals", "ab", "", "-test", "test-", "a".repeat(64), 5, undefined])(
    "refuses the bucket name %p",
    (bucket) => {
      expect(refusesField(() => bucketOrigin(TEST_MEDIA_CONFIG, loose<string>(bucket)), "bucket")).toBe(true);
    },
  );

  it("refuses a Region outside the US list", () => {
    const cfg = loose<MediaConfig>({ ...TEST_MEDIA_CONFIG, region: "eu-west-1" });
    expect(refusesField(() => bucketOrigin(cfg, "test-originals"), "region")).toBe(true);
  });

  it("never puts the bucket name in the message", () => {
    const error = thrownBy(() => bucketOrigin(TEST_MEDIA_CONFIG, "Distinctive.Bucket"));
    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toMatch(/^bucket /);
    expect((error as Error).message).not.toContain("Distinctive");
  });
});

// bucketOrigin applies the shared bucket rule of rules.ts, the one config.ts applies to each
// MEDIA_*_BUCKET, so the two cannot drift apart; rules.test.ts holds the rule to these samples.
describe("bucketOrigin and the shared bucket rule", () => {
  it.each(GOOD_BUCKETS)("accepts %j", (bucket) => {
    expect(bucketOrigin(TEST_MEDIA_CONFIG, bucket)).toBe(`https://${bucket}.s3.us-east-2.amazonaws.com`);
  });

  it.each(BAD_BUCKETS)("refuses %j", (bucket) => {
    expect(refusesField(() => bucketOrigin(TEST_MEDIA_CONFIG, bucket), "bucket")).toBe(true);
  });
});

describe("checkPresignedUrl", () => {
  it("returns a URL the client presigned for the bucket, unchanged", async () => {
    const url = (await presignedPart(offline())).href;
    expect(checkPresignedUrl(TEST_MEDIA_CONFIG, "test-originals", url)).toBe(url);
  });

  it("refuses a URL from a client that adds checksums", async () => {
    const plain = new S3Client({ region: "us-east-2", credentials: { ...TEST_CREDENTIALS } });
    const url = (await presignedPart(plain)).href;
    expect(refusesField(() => checkPresignedUrl(TEST_MEDIA_CONFIG, "test-originals", url), "s3")).toBe(true);
  });

  it.each([
    ["another bucket", "https://test-delivery.s3.us-east-2.amazonaws.com/k?X-Amz-Expires=900"],
    ["another Region", "https://test-originals.s3.us-west-2.amazonaws.com/k?X-Amz-Expires=900"],
    ["a dual-stack host", "https://test-originals.s3.dualstack.us-east-2.amazonaws.com/k"],
    ["plain http", "http://test-originals.s3.us-east-2.amazonaws.com/k"],
    ["a path-style URL", "https://s3.us-east-2.amazonaws.com/test-originals/k"],
    ["a port", "https://test-originals.s3.us-east-2.amazonaws.com:8443/k"],
    ["a checksum-mode parameter", "https://test-originals.s3.us-east-2.amazonaws.com/k?x-amz-checksum-mode=ENABLED"],
    ["a checksum algorithm in any case", "https://test-originals.s3.us-east-2.amazonaws.com/k?X-Amz-SDK-Checksum-Algorithm=CRC32"],
    ["user info before the host", "https://user:pw@test-originals.s3.us-east-2.amazonaws.com/k"],
  ])("refuses %s", (_label, url) => {
    expect(refusesField(() => checkPresignedUrl(TEST_MEDIA_CONFIG, "test-originals", url), "s3")).toBe(true);
  });

  it.each(["not a url", "", 7, undefined])("refuses %p as the URL", (url) => {
    expect(refusesField(() => checkPresignedUrl(TEST_MEDIA_CONFIG, "test-originals", loose<string>(url)), "url")).toBe(true);
  });

  it("never puts the URL or its signature in the message", async () => {
    const plain = new S3Client({ region: "us-east-2", credentials: { ...TEST_CREDENTIALS } });
    const url = await presignedPart(plain);
    const signature = url.searchParams.get("X-Amz-Signature") ?? "missing";
    const errors = [url.href, "https://distinctive-host.example.invalid/x", "distinctive-junk"]
      .map((text) => thrownBy(() => checkPresignedUrl(TEST_MEDIA_CONFIG, "test-originals", text)));
    for (const error of errors) {
      expect(error).toBeInstanceOf(TypeError);
      const { message } = error as Error;
      expect(message).toMatch(/^(s3|url) /);
      expect(message).not.toContain(signature);
      expect(message).not.toContain("distinctive");
      expect(message).not.toContain("amazonaws");
    }
  });
});

describe("S3ReplyError", () => {
  it("is an Error named S3ReplyError that keeps its message", () => {
    const error = new S3ReplyError("ListParts reply has no part list");
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("S3ReplyError");
    expect(error.message).toBe("ListParts reply has no part list");
  });
});

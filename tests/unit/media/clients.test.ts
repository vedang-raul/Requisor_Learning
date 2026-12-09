import { MediaConvertClient } from "@aws-sdk/client-mediaconvert";
import { HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { TranscribeClient } from "@aws-sdk/client-transcribe";
import type { StaticCredentials } from "@/lib/media/client-options";
import { MediaConfigError } from "@/lib/media/config";
import { createMediaConvertClient } from "@/lib/media/jobs";
import { presignGet } from "@/lib/media/playback";
import { checkPresignedUrl, createS3Client } from "@/lib/media/s3-client";
import { createTranscribeClient } from "@/lib/media/transcribe";
import type { MediaConfig } from "@/lib/media/types";
import { abortUpload, partPlan, signPartUrls } from "@/lib/media/uploads";
import { expectedBucketOwner, mediaConvertClient, presignS3, s3Sender, transcribeClient } from "@/lib/server/media/clients";
import { resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { loose, thrownBy } from "./fixtures/errors";
import { HLS_PREFIX } from "./fixtures/hls-playlists";
import { capturingHandler, type CapturingHandler, isolateAwsEnvironment, rejectsField, refusesField, TEST_CREDENTIALS } from "./fixtures/s3";
import { restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";
import { KEY, MIB, RULES, TARGET, UPLOAD } from "./fixtures/uploads";

// The app's AWS clients (plan task 2.2, Phase 1 review CF-6 and K5a). The real builders run, but
// each test gives them made-up credentials and a capturing handler, so every request is recorded
// and none can reach AWS.

const mockClientOptions: { current: { credentials?: StaticCredentials; requestHandler?: CapturingHandler["handler"] } } = {
  current: {},
};

jest.mock("@/lib/media/s3-client", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/s3-client")>("@/lib/media/s3-client");
  return {
    ...actual,
    createS3Client: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createS3Client(cfg, mockClientOptions.current)),
  };
});

jest.mock("@/lib/media/jobs", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/jobs")>("@/lib/media/jobs");
  return {
    ...actual,
    createMediaConvertClient: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createMediaConvertClient(cfg, mockClientOptions.current)),
  };
});

jest.mock("@/lib/media/transcribe", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/transcribe")>("@/lib/media/transcribe");
  return {
    ...actual,
    createTranscribeClient: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createTranscribeClient(cfg, mockClientOptions.current)),
  };
});

isolateAwsEnvironment();
restoreSettingsVariables();

const ACCOUNT = "111122223333";
const OWNER_HEADER = "x-amz-expected-bucket-owner";
const SEGMENT = `${HLS_PREFIX}master_720p_00001.ts`;
const OTHER_ACCOUNT_KEY = "arn:aws:kms:us-east-2:444455556666:key/1234abcd-12ab-34cd-56ef-1234567890ab";
const HEAD_REPLY = { status: 200, headers: { "content-length": "0" } };

let capture: CapturingHandler;

// Settings come from process.env, as in a route. Reading them afresh each test rebuilds the clients.
function useSettings(changes: Readonly<Record<string, string | undefined>> = {}): void {
  resetMediaSettingsForTests();
  useSettingsInProcessEnv(changes);
}

beforeEach(() => {
  useSettings();
  capture = capturingHandler(HEAD_REPLY, HEAD_REPLY);
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: capture.handler };
  jest.mocked(createS3Client).mockClear();
  jest.mocked(createMediaConvertClient).mockClear();
  jest.mocked(createTranscribeClient).mockClear();
});
afterAll(() => resetMediaSettingsForTests());

// Every key of a presigned URL's query, and the headers it signs, in lower case.
function presignedNames(url: string): readonly string[] {
  const query = new URL(url).searchParams;
  return [...query.keys(), ...(query.get("X-Amz-SignedHeaders") ?? "").split(";")].map((name) => name.toLowerCase());
}

describe("s3Sender: server-side sends", () => {
  it("adds ExpectedBucketOwner, the account in MEDIA_KMS_KEY_ARN, and leaves the caller's command as it was", async () => {
    const command = new HeadObjectCommand({ Bucket: "test-originals", Key: KEY });
    await s3Sender().send(command);
    expect(capture.requests).toHaveLength(1);
    expect(capture.requests[0]).toMatchObject({ method: "HEAD", hostname: "test-originals.s3.us-east-2.amazonaws.com" });
    expect(capture.requests[0].headers[OWNER_HEADER]).toBe(ACCOUNT);
    expect(command.input).toEqual({ Bucket: "test-originals", Key: KEY });
  });

  it("carries it on the core's own calls too, such as abortUpload", async () => {
    capture = capturingHandler({ status: 204 });
    mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: capture.handler };
    await abortUpload(TEST_MEDIA_CONFIG, s3Sender(), UPLOAD);
    expect(capture.requests).toHaveLength(1);
    expect(capture.requests[0]).toMatchObject({ method: "DELETE", path: `/${TARGET.Key}`, query: { uploadId: TARGET.UploadId } });
    expect(capture.requests[0].headers[OWNER_HEADER]).toBe(ACCOUNT);
  });

  it("always names the media account, even when a command names another", async () => {
    const command = new HeadObjectCommand({ Bucket: "test-originals", Key: KEY, ExpectedBucketOwner: "999999999999" });
    await s3Sender().send(command);
    expect(capture.requests[0].headers[OWNER_HEADER]).toBe(ACCOUNT);
    expect(command.input.ExpectedBucketOwner).toBe("999999999999");
  });

  it("is a frozen object with send alone, not an S3Client, so nothing can presign with it or change it", () => {
    const sender = s3Sender();
    expect(sender).not.toBeInstanceOf(S3Client);
    expect(Object.keys(sender)).toEqual(["send"]);
    expect(Object.isFrozen(sender)).toBe(true);
  });

  it("is refused by signPartUrls and presignGet, which need an S3Client", async () => {
    const sender = loose<S3Client>(s3Sender());
    expect(await rejectsField(() => signPartUrls(TEST_MEDIA_CONFIG, sender, UPLOAD, [{ partNumber: 1, size: 1 }], RULES), "s3")).toBe(true);
    expect(await rejectsField(() => presignGet(TEST_MEDIA_CONFIG, sender, SEGMENT, 120), "s3")).toBe(true);
  });
});

// Whether S3 honours ExpectedBucketOwner on a presigned URL is unverified (plan 2.2), and the
// presigner would carry the header into the URL's query, so presigned URLs leave it out.
describe("presignS3: presigned URLs", () => {
  const PRESIGN_ONLY = "presignS3() only presigns: send through s3Sender(), which carries ExpectedBucketOwner";

  it("is an S3Client from createS3Client, apart from the owner-checked sender", () => {
    expect(presignS3()).toBeInstanceOf(S3Client);
    expect(jest.mocked(createS3Client).mock.results.map(({ value }) => value)).toContain(presignS3());
  });

  // It carries no ExpectedBucketOwner (K5a), so a send through it would be a server-side call
  // without the owner check. Its type still fits S3Sender, so the refusal has to happen at run time.
  it("refuses to send, so no server-side call can go out without ExpectedBucketOwner", async () => {
    const sent = presignS3().send(new HeadObjectCommand({ Bucket: "test-originals", Key: KEY }));
    await expect(sent).rejects.toBeInstanceOf(TypeError);
    await expect(sent).rejects.toThrow(PRESIGN_ONLY);
    expect(capture.requests).toEqual([]);
  });

  it("is refused by the core's send helpers too, such as abortUpload, and nothing is sent", async () => {
    const aborted = abortUpload(TEST_MEDIA_CONFIG, presignS3(), UPLOAD);
    await expect(aborted).rejects.toBeInstanceOf(TypeError);
    await expect(aborted).rejects.toThrow(PRESIGN_ONLY);
    expect(capture.requests).toEqual([]);
  });

  it("keeps send refused: no caller can replace or remove it", async () => {
    const client = presignS3();
    expect(Reflect.set(client, "send", S3Client.prototype.send)).toBe(false);
    expect(Reflect.deleteProperty(client, "send")).toBe(false);
    await expect(client.send(new HeadObjectCommand({ Bucket: "test-originals", Key: KEY }))).rejects.toThrow(PRESIGN_ONLY);
    expect(capture.requests).toEqual([]);
  });

  it("signs part URLs without ExpectedBucketOwner, and they pass checkPresignedUrl", async () => {
    const signed = await signPartUrls(TEST_MEDIA_CONFIG, presignS3(), UPLOAD, partPlan(17 * MIB, RULES), RULES);
    expect(signed).toHaveLength(2);
    for (const { url } of signed) {
      expect(presignedNames(url)).not.toContain(OWNER_HEADER);
      expect(checkPresignedUrl(TEST_MEDIA_CONFIG, "test-originals", url)).toBe(url);
    }
  });

  it("signs playback GETs without ExpectedBucketOwner, and they pass checkPresignedUrl", async () => {
    const url = await presignGet(TEST_MEDIA_CONFIG, presignS3(), SEGMENT, 120);
    expect(presignedNames(url)).not.toContain(OWNER_HEADER);
    expect(new URL(url).searchParams.get("X-Amz-SignedHeaders")).toBe("host");
    expect(checkPresignedUrl(TEST_MEDIA_CONFIG, "test-delivery", url)).toBe(url);
  });

  it("sends nothing while presigning", async () => {
    await signPartUrls(TEST_MEDIA_CONFIG, presignS3(), UPLOAD, [{ partNumber: 1, size: 1 }], RULES);
    await presignGet(TEST_MEDIA_CONFIG, presignS3(), SEGMENT, 120);
    expect(capture.requests).toEqual([]);
  });
});

describe("mediaConvertClient", () => {
  it("is the core's MediaConvert client, in the settings' Region", async () => {
    const client = mediaConvertClient();
    expect(client).toBeInstanceOf(MediaConvertClient);
    expect(await client.config.region()).toBe("us-east-2");
    expect(await client.config.useFipsEndpoint()).toBe(false);
    expect(jest.mocked(createMediaConvertClient).mock.calls).toEqual([[TEST_MEDIA_CONFIG]]);
  });
});

describe("transcribeClient", () => {
  it("transcribeClient is the core's Transcribe client, in the settings' Region", async () => {
    const client = transcribeClient();
    expect(client).toBeInstanceOf(TranscribeClient);
    expect(await client.config.region()).toBe("us-east-2");
    expect(await client.config.useFipsEndpoint()).toBe(false);
    expect(jest.mocked(createTranscribeClient).mock.calls).toEqual([[TEST_MEDIA_CONFIG]]);
  });
});

describe("memoizing", () => {
  it("builds each client once from the settings, and returns the same ones on later calls", () => {
    const first = [presignS3(), s3Sender(), mediaConvertClient(), transcribeClient()];
    const again = [presignS3(), s3Sender(), mediaConvertClient(), transcribeClient()];
    again.forEach((client, index) => expect(client).toBe(first[index]));
    expect(jest.mocked(createS3Client).mock.calls).toEqual([[TEST_MEDIA_CONFIG], [TEST_MEDIA_CONFIG]]);
    expect(createMediaConvertClient).toHaveBeenCalledTimes(1);
    expect(createTranscribeClient).toHaveBeenCalledTimes(1);
  });

  it("builds new clients when the settings are read again, with the new account", async () => {
    const before = presignS3();
    useSettings({ MEDIA_KMS_KEY_ARN: OTHER_ACCOUNT_KEY });
    expect(presignS3()).not.toBe(before);
    await s3Sender().send(new HeadObjectCommand({ Bucket: "test-originals", Key: KEY }));
    expect(capture.requests[0].headers[OWNER_HEADER]).toBe("444455556666");
  });
});

describe("without usable settings", () => {
  const ACCESSORS = [
    ["presignS3", presignS3], ["s3Sender", s3Sender], ["mediaConvertClient", mediaConvertClient], ["transcribeClient", transcribeClient],
  ] as const;

  it.each(ACCESSORS)("%s refuses while MEDIA_PIPELINE is off, and builds nothing", (_name, accessor) => {
    useSettings({ MEDIA_PIPELINE: undefined });
    const error = thrownBy(accessor);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/MEDIA_PIPELINE=on/);
    expect(createS3Client).not.toHaveBeenCalled();
    expect(createMediaConvertClient).not.toHaveBeenCalled();
    expect(createTranscribeClient).not.toHaveBeenCalled();
  });

  it.each(ACCESSORS)("%s passes on the settings' refusal, and builds nothing", (_name, accessor) => {
    useSettings({ MEDIA_PLAYBACK_TOKEN_SECRET: undefined });
    expect(thrownBy(accessor)).toBeInstanceOf(MediaConfigError);
    expect(createS3Client).not.toHaveBeenCalled();
    expect(createMediaConvertClient).not.toHaveBeenCalled();
    expect(createTranscribeClient).not.toHaveBeenCalled();
  });

  it("refuses after the pipeline is switched off, even once the clients were built", () => {
    presignS3();
    useSettingsInProcessEnv({ MEDIA_PIPELINE: "off" });
    expect(() => s3Sender()).toThrow(/MEDIA_PIPELINE=on/);
  });

  // render-jobs.ts gets its MediaConvert client here, so no CreateJob can start in production.
  it.each(ACCESSORS)("%s refuses in production, even once the clients were built (L11)", (_name, accessor) => {
    mediaConvertClient();
    useSettingsInProcessEnv({ NODE_ENV: "production" });
    const error = thrownBy(accessor);
    expect(error).toBeInstanceOf(MediaConfigError);
    expect((error as MediaConfigError).variables).toEqual(["MEDIA_PIPELINE"]);
    expect(createMediaConvertClient).toHaveBeenCalledTimes(1);
    expect(createTranscribeClient).toHaveBeenCalledTimes(1);
  });
});

describe("expectedBucketOwner", () => {
  it("takes the account id from MEDIA_KMS_KEY_ARN", () => {
    expect(expectedBucketOwner(TEST_MEDIA_CONFIG)).toBe(ACCOUNT);
    expect(expectedBucketOwner({ kmsKeyArn: `arn:aws:kms:us-east-1:444455556666:key/mrk-${"0".repeat(32)}` })).toBe("444455556666");
  });

  it.each([
    ["an account id that is too short", "arn:aws:kms:us-east-2:11112222333:key/1234abcd-12ab-34cd-56ef-1234567890ab"],
    ["an account id that is too long", "arn:aws:kms:us-east-2:1111222233334:key/1234abcd-12ab-34cd-56ef-1234567890ab"],
    ["an account id with letters", "arn:aws:kms:us-east-2:zq7111222333:key/1234abcd-12ab-34cd-56ef-1234567890ab"],
    ["no account field", "zq7-not-an-arn"],
    ["an empty value", ""],
    ["a value that is not text", 111122223333],
    ["no value", undefined],
  ])("refuses %s, naming kmsKeyArn and never its value", (_label, kmsKeyArn) => {
    const call = () => expectedBucketOwner(loose<MediaConfig>({ kmsKeyArn }));
    expect(refusesField(call, "kmsKeyArn")).toBe(true);
    // The whole message, so no part of the value can be in it.
    expect((thrownBy(call) as Error).message).toBe("kmsKeyArn must be a KMS key ARN with a 12-digit account id");
  });

  it.each([null, "settings", 7])("refuses %p as the settings", (cfg) => {
    expect(refusesField(() => expectedBucketOwner(loose<MediaConfig>(cfg)), "cfg")).toBe(true);
  });
});

import { S3Client } from "@aws-sdk/client-s3";
import { createS3Client, type S3ClientOptions } from "@/lib/media/s3-client";
import type { MediaConfig } from "@/lib/media/types";
import { partPlan, type PlannedPart, type SignedPart, signPartUrls, type UploadRef, type UploadRules } from "@/lib/media/uploads";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { loose } from "./fixtures/errors";
import { checksumNames, fakeS3, isolateAwsEnvironment, rejectsField, TEST_CREDENTIALS } from "./fixtures/s3";
import { ASSET, GIB, KEY, MIB, RULES, UPLOAD } from "./fixtures/uploads";

// signPartUrls (plan task 1.8, C6): presigned UploadPart URLs that each sign their part's length
// (K5e), so S3 refuses a body of any other size. Presigning runs the real client with made-up
// credentials and never reaches the network.

isolateAwsEnvironment();

const offline = (cfg: MediaConfig = TEST_MEDIA_CONFIG, options: S3ClientOptions = {}): S3Client =>
  createS3Client(cfg, { credentials: TEST_CREDENTIALS, ...options });
const part = (partNumber: unknown, size: unknown = 16 * MIB) => ({ partNumber, size });
const sign = (parts: unknown, rules: UploadRules = RULES, client: unknown = offline()) =>
  signPartUrls(TEST_MEDIA_CONFIG, loose<S3Client>(client), UPLOAD, loose<PlannedPart[]>(parts), rules);
const queryOf = (signed: readonly SignedPart[], index = 0): URLSearchParams => new URL(signed[index].url).searchParams;
const failureOf = (call: () => Promise<unknown>): Promise<unknown> =>
  call().then(() => undefined, (failure: unknown) => failure);
// A cap of 1,024 parts, so only the 8-per-call rule can refuse nine of them.
const WIDE: UploadRules = { partSize: 16 * MIB, maxParts: 1024, maxBytes: 16 * GIB };

// Only the clock is faked (Date), so two calls sign at the same instant. The timers stay real,
// because the SDK runs on promises and timers.
function fakeOnlyTheDate(): void {
  jest.useFakeTimers({
    doNotFake: [
      "hrtime", "nextTick", "performance", "queueMicrotask", "requestAnimationFrame", "cancelAnimationFrame", "requestIdleCallback",
      "cancelIdleCallback", "setImmediate", "clearImmediate", "setInterval", "clearInterval", "setTimeout", "clearTimeout",
    ],
  });
  jest.setSystemTime(new Date("2026-12-01T12:00:00Z"));
}

describe("signPartUrls: the URLs", () => {
  afterEach(() => jest.useRealTimers());

  it("signs one UploadPart URL per part, each lasting 900 seconds, with no checksum parameter", async () => {
    const signed = await sign(partPlan(33 * MIB, RULES));
    expect(signed.map((entry) => entry.partNumber)).toEqual([1, 2, 3]);
    for (const { partNumber, url } of signed) {
      const parsed = new URL(url);
      expect(parsed.origin).toBe("https://test-originals.s3.us-east-2.amazonaws.com");
      expect(parsed.pathname).toBe(`/${KEY}`);
      expect(parsed.searchParams.get("X-Amz-Expires")).toBe("900");
      expect(parsed.searchParams.get("partNumber")).toBe(String(partNumber));
      expect(parsed.searchParams.get("uploadId")).toBe("test-upload-id");
      expect(checksumNames(parsed.searchParams.keys())).toEqual([]);
    }
  });

  // K5e: the length is a signed header, so a PUT of any other size fails S3's signature check.
  // The browser sets Content-Length itself, so the URL carries no length of its own.
  it("signs each part's length as well as its host, and puts no length in the query", async () => {
    const signed = await sign([part(1), part(3, MIB)]);
    for (const index of [0, 1]) {
      const query = queryOf(signed, index);
      expect(query.get("X-Amz-SignedHeaders")).toBe("content-length;host");
      expect([...query.keys()].filter((name) => name.toLowerCase().includes("length"))).toEqual([]);
    }
  });

  it("gives another signature, and nothing else new, when only the part's length changes", async () => {
    fakeOnlyTheDate();
    const [whole, short, again] = await Promise.all([sign([part(1)]), sign([part(1, MIB)]), sign([part(1)])]);
    const unsigned = (signed: readonly SignedPart[]) => [...queryOf(signed)].filter(([name]) => name !== "X-Amz-Signature");
    expect(unsigned(short)).toEqual(unsigned(whole));
    expect(queryOf(short).get("X-Amz-Signature")).not.toBe(queryOf(whole).get("X-Amz-Signature"));
    expect(queryOf(again).get("X-Amz-Signature")).toBe(queryOf(whole).get("X-Amz-Signature"));
  });

  it("returns each part's number, size and URL, in the order asked for, frozen", async () => {
    const signed = await sign([part(3, MIB), part(1)]);
    expect(signed.map(({ partNumber, size }) => [partNumber, size])).toEqual([[3, MIB], [1, 16 * MIB]]);
    expect(signed.map((entry) => Object.keys(entry))).toEqual([["partNumber", "size", "url"], ["partNumber", "size", "url"]]);
    expect(Object.isFrozen(signed)).toBe(true);
    expect(signed.every((entry) => Object.isFrozen(entry))).toBe(true);
  });

  it("signs 8 parts at once, the last part the cap allows, and parts of one byte and of rules.partSize", async () => {
    await expect(sign(Array.from({ length: 8 }, (_, index) => part(index + 1)), WIDE)).resolves.toHaveLength(8);
    await expect(sign([part(1024)], WIDE)).resolves.toHaveLength(1);
    await expect(sign([part(7, 1)])).resolves.toHaveLength(1);
    await expect(sign([part(1, 16 * MIB)])).resolves.toHaveLength(1);
  });
});

describe("signPartUrls: refusals", () => {
  it("refuses 9 parts at once, even when the cap allows each of them", async () => {
    expect(await rejectsField(() => sign(Array.from({ length: 9 }, (_, index) => part(index + 1)), WIDE), "parts")).toBe(true);
  });

  it.each([
    ["parts", "no parts", []],
    ["parts", "a list that is not an array", "1"],
    ["parts[0]", "a bare part number, as the old call took", [1]],
    ["parts[1]", "a list with a hole", [part(1), , part(3)]],
    ["parts[2].partNumber", "a repeated part number", [part(1), part(2), part(1, MIB)]],
    ["parts[0].partNumber", "part 0", [part(0)]],
    ["parts[1].partNumber", "a part past the cap", [part(7, MIB), part(8, MIB)]],
    ["parts[0].partNumber", "a negative part", [part(-1)]],
    ["parts[0].partNumber", "a fractional part number", [part(1.5)]],
    ["parts[0].partNumber", "a part number in text", [part("1")]],
    ["parts[0].size", "an empty part", [part(1, 0)]],
    ["parts[0].size", "a part one byte over rules.partSize", [part(1, 16 * MIB + 1)]],
    ["parts[0].size", "a fractional size", [part(1, 1.5)]],
    ["parts[0].size", "a size in text", [part(1, "1")]],
    ["parts[0].size", "no size", [{ partNumber: 1 }]],
  ])("names %s for %s", async (field, _label, parts) => {
    expect(await rejectsField(() => sign(parts), field)).toBe(true);
  });

  it("refuses a client that is not an S3Client, such as a recorder", async () => {
    expect(await rejectsField(() => sign([part(1)], RULES, fakeS3().client), "s3")).toBe(true);
  });

  it("refuses a client whose URLs carry checksums, or point at another Region", async () => {
    const plain = new S3Client({ region: "us-east-2", credentials: { ...TEST_CREDENTIALS } });
    expect(await rejectsField(() => sign([part(1)], RULES, plain), "s3")).toBe(true);
    const elsewhere = offline({ ...TEST_MEDIA_CONFIG, region: "us-west-2" });
    expect(await rejectsField(() => sign([part(1)], RULES, elsewhere), "s3")).toBe(true);
  });

  it.each([
    ["upload", "no upload", null],
    ["upload.key", "a key under another prefix", { ...UPLOAD, key: `prod/assets/${ASSET}/source.webm` }],
    ["upload.key", "a key without the prefix", { ...UPLOAD, key: `assets/${ASSET}/source.webm` }],
    ["upload.key", "a render's key", { ...UPLOAD, key: `dev-test/assets/${ASSET}/renders/${ASSET}/hls/a.ts` }],
    ["upload.key", "a key that climbs out", { ...UPLOAD, key: `dev-test/assets/${ASSET}/../source.webm` }],
    ["upload.key", "an unknown container", { ...UPLOAD, key: `dev-test/assets/${ASSET}/source.avi` }],
    ["upload.key", "an id in capitals", { ...UPLOAD, key: `dev-test/assets/${ASSET.toUpperCase()}/source.webm` }],
    ["upload.key", "a key that is not text", { ...UPLOAD, key: 5 }],
    ["upload.uploadId", "an empty upload id", { ...UPLOAD, uploadId: "" }],
    ["upload.uploadId", "an upload id with a space", { ...UPLOAD, uploadId: "a b" }],
  ])("names %s for %s", async (field, _label, upload) => {
    const call = () => signPartUrls(TEST_MEDIA_CONFIG, offline(), loose<UploadRef>(upload), [part(1) as PlannedPart], RULES);
    expect(await rejectsField(call, field)).toBe(true);
  });

  it("refuses rules it cannot use", async () => {
    expect(await rejectsField(() => sign([part(1)], loose<UploadRules>({ ...RULES, maxParts: 0 })), "rules.maxParts")).toBe(true);
  });

  it("never puts the key, the upload id, or a part's number or size in an error message", async () => {
    const signWith = (upload: unknown, parts: unknown) =>
      failureOf(() => signPartUrls(TEST_MEDIA_CONFIG, offline(), loose<UploadRef>(upload), loose<PlannedPart[]>(parts), RULES));
    const errors = await Promise.all([
      signWith({ ...UPLOAD, key: "distinctive/key" }, [part(1)]),
      signWith({ ...UPLOAD, uploadId: "distinctive id" }, [part(1)]),
      signWith(UPLOAD, [part(987_654)]),
      signWith(UPLOAD, [part(1, 876_543_219)]),
    ]);
    const messages = errors.map((error) => (error as Error).message);
    expect(messages.map((message) => message.split(" ")[0])).toEqual(["upload.key", "upload.uploadId", "parts[0].partNumber", "parts[0].size"]);
    expect(messages.join(" ")).not.toMatch(/distinctive|987654|876543219/);
  });
});

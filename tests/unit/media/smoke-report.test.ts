import { readFileSync } from "node:fs";
import { join } from "node:path";
import { S3ServiceException } from "@aws-sdk/client-s3";
import { loadMediaConfig } from "@/lib/media/config";
import { PlaylistError } from "@/lib/media/playlist-syntax";
import { UploadAbortError } from "@/lib/media/uploads";
import {
  asksForChecksum,
  check,
  checkLabel,
  deniedAction,
  describeError,
  failedChecks,
  replyDetail,
  replyFailure,
  reportChecks,
  runCheckStep,
  runCheckStepWithValue,
  runStep,
  s3ErrorCode,
  seconds,
  SmokeFailure,
} from "../../smoke/smoke-report";
import { TEST_MEDIA_ENV } from "./fixtures/config";
import { loose, thrownBy } from "./fixtures/errors";

// The smoke run's output helpers (plan task 1.13). The run may print step names, timings, ids
// and pass or fail, never a value from AWS: these tests feed each helper errors and replies
// that carry made-up secrets and check that none of them comes out.

const SECRET_TEXT = "AKIAIOSFODNN7EXAMPLE test-originals https://test-originals.s3.us-east-2.amazonaws.com/x";
const LEAKS = ["AKIAIOSFODNN7EXAMPLE", "test-originals", "https://", "amazonaws"];
const holdsLeak = (text: string): boolean => LEAKS.some((leak) => text.includes(leak));

const S3_ERROR = (code: string, message = SECRET_TEXT): string =>
  `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${message}</Message><RequestId>R</RequestId></Error>`;

const OBJECT_LOCK = "Content-MD5 OR x-amz-checksum- HTTP header is required for Put Part requests with Object Lock parameters";

// An AccessDenied as S3, KMS, IAM and MediaConvert word it: the caller's ARN and account, the
// resource with its bucket and key, and the action, twice. Only the action may come out.
const DENIED = (action: string): string =>
  `User: arn:aws:iam::111122223333:user/alma41-app-dev-media is not authorized to perform: ${action} on resource: ` +
  `"arn:aws:s3:::test-originals/dev-test/assets/x/source.webm" because no identity-based policy allows the ${action} action`;
const DENIED_LEAKS = ["arn:", "111122223333", "alma41-app-dev-media", "test-originals", "dev-test", "source.webm", "resource", "policy"];
const deniedLeaks = (text: string): readonly string[] => DENIED_LEAKS.filter((leak) => text.includes(leak));

/** A reporter whose clock moves on 250 ms each time it is read, and the lines it was given. */
function reporter() {
  const lines: string[] = [];
  let clock = 0;
  const now = (): number => {
    clock += 250;
    return clock;
  };
  return { lines, reporter: { log: (line: string) => lines.push(line), now } };
}

describe("describeError", () => {
  it("gives a SmokeFailure's own message, which the smoke run writes from fixed text", () => {
    expect(describeError(new SmokeFailure("the job did not finish within 15 minutes"))).toBe("the job did not finish within 15 minutes");
  });

  it("names each bad setting and its rule, never its value", () => {
    const error = thrownBy(() => loadMediaConfig({ ...TEST_MEDIA_ENV, MEDIA_KMS_KEY_ARN: "arn:aws:kms:us-east-2:111122223333:alias/x" }));
    const text = describeError(error);
    expect(text).toContain("MEDIA_KMS_KEY_ARN");
    expect(text).not.toContain("alias/x");
    expect(text).not.toContain("111122223333");
  });

  it("gives a refused playlist's reason and line", () => {
    expect(describeError(new PlaylistError("key_count", 9))).toBe("PlaylistError key_count at line 9");
    expect(describeError(new PlaylistError("bad_structure", null))).toBe("PlaylistError bad_structure in the whole playlist");
  });

  it("gives a failed abort's part-check reason, and the abort's error by its plain tokens only", () => {
    const cause = new S3ServiceException({
      name: "AccessDenied", $fault: "client", $metadata: { httpStatusCode: 403 }, message: DENIED("s3:AbortMultipartUpload"),
    });
    const text = describeError(new UploadAbortError("etag_mismatch", cause));
    expect(text).toBe("UploadAbortError etag_mismatch; the abort failed with AccessDenied, HTTP 403, denied s3:AbortMultipartUpload");
    expect(deniedLeaks(text)).toEqual([]);
  });

  it.each([
    ["a network failure", new TypeError("fetch failed", { cause: Object.assign(new Error(SECRET_TEXT), { code: "ECONNRESET" }) }),
      "TypeError, ECONNRESET"],
    ["an error with no plain name", Object.assign(new Error(SECRET_TEXT), { name: SECRET_TEXT }), "an error with no plain name"],
    ["a thrown value that is not an error", SECRET_TEXT, "a thrown value that is not an error"],
    ["a failed abort with detail of its own, given by name only", new UploadAbortError("gap", new Error(SECRET_TEXT)), "UploadAbortError"],
  ])("describes a failed abort whose error is %s", (_label, cause, described) => {
    const text = describeError(new UploadAbortError("missing_part", cause));
    expect(text).toBe(`UploadAbortError missing_part; the abort failed with ${described}`);
    expect(holdsLeak(text)).toBe(false);
  });

  // The cause is described once, never through describeError again, so a loop cannot hang the run.
  it("describes a failed abort whose cause is itself", () => {
    const looped = new UploadAbortError("gap", undefined);
    looped.cause = looped;
    expect(describeError(looped)).toBe("UploadAbortError gap; the abort failed with UploadAbortError");
  });

  it("gives an SDK error's name and HTTP status, never its message", () => {
    const error = new S3ServiceException({ name: "AccessDenied", $fault: "client", $metadata: { httpStatusCode: 403 }, message: SECRET_TEXT });
    expect(describeError(error)).toBe("AccessDenied, HTTP 403");
  });

  it("adds the IAM action an AccessDenied names, and nothing else from its message", () => {
    const error = new S3ServiceException({
      name: "AccessDenied", $fault: "client", $metadata: { httpStatusCode: 403 }, message: DENIED("kms:Decrypt"),
    });
    const text = describeError(error);
    expect(text).toBe("AccessDenied, HTTP 403, denied kms:Decrypt");
    expect(deniedLeaks(text)).toEqual([]);
  });

  it("adds the action of a MediaConvert refusal, such as the PassRole that CreateJob needs", () => {
    const error = Object.assign(new Error(DENIED("iam:PassRole")), { name: "ForbiddenException", $metadata: { httpStatusCode: 403 } });
    expect(describeError(error)).toBe("ForbiddenException, HTTP 403, denied iam:PassRole");
  });

  it("gives a failed fetch's name and its cause's system code, never the host it tried", () => {
    const cause = Object.assign(new Error(`getaddrinfo ENOTFOUND ${SECRET_TEXT}`), { code: "ENOTFOUND", hostname: "test-originals" });
    expect(describeError(new TypeError("fetch failed", { cause }))).toBe("TypeError, ENOTFOUND");
    expect(describeError(Object.assign(new Error(SECRET_TEXT), { code: "UND_ERR_CONNECT_TIMEOUT" }))).toBe("Error, UND_ERR_CONNECT_TIMEOUT");
  });

  it("gives a file error's code, never the path", () => {
    const error = Object.assign(new Error("ENOENT: no such file or directory, open '/Users/someone/secret.webm'"), { code: "ENOENT" });
    expect(describeError(error)).toBe("Error, ENOENT");
  });

  // node:fs, undici and DOMException make their errors outside Jest's sandbox, where Error is
  // another constructor, so instanceof Error is false for them.
  it("describes an error made outside the test's realm", () => {
    const error = thrownBy(() => readFileSync(join(__dirname, "no-such-smoke-file")));
    expect(error instanceof Error).toBe(false);
    expect(describeError(error)).toBe("Error, ENOENT");
  });

  it("gives a timeout's name", () => {
    expect(describeError(new DOMException("The operation was aborted due to timeout", "TimeoutError"))).toBe("TimeoutError");
  });

  it.each([
    ["a name that is not a plain word", Object.assign(new Error(SECRET_TEXT), { name: SECRET_TEXT })],
    ["an all-capitals name, which could be an access key id", Object.assign(new Error("x"), { name: "AKIAIOSFODNN7EXAMPLE" })],
  ])("leaves out %s", (_label, error) => {
    expect(describeError(error)).toBe("an error with no plain name");
  });

  it.each([
    ["an access key id", "AKIAIOSFODNN7EXAMPLE"],
    ["text with spaces", "not a code"],
    ["a lowercase word", "enoent"],
  ])("leaves out a code that is %s", (_label, code) => {
    expect(describeError(Object.assign(new Error("x"), { code }))).toBe("Error");
  });

  it("leaves out a status that is not an HTTP status", () => {
    const error = Object.assign(new Error("x"), { name: "Throttling", $metadata: { httpStatusCode: "403" } });
    expect(describeError(error)).toBe("Throttling");
    expect(describeError(Object.assign(new Error("x"), { $metadata: { httpStatusCode: 1234 } }))).toBe("Error");
  });

  it.each([SECRET_TEXT, 42, null, undefined])("says only that a non-error was thrown for %p", (value) => {
    expect(describeError(value)).toBe("a thrown value that is not an error");
  });
});

describe("s3ErrorCode", () => {
  it("reads the Code of an S3 XML error body", () => {
    expect(s3ErrorCode(S3_ERROR("AccessDenied"))).toBe("AccessDenied");
    expect(s3ErrorCode(S3_ERROR("KMS.DisabledException"))).toBe("KMS.DisabledException");
  });

  it.each([
    ["no error body", ""],
    ["a body without a code", "<Error><Message>x</Message></Error>"],
    ["a code that is not a plain word", S3_ERROR(SECRET_TEXT)],
    ["an all-capitals code", S3_ERROR("AKIAIOSFODNN7EXAMPLE")],
  ])("gives undefined for %s", (_label, body) => {
    expect(s3ErrorCode(body)).toBeUndefined();
  });
});

describe("deniedAction", () => {
  it.each(["s3:PutObject", "s3:ListMultipartUploadParts", "kms:GenerateDataKey", "kms:Decrypt", "iam:PassRole", "mediaconvert:CreateJob"])(
    "cuts %s, and only it, out of an AccessDenied that holds an ARN, an account id and a bucket name",
    (action) => {
      expect(deniedAction(DENIED(action))).toBe(action);
    },
  );

  it("reads an action that ends the message, or a sentence", () => {
    expect(deniedAction("User: arn:aws:iam::111122223333:user/x is not authorized to perform: mediaconvert:GetJob")).toBe("mediaconvert:GetJob");
    expect(deniedAction("not authorized to perform: s3:GetObject. Check the policy")).toBe("s3:GetObject");
  });

  it.each([
    ["names no action", "User: arn:aws:iam::111122223333:user/x is not authorized to perform this request on bucket test-originals"],
    ["holds an ARN where the action would be", "is not authorized to perform: arn:aws:iam::111122223333:root"],
    ["names a service the run never calls", "is not authorized to perform: sts:GetCallerIdentity on resource: x"],
    ["names an action in lowercase", "is not authorized to perform: s3:putobject on resource: x"],
    ["names an action that runs into other characters", "is not authorized to perform: s3:PutObject/test-originals"],
    ["names an action longer than any AWS action", `is not authorized to perform: s3:${"A".repeat(65)} on resource: x`],
    ["has the action without AWS's words before it", `${SECRET_TEXT} s3:PutObject`],
  ])("gives undefined for a message that %s", (_label, text) => {
    expect(deniedAction(text)).toBeUndefined();
  });

  it.each([42, null, undefined, { message: DENIED("s3:PutObject") }])("gives undefined for %p, which is not text", (value) => {
    expect(deniedAction(loose<string>(value))).toBeUndefined();
  });
});

describe("asksForChecksum", () => {
  it("is true when S3 asks for Content-MD5 or a checksum, as Object Lock can", () => {
    expect(asksForChecksum(S3_ERROR("InvalidRequest", OBJECT_LOCK))).toBe(true);
    expect(asksForChecksum(S3_ERROR("InvalidRequest", "Missing required header for this request: x-amz-sdk-checksum-algorithm"))).toBe(true);
  });

  it("is false for other errors", () => {
    expect(asksForChecksum(S3_ERROR("AccessDenied"))).toBe(false);
  });
});

describe("replyFailure", () => {
  it("gives the HTTP status, the S3 code and the checksum flag, never the message", async () => {
    const failure = await replyFailure("part 2 PUT", new Response(S3_ERROR("InvalidRequest", OBJECT_LOCK), { status: 400 }));
    expect(failure).toBeInstanceOf(SmokeFailure);
    expect(failure.message).toBe("part 2 PUT: HTTP 400, InvalidRequest, asks for Content-MD5 or a checksum");
  });

  it("leaves out what it cannot vouch for", async () => {
    const denied = await replyFailure("segment GET", new Response(S3_ERROR("AccessDenied"), { status: 403 }));
    expect(denied.message).toBe("segment GET: HTTP 403, AccessDenied");
    const bare = await replyFailure("segment GET", new Response(SECRET_TEXT, { status: 500 }));
    expect(bare.message).toBe("segment GET: HTTP 500");
  });

  it("adds the IAM action an S3 AccessDenied body names, and nothing else from the body", async () => {
    const failure = await replyFailure("part 1 PUT", new Response(S3_ERROR("AccessDenied", DENIED("s3:PutObject")), { status: 403 }));
    expect(failure.message).toBe("part 1 PUT: HTTP 403, AccessDenied, denied s3:PutObject");
    expect(deniedLeaks(failure.message)).toEqual([]);
  });
});

describe("replyDetail", () => {
  it("gives the status, S3's code, the denied action and the checksum flag, in that order", async () => {
    const body = S3_ERROR("AccessDenied", `${DENIED("kms:GenerateDataKey")}; ${OBJECT_LOCK}`);
    expect(await replyDetail(new Response(body, { status: 403 }))).toBe(
      "HTTP 403, AccessDenied, denied kms:GenerateDataKey, asks for Content-MD5 or a checksum",
    );
  });

  it("gives the status alone for a body it cannot vouch for", async () => {
    expect(await replyDetail(new Response(SECRET_TEXT, { status: 404 }))).toBe("HTTP 404");
    expect(await replyDetail(new Response(null, { status: 503 }))).toBe("HTTP 503");
  });

  it("gives the status alone when the body cannot be read, and never the read's error", async () => {
    const broken = new ReadableStream({ start: (controller) => controller.error(new Error(SECRET_TEXT)) });
    expect(await replyDetail(new Response(broken, { status: 500 }))).toBe("HTTP 500");
  });
});

describe("seconds", () => {
  it("writes milliseconds as seconds with one decimal", () => {
    expect(seconds(1234)).toBe("1.2");
    expect(seconds(0)).toBe("0.0");
  });
});

describe("runStep", () => {
  it("logs the step's pass and time, and returns its value", async () => {
    const { lines, reporter: rep } = reporter();
    await expect(runStep(rep, "1 create upload", async () => "value")).resolves.toBe("value");
    expect(lines).toEqual(["1 create upload: pass (0.3 s)"]);
  });

  it("logs a failure with only the error's safe description, then throws a SmokeFailure with no cause", async () => {
    const { lines, reporter: rep } = reporter();
    const sdkError = new S3ServiceException({ name: "AccessDenied", $fault: "client", $metadata: { httpStatusCode: 403 }, message: SECRET_TEXT });
    const failure = await runStep(rep, "1 create upload", async () => Promise.reject(sdkError)).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SmokeFailure);
    expect((failure as Error).message).toBe("1 create upload failed: AccessDenied, HTTP 403");
    expect(Object.hasOwn(failure as object, "cause")).toBe(false);
    expect(lines).toEqual(["1 create upload: FAIL (0.3 s): AccessDenied, HTTP 403"]);
    expect(holdsLeak(lines.join("\n") + (failure as Error).message)).toBe(false);
  });
});

describe("checks", () => {
  it("labels a check with its detail", () => {
    expect(checkLabel(check("5 rendition 1 has exactly one key line", false, "found 7"))).toBe("5 rendition 1 has exactly one key line (found 7)");
    expect(checkLabel(check("6 the segment is encrypted", true))).toBe("6 the segment is encrypted");
  });

  it("makes frozen checks", () => {
    expect(Object.isFrozen(check("x", true))).toBe(true);
  });

  it("lists the labels of the failed checks only", () => {
    expect(failedChecks([check("a", true), check("b", false, "found 2"), check("c", false)])).toEqual(["b (found 2)", "c"]);
  });

  it("logs each check under its step and returns them", () => {
    const { lines, reporter: rep } = reporter();
    const checks = [check("a", true), check("b", false, "found 2")];
    expect(reportChecks(rep, checks)).toBe(checks);
    expect(lines).toEqual(["  a: pass", "  b (found 2): FAIL"]);
  });
});

describe("runCheckStep", () => {
  it("logs a pass when every check passes, then each check", async () => {
    const { lines, reporter: rep } = reporter();
    const checks = await runCheckStep(rep, "7 check CORS", async () => [check("a", true)]);
    expect(checks).toEqual([check("a", true)]);
    expect(lines).toEqual(["7 check CORS: pass (0.3 s)", "  a: pass"]);
  });

  it("logs a FAIL when any check fails", async () => {
    const { lines, reporter: rep } = reporter();
    await runCheckStep(rep, "7 check CORS", async () => [check("a", true), check("b", false)]);
    expect(lines).toEqual(["7 check CORS: FAIL (0.3 s)", "  a: pass", "  b: FAIL"]);
  });

  it("turns an error into one failed check, so the steps after it still run", async () => {
    const { lines, reporter: rep } = reporter();
    const checks = await runCheckStep(rep, "6 fetch a segment", async () => Promise.reject(new PlaylistError("outside_render", 8)));
    expect(failedChecks(checks)).toEqual(["6 fetch a segment ran to the end (PlaylistError outside_render at line 8)"]);
    expect(lines[0]).toBe("6 fetch a segment: FAIL (0.3 s)");
  });
});

describe("runCheckStepWithValue", () => {
  it("logs the step as runCheckStep does, and hands on the step's value with its checks", async () => {
    const { lines, reporter: rep } = reporter();
    const found = await runCheckStepWithValue(rep, "5 read playlists", async () => ({ checks: [check("a", true)], value: ["media"] }), []);
    expect(found).toEqual({ checks: [check("a", true)], value: ["media"] });
    expect(Object.isFrozen(found)).toBe(true);
    expect(lines).toEqual(["5 read playlists: pass (0.3 s)", "  a: pass"]);
  });

  it("logs a FAIL and still hands on the value when a check fails", async () => {
    const { lines, reporter: rep } = reporter();
    const found = await runCheckStepWithValue(rep, "5 read playlists", async () => ({ checks: [check("b", false, "found 2")], value: 7 }), 0);
    expect(found.value).toBe(7);
    expect(lines).toEqual(["5 read playlists: FAIL (0.3 s)", "  b (found 2): FAIL"]);
  });

  it("turns an error into one failed check and hands on the fallback value", async () => {
    const { lines, reporter: rep } = reporter();
    const found = await runCheckStepWithValue(rep, "5 read playlists", async () => Promise.reject(new PlaylistError("bad_tag", 5)), ["none"]);
    expect(found.value).toEqual(["none"]);
    expect(failedChecks(found.checks)).toEqual(["5 read playlists ran to the end (PlaylistError bad_tag at line 5)"]);
    expect(lines).toEqual(["5 read playlists: FAIL (0.3 s)", "  5 read playlists ran to the end (PlaylistError bad_tag at line 5): FAIL"]);
  });
});

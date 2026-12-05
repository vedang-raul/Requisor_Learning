// The readers behind the part uploader (plan task 3.1): what a Retry-After header, the parts route's
// signed URLs, complete's 200, the routes' refusals and S3's PUT statuses mean to it. Each is pure,
// so these tables are the whole contract. upload-answers-contract.test.ts reads the routes' own
// refusals with them.
import type { PlannedPart } from "@/lib/media/parts";
import { completeOutcomeOf, putAnswerOf, readSignedParts, refusalOf, retryAfterMsOf } from "@/lib/media/upload-answers";
import { MIB } from "./fixtures/uploads";

/** What each value gives, beside the value, so a failure names it. */
const each = <T>(values: readonly T[], read: (value: T) => unknown): readonly unknown[] => values.map((value) => [value, read(value)]);
const all = (values: readonly unknown[], result: unknown): readonly unknown[] => values.map((value) => [value, result]);

describe("upload-answers", () => {
  it("retryAfterMsOf reads whole seconds and nothing else", () => {
    expect(each(["0", "1", "7", "60", "61", "999999999"], retryAfterMsOf))
      .toEqual([["0", 0], ["1", 1000], ["7", 7000], ["60", 60_000], ["61", 61_000], ["999999999", 999_999_999_000]]);
    // rate-limit.ts:75 sends whole seconds. A date, a fraction, a sign, a space, an empty value,
    // ten digits or a digit from another script gives null, and the caller falls back to its backoff.
    const unread = [null, "", " 7", "7 ", "+7", "-7", "1.5", "1e3", "0x10", "7s", "Wed, 21 Oct 2026 07:28:00 GMT", "1000000000",
      String.fromCharCode(0x0663)];
    expect(each(unread, retryAfterMsOf)).toEqual(all(unread, null));
  });

  it("readSignedParts takes exactly the wanted parts", () => {
    const wanted: readonly PlannedPart[] = [{ partNumber: 4, size: 16 * MIB }, { partNumber: 5, size: 3 * MIB }];
    const url = (n: number): string => `https://test-originals.s3.us-east-2.amazonaws.com/key?partNumber=${n}&X-Amz-Signature=ab12`;
    const four = { partNumber: 4, size: 16 * MIB, url: url(4) };
    const five = { partNumber: 5, size: 3 * MIB, url: url(5) };
    const read = readSignedParts({ parts: [four, five] }, wanted);
    expect(read).toEqual([four, five]);
    expect([Object.isFrozen(read), read?.every((part) => Object.isFrozen(part))]).toEqual([true, true]);
    // In any order, so long as each wanted part comes once; other fields are left behind.
    expect(readSignedParts({ parts: [{ ...five, expires: 900 }, four], note: "x" }, wanted)).toEqual([five, four]);
    // The drain call before complete asks for no part and gets none.
    expect(readSignedParts({ parts: [] }, [])).toEqual([]);
    const unread: readonly unknown[] = [
      null, undefined, "parts", 7, [four, five], {}, { parts: null }, { parts: { 0: four, 1: five } }, { parts: [] },
      { parts: [four] }, { parts: [four, five, { ...five, partNumber: 6 }] }, { parts: [four, four] },
      { parts: [four, { ...five, partNumber: 6 }] }, { parts: [four, { ...five, partNumber: "5" }] },
      { parts: [four, { ...five, size: 16 * MIB }] }, { parts: [four, { ...five, size: String(3 * MIB) }] },
      { parts: [four, { ...five, url: url(5).replace("https:", "http:") }] }, { parts: [four, { ...five, url: 5 }] },
      { parts: [four, { ...five, url: "not a url" }] }, { parts: [four, { partNumber: 5, size: 3 * MIB }] }, { parts: [four, null] },
    ];
    expect(each(unread, (body) => readSignedParts(body, wanted))).toEqual(all(unread, null));
  });

  it("completeOutcomeOf maps complete's 200 answers", () => {
    const done = ["uploaded", "processing", "ready", "failed", "quarantined"];
    expect(each(done, (status) => completeOutcomeOf({ status }))).toEqual(done.map((status) => [status, { kind: "completed", status }]));
    // CreateJob's refusal answers failed with an error beside it (complete/route.ts:47).
    expect(completeOutcomeOf({ status: "failed", error: "The video could not be processed." })).toEqual({ kind: "completed", status: "failed" });
    expect(completeOutcomeOf({ status: "rejected", reason: "wrong_file_type" }))
      .toEqual({ kind: "stopped", reason: "rejected", rejectReason: "wrong_file_type" });
    // afterUpload answers an upload already rejected with its status alone (complete/route.ts:113).
    expect([completeOutcomeOf({ status: "rejected" }), completeOutcomeOf({ status: "rejected", reason: 7 })])
      .toEqual([{ kind: "stopped", reason: "rejected", rejectReason: null }, { kind: "stopped", reason: "rejected", rejectReason: null }]);
    expect([completeOutcomeOf({ status: "deleting" }), completeOutcomeOf({ status: "deleted" })])
      .toEqual([{ kind: "stopped", reason: "upload_gone", rejectReason: null }, { kind: "stopped", reason: "upload_gone", rejectReason: null }]);
    const unread: readonly unknown[] = [
      null, undefined, "processing", ["processing"], {}, { status: null }, { status: 3 }, { status: "awaiting_upload" },
      { status: "uploading" }, { status: "Ready" }, { status: "constructor" }, { status: "toString" },
    ];
    expect(each(unread, completeOutcomeOf)).toEqual(all(unread, null));
  });

  it("refusalOf maps the routes' refusals (including a 405 and a 422 giving unexpected)", () => {
    const reason = (status: number, body: unknown = { error: "Refused." }): unknown => refusalOf(status, body);
    const plain = (stop: string): unknown => ({ reason: stop, rejectReason: null });
    expect([reason(401), reason(403), reason(404)]).toEqual([plain("signed_out"), plain("forbidden"), plain("not_found")]);
    // The pending-approval gate's 403 (middleware.ts:186-194) is a 403 like any other; the status
    // decides first, whatever code comes with it.
    expect(reason(403, { error: "Waiting.", code: "pending_approval" })).toEqual(plain("forbidden"));
    expect([reason(401, { code: "replaced" }), reason(404, { code: "expired" })]).toEqual([plain("signed_out"), plain("not_found")]);
    const codes = ["replaced", "expired", "wrong_state", "upload_gone"];
    expect(each(codes, (code) => refusalOf(409, { error: "Refused.", code }))).toEqual(codes.map((code) => [code, plain(code)]));
    expect(reason(409, { error: "Refused.", code: "rejected", reason: "part_too_large" }))
      .toEqual({ reason: "rejected", rejectReason: "part_too_large" });
    expect([reason(409, { code: "rejected" }), reason(409, { code: "rejected", reason: ["gap"] })])
      .toEqual([plain("rejected"), plain("rejected")]);
    // Any other 409, a 400, a 413 or any other status, and a body that isn't an object (or wasn't
    // JSON, which the caller passes as undefined), which has no code.
    const odd: readonly (readonly [number, unknown])[] = [
      [409, { code: "live" }], [409, { code: "upload_exists" }], [409, { code: "not_pending" }], [409, { code: "constructor" }],
      [409, { error: "Refused." }], [409, null], [409, undefined], [409, "replaced"], [409, ["replaced"]],
      [400, { code: "replaced" }], [413, {}], [405, {}], [410, {}], [422, {}], [418, {}], [500, {}], [200, {}],
    ];
    expect(each(odd, ([status, body]) => refusalOf(status, body))).toEqual(all(odd, plain("unexpected")));
  });

  it("putAnswerOf sorts S3's answers (200 and 204 give ok; 400, 403 and 404 give fresh_url; 408, 429, 500, 502, 503 and 504 give retry; 401, 405, 409, 411, 412 and 501 give refused)", () => {
    const sorted = (statuses: readonly number[]): readonly unknown[] => each(statuses, putAnswerOf);
    expect(sorted([200, 204, 201, 299])).toEqual(all([200, 204, 201, 299], "ok"));
    // A 400 too: S3 answers an expired session token with 400 ExpiredToken, which only a new signature fixes.
    expect(sorted([400, 403, 404])).toEqual(all([400, 403, 404], "fresh_url"));
    expect(sorted([408, 429, 500, 502, 503, 504])).toEqual(all([408, 429, 500, 502, 503, 504], "retry"));
    const refusedStatuses = [401, 405, 409, 411, 412, 501, 0, 199, 300, 304, 413, 505];
    expect(sorted(refusedStatuses)).toEqual(all(refusedStatuses, "refused"));
  });
});

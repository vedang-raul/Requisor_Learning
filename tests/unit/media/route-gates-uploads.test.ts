// What the upload routes add to the shared route checks (build 2.5a, pre-flight C19 and C20): the
// seven new route names, the 409, 413 and 502 answers, the fields a refusal may carry besides its
// message, the answer to a failed AWS call, and the JSON body check. A log line still holds a fixed
// event, the route and an error's name, plus S3's HTTP status for an AWS failure: never a message,
// which for AWS names the account, buckets and ARNs. Task 5.3b adds Try again's route,
// auto_captions, and its four codes: auto_captions_off, _active, _limit and _exists. FB-LANGS (task C3,
// design 3.6) adds the caption languages' two routes, caption_settings and caption_translate, and their
// five codes: translation_off, _active, _limit, _exists and _refused.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { DeliveryTextError } from "@/lib/media/delivery";
import { MediaConvertReplyError } from "@/lib/media/jobs";
import { PlaylistError } from "@/lib/media/playlist-syntax";
import { S3ReplyError } from "@/lib/media/s3-client";
import { UploadAbortError } from "@/lib/media/uploads";
import {
  NO_STORE, awsFailure, isMediaRoute, jsonBodyOrRefusal, refusal, routeFailure, type MediaRoute, type RefusalExtra,
  type RefusalStatus,
} from "@/lib/server/media/route-gates";
import { isRefusalOf, loose, thrownBy } from "./fixtures/errors";
import { S3_ERROR_MESSAGE, isolateAwsEnvironment, s3Exception } from "./fixtures/s3";

isolateAwsEnvironment();

let logged: jest.SpyInstance[] = [];

beforeEach(() => {
  logged = (["error", "warn", "info", "log", "debug"] as const).map((level) => jest.spyOn(console, level).mockImplementation(() => undefined));
});

afterEach(() => {
  for (const spy of logged) spy.mockRestore();
});

const consoleLines = (): readonly string[] => logged.flatMap((spy) => spy.mock.calls.map((args: unknown[]) => args.map(String).join(" ")));
const onlyLine = (): Record<string, unknown> => {
  const lines = consoleLines();
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0]) as Record<string, unknown>;
};
const bodyOf = async (response: Response): Promise<unknown> => response.json();
const UNAVAILABLE = { error: "Lecture video is not available right now." };
const NEW_ROUTES = ["upload_create", "upload_read", "upload_delete", "upload_parts", "upload_complete", "lesson_status", "renders"] as const;

describe("the upload routes' names", () => {
  it.each(NEW_ROUTES)("knows %s, so its log lines can name it", (route) => {
    expect(isMediaRoute(route)).toBe(true);
    routeFailure(route, new Error("x"));
    expect(onlyLine()).toEqual({ event: "media_route_failed", route, error: "Error" });
  });

  it.each(["playback_session", "poster", "playlist", "key"])("still knows the playback route %s", (route) => {
    expect(isMediaRoute(route)).toBe(true);
  });

  // Task 5.1c's caption route: its GET, PUT and DELETE each log under a name of their own.
  it("knows the caption routes' names", () => {
    const names = ["caption_read", "caption_save", "caption_delete"] as const;
    expect(names.filter((route) => !isMediaRoute(route))).toEqual([]);
    for (const route of names) routeFailure(route, new Error("x"));
    expect(consoleLines().map((line) => JSON.parse(line) as unknown)).toEqual(
      names.map((route) => ({ event: "media_route_failed", route, error: "Error" })),
    );
  });

  // Task 5.3b's Try again: POST /api/media/lessons/<lessonId>/auto-captions/.
  it("knows the automatic captions route's name", () => {
    expect(isMediaRoute("auto_captions")).toBe(true);
    routeFailure("auto_captions", new Error("x"));
    expect(onlyLine()).toEqual({ event: "media_route_failed", route: "auto_captions", error: "Error" });
  });

  // FB-LANGS C3 (design 3.6): the settings PUT, .../caption-settings/, and Try again's and Translate again's POST,
  // .../captions/<language>/translate/, each log under a name of their own.
  it("knows the caption languages' two routes' names", () => {
    const names = ["caption_settings", "caption_translate"] as const;
    expect(names.filter((route) => !isMediaRoute(route))).toEqual([]);
    for (const route of names) routeFailure(route, new Error("x"));
    expect(consoleLines().map((line) => JSON.parse(line) as unknown)).toEqual(
      names.map((route) => ({ event: "media_route_failed", route, error: "Error" })),
    );
  });

  it.each([["upload"], ["UPLOAD_CREATE"], [""], ["toString"], ["constructor"], ["__proto__"], [null], [7], [undefined], [{}]])(
    "knows no route named %p",
    (value) => {
      expect(isMediaRoute(value)).toBe(false);
    },
  );
});

describe("refusal: the upload routes' statuses", () => {
  it.each([409, 413, 502] as const)("answers %i as JSON that no one may store", async (status) => {
    const response = refusal(status, "Not now.");
    expect(response.status).toBe(status);
    expect(response.headers.get("Cache-Control")).toBe(NO_STORE);
    expect(await bodyOf(response)).toEqual({ error: "Not now." });
  });

  it("lists every status it answers when it refuses one", () => {
    expect(() => refusal(loose<RefusalStatus>(429), "No.")).toThrow(new TypeError("status must be 400, 403, 404, 409, 413, 500, 502 or 503"));
  });
});

describe("refusal: the fields a refusal may carry", () => {
  const PENDING = { assetId: "0b9f6c1e-8a1d-4c39-9a51-3f0e2d7c6b5a", status: "uploading", source: "file", createdAt: "2026-11-19T10:00:00.000Z" } as const;

  it("carries an upload_exists card's fields beside the message", async () => {
    const response = refusal(409, "This lesson already has an upload.", { code: "upload_exists", ...PENDING, mine: true });
    expect(await bodyOf(response)).toEqual({ error: "This lesson already has an upload.", code: "upload_exists", ...PENDING, mine: true });
    expect(response.headers.get("Cache-Control")).toBe(NO_STORE);
  });

  it("carries the titles of the open uploads for too_many_uploads", async () => {
    const lessons = [{ title: "Week 1", courseTitle: "Biology" }];
    expect(await bodyOf(refusal(409, "Too many uploads.", { code: "too_many_uploads", lessons }))).toEqual({
      error: "Too many uploads.", code: "too_many_uploads", lessons,
    });
  });

  // Build 2.5b adds expired, wrong_state, rejected and upload_gone for the parts and complete routes.
  it.each(["replaced", "live", "expired", "wrong_state", "rejected", "upload_gone"] as const)("carries the code %s alone", async (code) => {
    expect(await bodyOf(refusal(409, "No.", { code }))).toEqual({ error: "No.", code });
  });

  // Build 2.6c adds the renders route's four: the edit render isn't built yet, the asset is no
  // lesson's pending upload, it hasn't failed, or one of its renders is still queued or submitted.
  it.each(["edit_not_available", "not_pending", "not_retryable", "render_in_progress"] as const)("carries the renders code %s alone", async (code) => {
    expect(await bodyOf(refusal(409, "No.", { code }))).toEqual({ error: "No.", code });
  });

  // Task 5.2s adds the caption editor's: the language's file changed after the editor read it.
  it("carries the caption code stale alone", async () => {
    expect(await bodyOf(refusal(409, "No.", { code: "stale" }))).toEqual({ error: "No.", code: "stale" });
  });

  // Task 5.1f adds the caption screens' eleven: each names one refusal of the caption route that a
  // screen has a card for, so the screen shows its own words by the code and never reads the server's.
  it.each([
    "caption_bad_name", "caption_not_utf8", "caption_no_cues", "caption_none_inside", "caption_too_many_cues", "caption_long_text",
    "caption_too_large", "caption_too_many_languages", "caption_edited_video", "caption_not_uploader", "captions_off",
  ] as const)("carries the caption code %s alone", async (code) => {
    expect(await bodyOf(refusal(409, "No.", { code }))).toEqual({ error: "No.", code });
  });

  // Task 5.3b adds Try again's four: automatic captions are off, being made, over the day's cap, or
  // already there or made. The Captions area picks its own words by the code (5.3d).
  it.each(["auto_captions_off", "auto_captions_active", "auto_captions_limit", "auto_captions_exists"] as const)(
    "carries the automatic captions code %s alone",
    async (code) => {
      expect(await bodyOf(refusal(409, "No.", { code }))).toEqual({ error: "No.", code });
    },
  );

  // FB-LANGS C3 adds the caption languages' five (design 3.6, 7.1 and 7.2): translation is switched off, a translation
  // is running, a cap (3 tries or the day's characters) refuses it, the language has captions a press can't replace or no
  // captions to translate from, or the source is too long for one day's characters. The area picks its words by the code.
  it.each(["translation_off", "translation_active", "translation_limit", "translation_exists", "translation_refused"] as const)(
    "carries the caption languages' code %s alone",
    async (code) => {
      expect(await bodyOf(refusal(409, "No.", { code }))).toEqual({ error: "No.", code });
    },
  );

  // Changed on purpose (FB-LANGS C3): the list now ends with the caption languages' five codes, in route-gates.ts's order.
  it("lists every code it knows when it refuses one", () => {
    expect(() => refusal(409, "No.", loose<RefusalExtra>({ code: "conflict" }))).toThrow(new TypeError(
      "extra.code must be upload_exists, too_many_uploads, replaced, live, expired, wrong_state, rejected, upload_gone, "
        + "edit_not_available, not_pending, not_retryable, render_in_progress, stale, caption_bad_name, caption_not_utf8, caption_no_cues, "
        + "caption_none_inside, caption_too_many_cues, caption_long_text, caption_too_large, caption_too_many_languages, "
        + "caption_edited_video, caption_not_uploader, captions_off, auto_captions_off, auto_captions_active, auto_captions_limit, "
        + "auto_captions_exists, translation_off, translation_active, translation_limit, translation_exists or translation_refused",
    ));
  });

  it("carries a rejected upload's reason beside its code", async () => {
    expect(await bodyOf(refusal(409, "No.", { code: "rejected", reason: "part_too_large" }))).toEqual({
      error: "No.", code: "rejected", reason: "part_too_large",
    });
  });

  it("carries a reason, for the refusals later builds explain, and the message alone when given nothing more", async () => {
    expect(await bodyOf(refusal(400, "No.", { reason: "gap" }))).toEqual({ error: "No.", reason: "gap" });
    expect(await bodyOf(refusal(404, "No.", {}))).toEqual({ error: "No." });
  });

  it.each<readonly [string, unknown]>([
    ["null", null],
    ["text", "upload_exists"],
    ["a list", []],
    ["a second message", { error: "Something else." }],
    ["the owner's id", { ownerUserId: 7 }],
    ["an own constructor field", { constructor: 1 }],
    ["an unknown field beside known ones", { code: "live", detail: "x" }],
  ])("refuses %s as its extra, so no field outside the list can reach a client", (_label, extra) => {
    expect(isRefusalOf(thrownBy(() => refusal(409, "No.", loose<RefusalExtra>(extra))), "extra")).toBe(true);
  });

  it.each([["conflict"], ["toString"], [409], [""], [null]])("refuses the code %p", (code) => {
    expect(isRefusalOf(thrownBy(() => refusal(409, "No.", loose<RefusalExtra>({ code }))), "extra.code")).toBe(true);
  });
});

describe("awsFailure", () => {
  it("answers a generic 502 to an S3 error and logs its code and HTTP status only", async () => {
    const response = awsFailure("upload_create", s3Exception("AccessDenied", 403));
    expect(response.status).toBe(502);
    expect(response.headers.get("Cache-Control")).toBe(NO_STORE);
    expect(await bodyOf(response)).toEqual(UNAVAILABLE);
    expect(onlyLine()).toEqual({ event: "media_aws_failed", route: "upload_create", error: "AccessDenied", httpStatus: 403 });
    expect(consoleLines().join("\n")).not.toMatch(/arn:|111122223333|test-originals|not authorized/);
    expect(S3_ERROR_MESSAGE).toMatch(/arn:aws:iam::111122223333/);
  });

  it("logs no HTTP status for an S3 reply the core found broken, which carries none", () => {
    expect(awsFailure("upload_create", new S3ReplyError("CreateMultipartUpload reply has no valid UploadId")).status).toBe(502);
    expect(onlyLine()).toEqual({ event: "media_aws_failed", route: "upload_create", error: "S3ReplyError", httpStatus: null });
  });

  it.each<readonly [string, unknown]>([
    ["text", "403"],
    ["a fraction", 403.5],
    ["nothing", undefined],
  ])("logs no HTTP status when the error's status is %s", (_label, httpStatusCode) => {
    const error = Object.assign(new Error("x"), { name: "SlowDown", $metadata: { httpStatusCode } });
    awsFailure("upload_delete", error);
    expect(onlyLine()).toEqual({ event: "media_aws_failed", route: "upload_delete", error: "SlowDown", httpStatus: null });
  });

  it("logs no HTTP status when the error's metadata is null", () => {
    awsFailure("upload_delete", Object.assign(new Error("x"), { $metadata: null }));
    expect(onlyLine()).toEqual({ event: "media_aws_failed", route: "upload_delete", error: "Error", httpStatus: null });
  });

  it.each([["a thrown string", "arn:aws:s3:::test-originals"], ["undefined", undefined]])("logs %s as unknown", (_label, thrown) => {
    expect(awsFailure("upload_read", thrown).status).toBe(502);
    expect(onlyLine()).toEqual({ event: "media_aws_failed", route: "upload_read", error: "unknown", httpStatus: null });
  });

  it.each([new TypeError("upload.key must be an original's key"), new RangeError("x")])("answers the fault %p with the generic 500", async (fault) => {
    const response = awsFailure("upload_create", fault);
    expect(response.status).toBe(500);
    expect(await bodyOf(response)).toEqual(UNAVAILABLE);
    expect(onlyLine()).toEqual({ event: "media_route_failed", route: "upload_create", error: fault.name });
  });

  it.each([
    new UploadAbortError("gap", new Error("x")),
    new MediaConvertReplyError("CreateJob reply has no job id"),
    new PlaylistError("no_header", 1),
    new DeliveryTextError("too_large"),
  ])("throws the core's own %p on, unlogged, so the route keeps its meaning", (error) => {
    expect(thrownBy(() => awsFailure("upload_complete", error))).toBe(error);
    expect(consoleLines()).toEqual([]);
  });

  it("refuses a route name it does not know", () => {
    expect(isRefusalOf(thrownBy(() => awsFailure(loose<MediaRoute>("upload"), new Error("x"))), "route")).toBe(true);
  });
});

describe("jsonBodyOrRefusal", () => {
  const URL = "http://localhost:3000/api/media/uploads/";
  const post = (body: string, type = "application/json"): Request =>
    new Request(URL, { method: "POST", headers: { "content-type": type }, body });
  // A request as the route handler may see it, with headers and a stream set by hand.
  const handMade = (headers: Record<string, string>, chunks: readonly Uint8Array<ArrayBuffer>[] | Error | null): Pick<Request, "headers" | "body"> => ({
    headers: new Headers(headers),
    body: chunks === null ? null : new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        if (chunks instanceof Error) controller.error(chunks);
        else {
          for (const chunk of chunks) controller.enqueue(chunk);
          controller.close();
        }
      },
    }),
  });
  const refused = async (result: unknown, status: number, error: string): Promise<void> => {
    expect(result).toBeInstanceOf(Response);
    const response = result as Response;
    expect(response.status).toBe(status);
    expect(response.headers.get("Cache-Control")).toBe(NO_STORE);
    expect(await bodyOf(response)).toEqual({ error });
  };

  it("hands back the parsed body of a JSON request", async () => {
    expect(await jsonBodyOrRefusal(post('{"lessonId":"intro-1","size":5}'), 4096, "upload_create")).toEqual({ body: { lessonId: "intro-1", size: 5 } });
  });

  it.each(["application/json; charset=utf-8", "Application/JSON", "application/json ;charset=UTF-8"])("reads a body sent as %s", async (type) => {
    expect(await jsonBodyOrRefusal(post("[1]", type), 4096, "upload_create")).toEqual({ body: [1] });
  });

  it.each([
    "text/plain", "text/plain;charset=UTF-8", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x",
    "application/json-patch+json", "application/jsonp", "text/json",
  ])("answers 400 to %s without reading the body, since a form can't send JSON across sites", async (type) => {
    const request = post('{"a":1}', type);
    await refused(await jsonBodyOrRefusal(request, 4096, "upload_create"), 400, "The request must be JSON.");
    expect(request.bodyUsed).toBe(false);
  });

  it("answers 400 to a request with no content type", async () => {
    const request = handMade({}, [new TextEncoder().encode("{}")]);
    await refused(await jsonBodyOrRefusal(request, 4096, "upload_create"), 400, "The request must be JSON.");
  });

  it("answers 413 when the declared length is over the cap, before reading", async () => {
    const request = handMade({ "content-type": "application/json", "content-length": "4097" }, null);
    await refused(await jsonBodyOrRefusal(request, 4096, "upload_create"), 413, "The request is too large.");
  });

  it("answers 413 when the body runs over the cap without declaring a length", async () => {
    const request = handMade({ "content-type": "application/json" }, [new Uint8Array(3000).fill(32), new Uint8Array(3000).fill(32)]);
    await refused(await jsonBodyOrRefusal(request, 4096, "upload_create"), 413, "The request is too large.");
  });

  it.each([["broken JSON", "{"], ["an empty body", ""]])("answers 400 to %s", async (_label, text) => {
    await refused(await jsonBodyOrRefusal(post(text), 4096, "upload_create"), 400, "The request must be JSON.");
  });

  it("answers the generic 500 when the body can't be read, logging the route and the error's name", async () => {
    const request = handMade({ "content-type": "application/json" }, new Error("socket hang up at 10.0.0.1"));
    await refused(await jsonBodyOrRefusal(request, 4096, "upload_create"), 500, UNAVAILABLE.error);
    expect(onlyLine()).toEqual({ event: "media_route_failed", route: "upload_create", error: "Error" });
  });

  it.each([[0], [4096.5], ["4096"], [Number.NaN], [-1]])("refuses the cap %p before reading", async (maxBytes) => {
    const request = post("{}");
    expect(isRefusalOf(await jsonBodyOrRefusal(request, loose<number>(maxBytes), "upload_create").catch((error: unknown) => error), "maxBytes")).toBe(true);
    expect(request.bodyUsed).toBe(false);
  });

  it("refuses a route name it does not know", async () => {
    expect(isRefusalOf(await jsonBodyOrRefusal(post("{}"), 4096, loose<MediaRoute>("x")).catch((error: unknown) => error), "route")).toBe(true);
  });

  it.each([[null], [{}], [{ headers: {} }]])("refuses the request %p, which has no headers to read", async (request) => {
    const result = await jsonBodyOrRefusal(loose<Request>(request), 4096, "upload_create").catch((error: unknown) => error);
    expect(isRefusalOf(result, "request")).toBe(true);
  });
});

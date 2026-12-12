import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { TranslateClient, TranslateServiceException } from "@aws-sdk/client-translate";
import * as ts from "typescript";
import { TRANSLATE_BATCH_BYTES } from "@/lib/media/caption-translation";
import { SETTINGS_RULE, TRANSLATE_REGION, TRANSLATE_REGION_RULE } from "@/lib/media/rules";
import {
  createTranslateClient, translateLines, type TranslateClientOptions, TranslateReplyError,
} from "@/lib/media/translate";
import type { MediaConfig } from "@/lib/media/types";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { loose, thrownBy } from "./fixtures/errors";
import { handlerSettings } from "./fixtures/http-handler";
import { originCapturingHandler } from "./fixtures/mediaconvert";
import { isolateAwsEnvironment, refusesField, rejectsField, TEST_CREDENTIALS } from "./fixtures/s3";
import {
  accessDenied, fakeTranslate, jsonReply, SOURCE_TEXT, TRANSLATE_ERROR_MESSAGE, TRANSLATED_TEXT, translateException, translateReply, wireError,
} from "./fixtures/translate";

// Caption translation's Amazon Translate core (FB-LANGS B5, design 3.5): one client, pinned to Translate's
// one Region whatever the settings, the environment or ~/.aws/config say, and one TranslateText call per
// batch, sent once. Requests go to a recorder fake or, through a real client, to a capturing handler. The
// credentials are made up, so nothing reaches AWS.

isolateAwsEnvironment();

const REGIONAL = `translate.${TRANSLATE_REGION}.amazonaws.com`;
const TARGET = "AWSShineFrontendService_20170701.TranslateText";
const SENT = Object.freeze({ Text: SOURCE_TEXT, SourceLanguageCode: "en", TargetLanguageCode: "es" });
const LANGUAGE_RULE = "must be en or es";

const offline = (requestHandler: TranslateClientOptions["requestHandler"], cfg: Pick<MediaConfig, "region"> = TEST_MEDIA_CONFIG): TranslateClient =>
  createTranslateClient(cfg, { credentials: TEST_CREDENTIALS, requestHandler });
const failureOf = (promise: Promise<unknown>): Promise<unknown> => promise.then(() => undefined, (failure: unknown) => failure);
/** What a call resolves to, or the error it rejects with. */
const failureOrValue = (promise: Promise<unknown>): Promise<unknown> => promise.catch((failure: unknown) => failure);
const withRegion = (region: unknown): MediaConfig => loose<MediaConfig>({ ...TEST_MEDIA_CONFIG, region });
const translated = (reply: unknown, from: unknown = "en", to: unknown = "es") => {
  const fake = fakeTranslate({ TranslateTextCommand: [reply] });
  return { fake, result: failureOrValue(translateLines(fake.client, SOURCE_TEXT, loose(from), loose(to))) };
};
const ascii = (bytes: number): string => "a".repeat(bytes);
// U+00F1 takes 2 bytes in UTF-8 and 1 UTF-16 unit, so a limit counted in units would pass these.
const twoByteText = (characters: number): string => String.fromCodePoint(0xf1).repeat(characters);

describe("createTranslateClient", () => {
  it("sends TranslateText to the Regional endpoint with the service's target, and exactly the text and the two codes", async () => {
    const capture = originCapturingHandler(jsonReply(translateReply()));
    await expect(translateLines(offline(capture.handler), SOURCE_TEXT, "en", "es")).resolves.toBe(TRANSLATED_TEXT);
    expect(capture.origins).toEqual([{ protocol: "https:", hostname: REGIONAL, port: undefined }]);
    const [request] = capture.requests;
    expect([request.method, request.path, request.headers["x-amz-target"], request.headers["content-type"]])
      .toEqual(["POST", "/", TARGET, "application/x-amz-json-1.1"]);
    // No Settings, so no formality, profanity masking or brevity, and no terminology.
    expect(JSON.parse(request.body ?? "")).toStrictEqual(SENT);
  });

  const MOVERS: readonly (readonly [string, Readonly<Record<string, string>>])[] = [
    ["AWS_REGION and AWS_DEFAULT_REGION", { AWS_REGION: "us-west-2", AWS_DEFAULT_REGION: "us-west-2" }],
    ["AWS_USE_FIPS_ENDPOINT", { AWS_USE_FIPS_ENDPOINT: "true" }],
    ["AWS_USE_DUALSTACK_ENDPOINT", { AWS_USE_DUALSTACK_ENDPOINT: "true" }],
    ["AWS_ENDPOINT_URL", { AWS_ENDPOINT_URL: "https://elsewhere.example" }],
    ["AWS_ENDPOINT_URL_TRANSLATE", { AWS_ENDPOINT_URL_TRANSLATE: "https://translate.elsewhere.example" }],
  ];

  it.each(MOVERS)("keeps the Regional endpoint when %s is set, which moves a client made without the pins", async (name, variables) => {
    Object.assign(process.env, variables);
    const control = originCapturingHandler(jsonReply(translateReply()));
    // The control names no Region when the environment's own Region is what is under test.
    const region = name.startsWith("AWS_REGION") ? {} : { region: TRANSLATE_REGION };
    const unpinned = new TranslateClient({ ...region, credentials: { ...TEST_CREDENTIALS }, requestHandler: control.handler });
    await translateLines(unpinned, SOURCE_TEXT, "en", "es");
    expect(control.origins[0]?.hostname).not.toBe(REGIONAL);
    const capture = originCapturingHandler(jsonReply(translateReply()));
    await translateLines(offline(capture.handler), SOURCE_TEXT, "en", "es");
    expect(capture.origins.map((origin) => origin.hostname)).toEqual([REGIONAL]);
  });

  it("keeps the Regional endpoint with every one of them set at once", async () => {
    for (const [, variables] of MOVERS) Object.assign(process.env, variables);
    const capture = originCapturingHandler(jsonReply(translateReply()));
    await translateLines(offline(capture.handler), SOURCE_TEXT, "en", "es");
    expect(capture.origins.map((origin) => origin.hostname)).toEqual([REGIONAL]);
  });

  it("makes a new client in Translate's Region on every call", async () => {
    const client = createTranslateClient(TEST_MEDIA_CONFIG);
    expect(client).toBeInstanceOf(TranslateClient);
    expect(createTranslateClient(TEST_MEDIA_CONFIG)).not.toBe(client);
    await expect(client.config.region()).resolves.toBe(TRANSLATE_REGION);
  });

  it("gives the SDK a copy of the credentials, and signs with them for translate in its Region", async () => {
    const credentials = { ...TEST_CREDENTIALS };
    const capture = originCapturingHandler(jsonReply(translateReply()));
    await translateLines(createTranslateClient(TEST_MEDIA_CONFIG, { credentials, requestHandler: capture.handler }), SOURCE_TEXT, "en", "es");
    expect(credentials).toStrictEqual({ ...TEST_CREDENTIALS });
    expect(capture.requests[0]?.headers.authorization)
      .toMatch(new RegExp(`^AWS4-HMAC-SHA256 Credential=TESTACCESSKEYID/\\d{8}/${TRANSLATE_REGION}/translate/aws4_request,`));
  });

  it.each(["us-west-2", "us-east-1", "us-west-1", "eu-west-1", "US-EAST-2", "", undefined, 2])("refuses settings in the Region %j", (region) => {
    const error = thrownBy(() => createTranslateClient(withRegion(region)));
    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toBe(`region ${TRANSLATE_REGION_RULE}`);
  });

  it("refuses another Region before anything else: bad options and a handler that would record a request", () => {
    const capture = originCapturingHandler(jsonReply(translateReply()));
    const call = () => createTranslateClient(withRegion("us-west-2"), loose<TranslateClientOptions>({ credentials: "x", requestHandler: capture.handler }));
    expect((thrownBy(call) as Error).message).toBe(`region ${TRANSLATE_REGION_RULE}`);
    expect(capture.requests).toEqual([]);
  });

  it.each([null, undefined, TRANSLATE_REGION])("refuses settings of %j, naming cfg", (cfg) => {
    expect((thrownBy(() => createTranslateClient(loose<MediaConfig>(cfg))) as Error).message).toBe(`cfg ${SETTINGS_RULE}`);
  });

  it.each([
    ["options", null],
    ["credentials", { credentials: "TESTACCESSKEYID" }],
    ["credentials", { credentials: { accessKeyId: "TESTACCESSKEYID", secretAccessKey: "" } }],
    ["credentials", { credentials: { ...TEST_CREDENTIALS, sessionToken: 5 } }],
    ["requestHandler", { requestHandler: {} }],
    ["requestHandler", { requestHandler: () => undefined }],
  ])("refuses options with a bad %s, naming no credential", (field, options) => {
    const call = () => createTranslateClient(TEST_MEDIA_CONFIG, loose<TranslateClientOptions>(options));
    expect(refusesField(call, field)).toBe(true);
    expect((thrownBy(call) as Error).message).not.toMatch(/TESTACCESSKEYID|test-secret-access-key/);
  });
});

// A stalled call must fail, not hold the run past its lease. A batch of 9,000 bytes takes a few
// seconds, so the socket may idle 15 seconds (design 3.5). A call is sent once: a retry after a timeout
// could be billed twice outside the day's reservation (decision 10), so the run retries throttling alone.
describe("createTranslateClient: network limits", () => {
  it("connects within 3 seconds, idles 15 at most, caps no whole request, and keeps an injected handler", async () => {
    const settings = await handlerSettings(createTranslateClient(TEST_MEDIA_CONFIG));
    expect([settings.connectionTimeout, settings.socketTimeout, settings.requestTimeout]).toEqual([3_000, 15_000, undefined]);
    const capture = originCapturingHandler(jsonReply(translateReply()));
    expect(offline(capture.handler).config.requestHandler).toBe(capture.handler);
  });

  it("tries a call once though AWS_MAX_ATTEMPTS is 10: a server error is sent once", async () => {
    process.env.AWS_MAX_ATTEMPTS = "10";
    const unpinned = new TranslateClient({ region: TRANSLATE_REGION, credentials: { ...TEST_CREDENTIALS } });
    await expect(unpinned.config.maxAttempts()).resolves.toBe(10);
    await expect(createTranslateClient(TEST_MEDIA_CONFIG).config.maxAttempts()).resolves.toBe(1);
    const capture = originCapturingHandler(wireError("InternalServerException", 500), wireError("InternalServerException", 500));
    const failure = await failureOf(translateLines(offline(capture.handler), SOURCE_TEXT, "en", "es"));
    expect(failure).toMatchObject({ name: "InternalServerException" });
    expect(capture.requests).toHaveLength(1);
  });

  it("sends a TranslateText once even through a client that would try a call 3 times", async () => {
    const capture = originCapturingHandler(...Array.from({ length: 3 }, () => wireError("InternalServerException", 500)));
    const unpinned = new TranslateClient({ region: TRANSLATE_REGION, credentials: { ...TEST_CREDENTIALS }, requestHandler: capture.handler, maxAttempts: 3 });
    const failure = await failureOf(translateLines(unpinned, SOURCE_TEXT, "en", "es"));
    expect(failure).toMatchObject({ name: "InternalServerException" });
    expect(capture.requests).toHaveLength(1);
  });
});

describe("translateLines", () => {
  it("sends exactly the text and the two codes, and answers the reply's own translated text", async () => {
    const { fake, result } = translated(translateReply());
    expect(await result).toBe(TRANSLATED_TEXT);
    expect(fake.sent).toStrictEqual([{ name: "TranslateTextCommand", input: SENT }]);
  });

  it("translates from Spanish to English as well, and takes a reply that names no target language", async () => {
    const { fake, result } = translated({ TranslatedText: "Good morning." }, "es", "en");
    expect(await result).toBe("Good morning.");
    expect(fake.sent).toStrictEqual([{ name: "TranslateTextCommand", input: { Text: SOURCE_TEXT, SourceLanguageCode: "es", TargetLanguageCode: "en" } }]);
  });

  it("answers an empty translated text as it is, for the alignment to refuse", async () => {
    expect(await translated(translateReply("")).result).toBe("");
  });

  it("passes an AccessDeniedException reply on by that name, unchanged, and nothing of its own holds the message", async () => {
    const spies = (["error", "warn", "info", "log", "debug"] as const).map((level) => jest.spyOn(console, level).mockImplementation(() => undefined));
    try {
      const capture = originCapturingHandler(wireError("AccessDeniedException", 400));
      const failure = await failureOf(translateLines(offline(capture.handler), SOURCE_TEXT, "en", "es"));
      expect(failure).toBeInstanceOf(TranslateServiceException);
      expect(failure).not.toBeInstanceOf(TranslateReplyError);
      expect(failure).toMatchObject({ name: "AccessDeniedException" });
      expect(capture.requests).toHaveLength(1);
      const denied = accessDenied();
      await expect(translateLines(fakeTranslate({ TranslateTextCommand: [denied] }).client, SOURCE_TEXT, "en", "es")).rejects.toBe(denied);
      expect(spies.flatMap((spy) => spy.mock.calls)).toEqual([]);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it.each([
    ["TooManyRequestsException, which the run retries", translateException("TooManyRequestsException", 400)],
    ["ServiceUnavailableException", translateException("ServiceUnavailableException", 503)],
    ["InternalServerException", translateException("InternalServerException", 500)],
    ["TextSizeLimitExceededException", translateException("TextSizeLimitExceededException", 400)],
    ["a network error", new Error("socket hang up")],
  ])("passes on %s unchanged", async (_label, failure) => {
    await expect(translateLines(fakeTranslate({ TranslateTextCommand: [failure] }).client, SOURCE_TEXT, "en", "es")).rejects.toBe(failure);
  });

  const NO_TEXT = "TranslateText reply has no translated text of its own";
  const BAD_REPLIES: readonly (readonly [string, unknown, string])[] = [
    ["an empty reply", {}, NO_TEXT],
    ["a reply without TranslatedText", { SourceLanguageCode: "en", TargetLanguageCode: "es" }, NO_TEXT],
    ["a number for TranslatedText", translateReply(5), NO_TEXT],
    ["null for TranslatedText", translateReply(null), NO_TEXT],
    ["a list for TranslatedText", translateReply([TRANSLATED_TEXT]), NO_TEXT],
    ["an inherited TranslatedText", Object.create({ TranslatedText: TRANSLATED_TEXT }), NO_TEXT],
    ["no reply at all", undefined, NO_TEXT],
    ["a string reply", TRANSLATED_TEXT, NO_TEXT],
    ["a reply in another language", translateReply(TRANSLATED_TEXT, { TargetLanguageCode: "fr" }), "TranslateText reply is not in the language asked for"],
    ["a reply whose language is es-419", translateReply(TRANSLATED_TEXT, { TargetLanguageCode: "es-419" }), "TranslateText reply is not in the language asked for"],
    ["a reply whose language is null", translateReply(TRANSLATED_TEXT, { TargetLanguageCode: null }), "TranslateText reply is not in the language asked for"],
  ];

  it.each(BAD_REPLIES)("refuses %s with a TranslateReplyError", async (_label, reply, message) => {
    const failure = await translated(reply).result;
    expect(failure).toBeInstanceOf(TranslateReplyError);
    expect(failure).toMatchObject({ name: "TranslateReplyError", message });
  });

  it.each([
    ["from", "auto", "es"], ["from", "es-419", "es"], ["from", "EN", "es"], ["from", "", "es"], ["from", "constructor", "es"],
    ["from", undefined, "es"], ["from", 1, "es"],
    ["to", "en", "auto"], ["to", "en", "es-419"], ["to", "en", "EN"], ["to", "en", "__proto__"], ["to", "en", null],
  ])("refuses %s of the language pair %j to %j before sending", async (field, from, to) => {
    const fake = fakeTranslate({ TranslateTextCommand: [translateReply()] });
    const failure = await failureOf(translateLines(fake.client, SOURCE_TEXT, loose(from), loose(to)));
    expect(failure).toBeInstanceOf(TypeError);
    expect((failure as Error).message).toBe(field === "from" ? `from ${LANGUAGE_RULE}` : `to ${LANGUAGE_RULE}, and not the language translated from`);
    expect(fake.sent).toEqual([]);
  });

  it("refuses a target that is the source language before sending", async () => {
    const fake = fakeTranslate({ TranslateTextCommand: [translateReply()] });
    expect(await rejectsField(() => translateLines(fake.client, SOURCE_TEXT, "es", "es"), "to")).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  it(`takes a text of ${TRANSLATE_BATCH_BYTES} bytes, and refuses one byte more, counted in UTF-8, before sending`, async () => {
    expect(TRANSLATE_BATCH_BYTES).toBe(9000);
    const fake = fakeTranslate({ TranslateTextCommand: [translateReply(), translateReply()] });
    await translateLines(fake.client, ascii(TRANSLATE_BATCH_BYTES), "en", "es");
    await translateLines(fake.client, twoByteText(TRANSLATE_BATCH_BYTES / 2), "en", "es");
    expect(fake.sent).toHaveLength(2);
    const refusals = [ascii(TRANSLATE_BATCH_BYTES + 1), twoByteText(TRANSLATE_BATCH_BYTES / 2 + 1), "", 5, null, undefined];
    for (const text of refusals) {
      const failure = await failureOf(translateLines(fake.client, loose(text), "en", "es"));
      expect((failure as Error).message).toBe(`text must be 1 to ${TRANSLATE_BATCH_BYTES} bytes as UTF-8`);
      expect(failure).toBeInstanceOf(TypeError);
    }
    expect(fake.sent).toHaveLength(2);
  });

  it("refuses a client without send before anything else", async () => {
    const failure = await failureOf(translateLines(loose({}), loose(5), loose("auto"), loose("auto")));
    expect(failure).toBeInstanceOf(TypeError);
    expect((failure as Error).message).toBe("client must be a Translate client with a send method");
  });

  it("no message the module throws repeats a value: the text, the reply or AWS's message", async () => {
    const replies = await Promise.all(BAD_REPLIES.map(([, reply]) => translated(reply).result));
    const client = fakeTranslate().client;
    const refusals = await Promise.all([
      failureOf(translateLines(client, ascii(TRANSLATE_BATCH_BYTES + 1), "en", "es")),
      failureOf(translateLines(client, SOURCE_TEXT, loose("zq7-language"), "es")),
      failureOf(translateLines(client, SOURCE_TEXT, "en", loose("zq7-language"))),
    ]);
    const messages = [...replies, ...refusals].map((error) => (error instanceof Error ? error.message : "no error"));
    expect(messages).not.toContain("no error");
    const values = [TRANSLATE_ERROR_MESSAGE, SOURCE_TEXT, TRANSLATED_TEXT, "Good morning", "Buenos", "zq7", "aaaa", "es-419"];
    expect(messages.filter((message) => values.some((value) => message.includes(value)))).toEqual([]);
  });
});

// No AWS text may be read, stored or logged, and every paid call goes through translateLines' one try.
// The returned values are checked above; this checks the code itself, comments left out.
describe("the source text", () => {
  const SRC = join(__dirname, "..", "..", "..", "src");
  const CORE = join(SRC, "lib", "media", "translate.ts");

  it("logs nothing, never reads an error's message, and reads no field of a reply but TranslatedText and TargetLanguageCode", () => {
    const code = ts.transpileModule(readFileSync(CORE, "utf8"), { compilerOptions: { removeComments: true } }).outputText;
    expect(["console.", ".message", "AppliedTerminologies", "AppliedSettings"].filter((text) => code.includes(text))).toEqual([]);
    expect(["\"TranslatedText\"", "\"TargetLanguageCode\""].filter((text) => !code.includes(text))).toEqual([]);
  });

  it("no file under src/ but translate.ts names TranslateTextCommand", () => {
    const files = readdirSync(SRC, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name));
    const naming = files.filter((file) => file !== CORE && readFileSync(file, "utf8").includes("TranslateTextCommand"));
    expect(naming).toEqual([]);
    expect(files.length).toBeGreaterThan(100);
    expect(readFileSync(CORE, "utf8")).toContain("TranslateTextCommand");
  });
});

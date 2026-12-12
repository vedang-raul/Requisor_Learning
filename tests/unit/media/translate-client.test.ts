// The app's Translate client (FB-LANGS C1, design 3.5): built lazily, once per settings object, only while
// translation is on, and never in clients.ts, so the learner's playback and upload routes, which load
// clients.ts, never load the Translate package. The real core builder runs, with made-up credentials and a
// capturing handler, so every request is recorded and none can reach AWS.
import { join } from "node:path";
import { TranslateTextCommand } from "@aws-sdk/client-translate";
import { createTranslateClient, translateLines, type TranslateClientOptions } from "@/lib/media/translate";
import type { MediaConfig } from "@/lib/media/types";
import { resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { translateClient } from "@/lib/server/media/translate-client";
import { originCapturingHandler } from "./fixtures/mediaconvert";
import { loadsFrom, SRC } from "./fixtures/module-graph";
import { captureConsole } from "./fixtures/playback";
import { isolateAwsEnvironment, TEST_CREDENTIALS } from "./fixtures/s3";
import { restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";
import { jsonReply, SOURCE_TEXT, TRANSLATED_TEXT, translateReply } from "./fixtures/translate";

const mockClientOptions: { current: TranslateClientOptions } = { current: {} };
jest.mock("@/lib/media/translate", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/translate")>("@/lib/media/translate");
  return {
    ...actual,
    createTranslateClient: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createTranslateClient(cfg, mockClientOptions.current)),
  };
});

isolateAwsEnvironment();
restoreSettingsVariables();
const output = captureConsole();

const OFF = /^The Translate client needs MEDIA_CAPTION_TRANSLATE=on$/;
const TRANSLATION_ON = { MEDIA_CAPTIONS: "auto", MEDIA_CAPTION_TRANSLATE: "on" } as const;
const SERVER_MEDIA = join(SRC, "lib", "server", "media");
const TRANSLATE_PACKAGE = "@aws-sdk/client-translate";

let capture: ReturnType<typeof originCapturingHandler>;

beforeEach(() => {
  jest.mocked(createTranslateClient).mockClear();
  // The body decoded before it is captured, as the core's own Translate tests capture it.
  capture = originCapturingHandler(jsonReply(translateReply()), jsonReply(translateReply()));
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: capture.handler };
  resetMediaSettingsForTests();
});

afterAll(() => resetMediaSettingsForTests());

describe("translateClient: refused while translation is off", () => {
  it.each([
    ["MEDIA_CAPTION_TRANSLATE unset", { MEDIA_CAPTIONS: "auto" }],
    ["MEDIA_CAPTION_TRANSLATE off", { MEDIA_CAPTIONS: "auto", MEDIA_CAPTION_TRANSLATE: "off" }],
    ["on beside captions upload, which reads as off", { MEDIA_CAPTIONS: "upload", MEDIA_CAPTION_TRANSLATE: "on" }],
    ["the pipeline off", { ...TRANSLATION_ON, MEDIA_PIPELINE: undefined }],
  ])("throws and builds nothing: %s", (_label, env) => {
    useSettingsInProcessEnv(env);
    expect(() => translateClient()).toThrow(OFF);
    expect(createTranslateClient).not.toHaveBeenCalled();
    expect(capture.requests).toEqual([]);
  });

  it("refuses once translation is switched off and the settings read again, though a client was built", () => {
    useSettingsInProcessEnv(TRANSLATION_ON);
    translateClient();
    useSettingsInProcessEnv({ MEDIA_CAPTIONS: "auto", MEDIA_CAPTION_TRANSLATE: undefined });
    resetMediaSettingsForTests();
    expect(() => translateClient()).toThrow(OFF);
    expect(createTranslateClient).toHaveBeenCalledTimes(1);
  });
});

describe("translateClient: while translation is on", () => {
  beforeEach(() => useSettingsInProcessEnv(TRANSLATION_ON));

  it("is the core's client from the settings, which sends to Translate in us-east-2", async () => {
    const client = translateClient();
    expect(createTranslateClient).toHaveBeenCalledTimes(1);
    expect(jest.mocked(createTranslateClient).mock.calls[0][0]).toMatchObject({ region: "us-east-2", translateCaptions: true });
    expect(await translateLines(client, SOURCE_TEXT, "en", "es")).toBe(TRANSLATED_TEXT);
    expect(capture.requests.map(({ hostname, headers }) => [hostname, headers["x-amz-target"]])).toEqual([
      ["translate.us-east-2.amazonaws.com", "AWSShineFrontendService_20170701.TranslateText"],
    ]);
    expect(output.lines()).toEqual([]);
  });

  it("builds the client once from the settings, and gives the same one on later calls", () => {
    const first = translateClient();
    expect(translateClient()).toBe(first);
    expect(createTranslateClient).toHaveBeenCalledTimes(1);
  });

  it("builds a new client when the settings are read again", () => {
    const first = translateClient();
    resetMediaSettingsForTests();
    const second = translateClient();
    expect(second).not.toBe(first);
    expect(createTranslateClient).toHaveBeenCalledTimes(2);
  });

  it("hands out a frozen object with send alone, so no caller can change the client or its middleware", async () => {
    const client = translateClient();
    expect(Object.isFrozen(client)).toBe(true);
    expect(Object.keys(client)).toEqual(["send"]);
    expect(client).not.toHaveProperty("middlewareStack");
    const reply = await client.send(new TranslateTextCommand({ Text: SOURCE_TEXT, SourceLanguageCode: "en", TargetLanguageCode: "es" }));
    expect(reply.TranslatedText).toBe(TRANSLATED_TEXT);
  });
});

describe("where the Translate package loads", () => {
  it("translate-client.ts loads it, through the core", () => {
    expect(loadsFrom(join(SERVER_MEDIA, "translate-client.ts")).packages).toContain(TRANSLATE_PACKAGE);
  });

  it("clients.ts never loads it, so the playback and upload routes don't", () => {
    expect(loadsFrom(join(SERVER_MEDIA, "clients.ts")).packages).not.toContain(TRANSLATE_PACKAGE);
  });
});

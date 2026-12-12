import { KeyObject } from "node:crypto";
import { inspect } from "node:util";
import { loadMediaConfig, MediaConfigError } from "@/lib/media/config";
import { parseWrapSecrets } from "@/lib/media/content-keys";
import type { MediaEnv } from "@/lib/media/types";
import { getMediaSettings, type MediaSettings, resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { holdsAny, loose, thrownBy } from "./fixtures/errors";
import { isolateAwsEnvironment } from "./fixtures/s3";
import {
  restoreSettingsVariables,
  TEST_OLD_WRAP_SECRET,
  TEST_PLAYBACK_TOKEN_SECRET,
  TEST_SETTINGS_ENV,
  TEST_WRAP_SECRET,
  useSettingsInProcessEnv,
} from "./fixtures/settings";

// The app's media settings (plan task 2.2): the core's settings from loadMediaConfig, plus the
// playback token secret and the wrap secrets, behind the MEDIA_PIPELINE switch.

isolateAwsEnvironment();
restoreSettingsVariables();
beforeEach(() => resetMediaSettingsForTests());
afterAll(() => resetMediaSettingsForTests());

const TOKEN = "MEDIA_PLAYBACK_TOKEN_SECRET";
const WRAP = "MEDIA_KEY_WRAP_SECRETS";

const withEnv = (changes: MediaEnv): MediaEnv => ({ ...TEST_SETTINGS_ENV, ...changes });
const withoutVariables = (names: readonly string[]): MediaEnv =>
  Object.fromEntries(Object.entries(TEST_SETTINGS_ENV).filter(([name]) => !names.includes(name)));
const BOTH_SECRETS_MISSING = [{ variable: TOKEN, reason: "is required" }, { variable: WRAP, reason: "is required" }];

function refusal(env: MediaEnv): MediaConfigError {
  const error = thrownBy(() => getMediaSettings(env));
  if (error instanceof MediaConfigError) return error;
  throw new Error("expected these media settings to be refused with a MediaConfigError");
}
const problemsOf = (env: MediaEnv) => refusal(env).problems;

function accepted(env: MediaEnv): MediaSettings {
  const settings = getMediaSettings(env);
  if (settings === null) throw new Error("expected the pipeline to be on");
  return settings;
}

// parseWrapSecrets' own reason for a list, which the settings must repeat as theirs.
const wrapReason = (csv: string): string => (thrownBy(() => parseWrapSecrets(csv)) as Error).message;

describe("the MEDIA_PIPELINE switch", () => {
  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["off", "off"],
    ["upper case", "ON"],
    ["true", "true"],
    ["1", "1"],
    ["padded before", " on"],
    ["padded after", "on "],
  ])("is off when MEDIA_PIPELINE is %s, and nothing else is read", (_label, value) => {
    expect(getMediaSettings({ MEDIA_PIPELINE: value })).toBeNull();
  });

  it("is off when MEDIA_PIPELINE is not text", () => {
    expect(getMediaSettings(loose<MediaEnv>({ MEDIA_PIPELINE: true }))).toBeNull();
  });

  it("counts only an own MEDIA_PIPELINE, as loadMediaConfig reads only own variables", () => {
    expect(getMediaSettings(loose<MediaEnv>(Object.create(TEST_SETTINGS_ENV)))).toBeNull();
  });

  it("is on for exactly on", () => {
    expect(getMediaSettings(TEST_SETTINGS_ENV)).not.toBeNull();
  });

  it("is read on every call, so off wins even after the settings were read", () => {
    accepted(TEST_SETTINGS_ENV);
    expect(getMediaSettings(withEnv({ MEDIA_PIPELINE: "off" }))).toBeNull();
  });
});

describe("with the pipeline on", () => {
  it("returns the core settings, the playback token secret and the wrap secrets, frozen", () => {
    const settings = accepted(TEST_SETTINGS_ENV);
    expect(settings.media).toEqual(TEST_MEDIA_CONFIG);
    expect(settings.playbackTokenSecret).toBeInstanceOf(KeyObject);
    expect(settings.playbackTokenSecret.type).toBe("secret");
    expect(settings.playbackTokenSecret.export().toString("utf8")).toBe(TEST_PLAYBACK_TOKEN_SECRET);
    expect(settings.wrapSecrets.map((secret) => secret.export().toString("base64"))).toEqual([TEST_WRAP_SECRET]);
    expect(Object.isFrozen(settings)).toBe(true);
  });

  it("keeps every wrap secret, the current one first, so the secret can rotate", () => {
    const settings = accepted(withEnv({ [WRAP]: `${TEST_WRAP_SECRET},${TEST_OLD_WRAP_SECRET}` }));
    expect(settings.wrapSecrets.map((secret) => secret.export().toString("base64"))).toEqual([TEST_WRAP_SECRET, TEST_OLD_WRAP_SECRET]);
  });

  it("never shows a secret when the settings are logged or serialized", () => {
    const settings = accepted(TEST_SETTINGS_ENV);
    const secrets = [Buffer.from(TEST_PLAYBACK_TOKEN_SECRET, "utf8"), Buffer.from(TEST_WRAP_SECRET, "base64")];
    for (const text of [inspect(settings, { depth: 10 }), JSON.stringify(settings), String(settings)]) {
      expect(holdsAny(text, secrets, [TEST_PLAYBACK_TOKEN_SECRET, TEST_WRAP_SECRET])).toBe(false);
    }
  });

  it("reads process.env when it is given no environment", () => {
    useSettingsInProcessEnv();
    expect(getMediaSettings()?.media).toEqual(TEST_MEDIA_CONFIG);
  });

  it("is off when process.env has no MEDIA_PIPELINE", () => {
    useSettingsInProcessEnv({ MEDIA_PIPELINE: undefined });
    expect(getMediaSettings()).toBeNull();
  });

  // Plan 2.2 and the Phase 1 review, CF-9: loadMediaConfig already allows only the four US
  // commercial Regions, and MEDIA_RESIDENCY is left to the third-party switches.
  it("has no Region rule of its own and ignores MEDIA_RESIDENCY", () => {
    expect(accepted(withEnv({ MEDIA_RESIDENCY: "global" })).media).toEqual(TEST_MEDIA_CONFIG);
    resetMediaSettingsForTests();
    expect(refusal(withEnv({ AWS_REGION: "eu-west-1", MEDIA_RESIDENCY: "global" })).variables).toEqual(["AWS_REGION"]);
  });
});

describe("memoizing", () => {
  it("returns the same settings on every later call", () => {
    const first = accepted(TEST_SETTINGS_ENV);
    expect(getMediaSettings(TEST_SETTINGS_ENV)).toBe(first);
  });

  it("keeps the first settings it read for the life of the process, whatever a later call passes", () => {
    const first = accepted(TEST_SETTINGS_ENV);
    expect(getMediaSettings(withEnv({ MEDIA_KEY_PREFIX: "other/" }))).toBe(first);
  });

  it("remembers no failure, so settings fixed after a refusal are read", () => {
    expect(() => getMediaSettings(withEnv({ [TOKEN]: undefined }))).toThrow(MediaConfigError);
    expect(accepted(TEST_SETTINGS_ENV).media).toEqual(TEST_MEDIA_CONFIG);
  });

  it("reads the settings again after resetMediaSettingsForTests", () => {
    const first = accepted(TEST_SETTINGS_ENV);
    resetMediaSettingsForTests();
    const second = accepted(withEnv({ MEDIA_KEY_PREFIX: "other/" }));
    expect(second).not.toBe(first);
    expect(second.media.keyPrefix).toBe("other/");
  });
});

// Nothing caps how many transcodes one account starts yet (plan 2.13e), so production refuses the
// pipeline until task L11's per-account quotas exist. L11's commit removes the refusal.
describe("in production, until the per-account quotas exist (L11)", () => {
  const PRODUCTION_REFUSAL = {
    variable: "MEDIA_PIPELINE",
    reason: "must stay off in production (NODE_ENV=production) until per-account quotas exist (task L11)",
  };

  it.each([
    ["a dev label", withEnv({ NODE_ENV: "production" })],
    ["the prod label", withEnv({ NODE_ENV: "production", MEDIA_ENV: "prod", MEDIA_KEY_PREFIX: undefined })],
  ])("refuses the pipeline in production, naming MEDIA_PIPELINE alone: %s", (_label, env) => {
    expect(problemsOf(env)).toEqual([PRODUCTION_REFUSAL]);
  });

  it("refuses it in production even after settings were kept", () => {
    accepted(TEST_SETTINGS_ENV);
    expect(refusal(withEnv({ NODE_ENV: "production" })).variables).toEqual(["MEDIA_PIPELINE"]);
  });

  it("keeps nothing from a refusal in production", () => {
    expect(refusal(withEnv({ NODE_ENV: "production", MEDIA_KEY_PREFIX: "other/" })).variables).toEqual(["MEDIA_PIPELINE"]);
    expect(accepted(TEST_SETTINGS_ENV).media.keyPrefix).toBe("dev-test/");
  });

  it("refuses it in production whatever else is wrong, naming nothing else", () => {
    const env = withEnv({ NODE_ENV: "production", [TOKEN]: undefined, MEDIA_ORIGINALS_BUCKET: undefined });
    expect(problemsOf(env)).toEqual([PRODUCTION_REFUSAL]);
  });

  // NODE_ENV is matched exactly, as the dev guard matches it: every other value meets its loopback rule.
  it.each([
    ["development", withEnv({ NODE_ENV: "development" })],
    ["test", withEnv({ NODE_ENV: "test" })],
    ["undefined", withEnv({ NODE_ENV: undefined })],
    ["absent", withoutVariables(["NODE_ENV"])],
    ["empty", withEnv({ NODE_ENV: "" })],
    ["upper case", withEnv({ NODE_ENV: "Production" })],
    ["padded before", withEnv({ NODE_ENV: " production" })],
    ["padded after", withEnv({ NODE_ENV: "production " })],
  ])("still switches on outside production: NODE_ENV %s", (_label, env) => {
    expect(accepted(env).media).toEqual(TEST_MEDIA_CONFIG);
  });

  // The switch comes first, so a production server with the pipeline off logs nothing, as today.
  it("stays off, quietly, in production when MEDIA_PIPELINE isn't on", () => {
    const envs: readonly MediaEnv[] = [{ NODE_ENV: "production" }, withEnv({ NODE_ENV: "production", MEDIA_PIPELINE: "off" })];
    expect(envs.map((env) => thrownBy(() => getMediaSettings(env)))).toEqual([undefined, undefined]);
    expect(envs.map((env) => getMediaSettings(env))).toEqual([null, null]);
  });
});

describe("MEDIA_PLAYBACK_TOKEN_SECRET", () => {
  it.each([["unset", undefined], ["empty", ""]])("is required: refused when %s", (_label, value) => {
    expect(problemsOf(withEnv({ [TOKEN]: value }))).toEqual([{ variable: TOKEN, reason: "is required" }]);
  });

  it("needs at least 32 bytes", () => {
    expect(problemsOf(withEnv({ [TOKEN]: "s".repeat(31) }))).toEqual([{ variable: TOKEN, reason: "must be at least 32 bytes" }]);
    expect(accepted(withEnv({ [TOKEN]: "s".repeat(32) })).playbackTokenSecret.symmetricKeySize).toBe(32);
  });

  it("counts UTF-8 bytes, not characters", () => {
    // The euro sign takes 3 bytes: 10 of them are 30 bytes, 11 are 33.
    expect(problemsOf(withEnv({ [TOKEN]: "\u20ac".repeat(10) }))).toEqual([{ variable: TOKEN, reason: "must be at least 32 bytes" }]);
    expect(accepted(withEnv({ [TOKEN]: "\u20ac".repeat(11) })).playbackTokenSecret.symmetricKeySize).toBe(33);
  });

  // ARCHITECTURE.md 14.6: separate from the session secret, which is NEXTAUTH_SECRET, or
  // SESSION_SECRET when that is unset (src/lib/auth/auth.ts:51).
  it.each([
    ["NEXTAUTH_SECRET", { NEXTAUTH_SECRET: TEST_PLAYBACK_TOKEN_SECRET }],
    ["SESSION_SECRET", { SESSION_SECRET: TEST_PLAYBACK_TOKEN_SECRET }],
    ["NEXTAUTH_SECRET and SESSION_SECRET", { NEXTAUTH_SECRET: TEST_PLAYBACK_TOKEN_SECRET, SESSION_SECRET: TEST_PLAYBACK_TOKEN_SECRET }],
  ])("must differ from %s", (names, changes) => {
    expect(problemsOf(withEnv(changes))).toEqual([{ variable: TOKEN, reason: `must differ from ${names}` }]);
  });

  it("is accepted beside different session secrets, and an empty one counts as unset", () => {
    const changes = { NEXTAUTH_SECRET: "", SESSION_SECRET: "test-session-secret-0123456789abcdefghij" };
    expect(accepted(withEnv(changes)).playbackTokenSecret.export().toString("utf8")).toBe(TEST_PLAYBACK_TOKEN_SECRET);
  });

  it("refuses a value that is not text, naming it", () => {
    expect(problemsOf(withEnv(loose<MediaEnv>({ [TOKEN]: 12345 })))).toEqual([{ variable: TOKEN, reason: "must be text" }]);
  });

  it("ignores a session secret that is not text, which is not a media setting", () => {
    expect(accepted(withEnv(loose<MediaEnv>({ NEXTAUTH_SECRET: 7 }))).media).toEqual(TEST_MEDIA_CONFIG);
  });
});

describe("MEDIA_KEY_WRAP_SECRETS", () => {
  // parseWrapSecrets names no variable when it is given nothing, so the settings check first.
  it.each([["unset", undefined], ["empty", ""]])("is required, by name: refused when %s", (_label, value) => {
    expect(problemsOf(withEnv({ [WRAP]: value }))).toEqual([{ variable: WRAP, reason: "is required" }]);
  });

  it.each([
    ["a value that is not base64", "not*base64"],
    ["a 31-byte secret", Buffer.alloc(31, 1).toString("base64")],
    ["an empty second value", `${TEST_WRAP_SECRET},`],
    ["a repeated secret", `${TEST_WRAP_SECRET},${TEST_WRAP_SECRET}`],
  ])("gives parseWrapSecrets' reason for %s", (_label, csv) => {
    expect(problemsOf(withEnv({ [WRAP]: csv }))).toEqual([{ variable: WRAP, reason: wrapReason(csv) }]);
  });

  it("refuses a value that is not text, naming it", () => {
    expect(problemsOf(withEnv(loose<MediaEnv>({ [WRAP]: ["a"] })))).toEqual([{ variable: WRAP, reason: "must be text" }]);
  });
});

describe("refusals", () => {
  it("names loadMediaConfig's variables, with its reasons, for a bad media setting", () => {
    const env = withEnv({ MEDIA_ORIGINALS_BUCKET: undefined, MEDIA_CAPTIONS: "on" });
    const core = thrownBy(() => loadMediaConfig(env)) as MediaConfigError;
    expect(refusal(env).variables).toEqual(["MEDIA_ORIGINALS_BUCKET", "MEDIA_CAPTIONS"]);
    expect(problemsOf(env)).toEqual(core.problems);
  });

  it("collects every problem into one MediaConfigError, the core's first", () => {
    const error = refusal(withEnv({ MEDIA_ORIGINALS_BUCKET: "Bad.Bucket", [TOKEN]: undefined, [WRAP]: "!" }));
    expect(error.variables).toEqual(["MEDIA_ORIGINALS_BUCKET", TOKEN, WRAP]);
    expect(error.message).toMatch(/^Media settings are invalid: MEDIA_ORIGINALS_BUCKET .+; MEDIA_PLAYBACK_TOKEN_SECRET .+; MEDIA_KEY_WRAP_SECRETS .+\.$/);
  });

  it("never repeats a secret or another value, even a distinctive one", () => {
    const shortToken = "zq7-short-token";
    const shared = "zq7-shared-session-secret-0123456789";
    const notBase64 = "zq7*wrap*secret";
    const shortWrap = Buffer.from("zq7-sixteen-byte").toString("base64");
    const envs = [
      withEnv({ MEDIA_DELIVERY_BUCKET: "Zq7.Bucket", [TOKEN]: shortToken, [WRAP]: `${TEST_WRAP_SECRET},${notBase64}` }),
      withEnv({ [TOKEN]: shared, NEXTAUTH_SECRET: shared, SESSION_SECRET: shared, [WRAP]: shortWrap }),
    ];
    for (const env of envs) {
      const error = refusal(env);
      expect(error.variables).toEqual(expect.arrayContaining([TOKEN, WRAP]));
      for (const text of [error.message, String(error), error.stack ?? "", JSON.stringify(error), JSON.stringify(error.problems)]) {
        expect(text.toLowerCase()).not.toContain("zq7");
        expect(holdsAny(text, [Buffer.from(TEST_WRAP_SECRET, "base64")], [TEST_WRAP_SECRET, shortWrap])).toBe(false);
      }
    }
  });

  it("names both secrets when process.env has neither", () => {
    useSettingsInProcessEnv({ [TOKEN]: undefined, [WRAP]: undefined });
    const error = thrownBy(() => getMediaSettings());
    expect(error).toBeInstanceOf(MediaConfigError);
    expect((error as MediaConfigError).problems).toEqual(BOTH_SECRETS_MISSING);
  });

  it("reads only own variables, as loadMediaConfig does, so inherited secrets count as unset", () => {
    const inherited = { [TOKEN]: TEST_PLAYBACK_TOKEN_SECRET, [WRAP]: TEST_WRAP_SECRET };
    const env = Object.create(inherited, Object.getOwnPropertyDescriptors(withoutVariables([TOKEN, WRAP]))) as MediaEnv;
    expect(problemsOf(env)).toEqual(BOTH_SECRETS_MISSING);
  });

  it.each([null, "MEDIA_PIPELINE=on", 7])("refuses %p as the environment", (env) => {
    const error = thrownBy(() => getMediaSettings(loose<MediaEnv>(env)));
    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toMatch(/^env /);
  });
});

// MEDIA_CAPTION_TRANSLATE=on beside a setting it can't work with reads as off (FB-LANGS B4, design 3.5,
// R.q[0] (a)): the settings load, so lecture video stays up, and the log says so once, when they are
// read, which is once per process. The line names the variable and holds no value of any variable.
describe("MEDIA_CAPTION_TRANSLATE beside a setting it can't work with", () => {
  const TRANSLATE = "MEDIA_CAPTION_TRANSLATE";
  const WARNING = JSON.stringify({ event: "media_caption_translate_ignored", variable: TRANSLATE });
  const LEVELS = ["error", "warn", "info", "log", "debug"] as const;
  let spies: jest.SpyInstance[] = [];

  beforeEach(() => {
    spies = LEVELS.map((level) => jest.spyOn(console, level).mockImplementation(() => undefined));
  });
  afterEach(() => {
    for (const spy of spies) spy.mockRestore();
  });

  /** Every line logged at any level, as [level, text]. */
  const logged = (): readonly (readonly [string, string])[] =>
    spies.flatMap((spy, index) => spy.mock.calls.map((call: unknown[]) => [LEVELS[index], call.map(String).join(" ")] as const));
  const WEST: MediaEnv = {
    AWS_REGION: "us-west-2",
    MEDIA_KMS_KEY_ARN: String(TEST_SETTINGS_ENV.MEDIA_KMS_KEY_ARN).replace(":us-east-2:", ":us-west-2:"),
    MEDIACONVERT_QUEUE_ARN: String(TEST_SETTINGS_ENV.MEDIACONVERT_QUEUE_ARN).replace(":us-east-2:", ":us-west-2:"),
  };

  it.each<readonly [string, MediaEnv]>([
    ["MEDIA_CAPTIONS upload", {}],
    ["MEDIA_CAPTIONS off", { MEDIA_CAPTIONS: "off" }],
    ["MEDIA_CAPTIONS unset", { MEDIA_CAPTIONS: undefined }],
    ["another allowed Region, with captions auto", { ...WEST, MEDIA_CAPTIONS: "auto" }],
  ])("loads the settings with translation off beside %s, and warns once, naming the variable alone", (_label, changes) => {
    const settings = accepted(withEnv({ ...changes, [TRANSLATE]: "on" }));
    expect(settings.media.translateCaptions).toBe(false);
    expect(logged()).toEqual([["warn", WARNING]]);
    expect(Object.keys(JSON.parse(WARNING))).toEqual(["event", "variable"]);
  });

  it("warns on the first read only, as the settings are kept for the process, and again after they are read afresh", () => {
    const env = withEnv({ [TRANSLATE]: "on" });
    accepted(env);
    accepted(env);
    accepted(withEnv({ [TRANSLATE]: "on", MEDIA_CAPTIONS: "off" }));
    expect(logged()).toEqual([["warn", WARNING]]);
    resetMediaSettingsForTests();
    accepted(env);
    expect(logged()).toEqual([["warn", WARNING], ["warn", WARNING]]);
  });

  it("logs nothing for a setting that agrees, for off or for unset", () => {
    expect(accepted(withEnv({ MEDIA_CAPTIONS: "auto", [TRANSLATE]: "on" })).media.translateCaptions).toBe(true);
    for (const value of ["off", undefined]) {
      resetMediaSettingsForTests();
      expect(accepted(withEnv({ MEDIA_CAPTIONS: "auto", [TRANSLATE]: value })).media.translateCaptions).toBe(false);
    }
    expect(logged()).toEqual([]);
  });

  it("logs nothing while the settings are refused, and warns once they load", () => {
    expect(refusal(withEnv({ [TRANSLATE]: "on", [TOKEN]: undefined })).variables).toEqual([TOKEN]);
    expect(thrownBy(() => getMediaSettings(withEnv({ [TRANSLATE]: "on", NODE_ENV: "production" })))).toBeInstanceOf(MediaConfigError);
    expect(logged()).toEqual([]);
    accepted(withEnv({ [TRANSLATE]: "on" }));
    expect(logged()).toEqual([["warn", WARNING]]);
  });

  it("still refuses any other value by name, as a typo, and warns about nothing", () => {
    expect(problemsOf(withEnv({ MEDIA_CAPTIONS: "auto", [TRANSLATE]: "true" }))).toEqual([{ variable: TRANSLATE, reason: "must be off or on" }]);
    expect(logged()).toEqual([]);
  });
});

// A failure that is not a refusal of a setting is a fault in the code, and must show as one.
describe("unexpected failures", () => {
  type SettingsModule = typeof import("@/lib/server/media/settings");

  function isolatedWith(moduleName: string, replacement: Readonly<Record<string, unknown>>): SettingsModule {
    let loaded: SettingsModule | undefined;
    try {
      jest.isolateModules(() => {
        jest.doMock(moduleName, () => ({ ...jest.requireActual(moduleName), ...replacement }));
        loaded = require("@/lib/server/media/settings") as SettingsModule;
      });
    } finally {
      // A doMock outlives isolateModules, and would reach the next test's fresh modules.
      jest.dontMock(moduleName);
    }
    return loaded as SettingsModule;
  }

  it("throws an error from loadMediaConfig that is not a MediaConfigError as it is", () => {
    const fault = new Error("fault in the core");
    const isolated = isolatedWith("@/lib/media/config", { loadMediaConfig: () => { throw fault; } });
    expect(thrownBy(() => isolated.getMediaSettings(TEST_SETTINGS_ENV))).toBe(fault);
  });

  it("throws an error from parseWrapSecrets that is not a TypeError as it is", () => {
    const fault = new RangeError("fault in the core");
    const isolated = isolatedWith("@/lib/media/content-keys", { parseWrapSecrets: () => { throw fault; } });
    expect(thrownBy(() => isolated.getMediaSettings(TEST_SETTINGS_ENV))).toBe(fault);
  });
});

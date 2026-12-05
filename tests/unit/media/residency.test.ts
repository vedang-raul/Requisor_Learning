// The residency rule (plan tasks 3.6 and 3.3; ARCHITECTURE.md section 10, decision D18). It is in
// force only while lecture video is on: the media pipeline on, as getMediaSettings reads the switch,
// and not in production, where getMediaSettings refuses lecture video until task L11. Then only an
// own MEDIA_RESIDENCY of exactly "off" loosens it, so a typo keeps the strict reading. It needs
// nothing from the media settings but the switch, so bad AWS settings can't break the recorder page.
import { MediaConfigError } from "@/lib/media/config";
import type { MediaEnv } from "@/lib/media/types";
import { mediaResidency, type Residency, type ResidencyFeature, residencyAllows } from "@/lib/server/media/residency";
import { getMediaSettings, resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { isRefusalOf, loose, thrownBy } from "./fixtures/errors";
import { isolateAwsEnvironment } from "./fixtures/s3";
import { restoreSettingsVariables, TEST_SETTINGS_ENV } from "./fixtures/settings";

isolateAwsEnvironment();
restoreSettingsVariables();
beforeEach(() => resetMediaSettingsForTests());
afterAll(() => resetMediaSettingsForTests());

/** The pipeline on and nothing else: getMediaSettings refuses this, the residency rule doesn't. */
const ON: MediaEnv = Object.freeze({ MEDIA_PIPELINE: "on" });
const residencyOf = (value: unknown): MediaEnv => loose<MediaEnv>({ ...ON, MEDIA_RESIDENCY: value });
/** Settings getMediaSettings would accept, in production: it refuses lecture video there until L11. */
const PRODUCTION: MediaEnv = Object.freeze({ ...TEST_SETTINGS_ENV, NODE_ENV: "production" });
const withoutNodeEnv: MediaEnv = Object.fromEntries(Object.entries(TEST_SETTINGS_ENV).filter(([name]) => name !== "NODE_ENV"));
const FEATURES: readonly ResidencyFeature[] = ["teleprompter_speech", "auphonic_tidy_up", "youtube_posting"];

const putVariable = (name: string, value: string | undefined): void => {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};

describe("mediaResidency", () => {
  it("is not in force with the pipeline off, whatever MEDIA_RESIDENCY says", () => {
    const off: readonly MediaEnv[] = [{}, { MEDIA_RESIDENCY: "us-only" }, { MEDIA_PIPELINE: "off", MEDIA_RESIDENCY: "us-only" }];
    expect(off.map((env) => mediaResidency(env))).toEqual([null, null, null]);
    expect(residencyAllows("teleprompter_speech", {})).toBe(true);
    expect(off.map((env) => residencyAllows("teleprompter_speech", env))).toEqual([true, true, true]);
  });

  // The rows of csp-hosts.test.ts's switch table, plus one: the rule is in force exactly when the
  // media settings would be read, so it never applies to lessons that still go to YouTube.
  const withoutSwitch: MediaEnv = Object.fromEntries(Object.entries(TEST_SETTINGS_ENV).filter(([name]) => name !== "MEDIA_PIPELINE"));

  it.each<readonly [string, MediaEnv, boolean]>([
    ["absent", withoutSwitch, false],
    ["unset", { ...TEST_SETTINGS_ENV, MEDIA_PIPELINE: undefined }, false],
    ["empty", { ...TEST_SETTINGS_ENV, MEDIA_PIPELINE: "" }, false],
    ["off", { ...TEST_SETTINGS_ENV, MEDIA_PIPELINE: "off" }, false],
    ["upper case", { ...TEST_SETTINGS_ENV, MEDIA_PIPELINE: "ON" }, false],
    ["true", { ...TEST_SETTINGS_ENV, MEDIA_PIPELINE: "true" }, false],
    ["1", { ...TEST_SETTINGS_ENV, MEDIA_PIPELINE: "1" }, false],
    ["padded before", { ...TEST_SETTINGS_ENV, MEDIA_PIPELINE: " on" }, false],
    ["padded after", { ...TEST_SETTINGS_ENV, MEDIA_PIPELINE: "on " }, false],
    ["not text", loose<MediaEnv>({ ...TEST_SETTINGS_ENV, MEDIA_PIPELINE: true }), false],
    // The one row csp-hosts.test.ts lacks: a loose != would read this array as "on".
    ["an array", loose<MediaEnv>({ ...TEST_SETTINGS_ENV, MEDIA_PIPELINE: ["on"] }), false],
    ["inherited, not own", loose<MediaEnv>(Object.create(TEST_SETTINGS_ENV)), false],
    ["exactly on", TEST_SETTINGS_ENV, true],
  ])("is in force exactly when the media settings are on: MEDIA_PIPELINE %s", (_label, env, on) => {
    expect(getMediaSettings(env) !== null).toBe(on);
    expect(mediaResidency(env) !== null).toBe(on);
  });

  it.each<readonly [unknown, Residency, MediaEnv]>([
    ["(absent)", "us-only", ON],
    [undefined, "us-only", residencyOf(undefined)],
    ["", "us-only", residencyOf("")],
    ["us-only", "us-only", residencyOf("us-only")],
    ["off", "off", residencyOf("off")],
    ...["Off", "OFF", " off", "off ", "none", "global", "us_only", "US-ONLY"].map((value) => [value, "us-only", residencyOf(value)] as const),
    // Not text: a loose == or a String() would read this array as "off".
    [["off"], "us-only", residencyOf(["off"])],
    ['(inherited "off")', "us-only", loose<MediaEnv>(Object.assign(Object.create({ MEDIA_RESIDENCY: "off" }), ON))],
  ])("reads MEDIA_RESIDENCY %p as %p", (_value, residency, env) => {
    expect(mediaResidency(env)).toBe(residency);
  });

  it("needs only the switch, not the rest of the media settings", () => {
    expect(thrownBy(() => getMediaSettings(ON))).toBeInstanceOf(MediaConfigError);
    expect(thrownBy(() => mediaResidency(ON))).toBeUndefined();
    expect(mediaResidency(ON)).toBe("us-only");
  });

  it("reads process.env when given no environment", () => {
    const saved = [["MEDIA_PIPELINE", process.env.MEDIA_PIPELINE], ["MEDIA_RESIDENCY", process.env.MEDIA_RESIDENCY]] as const;
    try {
      putVariable("MEDIA_PIPELINE", "on");
      putVariable("MEDIA_RESIDENCY", undefined);
      expect([mediaResidency(), residencyAllows("teleprompter_speech")]).toEqual(["us-only", false]);
      putVariable("MEDIA_RESIDENCY", "off");
      expect([mediaResidency(), residencyAllows("teleprompter_speech")]).toEqual(["off", true]);
      putVariable("MEDIA_PIPELINE", undefined);
      expect([mediaResidency(), residencyAllows("teleprompter_speech")]).toEqual([null, true]);
    } finally {
      for (const [name, value] of saved) putVariable(name, value);
    }
  });

  it("refuses an env that isn't an object", () => {
    const notObjects: readonly unknown[] = [null, "MEDIA_PIPELINE=on", 7];
    const notRefused = (call: (env: MediaEnv) => unknown): readonly unknown[] =>
      notObjects.filter((env) => !isRefusalOf(thrownBy(() => call(loose<MediaEnv>(env))), "env"));
    expect(notRefused((env) => mediaResidency(env))).toEqual([]);
    expect(notRefused((env) => residencyAllows("teleprompter_speech", env))).toEqual([]);
  });
});

describe("residencyAllows", () => {
  it("starts the teleprompter's voice follow off under us-only and on under off", () => {
    expect(residencyAllows("teleprompter_speech", ON)).toBe(false);
    expect(residencyAllows("teleprompter_speech", residencyOf("us-only"))).toBe(false);
    expect(residencyAllows("teleprompter_speech", residencyOf("global"))).toBe(false);
    expect(residencyAllows("teleprompter_speech", residencyOf("off"))).toBe(true);
  });

  // PRODUCTION counts as lecture video off until task L11, whose commit moves it to the strict list.
  it("turns Auphonic tidy-up and YouTube posting off under us-only, and on under off or with lecture video off (L11)", () => {
    const strict: readonly MediaEnv[] = [ON, residencyOf("us-only"), residencyOf("global")];
    const loosened: readonly MediaEnv[] = [residencyOf("off"), {}, { MEDIA_PIPELINE: "off", MEDIA_RESIDENCY: "us-only" }, PRODUCTION];
    const allowedIn = (envs: readonly MediaEnv[]) => Object.fromEntries(
      (["auphonic_tidy_up", "youtube_posting"] as const).map((feature) => [feature, envs.map((env) => residencyAllows(feature, env))]),
    );
    expect(allowedIn(strict)).toEqual({ auphonic_tidy_up: [false, false, false], youtube_posting: [false, false, false] });
    expect(allowedIn(loosened)).toEqual({ auphonic_tidy_up: [true, true, true, true], youtube_posting: [true, true, true, true] });
  });
});

// getMediaSettings refuses lecture video in production until task L11's per-account quotas exist
// (settings.test.ts has the same describe). The rule waits with it, so a production server with the
// switch on keeps every feature while its media routes answer 503. L11's commit removes both.
describe("in production, until the per-account quotas exist (L11)", () => {
  it.each<readonly [string, MediaEnv]>([
    ["production", PRODUCTION],
    ["inherited, as settings.ts reads it", loose<MediaEnv>(Object.assign(Object.create({ NODE_ENV: "production" }), withoutNodeEnv))],
  ])("is not in force where getMediaSettings refuses lecture video: %s", (_label, env) => {
    const refusal = thrownBy(() => getMediaSettings(env));
    expect([
      refusal instanceof MediaConfigError ? refusal.variables : refusal,
      mediaResidency(env),
      FEATURES.map((feature) => residencyAllows(feature, env)),
    ]).toEqual([["MEDIA_PIPELINE"], null, FEATURES.map(() => true)]);
  });

  // The eight rows of settings.test.ts, plus one, for every feature: NODE_ENV is matched exactly, as
  // getMediaSettings matches it.
  it.each<readonly [string, MediaEnv]>([
    ["development", { ...TEST_SETTINGS_ENV, NODE_ENV: "development" }],
    ["test", { ...TEST_SETTINGS_ENV, NODE_ENV: "test" }],
    ["undefined", { ...TEST_SETTINGS_ENV, NODE_ENV: undefined }],
    ["absent", withoutNodeEnv],
    ["empty", { ...TEST_SETTINGS_ENV, NODE_ENV: "" }],
    ["upper case", { ...TEST_SETTINGS_ENV, NODE_ENV: "Production" }],
    ["padded before", { ...TEST_SETTINGS_ENV, NODE_ENV: " production" }],
    ["padded after", { ...TEST_SETTINGS_ENV, NODE_ENV: "production " }],
    // The one row settings.test.ts lacks: a loose == or a String() would read this array as "production".
    ["not text", loose<MediaEnv>({ ...TEST_SETTINGS_ENV, NODE_ENV: ["production"] })],
  ])("is in force outside production, as getMediaSettings is: NODE_ENV %s", (_label, env) => {
    expect([mediaResidency(env), getMediaSettings(env)?.media, FEATURES.map((feature) => residencyAllows(feature, env))])
      .toEqual(["us-only", TEST_MEDIA_CONFIG, FEATURES.map(() => false)]);
  });
});

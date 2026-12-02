// The media hosts of the page's Content-Security-Policy (plan task 2.10): connect-src names both
// buckets and media-src the delivery bucket, each as the exact origin the core presigns for.
// src/middleware.ts runs on the Edge runtime (no config.runtime, so Next builds it for Edge),
// where neither a Node built-in nor the AWS SDK can load, so what builds the hosts must reach
// neither. middleware.test.ts checks the header itself.
import { isBuiltin } from "node:module";
import { join, relative } from "node:path";
import { loadMediaConfig, MediaConfigError } from "@/lib/media/config";
import { MEDIA_REGIONS } from "@/lib/media/rules";
import { bucketOrigin } from "@/lib/media/s3-client";
import type { MediaEnv } from "@/lib/media/types";
import { type MediaCspHosts, mediaCspHosts } from "@/lib/server/media/csp-hosts";
import { getMediaSettings, resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { TEST_MEDIA_ENV } from "./fixtures/config";
import { loose, thrownBy } from "./fixtures/errors";
import { loadsFrom, ROOT, SRC } from "./fixtures/module-graph";
import { isolateAwsEnvironment } from "./fixtures/s3";
import { restoreSettingsVariables, TEST_SETTINGS_ENV, useSettingsInProcessEnv } from "./fixtures/settings";

isolateAwsEnvironment();
restoreSettingsVariables();
beforeEach(() => resetMediaSettingsForTests());
afterAll(() => resetMediaSettingsForTests());

const ORIGINALS = "https://test-originals.s3.us-east-2.amazonaws.com";
const DELIVERY = "https://test-delivery.s3.us-east-2.amazonaws.com";
const HOSTS: MediaCspHosts = { connect: [ORIGINALS, DELIVERY], media: [DELIVERY] };
const NONE: MediaCspHosts = { connect: [], media: [] };
const ON: MediaEnv = Object.freeze({ ...TEST_MEDIA_ENV, MEDIA_PIPELINE: "on" });
const withEnv = (changes: MediaEnv): MediaEnv => ({ ...ON, ...changes });

/** The settings moved to another Region, with the two ARNs that must name it moved too. */
function inRegion(region: string): MediaEnv {
  const moved = (arn: string | undefined): string => String(arn).replace(":us-east-2:", `:${region}:`);
  return withEnv({
    AWS_REGION: region,
    MEDIA_KMS_KEY_ARN: moved(TEST_MEDIA_ENV.MEDIA_KMS_KEY_ARN),
    MEDIACONVERT_QUEUE_ARN: moved(TEST_MEDIA_ENV.MEDIACONVERT_QUEUE_ARN),
  });
}

describe("mediaCspHosts", () => {
  it("gives connect-src both bucket origins and media-src the delivery origin, frozen", () => {
    const hosts = mediaCspHosts(ON);
    expect(hosts).toEqual(HOSTS);
    expect([hosts, hosts.connect, hosts.media].every(Object.isFrozen)).toBe(true);
    const none = mediaCspHosts({});
    expect(none).toEqual(NONE);
    expect([none, none.connect, none.media].every(Object.isFrozen)).toBe(true);
  });

  it.each(MEDIA_REGIONS)("builds each origin exactly as the core's bucketOrigin does, in %s", (region) => {
    expect(mediaCspHosts(inRegion(region))).toEqual({
      connect: [bucketOrigin({ region }, "test-originals"), bucketOrigin({ region }, "test-delivery")],
      media: [bucketOrigin({ region }, "test-delivery")],
    });
  });

  it("reads process.env when it is given no env", () => {
    useSettingsInProcessEnv();
    expect(mediaCspHosts()).toEqual(HOSTS);
    useSettingsInProcessEnv({ MEDIA_PIPELINE: undefined });
    expect(mediaCspHosts()).toEqual(NONE);
  });

  it.each([null, "MEDIA_PIPELINE=on", 7])("refuses %p as the environment, naming env", (env) => {
    const error = thrownBy(() => mediaCspHosts(loose<MediaEnv>(env)));
    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toMatch(/^env /);
  });
});

describe("the MEDIA_PIPELINE switch, as getMediaSettings reads it", () => {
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
    ["inherited, not own", loose<MediaEnv>(Object.create(TEST_SETTINGS_ENV)), false],
    ["exactly on", TEST_SETTINGS_ENV, true],
  ])("gives hosts exactly when the media settings are on: MEDIA_PIPELINE %s", (_label, env, on) => {
    expect(getMediaSettings(env) !== null).toBe(on);
    expect(mediaCspHosts(env)).toEqual(on ? HOSTS : NONE);
  });
});

describe("settings the core refuses give no hosts, so no text from env reaches the header", () => {
  it.each<readonly [string, MediaEnv, string]>([
    ["the originals bucket holds a space", withEnv({ MEDIA_ORIGINALS_BUCKET: "test originals" }), "MEDIA_ORIGINALS_BUCKET"],
    ["the delivery bucket adds a host after a space", withEnv({ MEDIA_DELIVERY_BUCKET: "test-delivery https://evil.example" }), "MEDIA_DELIVERY_BUCKET"],
    ["the delivery bucket holds a semicolon", withEnv({ MEDIA_DELIVERY_BUCKET: "test-delivery;" }), "MEDIA_DELIVERY_BUCKET"],
    ["the delivery bucket adds a directive", withEnv({ MEDIA_DELIVERY_BUCKET: "test-delivery; script-src *" }), "MEDIA_DELIVERY_BUCKET"],
    ["the delivery bucket is a wildcard", withEnv({ MEDIA_DELIVERY_BUCKET: "*" }), "MEDIA_DELIVERY_BUCKET"],
    ["the Region is outside the US", inRegion("eu-west-1"), "AWS_REGION"],
    ["the Region holds a semicolon", withEnv({ AWS_REGION: "us-east-2;" }), "AWS_REGION"],
    ["the Region adds a host after a space", withEnv({ AWS_REGION: "us-east-2 https://evil.example" }), "AWS_REGION"],
    ["the KMS key ARN is missing", withEnv({ MEDIA_KMS_KEY_ARN: undefined }), "MEDIA_KMS_KEY_ARN"],
  ])("%s", (_label, env, variable) => {
    const refusal = thrownBy(() => loadMediaConfig(env));
    expect(refusal).toBeInstanceOf(MediaConfigError);
    expect((refusal as MediaConfigError).variables).toContain(variable);
    expect(mediaCspHosts(env)).toEqual(NONE);
  });

  it("throws a fault from loadMediaConfig that is not a MediaConfigError as it is", () => {
    const fault = new Error("fault in the core");
    let isolated: typeof import("@/lib/server/media/csp-hosts") | undefined;
    try {
      jest.isolateModules(() => {
        jest.doMock("@/lib/media/config", () => ({ ...jest.requireActual("@/lib/media/config"), loadMediaConfig: () => { throw fault; } }));
        isolated = require("@/lib/server/media/csp-hosts") as typeof import("@/lib/server/media/csp-hosts");
      });
    } finally {
      // A doMock outlives isolateModules, and would reach the next test's fresh modules.
      jest.dontMock("@/lib/media/config");
    }
    expect(thrownBy(() => isolated?.mediaCspHosts(ON))).toBe(fault);
  });
});

describe("what the middleware loads, on the Edge runtime", () => {
  const MEDIA = join(SRC, "lib", "server", "media");
  const CORE = join(SRC, "lib", "media");
  const AWS_PACKAGE = /^(?:@aws-sdk\/|@smithy\/|aws-sdk$)/;
  const named = (files: readonly string[]): readonly string[] => files.map((file) => relative(ROOT, file)).sort();

  it("finds what it looks for: settings.ts loads a Node built-in, and clients.ts the AWS SDK", () => {
    expect(loadsFrom(join(MEDIA, "settings.ts")).packages.some(isBuiltin)).toBe(true);
    expect(loadsFrom(join(MEDIA, "clients.ts")).packages.some((name) => AWS_PACKAGE.test(name))).toBe(true);
  });

  it("csp-hosts.ts loads only the core's config.ts and rules.ts, and no package", () => {
    const { files, packages } = loadsFrom(join(MEDIA, "csp-hosts.ts"));
    expect(named(files)).toEqual(named([join(MEDIA, "csp-hosts.ts"), join(CORE, "config.ts"), join(CORE, "rules.ts")]));
    expect(packages).toEqual([]);
  });

  it("src/middleware.ts loads csp-hosts.ts, and no Node built-in or AWS package through any file", () => {
    const { files, packages } = loadsFrom(join(SRC, "middleware.ts"));
    expect(files).toContain(join(MEDIA, "csp-hosts.ts"));
    expect(packages.filter(isBuiltin)).toEqual([]);
    expect(packages.filter((name) => AWS_PACKAGE.test(name))).toEqual([]);
    for (const heavy of ["settings.ts", "clients.ts"]) expect(files).not.toContain(join(MEDIA, heavy));
    for (const heavy of ["s3-client.ts", "content-keys.ts"]) expect(files).not.toContain(join(CORE, heavy));
  });
});

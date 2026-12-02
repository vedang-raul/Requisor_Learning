import { MediaConfigError } from "@/lib/media/config";
import type { MediaEnv } from "@/lib/media/types";
import { containerOf, smokeConfig, smokeCredentials, smokeGate, smokeSettings } from "../../smoke/smoke-env";
import { SmokeFailure } from "../../smoke/smoke-report";
import { TEST_MEDIA_CONFIG, TEST_MEDIA_ENV } from "./fixtures/config";
import { loose, thrownBy } from "./fixtures/errors";

// The smoke run's gate and settings (plan task 1.13). The run must do nothing unless
// MEDIA_SMOKE=1 and MEDIA_SMOKE_FILE are set, and must check both before it reads .env.local.
// These tests never read a real file: every reader here is a stand-in that returns made-up text.

const ON: MediaEnv = Object.freeze({ MEDIA_SMOKE: "1", MEDIA_SMOKE_FILE: "clips/test.webm" });

/** A stand-in for the .env.local reader, and how many times it was called. */
function fakeReader(text: string) {
  const calls: string[] = [];
  return { calls, read: (): string => {
    calls.push("read");
    return text;
  } };
}

describe("smokeGate", () => {
  it("is on with MEDIA_SMOKE=1 and a MEDIA_SMOKE_FILE, and gives the file", () => {
    expect(smokeGate(ON)).toEqual({ on: true, file: "clips/test.webm" });
    expect(Object.isFrozen(smokeGate(ON))).toBe(true);
  });

  it.each([
    ["MEDIA_SMOKE unset", { MEDIA_SMOKE_FILE: "clips/test.webm" }],
    ["MEDIA_SMOKE=true", { MEDIA_SMOKE: "true", MEDIA_SMOKE_FILE: "clips/test.webm" }],
    ["MEDIA_SMOKE=0", { MEDIA_SMOKE: "0", MEDIA_SMOKE_FILE: "clips/test.webm" }],
    ["MEDIA_SMOKE with a space", { MEDIA_SMOKE: " 1", MEDIA_SMOKE_FILE: "clips/test.webm" }],
    ["MEDIA_SMOKE_FILE unset", { MEDIA_SMOKE: "1" }],
    ["MEDIA_SMOKE_FILE empty", { MEDIA_SMOKE: "1", MEDIA_SMOKE_FILE: "" }],
    ["MEDIA_SMOKE_FILE blank", { MEDIA_SMOKE: "1", MEDIA_SMOKE_FILE: "   " }],
  ])("is off with %s", (_label, env) => {
    expect(smokeGate(env)).toEqual({ on: false });
  });

  it.each([null, undefined, "MEDIA_SMOKE=1"])("is off for %p, which is no environment", (env) => {
    expect(smokeGate(loose<MediaEnv>(env))).toEqual({ on: false });
  });
});

describe("smokeSettings", () => {
  it("never reads the env file while the gate is off", () => {
    const reader = fakeReader("AWS_REGION=us-east-2\n");
    for (const shell of [{}, { MEDIA_SMOKE: "1" }, { MEDIA_SMOKE_FILE: "clips/test.webm" }, { MEDIA_SMOKE: "yes", MEDIA_SMOKE_FILE: "x.webm" }]) {
      const error = thrownBy(() => smokeSettings(shell, reader.read));
      expect(error).toBeInstanceOf(SmokeFailure);
      expect((error as Error).message).toContain("MEDIA_SMOKE=1");
    }
    expect(reader.calls).toEqual([]);
  });

  it("reads the env file once, with the parser Node's own loader uses", () => {
    const reader = fakeReader('AWS_REGION=us-east-2\n# a comment\nMEDIA_ENV="main"\nexport MEDIA_CAPTIONS=upload # trailing\n');
    const env = smokeSettings(ON, reader.read);
    expect(reader.calls).toEqual(["read"]);
    expect(env).toEqual({ ...ON, AWS_REGION: "us-east-2", MEDIA_ENV: "main", MEDIA_CAPTIONS: "upload" });
  });

  it("lets the shell's variables win, as process.loadEnvFile and next dev do", () => {
    const shell = { ...ON, MEDIA_ENV: "from-shell", MEDIA_CAPTIONS: undefined };
    const env = smokeSettings(shell, fakeReader("MEDIA_ENV=from-file\nMEDIA_CAPTIONS=upload\n").read);
    expect(env.MEDIA_ENV).toBe("from-shell");
    // An unset shell variable does not hide the file's value.
    expect(env.MEDIA_CAPTIONS).toBe("upload");
  });

  it("returns a frozen copy and leaves the shell's record unchanged", () => {
    const shell = { ...ON };
    const env = smokeSettings(shell, fakeReader("AWS_REGION=us-east-2\n").read);
    expect(Object.isFrozen(env)).toBe(true);
    expect(shell).toEqual(ON);
  });

  it("refuses a reader that does not return text", () => {
    const error = thrownBy(() => smokeSettings(ON, () => loose<string>(Buffer.from("AWS_REGION=us-east-2"))));
    expect(error).toBeInstanceOf(SmokeFailure);
  });
});

// A key or profile in the shell, from aws-vault or an exported SSO session say, would sign every
// call as another identity, and the run could pass without ever using the app's dev key.
describe("smokeSettings and the identity the run signs as", () => {
  const FILE = "AWS_ACCESS_KEY_ID=TESTFILEKEYID\nAWS_SECRET_ACCESS_KEY=test-file-secret\nAWS_REGION=us-east-2\n";
  const IN_SHELL: Readonly<Record<string, string>> = Object.freeze({
    AWS_ACCESS_KEY_ID: "TESTSHELLKEYID",
    AWS_SECRET_ACCESS_KEY: "test-shell-secret",
    AWS_SESSION_TOKEN: "test-shell-token",
    AWS_PROFILE: "test-shell-profile",
  });
  const RULE = "must not be set in the shell: the smoke run signs only with the access key in the env file";

  it.each(Object.keys(IN_SHELL))("refuses %s in the shell, by name alone, before it reads the env file", (name) => {
    const reader = fakeReader(FILE);
    const error = thrownBy(() => smokeSettings({ ...ON, [name]: IN_SHELL[name] }, reader.read));
    expect(error).toBeInstanceOf(SmokeFailure);
    expect((error as Error).message).toBe(`${name} ${RULE}`);
    expect(reader.calls).toEqual([]);
  });

  it("names every one the shell sets, in one message, and none of their values", () => {
    const error = thrownBy(() => smokeSettings({ ...ON, ...IN_SHELL }, fakeReader(FILE).read));
    const message = (error as Error).message;
    expect(message).toBe(`AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN and AWS_PROFILE ${RULE}`);
    expect(Object.values(IN_SHELL).filter((value) => message.includes(value))).toEqual([]);
    const two = thrownBy(() => smokeSettings({ ...ON, AWS_SESSION_TOKEN: "x", AWS_PROFILE: "y" }, fakeReader(FILE).read));
    expect((two as Error).message).toBe(`AWS_SESSION_TOKEN and AWS_PROFILE ${RULE}`);
  });

  it("takes the credentials from the env file alone, and every other setting from the shell first", () => {
    const shell = { ...ON, AWS_ACCESS_KEY_ID: "", AWS_SESSION_TOKEN: "", AWS_PROFILE: "", AWS_REGION: "us-west-2" };
    const env = smokeSettings(shell, fakeReader(`${FILE}AWS_SESSION_TOKEN=test-file-token\n`).read);
    expect(smokeCredentials(env)).toEqual({ accessKeyId: "TESTFILEKEYID", secretAccessKey: "test-file-secret", sessionToken: "test-file-token" });
    expect(env).not.toHaveProperty("AWS_PROFILE");
    expect(env.AWS_REGION).toBe("us-west-2");
  });
});

describe("smokeCredentials", () => {
  it("takes the access key from the environment", () => {
    const credentials = smokeCredentials({ AWS_ACCESS_KEY_ID: "TESTKEYID", AWS_SECRET_ACCESS_KEY: "test-secret" });
    expect(credentials).toEqual({ accessKeyId: "TESTKEYID", secretAccessKey: "test-secret" });
    expect(Object.isFrozen(credentials)).toBe(true);
  });

  it("keeps a session token when one is set", () => {
    const env = { AWS_ACCESS_KEY_ID: "TESTKEYID", AWS_SECRET_ACCESS_KEY: "test-secret", AWS_SESSION_TOKEN: "test-token" };
    expect(smokeCredentials(env)).toEqual({ accessKeyId: "TESTKEYID", secretAccessKey: "test-secret", sessionToken: "test-token" });
  });

  it.each([
    ["both missing", {}, ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"]],
    ["the key id empty", { AWS_ACCESS_KEY_ID: "", AWS_SECRET_ACCESS_KEY: "test-secret" }, ["AWS_ACCESS_KEY_ID"]],
    ["the secret missing", { AWS_ACCESS_KEY_ID: "TESTKEYID" }, ["AWS_SECRET_ACCESS_KEY"]],
  ])("names the variables when %s, and never a value", (_label, env, names) => {
    const error = thrownBy(() => smokeCredentials(env));
    expect(error).toBeInstanceOf(SmokeFailure);
    const message = (error as Error).message;
    names.forEach((name) => expect(message).toContain(name));
    expect(message).not.toContain("TESTKEYID");
    expect(message).not.toContain("test-secret");
  });
});

describe("smokeConfig", () => {
  it("gives the settings loadMediaConfig gives", () => {
    expect(smokeConfig(TEST_MEDIA_ENV)).toEqual(TEST_MEDIA_CONFIG);
  });

  it("passes a settings error through, so it names the bad variables", () => {
    expect(thrownBy(() => smokeConfig({ ...TEST_MEDIA_ENV, AWS_REGION: "eu-west-1" }))).toBeInstanceOf(MediaConfigError);
  });

  it("never runs against production", () => {
    const { MEDIA_KEY_PREFIX: _prefix, ...rest } = TEST_MEDIA_ENV;
    const prod = { ...rest, MEDIA_ENV: "prod", NODE_ENV: "production" };
    const error = thrownBy(() => smokeConfig(prod));
    expect(error).toBeInstanceOf(SmokeFailure);
    expect((error as Error).message).toContain("production");
  });
});

describe("containerOf", () => {
  it.each([
    ["clips/test.webm", "webm"],
    ["clips/TEST.MP4", "mp4"],
    ["/videos/lecture.mov", "mov"],
    ["lecture.mkv", "mkv"],
  ])("reads %s as %s", (file, container) => {
    expect(containerOf(file)).toBe(container);
  });

  it.each(["clip.avi", "clip", "clip.webm.txt", ".webm", ""])("gives null for %p", (file) => {
    expect(containerOf(file)).toBeNull();
  });
});

import type { MediaEnv } from "@/lib/media/types";
import { TEST_MEDIA_ENV } from "./config";

// Made-up app settings for the media tests on the app side (plan task 2.2). None of these
// secrets is used anywhere real.

/** 40 bytes of plain text: over the 32-byte floor for MEDIA_PLAYBACK_TOKEN_SECRET. */
export const TEST_PLAYBACK_TOKEN_SECRET = "test-playback-token-secret-0123456789abc";

/** A 32-byte wrap secret in standard base64, the form AWS_SETUP.md Appendix F's generator prints. */
export const TEST_WRAP_SECRET = Buffer.alloc(32, 0x2a).toString("base64");

/** An older 32-byte wrap secret, for a list that is being rotated. */
export const TEST_OLD_WRAP_SECRET = Buffer.alloc(32, 0x17).toString("base64");

/** TEST_MEDIA_ENV with the pipeline on and the app's two secrets: settings getMediaSettings accepts. */
export const TEST_SETTINGS_ENV: MediaEnv = Object.freeze({
  ...TEST_MEDIA_ENV,
  MEDIA_PIPELINE: "on",
  MEDIA_PLAYBACK_TOKEN_SECRET: TEST_PLAYBACK_TOKEN_SECRET,
  MEDIA_KEY_WRAP_SECRETS: TEST_WRAP_SECRET,
});

/**
 * The variables a settings test may set in process.env, apart from AWS_ ones, which
 * isolateAwsEnvironment clears and restores. The two session secrets are here because the
 * playback token secret must differ from them. MEDIA_CAPTION_TRANSLATE is unset in
 * TEST_SETTINGS_ENV, so it is named here too: a test that sets it leaves it unset after (FB-LANGS).
 */
export const SETTINGS_VARIABLES: readonly string[] = Object.freeze([
  ...Object.keys(TEST_SETTINGS_ENV).filter((name) => !name.startsWith("AWS_")),
  "MEDIA_CAPTION_TRANSLATE",
  "NEXTAUTH_SECRET",
  "SESSION_SECRET",
]);

const putVariable = (name: string, value: string | undefined): void => {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};

/**
 * Around each test: saves SETTINGS_VARIABLES before it and puts them back after it, deleting
 * those that were unset. Call it after isolateAwsEnvironment.
 */
export function restoreSettingsVariables(): void {
  let saved: readonly (readonly [string, string | undefined])[] = [];
  beforeEach(() => {
    saved = SETTINGS_VARIABLES.map((name) => [name, process.env[name]] as const);
  });
  afterEach(() => {
    for (const [name, value] of saved) putVariable(name, value);
  });
}

/** Puts TEST_SETTINGS_ENV with the given changes into process.env; undefined deletes a variable. */
export function useSettingsInProcessEnv(changes: MediaEnv = {}): void {
  for (const [name, value] of Object.entries({ ...TEST_SETTINGS_ENV, ...changes })) putVariable(name, value);
}

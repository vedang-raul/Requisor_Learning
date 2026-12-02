import { extname } from "node:path";
import { parseEnv } from "node:util";
import type { StaticCredentials } from "@/lib/media/client-options";
import { loadMediaConfig } from "@/lib/media/config";
import { isContainer } from "@/lib/media/keys";
import type { Container, MediaConfig, MediaEnv } from "@/lib/media/types";
import { SmokeFailure } from "./smoke-report";

// The smoke run's gate and settings (plan task 1.13). Nothing here reads a file: the smoke test
// passes in the one function that reads .env.local, and smokeSettings calls it only when the
// gate is on and the shell holds no AWS credentials, so the unit tests can hand in stand-ins and
// never touch the real file.

/** Whether the smoke run may start, and the test video it was given. */
export type SmokeGate = { readonly on: false } | { readonly on: true; readonly file: string };

const OFF: SmokeGate = Object.freeze({ on: false });
const GATE_RULE = "the smoke run needs MEDIA_SMOKE=1 and MEDIA_SMOKE_FILE in the shell";
// The variables that decide who the run signs as. They come from the env file alone: a key or a
// profile in the shell, from aws-vault or an exported SSO session say, would sign every call as
// another identity, and the run could pass without ever using the app's dev key.
const FILE_ONLY: readonly string[] = Object.freeze(["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_PROFILE"]);
const FILE_ONLY_RULE = "must not be set in the shell: the smoke run signs only with the access key in the env file";

const inWords = (names: readonly string[]): string =>
  names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/** On only for MEDIA_SMOKE=1 exactly and a MEDIA_SMOKE_FILE that is not blank. */
export function smokeGate(env: MediaEnv): SmokeGate {
  if (typeof env !== "object" || env === null) return OFF;
  const file = env.MEDIA_SMOKE_FILE;
  return env.MEDIA_SMOKE === "1" && typeof file === "string" && file.trim() !== "" ? Object.freeze({ on: true, file }) : OFF;
}

/**
 * The run's environment: the env file parsed by Node's own parser (the one process.loadEnvFile
 * uses), under the shell's variables, which win as they do for loadEnvFile and next dev. The
 * access key, session token and profile are the exception: they come from the file alone, and
 * the shell must not set them, so the run cannot sign as anyone but the app's dev user.
 * Inside Jest, loadEnvFile itself would fill only the real process.env, not the test's copy.
 */
export function smokeSettings(shell: MediaEnv, readEnvFile: () => string): MediaEnv {
  if (!smokeGate(shell).on) throw new SmokeFailure(GATE_RULE);
  // An empty value counts as unset, as it does for loadMediaConfig.
  const inShell = FILE_ONLY.filter((name) => typeof shell[name] === "string" && shell[name] !== "");
  if (inShell.length > 0) throw new SmokeFailure(`${inWords(inShell)} ${FILE_ONLY_RULE}`);
  const text: unknown = readEnvFile();
  if (typeof text !== "string") throw new SmokeFailure("readEnvFile must return the env file's text");
  const fromShell = Object.entries(shell).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string" && !FILE_ONLY.includes(entry[0]),
  );
  return Object.freeze({ ...parseEnv(text), ...Object.fromEntries(fromShell) });
}

/**
 * The access key the run signs with, which smokeSettings takes from the env file alone. It is
 * passed to each client, so the SDK's default chain can never pick another account's profile.
 * AWS_SESSION_TOKEN is kept when set.
 */
export function smokeCredentials(env: MediaEnv): StaticCredentials {
  const accessKeyId = env.AWS_ACCESS_KEY_ID ?? "";
  const secretAccessKey = env.AWS_SECRET_ACCESS_KEY ?? "";
  const missing = [["AWS_ACCESS_KEY_ID", accessKeyId], ["AWS_SECRET_ACCESS_KEY", secretAccessKey]]
    .filter(([, value]) => value === "")
    .map(([name]) => name);
  if (missing.length > 0) throw new SmokeFailure(`${missing.join(" and ")} must be set for the smoke run`);
  const sessionToken = env.AWS_SESSION_TOKEN;
  return Object.freeze(sessionToken ? { accessKeyId, secretAccessKey, sessionToken } : { accessKeyId, secretAccessKey });
}

/** loadMediaConfig's settings, refused for production: the smoke run is for the dev account only. */
export function smokeConfig(env: MediaEnv): MediaConfig {
  const cfg = loadMediaConfig(env);
  if (cfg.production || cfg.keyPrefix === "") {
    throw new SmokeFailure("the smoke run never runs against production: MEDIA_ENV must be a dev label with a MEDIA_KEY_PREFIX");
  }
  return cfg;
}

/** The container the test video declares, from its extension in any case, or null. */
export function containerOf(file: string): Container | null {
  const extension = extname(file).slice(1).toLowerCase();
  return isContainer(extension) ? extension : null;
}

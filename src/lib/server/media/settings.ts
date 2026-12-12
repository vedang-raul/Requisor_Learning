import { createSecretKey, type KeyObject } from "node:crypto";
import { loadMediaConfig, MediaConfigError, translateIgnored, type MediaConfigProblem } from "@/lib/media/config";
import { parseWrapSecrets, type WrapSecrets } from "@/lib/media/content-keys";
import type { MediaConfig, MediaEnv } from "@/lib/media/types";

/**
 * The app's media settings: the core's settings plus the two secrets only the app holds.
 * MEDIA_PIPELINE=on switches the media work on, except in production, where getMediaSettings
 * refuses it until task L11. Anything else leaves it off, and then nothing else is read, so a
 * server without the media settings still starts. There is no Region rule here: loadMediaConfig
 * already allows only US Regions (Phase 1 review, CF-9).
 */
export type MediaSettings = {
  readonly media: MediaConfig;
  /** Signs playback tokens. A KeyObject, so logging the settings never prints the secret. */
  readonly playbackTokenSecret: KeyObject;
  /** The secrets from MEDIA_KEY_WRAP_SECRETS, the current one first. */
  readonly wrapSecrets: WrapSecrets;
};

type Parsed<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly problems: readonly MediaConfigProblem[] };

const TOKEN_SECRET = "MEDIA_PLAYBACK_TOKEN_SECRET";
const WRAP_SECRETS = "MEDIA_KEY_WRAP_SECRETS";
// HMAC-SHA-256 wants a key at least as long as its 32-byte output.
const MIN_TOKEN_SECRET_BYTES = 32;
// Sessions are signed with NEXTAUTH_SECRET, or SESSION_SECRET when that is unset
// (src/lib/auth/auth.ts). Sharing one would let a token of one kind pass for the other.
const SESSION_SECRETS = ["NEXTAUTH_SECRET", "SESSION_SECRET"] as const;
// The refusal getMediaSettings gives in production until task L11; the check there says why.
const PRODUCTION_REFUSAL: MediaConfigProblem = Object.freeze({
  variable: "MEDIA_PIPELINE",
  reason: "must stay off in production (NODE_ENV=production) until per-account quotas exist (task L11)",
});

const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const fail = (variable: string, reason: string): Parsed<never> => ({ ok: false, problems: [{ variable, reason }] });
const problemsOf = (parsed: Parsed<unknown>): readonly MediaConfigProblem[] => (parsed.ok ? [] : parsed.problems);

// Read as loadMediaConfig reads: own properties only, and an empty value counts as unset.
function requiredText(env: MediaEnv, name: string): Parsed<string> {
  const value: unknown = Object.hasOwn(env, name) ? env[name] : undefined;
  if (value === undefined || value === "") return fail(name, "is required");
  return typeof value === "string" ? ok(value) : fail(name, "must be text");
}

function parseTokenSecret(env: MediaEnv): Parsed<KeyObject> {
  const text = requiredText(env, TOKEN_SECRET);
  if (!text.ok) return text;
  if (Buffer.byteLength(text.value, "utf8") < MIN_TOKEN_SECRET_BYTES) {
    return fail(TOKEN_SECRET, `must be at least ${MIN_TOKEN_SECRET_BYTES} bytes`);
  }
  const shared = SESSION_SECRETS.filter((name) => Object.hasOwn(env, name) && env[name] === text.value);
  if (shared.length > 0) return fail(TOKEN_SECRET, `must differ from ${shared.join(" and ")}`);
  return ok(createSecretKey(Buffer.from(text.value, "utf8")));
}

// Checked for presence first: given nothing, parseWrapSecrets would not name the variable.
function parseWrapSetting(env: MediaEnv): Parsed<WrapSecrets> {
  const text = requiredText(env, WRAP_SECRETS);
  if (!text.ok) return text;
  try {
    return ok(parseWrapSecrets(text.value));
  } catch (error) {
    // Its refusals are TypeErrors that give positions, never values. Anything else is a fault.
    if (error instanceof TypeError) return fail(WRAP_SECRETS, error.message);
    throw error;
  }
}

function parseCore(env: MediaEnv): Parsed<MediaConfig> {
  try {
    return ok(loadMediaConfig(env));
  } catch (error) {
    if (error instanceof MediaConfigError) return { ok: false, problems: error.problems };
    throw error;
  }
}

function loadSettings(env: MediaEnv): MediaSettings {
  const media = parseCore(env);
  const playbackTokenSecret = parseTokenSecret(env);
  const wrapSecrets = parseWrapSetting(env);
  if (!media.ok || !playbackTokenSecret.ok || !wrapSecrets.ok) {
    throw new MediaConfigError([...problemsOf(media), ...problemsOf(playbackTokenSecret), ...problemsOf(wrapSecrets)]);
  }
  // MEDIA_CAPTION_TRANSLATE=on beside a setting it can't work with reads as off (config.ts). Said here,
  // once the settings load, so once per process, since getMediaSettings keeps them; never while they
  // are refused, so a refusal's every retry doesn't repeat it. By the variable's name, never a value.
  if (translateIgnored(env)) {
    console.warn(JSON.stringify({ event: "media_caption_translate_ignored", variable: "MEDIA_CAPTION_TRANSLATE" }));
  }
  return Object.freeze({ media: media.value, playbackTokenSecret: playbackTokenSecret.value, wrapSecrets: wrapSecrets.value });
}

let remembered: MediaSettings | undefined;

/**
 * The media settings from `env` (process.env by default), or null unless MEDIA_PIPELINE is
 * exactly "on". In production (NODE_ENV exactly "production") it refuses "on" until task L11,
 * whatever else env holds: it throws a MediaConfigError naming MEDIA_PIPELINE alone. Outside
 * production the first settings read are kept for the life of the process, and a later call outside
 * production with the switch on gets them back whatever else its env holds. A refusal is not kept,
 * so the next call reads again. Outside production it throws a MediaConfigError naming every bad
 * variable. No refusal repeats a value from env.
 */
export function getMediaSettings(env: MediaEnv = process.env): MediaSettings | null {
  if (typeof env !== "object" || env === null) throw new TypeError("env must be an object of environment variables");
  // Checked on every call, before the kept settings, so switching the pipeline off always wins.
  if (!Object.hasOwn(env, "MEDIA_PIPELINE") || env.MEDIA_PIPELINE !== "on") return null;
  // Production refuses "on" until task L11's per-account quotas exist, since nothing yet caps how
  // many transcodes one account starts (plan 2.13e). A MediaConfigError rather than null, so the
  // routes log why they answer 503. Checked on every call, before the kept settings, as the switch
  // is: kept settings can't let production through, and a refusal keeps nothing. NODE_ENV is
  // matched exactly, as the dev guard matches it, so every other value meets the guard's loopback
  // rule instead. No setting lifts this: L11's commit deletes it, and whoever does that checks the
  // other gates before production too: task L7 (the exact open-upload count under a lock that
  // upload-steps.ts:19-26 asks for, and a timeout for submitted renders), the Stage C gates
  // (ARCHITECTURE.md 14.12) and task S2b (the processing job a replaced upload leaves running).
  if (env.NODE_ENV === "production") throw new MediaConfigError([PRODUCTION_REFUSAL]);
  remembered ??= loadSettings(env);
  return remembered;
}

/** Forgets the kept settings, so the next call reads them again. For tests only. */
export function resetMediaSettingsForTests(): void {
  remembered = undefined;
}

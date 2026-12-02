// Playback tokens (plan task 2.8; ARCHITECTURE.md 8.4): who may play which render of which
// lesson's asset, and until when, signed with HMAC-SHA256 under MEDIA_PLAYBACK_TOKEN_SECRET.
// They follow src/lib/auth/upload-token.ts, with the claims as JSON so that each one is typed
// and no other can be added. The playback routes (2.9) issue them and check them on each fetch.
import { createHmac, KeyObject, timingSafeEqual } from "node:crypto";
import { isUuid } from "@/lib/media/keys";
import { PLAYBACK_TTL_SECONDS, SETTINGS_RULE } from "@/lib/media/rules";
import type { MediaConfig } from "@/lib/media/types";
import { isLessonId, lessonIdOf, positiveOf, uuidOf } from "./fields";

/** What a token lets its holder play: one render of one lesson's asset, for one user. */
export type PlaybackGrant = {
  readonly userId: number;
  readonly lessonId: string;
  readonly assetId: string;
  readonly renderId: string;
};

/** A token's signed claims: the grant, the format's version and the expiry in epoch milliseconds. */
export type PlaybackClaims = {
  readonly v: 1;
  readonly userId: number;
  readonly lessonId: string;
  readonly assetId: string;
  readonly renderId: string;
  readonly exp: number;
};

export type IssuedPlaybackToken = { readonly token: string; readonly claims: PlaybackClaims };

const VERSION = 1;
// Ties each signature to this use, as upload-token.ts does with "recording-upload:".
const CONTEXT = "media-playback:";
// HMAC-SHA-256 wants a key at least as long as its 32-byte output, as settings.ts requires.
const MIN_SECRET_BYTES = 32;
const CLAIM_KEYS: readonly (keyof PlaybackClaims)[] = ["v", "userId", "lessonId", "assetId", "renderId", "exp"];
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const { min: TTL_MIN, max: TTL_MAX } = PLAYBACK_TTL_SECONDS;

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

const isWhole = (value: unknown, min: number, max: number): value is number =>
  Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;

const isPositiveId = (value: unknown): value is number => isWhole(value, 1, Number.MAX_SAFE_INTEGER);

const isTime = (value: unknown): value is number => isWhole(value, 0, Number.MAX_SAFE_INTEGER);

// Node sets symmetricKeySize on every secret key; it is typed as optional for the other kinds.
const isSecret = (value: unknown): value is KeyObject =>
  value instanceof KeyObject && value.type === "secret" && Number(value.symmetricKeySize) >= MIN_SECRET_BYTES;

// One spelling per part: no padding, no standard base64 characters and no unused bits set, since
// a second spelling of the same bytes would be a second token that passes.
const isCanonical = (part: string): boolean =>
  BASE64URL.test(part) && Buffer.from(part, "base64url").toString("base64url") === part;

const macOf = (secret: KeyObject, payload: string): Buffer =>
  createHmac("sha256", secret).update(`${CONTEXT}${payload}`, "utf8").digest();

function expiryOf(cfg: unknown, now: unknown): number {
  if (!isFields(cfg)) throw new TypeError(`cfg ${SETTINGS_RULE}`);
  const ttl = cfg.playbackUrlTtlSeconds;
  if (!isWhole(ttl, TTL_MIN, TTL_MAX)) {
    throw new TypeError(`playbackUrlTtlSeconds must be a whole number of seconds from ${TTL_MIN} to ${TTL_MAX}`);
  }
  const exp = isTime(now) ? now + ttl * 1000 : Number.NaN;
  if (!Number.isSafeInteger(exp)) throw new TypeError("now must be a whole number of milliseconds from 0 that leaves a safe expiry");
  return exp;
}

// Builds the claims in a fixed order from the grant's four fields, so nothing else rides along.
function claimsOf(grant: unknown, exp: number): PlaybackClaims {
  if (!isFields(grant)) throw new TypeError("grant must be an object");
  return Object.freeze({
    v: VERSION,
    userId: positiveOf("grant.userId", grant.userId),
    lessonId: lessonIdOf("grant.lessonId", grant.lessonId),
    assetId: uuidOf("grant.assetId", grant.assetId),
    renderId: uuidOf("grant.renderId", grant.renderId),
    exp,
  });
}

/**
 * A token for the grant that lasts the settings' playbackUrlTtlSeconds from now: base64url of
 * the JSON claims, a dot, then base64url of their HMAC. The secret is the settings'
 * playbackTokenSecret. The server builds every input, so a bad one is a bug and throws a
 * TypeError that names the field, never its value.
 */
export function issuePlaybackToken(
  secret: KeyObject,
  cfg: Pick<MediaConfig, "playbackUrlTtlSeconds">,
  grant: PlaybackGrant,
  now: number = Date.now(),
): IssuedPlaybackToken {
  if (!isSecret(secret)) throw new TypeError(`secret must be a secret KeyObject of at least ${MIN_SECRET_BYTES} bytes`);
  const claims = claimsOf(grant, expiryOf(cfg, now));
  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  return Object.freeze({ token: `${payload}.${macOf(secret, payload).toString("base64url")}`, claims });
}

// A payload that is not JSON is refused like any other bad payload, not thrown.
function jsonOf(payload: string): unknown {
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

// Exactly the six claims, each of its type. Only a holder of the secret could sign a bad
// payload, so this keeps a bad or older issue from passing as a good one.
function claimsFrom(payload: string): PlaybackClaims | null {
  const parsed = jsonOf(payload);
  if (!isFields(parsed)) return null;
  const keys = Object.keys(parsed);
  if (keys.length !== CLAIM_KEYS.length || !CLAIM_KEYS.every((key) => Object.hasOwn(parsed, key))) return null;
  const { v, userId, lessonId, assetId, renderId, exp } = parsed;
  if (v !== VERSION || !isPositiveId(userId) || !isLessonId(lessonId) || !isUuid(assetId) || !isUuid(renderId) || !isTime(exp)) {
    return null;
  }
  return Object.freeze({ v: VERSION, userId, lessonId, assetId, renderId, exp });
}

/**
 * The claims of a genuine token that has not expired by now, or null. It never throws: a token
 * comes from the request, and any fault in it, or in the other inputs, is a plain refusal.
 */
export function verifyPlaybackToken(secret: KeyObject, token: unknown, now: number = Date.now()): PlaybackClaims | null {
  if (!isSecret(secret) || typeof token !== "string" || !isTime(now)) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !parts.every(isCanonical)) return null;
  const [payload, signature] = parts;
  const given = Buffer.from(signature, "base64url");
  const expected = macOf(secret, payload);
  // timingSafeEqual throws on buffers of different lengths, and the length says nothing secret.
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const claims = claimsFrom(payload);
  return claims !== null && claims.exp > now ? claims : null;
}

// Playback tokens (plan task 2.8; ARCHITECTURE.md 8.4): who may play which render of which
// lesson's asset, and until when, signed with HMAC-SHA256 under MEDIA_PLAYBACK_TOKEN_SECRET.
// They follow src/lib/auth/upload-token.ts, with the claims as JSON so that each one is typed
// and no other can be added. The playback routes (2.9) issue them and check them on each fetch.
// A token is for watching the lesson's live video, or for editing it on its full-length copy (E2):
// the two sign under different contexts, and the play routes tell them apart by which check passes.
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
// Ties each signature to its use, as upload-token.ts does with "recording-upload:". Watching and
// editing sign under different contexts, so a token issued for one never verifies as the other,
// though both carry the same six claims.
const WATCHING = "media-playback:";
const EDITING = "media-editing:";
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

const macOf = (secret: KeyObject, context: string, payload: string): Buffer =>
  createHmac("sha256", secret).update(`${context}${payload}`, "utf8").digest();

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

// issuePlaybackToken's and issueEditorToken's body: the same claims and checks, signed under the context.
function issue(
  context: string,
  secret: KeyObject,
  cfg: Pick<MediaConfig, "playbackUrlTtlSeconds">,
  grant: PlaybackGrant,
  now: number,
): IssuedPlaybackToken {
  if (!isSecret(secret)) throw new TypeError(`secret must be a secret KeyObject of at least ${MIN_SECRET_BYTES} bytes`);
  const claims = claimsOf(grant, expiryOf(cfg, now));
  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  return Object.freeze({ token: `${payload}.${macOf(secret, context, payload).toString("base64url")}`, claims });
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
  return issue(WATCHING, secret, cfg, grant, now);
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

// verifyPlaybackToken's and verifyEditorToken's body: the same checks, against a signature under the context.
function verify(context: string, secret: KeyObject, token: unknown, now: number): PlaybackClaims | null {
  if (!isSecret(secret) || typeof token !== "string" || !isTime(now)) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !parts.every(isCanonical)) return null;
  const [payload, signature] = parts;
  const given = Buffer.from(signature, "base64url");
  const expected = macOf(secret, context, payload);
  // timingSafeEqual throws on buffers of different lengths, and the length says nothing secret.
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const claims = claimsFrom(payload);
  return claims !== null && claims.exp > now ? claims : null;
}

/**
 * The claims of a genuine token that has not expired by now, or null. It never throws: a token
 * comes from the request, and any fault in it, or in the other inputs, is a plain refusal.
 */
export function verifyPlaybackToken(secret: KeyObject, token: unknown, now: number = Date.now()): PlaybackClaims | null {
  return verify(WATCHING, secret, token, now);
}

declare const EDITOR_CLAIMS: unique symbol;

/**
 * An editor token's claims: the same six fields, with the asset's full-length copy as renderId.
 * Marked apart by type alone (nothing is added at run time), so the checks that serve the copy
 * take only claims verifyEditorToken returned, never a watching token's.
 */
export type EditorClaims = PlaybackClaims & { readonly [EDITOR_CLAIMS]: true };

export type IssuedEditorToken = { readonly token: string; readonly claims: EditorClaims };

/**
 * An editor's token (E2): issuePlaybackToken's token and rules, signed under the editing context.
 * Only the editor's session route issues one, for the asset's full-length copy, so the play routes
 * can serve that copy to it and to no learner's token.
 */
export function issueEditorToken(
  secret: KeyObject,
  cfg: Pick<MediaConfig, "playbackUrlTtlSeconds">,
  grant: PlaybackGrant,
  now: number = Date.now(),
): IssuedEditorToken {
  return issue(EDITING, secret, cfg, grant, now) as IssuedEditorToken;
}

/**
 * The claims of a genuine editor's token that has not expired by now, or null, under
 * verifyPlaybackToken's rules. A watching token never passes here, nor an editor's token there.
 */
export function verifyEditorToken(secret: KeyObject, token: unknown, now: number = Date.now()): EditorClaims | null {
  return verify(EDITING, secret, token, now) as EditorClaims | null;
}

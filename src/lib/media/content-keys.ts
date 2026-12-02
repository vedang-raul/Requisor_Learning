import { createCipheriv, createDecipheriv, createSecretKey, KeyObject, randomBytes, randomFillSync } from "node:crypto";

// Per-render content keys (ARCHITECTURE.md 8.3 and 9.3). Each render's HLS segments are
// encrypted with a 16-byte AES-128 key of its own. Postgres holds the key only wrapped, with
// AES-256-GCM under MEDIA_KEY_WRAP_SECRETS, so a copy of the database alone opens no video.
//
// The wrapped form is 45 bytes: version 0x01, a 12-byte random nonce, the 16-byte ciphertext
// and the 16-byte GCM tag. The additional authenticated data is the version byte followed by
// the context's UTF-8 bytes. The context is the id that owns the key, the render id in this
// app (plan decision 18), so a wrapped key copied onto another render's row fails to unwrap
// instead of quietly serving the wrong key. Stored values depend on this layout: a change
// needs a new version byte.

const VERSION = 0x01;
const KEY_BYTES = 16;
const SECRET_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const WRAPPED_BYTES = 1 + NONCE_BYTES + KEY_BYTES + TAG_BYTES;
const CIPHER = "aes-256-gcm";
// Standard base64 with its padding. Node's decoder also takes the URL-safe alphabet and skips
// characters it does not know, so each secret must also re-encode to exactly its own text.
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Parsed wrap secrets, current first. Key objects never show their bytes when logged. */
export type WrapSecrets = readonly KeyObject[];

/** A stored wrapped key that will not open: damaged, of an unknown version, or no secret and context fit. */
export class ContentKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContentKeyError";
  }
}

type Sealed = { readonly nonce: Uint8Array; readonly ciphertext: Uint8Array; readonly tag: Uint8Array };

// By tag rather than instanceof, so bytes from another realm still count (as in sniff.ts).
const isUint8Array = (value: unknown): value is Uint8Array =>
  ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === "[object Uint8Array]";

const isWrapSecret = (value: unknown): value is KeyObject =>
  value instanceof KeyObject && value.type === "secret" && value.symmetricKeySize === SECRET_BYTES;

function checkedKey(key: unknown): Uint8Array {
  if (!isUint8Array(key) || key.length !== KEY_BYTES) throw new TypeError("key must be a Uint8Array of 16 bytes");
  return key;
}

function checkedSecrets(secrets: unknown): WrapSecrets {
  // The spread turns a gap in a sparse list into undefined, which every() alone would skip.
  if (!Array.isArray(secrets) || secrets.length === 0 || ![...secrets].every(isWrapSecret)) {
    throw new TypeError("secrets must be a non-empty list of 32-byte secret keys, as parseWrapSecrets returns");
  }
  return secrets;
}

// A lone surrogate encodes to the same UTF-8 bytes as U+FFFD, so two different contexts could
// share one additional data; the round trip refuses such text.
function additionalData(context: unknown): Buffer {
  if (typeof context !== "string" || context === "") throw new TypeError("context must be a non-empty string");
  const bytes = Buffer.from(context, "utf8");
  if (bytes.toString("utf8") !== context) throw new TypeError("context must be well-formed text, with no lone surrogates");
  return joined([Buffer.of(VERSION), bytes]);
}

// Each buffer this module returns gets memory of its own. Buffer.concat may hand out a slice
// of Node's shared pool, and that slice's .buffer would expose its neighbours.
function joined(parts: readonly Uint8Array[]): Buffer {
  const out = Buffer.alloc(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** 16 random bytes: one render's AES-128 content key. A key is never reused across renders. */
export function newContentKey(): Buffer {
  return randomFillSync(Buffer.alloc(KEY_BYTES));
}

/** The key as 32 lowercase hex digits, the form MediaConvert's StaticKeyValue takes. */
export function contentKeyHex(key: Uint8Array): string {
  const checked = checkedKey(key);
  return Buffer.from(checked.buffer, checked.byteOffset, checked.byteLength).toString("hex");
}

/** Wraps the key for storage with the first (current) secret, bound to `context`, the id that owns it. */
export function wrapContentKey(key: Uint8Array, secrets: WrapSecrets, context: string): Buffer {
  const plain = checkedKey(key);
  const [current] = checkedSecrets(secrets);
  const aad = additionalData(context);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(CIPHER, current, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad);
  const ciphertext = [cipher.update(plain), cipher.final()];
  return joined([Buffer.of(VERSION), nonce, ...ciphertext, cipher.getAuthTag()]);
}

function sealedParts(wrapped: Uint8Array): Sealed {
  if (wrapped.length !== WRAPPED_BYTES) throw new ContentKeyError("wrapped key must be 45 bytes");
  if (wrapped[0] !== VERSION) throw new ContentKeyError("wrapped key has an unknown version");
  const tagStart = WRAPPED_BYTES - TAG_BYTES;
  return {
    nonce: wrapped.subarray(1, 1 + NONCE_BYTES),
    ciphertext: wrapped.subarray(1 + NONCE_BYTES, tagStart),
    tag: wrapped.subarray(tagStart),
  };
}

// GCM cannot tell a wrong secret from a wrong context or a changed byte, only that they do
// not fit together. Bytes decrypted before the tag check fails are dropped, never returned.
function openWith(secret: KeyObject, sealed: Sealed, aad: Uint8Array): Buffer | null {
  const decipher = createDecipheriv(CIPHER, secret, sealed.nonce, { authTagLength: TAG_BYTES });
  decipher.setAAD(aad);
  decipher.setAuthTag(sealed.tag);
  const opened = decipher.update(sealed.ciphertext);
  try {
    return joined([opened, decipher.final()]);
  } catch {
    return null;
  }
}

/**
 * Unwraps a stored key, trying each secret in turn so the secret can rotate. Throws a
 * ContentKeyError when the value is damaged or no secret opens it for this context.
 */
export function unwrapContentKey(wrapped: Uint8Array, secrets: WrapSecrets, context: string): Buffer {
  if (!isUint8Array(wrapped)) throw new TypeError("wrapped must be a Uint8Array");
  const usable = checkedSecrets(secrets);
  const aad = additionalData(context);
  const sealed = sealedParts(wrapped);
  for (const secret of usable) {
    const key = openWith(secret, sealed, aad);
    if (key !== null) return key;
  }
  throw new ContentKeyError("wrapped key did not open with any wrap secret for this context");
}

// Positions count from 1, as a person reads the list; a message never holds the text itself.
function decodeSecret(text: string, position: number): Buffer {
  if (text === "") throw new TypeError(`wrap secret ${position} is empty`);
  const bytes = BASE64.test(text) ? Buffer.from(text, "base64") : undefined;
  if (bytes === undefined || bytes.toString("base64") !== text) {
    throw new TypeError(`wrap secret ${position} must be standard base64 (A-Z, a-z, 0-9, + and /) with its = padding`);
  }
  if (bytes.length !== SECRET_BYTES) throw new TypeError(`wrap secret ${position} must decode to exactly 32 bytes`);
  return bytes;
}

/**
 * Parses MEDIA_KEY_WRAP_SECRETS: comma-separated standard base64, each exactly 32 bytes, at
 * least one and none repeated. The first is the current secret. Returns a frozen list.
 */
export function parseWrapSecrets(csv: string): WrapSecrets {
  if (typeof csv !== "string") throw new TypeError("wrap secrets must be a string of comma-separated base64 values");
  if (csv === "") throw new TypeError("at least one wrap secret is required");
  const decoded = csv.split(",").map((text, index) => decodeSecret(text, index + 1));
  const repeat = decoded.findIndex((bytes, index) => decoded.slice(0, index).some((earlier) => earlier.equals(bytes)));
  if (repeat !== -1) throw new TypeError(`wrap secret ${repeat + 1} repeats an earlier one`);
  return Object.freeze(decoded.map((bytes) => createSecretKey(bytes)));
}

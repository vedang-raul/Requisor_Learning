import { createDecipheriv, createSecretKey, generateKeyPairSync, type KeyObject, randomBytes } from "node:crypto";
import { inspect } from "node:util";
import {
  ContentKeyError,
  contentKeyHex,
  newContentKey,
  parseWrapSecrets,
  unwrapContentKey,
  type WrapSecrets,
  wrapContentKey,
} from "@/lib/media/content-keys";
import { holdsAny, looksLikeKeyMaterial, loose, refusesNaming, thrownBy } from "./fixtures/errors";

// Per-render content keys, stored only wrapped (ARCHITECTURE.md 8.3 and 9.3; plan task 1.6 and
// decision 18). Every secret and key here is random, made in this process and never stored.

const RENDER = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const OTHER_RENDER = "9e8d7c6b-5a49-4382-a716-f5e4d3c2b1a0";
// The stored layout: version, nonce, ciphertext, tag.
const NONCE = { start: 1, end: 13 };
const CIPHERTEXT = { start: 13, end: 29 };
const TAG = { start: 29, end: 45 };
// Made from code points, so this file stays ASCII and no editor can change what they hold.
const E_ACUTE = String.fromCodePoint(0xe9);
const EMOJI = String.fromCodePoint(0x1f600);
const LONE_HIGH_SURROGATE = String.fromCharCode(0xd800);
const LONE_LOW_SURROGATE = String.fromCharCode(0xdc00);

const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");
const secretsFrom = (...secrets: readonly Uint8Array[]): WrapSecrets => Object.freeze(secrets.map((bytes) => createSecretKey(bytes)));

const OLD_SECRET = randomBytes(32);
const NEW_SECRET = randomBytes(32);
const OLD_ONLY = secretsFrom(OLD_SECRET);
const NEW_ONLY = secretsFrom(NEW_SECRET);
const ROTATED = secretsFrom(NEW_SECRET, OLD_SECRET);

const failsToUnwrap = (call: () => unknown): boolean => thrownBy(call) instanceof ContentKeyError;

describe("newContentKey", () => {
  it("returns 16 bytes in memory of their own, not a slice of Node's shared buffer pool", () => {
    const key = newContentKey();
    expect(Buffer.isBuffer(key)).toBe(true);
    expect(key).toHaveLength(16);
    expect(key.byteOffset).toBe(0);
    expect(key.buffer.byteLength).toBe(16);
  });

  it("never repeats in 1,000 keys", () => {
    const keys = Array.from({ length: 1000 }, () => newContentKey().toString("hex"));
    expect(new Set(keys).size).toBe(1000);
  });
});

describe("contentKeyHex", () => {
  it("writes the 32 lowercase hex digits MediaConvert takes as a static key", () => {
    const key = Uint8Array.from({ length: 16 }, (_unused, index) => index);
    expect(contentKeyHex(key)).toBe("000102030405060708090a0b0c0d0e0f");
    const random = newContentKey();
    expect(contentKeyHex(random)).toMatch(/^[0-9a-f]{32}$/);
    expect(Buffer.from(contentKeyHex(random), "hex").equals(random)).toBe(true);
  });

  it("reads only the key's own bytes when it is a view into a larger buffer", () => {
    const larger = randomBytes(40);
    const view = larger.subarray(8, 24);
    expect(contentKeyHex(view)).toBe(larger.toString("hex").slice(16, 48));
  });

  it.each<readonly [string, unknown]>([
    ["15 bytes", randomBytes(15)],
    ["17 bytes", randomBytes(17)],
    ["no bytes", new Uint8Array(0)],
    ["16 characters of text", "0123456789abcdef"],
    ["an array of 16 numbers", Array.from({ length: 16 }, () => 1)],
    ["an ArrayBuffer of 16 bytes", new ArrayBuffer(16)],
    ["a DataView of 16 bytes", new DataView(new ArrayBuffer(16))],
    ["a Uint16Array of 16 bytes", new Uint16Array(8)],
    ["undefined", undefined],
  ])("refuses %s", (_label, key) => {
    expect(refusesNaming(() => contentKeyHex(loose<Uint8Array>(key)), "key")).toBe(true);
  });
});

describe("wrapContentKey", () => {
  it("writes 45 bytes of its own: version 1, a 12-byte nonce, the 16-byte ciphertext and the 16-byte tag", () => {
    const wrapped = wrapContentKey(newContentKey(), OLD_ONLY, RENDER);
    expect(Buffer.isBuffer(wrapped)).toBe(true);
    expect(wrapped).toHaveLength(45);
    expect(wrapped.buffer.byteLength).toBe(45);
    expect(wrapped[0]).toBe(1);
  });

  it("seals with AES-256-GCM under the first secret, with the version byte and the context as additional data", () => {
    const key = newContentKey();
    const wrapped = wrapContentKey(key, ROTATED, RENDER);
    const decipher = createDecipheriv("aes-256-gcm", NEW_SECRET, wrapped.subarray(NONCE.start, NONCE.end), { authTagLength: 16 });
    decipher.setAAD(Buffer.concat([Buffer.of(1), Buffer.from(RENDER, "utf8")]));
    decipher.setAuthTag(wrapped.subarray(TAG.start, TAG.end));
    const opened = Buffer.concat([decipher.update(wrapped.subarray(CIPHERTEXT.start, CIPHERTEXT.end)), decipher.final()]);
    expect(opened.equals(key)).toBe(true);
  });

  it("wraps with the first secret only", () => {
    const wrapped = wrapContentKey(newContentKey(), ROTATED, RENDER);
    expect(() => unwrapContentKey(wrapped, NEW_ONLY, RENDER)).not.toThrow();
    expect(failsToUnwrap(() => unwrapContentKey(wrapped, OLD_ONLY, RENDER))).toBe(true);
  });

  it("uses a new nonce every time, so one key never wraps the same way twice", () => {
    const key = newContentKey();
    const wraps = Array.from({ length: 1000 }, () => wrapContentKey(key, OLD_ONLY, RENDER));
    const nonces = new Set(wraps.map((wrapped) => wrapped.subarray(NONCE.start, NONCE.end).toString("hex")));
    expect(nonces.size).toBe(1000);
    expect(new Set(wraps.map((wrapped) => wrapped.toString("hex"))).size).toBe(1000);
  });

  it("never holds the plain key or the secret", () => {
    for (let round = 0; round < 200; round += 1) {
      const key = newContentKey();
      const wrapped = wrapContentKey(key, OLD_ONLY, RENDER);
      expect(wrapped.includes(key)).toBe(false);
      expect(wrapped.includes(OLD_SECRET.subarray(0, 16))).toBe(false);
    }
  });

  it("changes none of its inputs", () => {
    const key = newContentKey();
    const keyBefore = Buffer.from(key);
    const secrets = [...ROTATED];
    wrapContentKey(key, ROTATED, RENDER);
    expect(key.equals(keyBefore)).toBe(true);
    expect(ROTATED).toEqual(secrets);
  });

  it.each<readonly [string, unknown]>([
    ["15 bytes", randomBytes(15)],
    ["17 bytes", randomBytes(17)],
    ["text", "0123456789abcdef"],
    ["a Uint16Array", new Uint16Array(8)],
    ["null", null],
  ])("refuses a key of %s", (_label, key) => {
    expect(refusesNaming(() => wrapContentKey(loose<Uint8Array>(key), OLD_ONLY, RENDER), "key")).toBe(true);
  });
});

describe("unwrapContentKey", () => {
  it("returns the key it wrapped", () => {
    const key = newContentKey();
    const unwrapped = unwrapContentKey(wrapContentKey(key, OLD_ONLY, RENDER), OLD_ONLY, RENDER);
    expect(Buffer.isBuffer(unwrapped)).toBe(true);
    expect(unwrapped.equals(key)).toBe(true);
  });

  it("after rotation, [new, old] unwraps a key wrapped with the old secret", () => {
    const key = newContentKey();
    const wrapped = wrapContentKey(key, OLD_ONLY, RENDER);
    expect(unwrapContentKey(wrapped, ROTATED, RENDER).equals(key)).toBe(true);
  });

  it("fails with a wrong secret", () => {
    const wrapped = wrapContentKey(newContentKey(), OLD_ONLY, RENDER);
    expect(failsToUnwrap(() => unwrapContentKey(wrapped, NEW_ONLY, RENDER))).toBe(true);
    expect(failsToUnwrap(() => unwrapContentKey(wrapped, secretsFrom(randomBytes(32), randomBytes(32)), RENDER))).toBe(true);
  });

  it.each([
    ["another render's id", OTHER_RENDER],
    ["the same id in capitals", RENDER.toUpperCase()],
    ["the id without its last character", RENDER.slice(0, -1)],
    ["the id with a character added", `${RENDER}0`],
    ["the id with a space added", `${RENDER} `],
  ])("fails for a key wrapped for one context and unwrapped under another: %s", (_label, context) => {
    const wrapped = wrapContentKey(newContentKey(), OLD_ONLY, RENDER);
    expect(failsToUnwrap(() => unwrapContentKey(wrapped, OLD_ONLY, context))).toBe(true);
  });

  it("fails when any bit of the wrapped value changes", () => {
    const wrapped = wrapContentKey(newContentKey(), OLD_ONLY, RENDER);
    const opened = Array.from({ length: wrapped.length * 8 }, (_unused, bit) => {
      const changed = Buffer.from(wrapped);
      changed[bit >> 3] ^= 1 << (bit & 7);
      return failsToUnwrap(() => unwrapContentKey(changed, ROTATED, RENDER));
    });
    expect(opened).toHaveLength(360);
    expect(opened.every(Boolean)).toBe(true);
  });

  it.each([
    ["one byte short", (wrapped: Buffer): Buffer => wrapped.subarray(0, 44)],
    ["one byte long", (wrapped: Buffer): Buffer => Buffer.concat([wrapped, Buffer.of(0)])],
    ["empty", (_wrapped: Buffer): Buffer => Buffer.alloc(0)],
  ])("fails for a wrapped value that is %s", (_label, damage) => {
    const wrapped = wrapContentKey(newContentKey(), OLD_ONLY, RENDER);
    expect(failsToUnwrap(() => unwrapContentKey(damage(wrapped), OLD_ONLY, RENDER))).toBe(true);
  });

  it("names an unknown version as the reason", () => {
    const changed = Buffer.from(wrapContentKey(newContentKey(), OLD_ONLY, RENDER));
    changed[0] = 2;
    const error = thrownBy(() => unwrapContentKey(changed, OLD_ONLY, RENDER));
    expect(error).toBeInstanceOf(ContentKeyError);
    expect((error as Error).message).toContain("version");
    expect((error as Error).name).toBe("ContentKeyError");
  });

  it("returns a new buffer with memory of its own", () => {
    const wrapped = wrapContentKey(newContentKey(), OLD_ONLY, RENDER);
    const before = Buffer.from(wrapped);
    const unwrapped = unwrapContentKey(wrapped, OLD_ONLY, RENDER);
    expect(unwrapped.buffer.byteLength).toBe(16);
    unwrapped.fill(0);
    expect(wrapped.equals(before)).toBe(true);
  });

  it("changes none of its inputs, whether it opens or fails", () => {
    const wrapped = wrapContentKey(newContentKey(), OLD_ONLY, RENDER);
    const before = Buffer.from(wrapped);
    const secrets = [...ROTATED];
    unwrapContentKey(wrapped, ROTATED, RENDER);
    thrownBy(() => unwrapContentKey(wrapped, NEW_ONLY, RENDER));
    expect(wrapped.equals(before)).toBe(true);
    expect(ROTATED).toEqual(secrets);
  });

  it.each<readonly [string, unknown]>([
    ["text", "AQ"],
    ["an array of numbers", Array.from({ length: 45 }, () => 1)],
    ["an ArrayBuffer", new ArrayBuffer(45)],
    ["undefined", undefined],
  ])("refuses a wrapped value of %s", (_label, wrapped) => {
    expect(refusesNaming(() => unwrapContentKey(loose<Uint8Array>(wrapped), OLD_ONLY, RENDER), "wrapped")).toBe(true);
  });
});

describe("the secrets and context that wrap and unwrap accept", () => {
  const sparse = (): readonly KeyObject[] => {
    const list = new Array<KeyObject>(2);
    list[1] = createSecretKey(OLD_SECRET);
    return list;
  };

  it.each<readonly [string, () => unknown]>([
    ["an empty list", () => []],
    ["one 32-byte buffer instead of a list", () => OLD_SECRET],
    ["a list of buffers", () => [OLD_SECRET]],
    ["a list of base64 text", () => [base64(OLD_SECRET)]],
    ["a 31-byte secret key", () => secretsFrom(randomBytes(31))],
    ["a 33-byte secret key", () => secretsFrom(randomBytes(33))],
    ["a 16-byte secret key", () => secretsFrom(randomBytes(16))],
    ["a private key", () => [generateKeyPairSync("ed25519").privateKey]],
    ["a list with a gap where the first secret should be", sparse],
    ["a good secret followed by undefined", () => [createSecretKey(OLD_SECRET), undefined]],
    ["undefined", () => undefined],
    ["text", () => base64(OLD_SECRET)],
  ])("refuse %s as the secrets", (_label, secrets) => {
    const list = loose<WrapSecrets>(secrets());
    const wrapped = wrapContentKey(newContentKey(), OLD_ONLY, RENDER);
    expect(refusesNaming(() => wrapContentKey(newContentKey(), list, RENDER), "secrets")).toBe(true);
    expect(refusesNaming(() => unwrapContentKey(wrapped, list, RENDER), "secrets")).toBe(true);
  });

  it.each<readonly [string, unknown]>([
    ["an empty string", ""],
    ["a lone high surrogate", `render-${LONE_HIGH_SURROGATE}`],
    ["a lone low surrogate", `${LONE_LOW_SURROGATE}-render`],
    ["undefined", undefined],
    ["a number", 42],
    ["an array", [RENDER]],
  ])("refuse %s as the context", (_label, context) => {
    const wrapped = wrapContentKey(newContentKey(), OLD_ONLY, RENDER);
    expect(refusesNaming(() => wrapContentKey(newContentKey(), OLD_ONLY, loose<string>(context)), "context")).toBe(true);
    expect(refusesNaming(() => unwrapContentKey(wrapped, OLD_ONLY, loose<string>(context)), "context")).toBe(true);
  });

  it.each(["42", "voice-recording:7", `caf${E_ACUTE}`, EMOJI])("accept any well-formed text as a context, such as %j", (context) => {
    const key = newContentKey();
    expect(unwrapContentKey(wrapContentKey(key, OLD_ONLY, context), OLD_ONLY, context).equals(key)).toBe(true);
  });
});

describe("parseWrapSecrets", () => {
  const A = base64(NEW_SECRET);
  const B = base64(OLD_SECRET);

  it("parses one secret into a 32-byte secret key", () => {
    const [secret, ...rest] = parseWrapSecrets(A);
    expect(rest).toEqual([]);
    expect(secret.type).toBe("secret");
    expect(secret.symmetricKeySize).toBe(32);
    expect(secret.export().equals(NEW_SECRET)).toBe(true);
  });

  it("reads the output of the generator in AWS_SETUP.md Appendix F", () => {
    const [secret] = parseWrapSecrets("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=");
    expect(secret.export().equals(Buffer.from(Array.from({ length: 32 }, (_unused, index) => index)))).toBe(true);
  });

  it("keeps the order, so the first secret is the current one", () => {
    const secrets = parseWrapSecrets(`${A},${B}`);
    expect(secrets.map((secret) => secret.export().toString("hex"))).toEqual([NEW_SECRET.toString("hex"), OLD_SECRET.toString("hex")]);
    const key = newContentKey();
    expect(unwrapContentKey(wrapContentKey(key, secrets, RENDER), NEW_ONLY, RENDER).equals(key)).toBe(true);
  });

  it("returns a frozen list of secrets that never show their bytes when logged or serialized", () => {
    const secrets = parseWrapSecrets(`${A},${B}`);
    expect(Object.isFrozen(secrets)).toBe(true);
    expect(holdsAny(inspect(secrets, { depth: 5, showHidden: true }), [NEW_SECRET, OLD_SECRET])).toBe(false);
    expect(holdsAny(JSON.stringify(secrets), [NEW_SECRET, OLD_SECRET])).toBe(false);
  });

  const nonCanonical = (text: string): string => {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    // 32 bytes leave 2 unused bits in the last digit; a canonical encoding keeps them zero.
    return `${text.slice(0, 42)}${alphabet[alphabet.indexOf(text[42]) ^ 1]}=`;
  };
  const PLUS_SLASH = "+/+/+/+/+/+/+/+/+/+/+/+/+/+/+/+/+/+/+/+/+/8=";

  it.each<readonly [string, string, number]>([
    ["an empty string", "", 1],
    ["a lone comma", ",", 1],
    ["a trailing comma", `${A},`, 2],
    ["a leading comma", `,${A}`, 1],
    ["an empty entry between two secrets", `${A},,${B}`, 2],
    ["a 31-byte secret", base64(randomBytes(31)), 1],
    ["a 33-byte secret", base64(randomBytes(33)), 1],
    ["a 16-byte secret", base64(randomBytes(16)), 1],
    ["a 64-byte secret", base64(randomBytes(64)), 1],
    ["a space after the comma", `${A}, ${B}`, 2],
    ["a leading space", ` ${A}`, 1],
    ["a trailing newline", `${A}\n`, 1],
    ["the URL-safe alphabet", PLUS_SLASH.replace(/\+/g, "-").replace(/\//g, "_"), 1],
    ["the URL-safe alphabet without padding", Buffer.from(PLUS_SLASH, "base64").toString("base64url"), 1],
    ["a missing = pad", A.slice(0, -1), 1],
    ["an extra = pad", `${A}=`, 1],
    ["a non-canonical last digit", nonCanonical(A), 1],
    ["a pad in the middle", `${A.slice(0, 20)}=${A.slice(21)}`, 1],
    ["an exclamation mark", `!${A.slice(1)}`, 1],
    ["a dot", `${A.slice(0, 10)}.${A.slice(11)}`, 1],
    ["a letter outside ASCII", `${E_ACUTE}${A.slice(1)}`, 1],
    ["the same secret twice", `${A},${A}`, 2],
    ["an old secret repeated after rotation", `${A},${B},${B}`, 3],
  ])("refuses %s, naming the position and not the value", (_label, csv, position) => {
    const error = thrownBy(() => parseWrapSecrets(csv));
    expect(error).toBeInstanceOf(TypeError);
    const message = (error as Error).message;
    expect(message).toContain(csv === "" ? "at least one" : `wrap secret ${position}`);
    expect(holdsAny(message, [NEW_SECRET, OLD_SECRET], csv.split(",").filter((part) => part.length > 3))).toBe(false);
  });

  it("accepts a well-formed secret that uses + and /", () => {
    expect(parseWrapSecrets(PLUS_SLASH)[0].export().toString("base64")).toBe(PLUS_SLASH);
  });

  it.each<readonly [string, unknown]>([
    ["undefined", undefined],
    ["null", null],
    ["a number", 42],
    ["a buffer", NEW_SECRET],
    ["a list of text", [A]],
  ])("refuses %s instead of text", (_label, csv) => {
    expect(refusesNaming(() => parseWrapSecrets(loose<string>(csv)), "wrap secrets")).toBe(true);
  });
});

describe("error messages", () => {
  it("never hold key or secret bytes, in hex or base64", () => {
    const key = newContentKey();
    const wrapped = wrapContentKey(key, OLD_ONLY, RENDER);
    const wrongTag = Buffer.from(wrapped);
    wrongTag[TAG.end - 1] ^= 0xff;
    const shortSecret = randomBytes(31);
    const shortKey = randomBytes(15);
    const cases: readonly (readonly [string, () => unknown])[] = [
      ["a short key to wrap", () => wrapContentKey(shortKey, OLD_ONLY, RENDER)],
      ["a short key to write as hex", () => contentKeyHex(shortKey)],
      ["a 31-byte secret key", () => wrapContentKey(key, secretsFrom(shortSecret), RENDER)],
      ["a wrong secret", () => unwrapContentKey(wrapped, NEW_ONLY, RENDER)],
      ["a changed tag, which still lets GCM decrypt the key before it checks the tag", () => unwrapContentKey(wrongTag, OLD_ONLY, RENDER)],
      ["another context", () => unwrapContentKey(wrapped, OLD_ONLY, OTHER_RENDER)],
      ["a short wrapped value", () => unwrapContentKey(wrapped.subarray(0, 44), OLD_ONLY, RENDER)],
      ["a 31-byte secret to parse", () => parseWrapSecrets(base64(shortSecret))],
      ["a bad character in a secret to parse", () => parseWrapSecrets(`${base64(NEW_SECRET)},*${base64(OLD_SECRET).slice(1)}`)],
      ["a repeated secret to parse", () => parseWrapSecrets(`${base64(OLD_SECRET)},${base64(OLD_SECRET)}`)],
    ];
    const material = [key, wrapped, wrongTag, shortSecret, shortKey, OLD_SECRET, NEW_SECRET];
    const leaked = cases.flatMap(([label, call]) => {
      const error = thrownBy(call);
      if (!(error instanceof Error)) return [`${label}: did not throw`];
      const { message } = error;
      const leaks = holdsAny(message, material, [RENDER, OTHER_RENDER]) || looksLikeKeyMaterial(message)
        || holdsAny(inspect(error), material);
      return leaks ? [`${label}: ${message}`] : [];
    });
    expect(leaked).toEqual([]);
  });
});

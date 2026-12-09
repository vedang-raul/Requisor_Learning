// Playback tokens (plan task 2.8; ARCHITECTURE.md 8.4): an HMAC-SHA256 over who may play which
// render of which lesson, and until when, keyed by MEDIA_PLAYBACK_TOKEN_SECRET. The playback
// routes (2.9) issue them and check them on every playlist fetch.
// The default import is node:crypto's own module object, the one the module reads its functions
// from at each call, so a spy on it sees the module's calls; a namespace import would be a copy.
import nodeCrypto, { createHmac, createSecretKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import {
  issueEditorToken,
  issuePlaybackToken,
  type PlaybackClaims,
  type PlaybackGrant,
  verifyEditorToken,
  verifyPlaybackToken,
} from "@/lib/server/media/playback-token";
import type { MediaConfig } from "@/lib/media/types";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { isRefusalOf, loose, thrownBy } from "./fixtures/errors";
import { TEST_PLAYBACK_TOKEN_SECRET } from "./fixtures/settings";

const SECRET = createSecretKey(Buffer.from(TEST_PLAYBACK_TOKEN_SECRET, "utf8"));
const OTHER_SECRET = createSecretKey(Buffer.from("another-playback-token-secret-0123456789", "utf8"));
// 16 bytes: under the 32 that MEDIA_PLAYBACK_TOKEN_SECRET must have.
const SHORT_SECRET = createSecretKey(Buffer.alloc(16, 0x61));

const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);
const TTL_MS = TEST_MEDIA_CONFIG.playbackUrlTtlSeconds * 1000;
const GRANT: PlaybackGrant = Object.freeze({
  userId: 42,
  lessonId: "intro-course-lesson-1",
  assetId: "0b9f6c1e-8a1d-4c39-9a51-3f0e2d7c6b5a",
  renderId: "3e4f5a6b-7c8d-4e9f-8a1b-2c3d4e5f6a7b",
});
const CLAIMS: PlaybackClaims = Object.freeze({ v: 1, ...GRANT, exp: NOW + TTL_MS });
const KEYS = ["v", "userId", "lessonId", "assetId", "renderId", "exp"] as const;

// The token format, written out here apart from the module: base64url of the JSON claims, a dot,
// then base64url of HMAC-SHA256 over "media-playback:" and that first part.
const encode = (text: string): string => Buffer.from(text, "utf8").toString("base64url");
const macOf = (secret: KeyObject, payloadPart: string): Buffer =>
  createHmac("sha256", secret).update(`media-playback:${payloadPart}`, "utf8").digest();
/** A token whose first part is exactly payloadPart, signed as the module signs. */
const signedPart = (payloadPart: string, secret: KeyObject = SECRET): string =>
  `${payloadPart}.${macOf(secret, payloadPart).toString("base64url")}`;
/** A token over any payload text, so that only the payload's own checks can refuse it. */
const signedText = (text: string, secret: KeyObject = SECRET): string => signedPart(encode(text), secret);
const signedClaims = (claims: Readonly<Record<string, unknown>>): string => signedText(JSON.stringify(claims));

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
/** The same bytes spelled a second way: the last character's unused low bit set. */
function secondSpelling(part: string): string {
  if (part.length % 4 === 0) throw new Error("a part whose length is a multiple of 4 has no unused bits");
  const last = ALPHABET.indexOf(part[part.length - 1]);
  return `${part.slice(0, -1)}${ALPHABET[last | 1]}`;
}
/** The claims' JSON with trailing spaces until its base64url has unused bits and needs padding. */
function textWithUnusedBits(): string {
  let text = JSON.stringify(CLAIMS);
  while (encode(text).length % 4 === 0) text = `${text} `;
  return text;
}
const padded = (part: string): string => `${part}${"=".repeat((4 - (part.length % 4)) % 4)}`;

const issued = () => issuePlaybackToken(SECRET, TEST_MEDIA_CONFIG, GRANT, NOW);
const partsOf = (token: string): readonly [string, string] => {
  const [payload, signature] = token.split(".");
  return [payload, signature];
};
const decoded = (token: string): unknown => JSON.parse(Buffer.from(partsOf(token)[0], "base64url").toString("utf8"));

describe("issuePlaybackToken", () => {
  it("signs base64url JSON of the six claims, and returns them frozen with the token", () => {
    const { token, claims } = issued();
    expect(token).toBe(signedClaims(CLAIMS));
    expect(claims).toEqual(CLAIMS);
    expect(Object.keys(decoded(token) as object)).toEqual(KEYS);
    expect(Object.isFrozen(issued())).toBe(true);
    expect(Object.isFrozen(claims)).toBe(true);
  });

  it.each([60, 600, 900])("lasts the settings' playbackUrlTtlSeconds (%p s), as an expiry in epoch milliseconds", (seconds) => {
    const cfg: Pick<MediaConfig, "playbackUrlTtlSeconds"> = { playbackUrlTtlSeconds: seconds };
    expect(issuePlaybackToken(SECRET, cfg, GRANT, NOW).claims.exp).toBe(NOW + seconds * 1000);
  });

  it("carries the six claims and nothing else from the grant", () => {
    const grant = loose<PlaybackGrant>({ ...GRANT, email: "viewer@example.edu", role: "tutor" });
    const { token, claims } = issuePlaybackToken(SECRET, TEST_MEDIA_CONFIG, grant, NOW);
    expect(decoded(token)).toEqual(CLAIMS);
    expect(claims).toEqual(CLAIMS);
  });

  it("reads the clock when it is given no time", () => {
    const clock = jest.spyOn(Date, "now").mockReturnValue(NOW);
    try {
      expect(issuePlaybackToken(SECRET, TEST_MEDIA_CONFIG, GRANT).claims.exp).toBe(NOW + TTL_MS);
    } finally {
      clock.mockRestore();
    }
  });

  const { privateKey } = generateKeyPairSync("ed25519");
  const refusals: readonly (readonly [string, string, () => unknown])[] = [
    ["secret", "the secret as text", () => issuePlaybackToken(loose(TEST_PLAYBACK_TOKEN_SECRET), TEST_MEDIA_CONFIG, GRANT, NOW)],
    ["secret", "the secret as bytes", () => issuePlaybackToken(loose(Buffer.from(TEST_PLAYBACK_TOKEN_SECRET)), TEST_MEDIA_CONFIG, GRANT, NOW)],
    ["secret", "no secret", () => issuePlaybackToken(loose(undefined), TEST_MEDIA_CONFIG, GRANT, NOW)],
    ["secret", "a private key", () => issuePlaybackToken(loose(privateKey), TEST_MEDIA_CONFIG, GRANT, NOW)],
    ["secret", "a secret under 32 bytes", () => issuePlaybackToken(SHORT_SECRET, TEST_MEDIA_CONFIG, GRANT, NOW)],
    ["cfg", "no settings", () => issuePlaybackToken(SECRET, loose(null), GRANT, NOW)],
    ["cfg", "settings as text", () => issuePlaybackToken(SECRET, loose("cfg"), GRANT, NOW)],
    ...[59, 901, 600.5, "600", undefined].map((ttl): readonly [string, string, () => unknown] => [
      "playbackUrlTtlSeconds", `a lifetime of ${String(ttl)}`,
      () => issuePlaybackToken(SECRET, loose({ playbackUrlTtlSeconds: ttl }), GRANT, NOW),
    ]),
    ["grant", "no grant", () => issuePlaybackToken(SECRET, TEST_MEDIA_CONFIG, loose(null), NOW)],
    ["grant", "a grant as text", () => issuePlaybackToken(SECRET, TEST_MEDIA_CONFIG, loose("grant"), NOW)],
    ...[0, -1, 1.5, "42", 2 ** 53, undefined].map((userId): readonly [string, string, () => unknown] => [
      "grant.userId", `the user id ${String(userId)}`,
      () => issuePlaybackToken(SECRET, TEST_MEDIA_CONFIG, loose({ ...GRANT, userId }), NOW),
    ]),
    ...["ab", "lesson one", 5, undefined].map((lessonId): readonly [string, string, () => unknown] => [
      "grant.lessonId", `the lesson id ${String(lessonId)}`,
      () => issuePlaybackToken(SECRET, TEST_MEDIA_CONFIG, loose({ ...GRANT, lessonId }), NOW),
    ]),
    ...[GRANT.assetId.toUpperCase(), "x", undefined].map((assetId): readonly [string, string, () => unknown] => [
      "grant.assetId", `the asset id ${String(assetId)}`,
      () => issuePlaybackToken(SECRET, TEST_MEDIA_CONFIG, loose({ ...GRANT, assetId }), NOW),
    ]),
    ...[GRANT.renderId.toUpperCase(), "x", undefined].map((renderId): readonly [string, string, () => unknown] => [
      "grant.renderId", `the render id ${String(renderId)}`,
      () => issuePlaybackToken(SECRET, TEST_MEDIA_CONFIG, loose({ ...GRANT, renderId }), NOW),
    ]),
    ...[-1, 1.5, Number.NaN, "now", Number.MAX_SAFE_INTEGER].map((now): readonly [string, string, () => unknown] => [
      "now", `the time ${String(now)}`,
      () => issuePlaybackToken(SECRET, TEST_MEDIA_CONFIG, GRANT, loose(now)),
    ]),
  ];

  it.each(refusals)("refuses with a TypeError naming %s: %s", (field, _label, call) => {
    expect(isRefusalOf(thrownBy(call), field)).toBe(true);
  });

  it("never puts the bad value or the secret in its message", () => {
    const cases: readonly (readonly [() => unknown, string])[] = [
      [() => issuePlaybackToken(SECRET, TEST_MEDIA_CONFIG, loose({ ...GRANT, lessonId: "bad value 3f9a" }), NOW), "3f9a"],
      [() => issuePlaybackToken(SECRET, TEST_MEDIA_CONFIG, loose({ ...GRANT, assetId: "asset-7c1d" }), NOW), "7c1d"],
      [() => issuePlaybackToken(SECRET, TEST_MEDIA_CONFIG, loose({ ...GRANT, userId: 987654321.5 }), NOW), "987654321"],
      [() => issuePlaybackToken(loose(TEST_PLAYBACK_TOKEN_SECRET), TEST_MEDIA_CONFIG, GRANT, NOW), TEST_PLAYBACK_TOKEN_SECRET],
    ];
    for (const [call, value] of cases) {
      const error = thrownBy(call);
      expect(error).toBeInstanceOf(TypeError);
      expect((error as Error).message).not.toContain(value);
    }
  });
});

describe("verifyPlaybackToken: the plan's cases", () => {
  it("returns the claims a token was issued with: a round trip", () => {
    const { token, claims } = issued();
    const verified = verifyPlaybackToken(SECRET, token, NOW);
    expect(verified).toEqual(claims);
    expect(Object.isFrozen(verified)).toBe(true);
  });

  it("accepts a token until the millisecond before its expiry, and refuses it from then on", () => {
    const { token, claims } = issued();
    expect(verifyPlaybackToken(SECRET, token, claims.exp - 1)).toEqual(claims);
    expect(verifyPlaybackToken(SECRET, token, claims.exp)).toBeNull();
    expect(verifyPlaybackToken(SECRET, token, claims.exp + 1)).toBeNull();
  });

  it.each<readonly [string, Readonly<Record<string, unknown>>]>([
    ["another user", { userId: 43 }],
    ["another lesson", { lessonId: "intro-course-lesson-2" }],
    ["another asset", { assetId: "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f" }],
    ["another render", { renderId: "4f5a6b7c-8d9e-4f0a-9b1c-2d3e4f5a6b7c" }],
    ["a later expiry", { exp: NOW + 10 * TTL_MS }],
  ])("refuses a payload changed to name %s under the old signature", (_label, change) => {
    const [, signature] = partsOf(issued().token);
    const tampered = `${encode(JSON.stringify({ ...CLAIMS, ...change }))}.${signature}`;
    expect(verifyPlaybackToken(SECRET, tampered, NOW)).toBeNull();
  });

  it("refuses a payload with one character changed", () => {
    const [payload, signature] = partsOf(issued().token);
    const flipped = `${payload.slice(0, 5)}${payload[5] === "A" ? "B" : "A"}${payload.slice(6)}`;
    expect(verifyPlaybackToken(SECRET, `${flipped}.${signature}`, NOW)).toBeNull();
  });

  it("refuses a token signed with another secret, and checks with another secret", () => {
    expect(verifyPlaybackToken(OTHER_SECRET, issued().token, NOW)).toBeNull();
    expect(verifyPlaybackToken(SECRET, signedClaims(CLAIMS), NOW)).toEqual(CLAIMS);
    expect(verifyPlaybackToken(SECRET, signedText(JSON.stringify(CLAIMS), OTHER_SECRET), NOW)).toBeNull();
  });

  it.each([2, 0, "1", 1.0000001, null])("refuses a signed token of version %p", (v) => {
    expect(verifyPlaybackToken(SECRET, signedClaims(CLAIMS), NOW)).toEqual(CLAIMS);
    expect(verifyPlaybackToken(SECRET, signedClaims({ ...CLAIMS, v }), NOW)).toBeNull();
  });
});

describe("verifyPlaybackToken: the token's two parts", () => {
  const token = issued().token;
  const [payload, signature] = partsOf(token);

  it.each<readonly [string, string]>([
    ["three parts", `${token}.${signature}`],
    ["three parts with the payload twice", `${payload}.${payload}.${signature}`],
    ["one part", payload],
    ["an empty token", ""],
    ["a lone dot", "."],
    ["an empty payload part", `.${signature}`],
    ["an empty signature part", `${payload}.`],
    ["an empty middle part", `${payload}..${signature}`],
    ["a padded signature", `${payload}.${padded(signature)}`],
    ["a signature in standard base64", `${payload}.${signature.slice(0, -1)}+`],
    ["a space in the token", `${payload}. ${signature}`],
  ])("refuses %s", (_label, bad) => {
    expect(verifyPlaybackToken(SECRET, bad, NOW)).toBeNull();
  });

  it("refuses a signature spelled a second way that decodes to the same bytes", () => {
    const respelled = secondSpelling(signature);
    expect(respelled).not.toBe(signature);
    expect(Buffer.from(respelled, "base64url").equals(Buffer.from(signature, "base64url"))).toBe(true);
    expect(verifyPlaybackToken(SECRET, `${payload}.${respelled}`, NOW)).toBeNull();
  });

  it("refuses a payload part that is padded or spelled a second way, even when signed as it stands", () => {
    const part = encode(textWithUnusedBits());
    expect(verifyPlaybackToken(SECRET, signedPart(part), NOW)).toEqual(CLAIMS);
    expect(verifyPlaybackToken(SECRET, signedPart(padded(part)), NOW)).toBeNull();
    expect(verifyPlaybackToken(SECRET, signedPart(secondSpelling(part)), NOW)).toBeNull();
  });

  it.each([31, 33, 64])("refuses a signature of %p bytes without throwing", (length) => {
    const mac = macOf(SECRET, payload);
    const bytes = Buffer.concat([mac, mac, mac]).subarray(0, length);
    expect(verifyPlaybackToken(SECRET, `${payload}.${bytes.toString("base64url")}`, NOW)).toBeNull();
  });

  it("compares the signature in constant time, only after its length matches", () => {
    const compare = jest.spyOn(nodeCrypto, "timingSafeEqual");
    try {
      expect(verifyPlaybackToken(SECRET, token, NOW)).toEqual(CLAIMS);
      expect(compare).toHaveBeenCalledTimes(1);
      const [given, expected] = compare.mock.calls[0];
      expect([given.byteLength, expected.byteLength]).toEqual([32, 32]);
      compare.mockClear();
      expect(verifyPlaybackToken(SECRET, `${payload}.${macOf(SECRET, payload).subarray(0, 31).toString("base64url")}`, NOW)).toBeNull();
      expect(compare).not.toHaveBeenCalled();
    } finally {
      compare.mockRestore();
    }
  });
});

describe("verifyPlaybackToken: the signed payload", () => {
  it.each<readonly [string, string]>([
    ["text that is not JSON", "not json"],
    ["JSON null", "null"],
    ["a JSON number", "42"],
    ["a JSON string", JSON.stringify("claims")],
    ["a JSON array of the six values", JSON.stringify(KEYS.map((key) => CLAIMS[key]))],
    ["a JSON object nested in an array", JSON.stringify([CLAIMS])],
  ])("refuses %s, even when signed", (_label, text) => {
    expect(verifyPlaybackToken(SECRET, signedText(text), NOW)).toBeNull();
  });

  it("refuses an extra key, even when signed", () => {
    expect(verifyPlaybackToken(SECRET, signedClaims({ ...CLAIMS, role: "admin" }), NOW)).toBeNull();
    expect(verifyPlaybackToken(SECRET, signedText(`{"__proto__":{},${JSON.stringify(CLAIMS).slice(1)}`), NOW)).toBeNull();
  });

  it.each(KEYS)("refuses a payload without %s, even when signed", (missing) => {
    const claims = Object.fromEntries(Object.entries(CLAIMS).filter(([key]) => key !== missing));
    expect(verifyPlaybackToken(SECRET, signedClaims(claims), NOW)).toBeNull();
  });

  it.each<readonly [string, unknown]>([
    ["userId", "42"], ["userId", 0], ["userId", -1], ["userId", 1.5], ["userId", 2 ** 53], ["userId", null],
    ["lessonId", 5], ["lessonId", "ab"], ["lessonId", "lesson one"], ["lessonId", "a".repeat(121)], ["lessonId", null],
    ["assetId", GRANT.assetId.toUpperCase()], ["assetId", "x"], ["assetId", null], ["assetId", 7],
    ["renderId", GRANT.renderId.toUpperCase()], ["renderId", "x"], ["renderId", null], ["renderId", 7],
    ["exp", String(NOW + TTL_MS)], ["exp", NOW + TTL_MS + 0.5], ["exp", 2 ** 53], ["exp", null], ["exp", {}],
  ])("refuses %s of %p, even when signed", (key, value) => {
    expect(verifyPlaybackToken(SECRET, signedClaims({ ...CLAIMS, [key]: value }), NOW)).toBeNull();
  });
});

describe("verifyPlaybackToken: anything else", () => {
  const token = issued().token;
  const { privateKey } = generateKeyPairSync("ed25519");

  it.each<readonly [string, () => unknown]>([
    ["no token", () => verifyPlaybackToken(SECRET, undefined, NOW)],
    ["a null token", () => verifyPlaybackToken(SECRET, null, NOW)],
    ["a number", () => verifyPlaybackToken(SECRET, 42, NOW)],
    ["an object", () => verifyPlaybackToken(SECRET, { token }, NOW)],
    ["the token in an array", () => verifyPlaybackToken(SECRET, [token], NOW)],
    ["no secret", () => verifyPlaybackToken(loose(undefined), token, NOW)],
    ["the secret as text", () => verifyPlaybackToken(loose(TEST_PLAYBACK_TOKEN_SECRET), token, NOW)],
    ["a private key", () => verifyPlaybackToken(loose(privateKey), token, NOW)],
    ["a secret under 32 bytes, even for a token it signed", () => verifyPlaybackToken(SHORT_SECRET, signedText(JSON.stringify(CLAIMS), SHORT_SECRET), NOW)],
    ["a time that is not a number", () => verifyPlaybackToken(SECRET, token, loose("now"))],
    ["a time that is not whole", () => verifyPlaybackToken(SECRET, token, NOW + 0.5)],
    ["a negative time", () => verifyPlaybackToken(SECRET, token, -1)],
    ["NaN as the time", () => verifyPlaybackToken(SECRET, token, Number.NaN)],
  ])("gives null, and never throws, for %s", (_label, call) => {
    expect(thrownBy(call)).toBeUndefined();
    expect(call()).toBeNull();
  });

  it("reads the clock when it is given no time", () => {
    const clock = jest.spyOn(Date, "now").mockReturnValue(NOW);
    try {
      expect(verifyPlaybackToken(SECRET, token)).toEqual(CLAIMS);
      clock.mockReturnValue(CLAIMS.exp);
      expect(verifyPlaybackToken(SECRET, token)).toBeNull();
    } finally {
      clock.mockRestore();
    }
  });
});

// E2b: an editor's token carries the same six claims, signed under "media-editing:" instead, so a
// token issued for one use never verifies as the other and the holder cannot choose which checks apply.
describe("editor tokens (E2): the same six claims under their own context", () => {
  const editingMacOf = (secret: KeyObject, payloadPart: string): Buffer =>
    createHmac("sha256", secret).update(`media-editing:${payloadPart}`, "utf8").digest();
  const editorSignedText = (text: string, secret: KeyObject = SECRET): string => {
    const part = encode(text);
    return `${part}.${editingMacOf(secret, part).toString("base64url")}`;
  };
  const editorSignedClaims = (claims: Readonly<Record<string, unknown>>): string => editorSignedText(JSON.stringify(claims));
  const editorIssued = () => issueEditorToken(SECRET, TEST_MEDIA_CONFIG, GRANT, NOW);

  it("a token issued for editing does not verify as a watching token, and the other way round", () => {
    const editing = editorIssued().token;
    const watching = issued().token;
    expect(verifyEditorToken(SECRET, editing, NOW)).toEqual(CLAIMS);
    expect(verifyPlaybackToken(SECRET, editing, NOW)).toBeNull();
    expect(verifyPlaybackToken(SECRET, watching, NOW)).toEqual(CLAIMS);
    expect(verifyEditorToken(SECRET, watching, NOW)).toBeNull();
    expect(partsOf(editing)[0]).toBe(partsOf(watching)[0]);
    expect(partsOf(editing)[1]).not.toBe(partsOf(watching)[1]);
  });

  it("signs an editor's token over media-editing: and its payload, with the six claims unchanged", () => {
    const result = editorIssued();
    expect(result.token).toBe(editorSignedClaims(CLAIMS));
    expect(Object.keys(decoded(result.token) as object)).toEqual(KEYS);
    expect(result.claims).toEqual(CLAIMS);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.claims)).toBe(true);
  });

  // Issued inside each case, so the cases above and below run whatever this one finds.
  const token = (): string => editorIssued().token;
  const signature = (): string => partsOf(token())[1];
  const good = (): unknown => verifyEditorToken(SECRET, token(), NOW);

  // Each row's second call is the same token, or the same signing, that passes: so only what the row changes refuses it.
  it.each<readonly [string, () => unknown, () => unknown]>([
    ["at its expiry", () => verifyEditorToken(SECRET, token(), CLAIMS.exp), () => verifyEditorToken(SECRET, token(), CLAIMS.exp - 1)],
    [
      "a payload changed to name another render under the old signature",
      () => verifyEditorToken(SECRET, `${encode(JSON.stringify({ ...CLAIMS, renderId: "4f5a6b7c-8d9e-4f0a-9b1c-2d3e4f5a6b7c" }))}.${signature()}`, NOW),
      good,
    ],
    ["another secret", () => verifyEditorToken(OTHER_SECRET, token(), NOW), good],
    ["an extra key, signed under the editing context", () => verifyEditorToken(SECRET, editorSignedClaims({ ...CLAIMS, role: "admin" }), NOW),
      () => verifyEditorToken(SECRET, editorSignedClaims(CLAIMS), NOW)],
    ["version 2, signed", () => verifyEditorToken(SECRET, editorSignedClaims({ ...CLAIMS, v: 2 }), NOW),
      () => verifyEditorToken(SECRET, editorSignedClaims(CLAIMS), NOW)],
    ["a padded signature", () => verifyEditorToken(SECRET, `${partsOf(token())[0]}.${padded(signature())}`, NOW), good],
    ["three parts", () => verifyEditorToken(SECRET, `${token()}.${signature()}`, NOW), good],
    ["no token", () => verifyEditorToken(SECRET, undefined, NOW), good],
    ["a secret under 32 bytes", () => verifyEditorToken(SHORT_SECRET, editorSignedText(JSON.stringify(CLAIMS), SHORT_SECRET), NOW), good],
    ["a time that is not whole", () => verifyEditorToken(SECRET, token(), NOW + 0.5), good],
  ])("holds an editor's token to the rule a watching token is held to: %s", (_label, bad, passing) => {
    expect(thrownBy(bad)).toBeUndefined();
    expect(bad()).toBeNull();
    expect(passing()).toEqual(CLAIMS);
  });

  it.each<readonly [string, string, () => unknown]>([
    ["secret", "the secret as text", () => issueEditorToken(loose(TEST_PLAYBACK_TOKEN_SECRET), TEST_MEDIA_CONFIG, GRANT, NOW)],
    ["playbackUrlTtlSeconds", "a lifetime of 59", () => issueEditorToken(SECRET, loose({ playbackUrlTtlSeconds: 59 }), GRANT, NOW)],
    ["grant.userId", "the user id 0", () => issueEditorToken(SECRET, TEST_MEDIA_CONFIG, loose({ ...GRANT, userId: 0 }), NOW)],
    ["grant.lessonId", "the lesson id ab", () => issueEditorToken(SECRET, TEST_MEDIA_CONFIG, loose({ ...GRANT, lessonId: "ab" }), NOW)],
    ["grant.assetId", "the asset id in capitals", () => issueEditorToken(SECRET, TEST_MEDIA_CONFIG, loose({ ...GRANT, assetId: GRANT.assetId.toUpperCase() }), NOW)],
    ["grant.renderId", "the render id x", () => issueEditorToken(SECRET, TEST_MEDIA_CONFIG, loose({ ...GRANT, renderId: "x" }), NOW)],
    ["now", "the time -1", () => issueEditorToken(SECRET, TEST_MEDIA_CONFIG, GRANT, -1)],
  ])("issueEditorToken refuses with a TypeError naming %s: %s", (field, _label, call) => {
    expect(isRefusalOf(thrownBy(call), field)).toBe(true);
  });

  it("an editor's token lasts the settings' playbackUrlTtlSeconds, and both editor functions read the clock when given no time", () => {
    for (const seconds of [60, 600, 900]) {
      expect(issueEditorToken(SECRET, { playbackUrlTtlSeconds: seconds }, GRANT, NOW).claims.exp).toBe(NOW + seconds * 1000);
    }
    const clock = jest.spyOn(Date, "now").mockReturnValue(NOW);
    try {
      const fresh = issueEditorToken(SECRET, TEST_MEDIA_CONFIG, GRANT);
      expect(fresh.claims.exp).toBe(NOW + TTL_MS);
      expect(verifyEditorToken(SECRET, fresh.token)).toEqual(CLAIMS);
      clock.mockReturnValue(CLAIMS.exp);
      expect(verifyEditorToken(SECRET, fresh.token)).toBeNull();
    } finally {
      clock.mockRestore();
    }
  });
});

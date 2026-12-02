// Helpers for media tests that check what a call throws and what its message holds.

/** Lets a test pass a value the types would refuse, as a bad call or a damaged row would. */
export const loose = <T>(value: unknown): T => value as T;

/** The error a call throws, or undefined when it returns. */
export function thrownBy(call: () => unknown): unknown {
  try {
    call();
  } catch (error) {
    return error;
  }
  return undefined;
}

/**
 * True for a TypeError whose message starts with the field and a space, as the core's refusals
 * do. Merely holding the name is not enough: V8's "Cannot read properties of null (reading
 * 'keyPrefix')" and a call to an export not written yet are TypeErrors that hold names too.
 */
export const isRefusalOf = (error: unknown, field: string): boolean =>
  error instanceof TypeError && error.message.startsWith(`${field} `);

/** True when the call throws a TypeError whose message starts with the field's name. */
export function refusesNaming(call: () => unknown, field: string): boolean {
  return isRefusalOf(thrownBy(call), field);
}

/** The text forms leaked bytes could take in a message: hex and base64, in each spelling. */
export function textForms(bytes: Uint8Array): readonly string[] {
  const buffer = Buffer.from(bytes);
  const hex = buffer.toString("hex");
  const standard = buffer.toString("base64");
  return [hex, hex.toUpperCase(), standard, standard.replace(/=+$/, ""), buffer.toString("base64url")];
}

/** True when the text holds any form of the given bytes, or one of the given strings. */
export const holdsAny = (text: string, bytes: readonly Uint8Array[], strings: readonly string[] = []): boolean =>
  [...bytes.flatMap(textForms), ...strings].some((form) => text.includes(form));

/** True when the text holds a long run of hex or base64, which could be key material of any kind. */
export const looksLikeKeyMaterial = (text: string): boolean =>
  /[0-9a-f]{16,}/i.test(text) || /[A-Za-z0-9+/]{24,}/.test(text);

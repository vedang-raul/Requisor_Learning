// Presigns a media playlist's keys a chunk at a time (plan task 2.9, Phase 1 review M4). At the
// 4-hour cap one playlist names 2,400 segments, and signing them all in one go held the event loop
// for about 240 ms. Letting other work run between chunks keeps one long playlist from stalling
// every other request on the server. The core's rewriteMediaPlaylist then reads the URLs back
// through the lookup, so src/lib/media stays as it is.

/** How many keys are signed between two yields to the event loop. */
export const SIGN_CHUNK_SIZE = 200;

/** Signs one key: presignGet bound to the settings, the presigning client and the expiry. */
export type SignKey = (key: string) => Promise<string>;

/** Lets other work run before the next chunk. setImmediate by default. */
export type YieldToLoop = () => Promise<void>;

/** The URL signed for a key. Throws for a key that was not signed. */
export type SignedLookup = (key: string) => string;

const nextTurn: YieldToLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

function checkInputs(keys: unknown, sign: unknown, yieldFn: unknown): asserts keys is readonly string[] {
  if (!Array.isArray(keys) || !keys.every((key) => typeof key === "string")) {
    throw new TypeError("keys must be a list of S3 keys");
  }
  if (typeof sign !== "function") throw new TypeError("sign must be a function that presigns one key");
  if (typeof yieldFn !== "function") throw new TypeError("yieldFn must be a function that yields to the event loop");
}

/**
 * Signs each key once, one at a time, in the order given (a repeated key is signed at its first
 * place), and awaits yieldFn between chunks of SIGN_CHUNK_SIZE keys, never before the first or
 * after the last. Stops at the first key that fails to sign, or a yield that fails, and rejects
 * with that error. Resolves to a lookup of each key's URL.
 */
export async function signInChunks(
  keys: readonly string[],
  sign: SignKey,
  yieldFn: YieldToLoop = nextTurn,
): Promise<SignedLookup> {
  checkInputs(keys, sign, yieldFn);
  const unique = [...new Set(keys)];
  // Filled here and only read once returned, so no caller ever sees it change.
  const urls = new Map<string, string>();
  for (let start = 0; start < unique.length; start += SIGN_CHUNK_SIZE) {
    if (start > 0) await yieldFn();
    for (const key of unique.slice(start, start + SIGN_CHUNK_SIZE)) {
      const url: unknown = await sign(key);
      if (typeof url !== "string") throw new TypeError("sign must resolve to the key's URL");
      urls.set(key, url);
    }
  }
  return (key: string): string => {
    const url = urls.get(key);
    if (url === undefined) throw new TypeError("key must be one of the keys that were signed");
    return url;
  };
}

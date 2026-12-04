// The playlist route's signed rendition playlists, each kept until its token expires (plan task S1,
// from 2.13e's WARNING; ARCHITECTURE.md 13.1). Signing a rendition presigns every segment: at the
// 4-hour cap that is 2,400 presigns, about 251 ms and 1.3 MiB per answer, and nothing stopped one
// account from asking for it again and again. Kept here, a (token, rendition) is signed once,
// however often its token fetches it, retries it or fetches it twice at once. The route keeps a
// text only while every link in it ends with the token, and runs every check before it asks here.
// Bounds: at most maxBytes of text (playlists are ASCII, so a text's length is its size in bytes),
// the oldest finished text pushed out first, and a text still being signed never pushed out. No text
// is served once its token expires, and the next get drops it. Each server process keeps its own.
// Nothing here logs a token, a name or a text.
import { MIB } from "@/lib/media/rules";

/** The most text the playlist route keeps: about 24 renditions at the 4-hour cap, or 100 an hour long. */
export const SIGNED_PLAYLIST_CACHE_BYTES = 32 * MIB;

/** Signs one token's rendition: its text, or null when the token ran out partway. */
export type SignPlaylist = () => Promise<string | null>;

export type SignedPlaylistCache = {
  /** The most text kept at once, in bytes. */
  readonly maxBytes: number;
  /**
   * The pair's text: the kept one, the one being signed, or a new signing's, which is kept until
   * expiresAt unless the cap pushes it out first. A null or a failure is not kept; every caller that
   * shared the signing gets it. Throws a TypeError at once for an expiry that is not a whole number
   * or a sign that is not a function.
   */
  readonly get: (token: string, name: string, expiresAt: number, sign: SignPlaylist, now?: number) => Promise<string | null>;
  /** Forgets every text; a signing that finishes after it keeps nothing. */
  readonly clear: () => void;
};

// A signing still running has no size yet, and counts toward the cap once it finishes.
type Entry = { readonly expiresAt: number; readonly text: Promise<string | null>; readonly bytes: number | null };

/** A cache that keeps at most maxBytes of text. Plain and unfrozen, so a test can spy on get. */
export function createSignedPlaylistCache(maxBytes: number): SignedPlaylistCache {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new TypeError("maxBytes must be a positive whole number of bytes");
  // In the order the texts finished, oldest first; signings still running sit where they began.
  const entries = new Map<string, Entry>();
  let totalBytes = 0;

  const forget = (key: string, entry: Entry): void => {
    entries.delete(key);
    if (entry.bytes !== null) totalBytes -= entry.bytes;
  };

  const dropExpired = (now: number): void => {
    for (const [key, entry] of entries) if (entry.expiresAt <= now) forget(key, entry);
  };

  // From the front, skipping signings still running. The newest text is last, so it goes only when it
  // alone is over the cap.
  const pushOutOldest = (): void => {
    for (const [key, entry] of entries) {
      if (totalBytes <= maxBytes) return;
      if (entry.bytes !== null) forget(key, entry);
    }
  };

  // After clear(), or once a get's sweep has dropped the token's expired entry, the key holds no entry
  // or another one, and the signing keeps nothing.
  const keep = (key: string, running: Entry, text: string | null): void => {
    if (entries.get(key) !== running) return;
    entries.delete(key);
    if (typeof text !== "string") return;
    entries.set(key, { ...running, bytes: text.length });
    totalBytes += text.length;
    pushOutOldest();
  };

  const drop = (key: string, running: Entry): void => {
    if (entries.get(key) === running) entries.delete(key);
  };

  function get(token: string, name: string, expiresAt: number, sign: SignPlaylist, now: number = Date.now()): Promise<string | null> {
    if (!Number.isSafeInteger(expiresAt)) throw new TypeError("expiresAt must be a whole number of milliseconds");
    if (typeof sign !== "function") throw new TypeError("sign must be a function that signs the playlist");
    dropExpired(now);
    // JSON keeps the two apart, so no two pairs share a key.
    const key = JSON.stringify([token, name]);
    const found = entries.get(key);
    if (found !== undefined) return found.text;
    // In an async function, a sign that throws gives a failed signing like one that rejects.
    const text = (async () => sign())();
    const running: Entry = { expiresAt, text, bytes: null };
    entries.set(key, running);
    // One then with both handlers, neither of which throws, so a failed signing leaves no promise to
    // reject unhandled: Next's server logs those whole, message included, which the media log rule
    // forbids (route-gates.ts). Each caller still gets the failure from the promise it holds.
    void text.then((done) => keep(key, running, done), () => drop(key, running));
    return text;
  }

  function clear(): void {
    entries.clear();
    totalBytes = 0;
  }

  return { maxBytes, get, clear };
}

/** The playlist route's cache: one per server process. */
export const signedPlaylists = createSignedPlaylistCache(SIGNED_PLAYLIST_CACHE_BYTES);

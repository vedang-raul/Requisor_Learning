// The playlist route's kept playlists (plan task S1, from 2.13e's WARNING; ARCHITECTURE.md 13.1):
// each (token, rendition) is signed once and kept until the token expires, within a cap on the text
// kept. Every test settles each signing by hand and passes the clock in, but one that stubs Date.now
// for the clock the route leaves out, so no timer runs.
import {
  SIGNED_PLAYLIST_CACHE_BYTES, createSignedPlaylistCache, signedPlaylists, type SignedPlaylistCache,
} from "@/lib/server/media/signed-playlists";
import { isRefusalOf, loose, thrownBy } from "./fixtures/errors";

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);
// A fresh token's expiry at the default TTL of 600 s.
const EXPIRES = NOW + 600_000;
// The cache never reads a token or a name, so any text stands in for either.
const TOKEN = "token-one";
const OTHER_TOKEN = "token-two";
const NAME = "master_720p.m3u8";
const OTHER_NAME = "master_360p.m3u8";
const TEXT = "#EXTM3U\n";

type Sign = jest.Mock<Promise<string | null>, []>;

/** A signing that gives its text, or null, as soon as it is asked. */
const signing = (text: string | null): Sign => jest.fn(async () => text);

/** A signing that runs until the test finishes it with a text or null, or fails it. */
type Running = { readonly sign: Sign; readonly finish: (text: string | null) => void; readonly fail: (error: unknown) => void };

function running(): Running {
  let finish: (text: string | null) => void = () => undefined;
  let fail: (error: unknown) => void = () => undefined;
  const signed = new Promise<string | null>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  return { sign: jest.fn(() => signed), finish, fail };
}

type Probe = { readonly text: string | null; readonly signed: boolean };

/**
 * What a later get for the pair gives, and whether it had to sign. Its own signing gives null, which
 * is never kept, so a probe leaves the cache as it found it.
 */
async function probe(cache: SignedPlaylistCache, token: string, name: string, now: number = NOW): Promise<Probe> {
  const sign = signing(null);
  const text = await cache.get(token, name, EXPIRES, sign, now);
  return { text, signed: sign.mock.calls.length > 0 };
}

const KEPT = (text: string): Probe => ({ text, signed: false });
const GONE: Probe = { text: null, signed: true };

const rejectionOf = (promise: Promise<unknown>): Promise<unknown> => promise.then(() => undefined, (error: unknown) => error);

// Nothing in the cache logs a token, a name or a text, so no test may see the console used at all:
// not when a text is kept, pushed out, swept on expiry or cleared.
const LEVELS = ["error", "warn", "info", "log", "debug"] as const;
let consoleSpies: jest.SpyInstance[] = [];

beforeEach(() => {
  consoleSpies = LEVELS.map((level) => jest.spyOn(console, level).mockImplementation(() => undefined));
});

afterEach(() => {
  const calls = consoleSpies.flatMap((spy) => spy.mock.calls);
  jest.restoreAllMocks();
  expect(calls).toEqual([]);
});

describe("createSignedPlaylistCache", () => {
  it("signs once, then answers the same token and name from the kept text", async () => {
    const cache = createSignedPlaylistCache(1_000);
    const sign = signing(TEXT);
    expect(await cache.get(TOKEN, NAME, EXPIRES, sign, NOW)).toBe(TEXT);
    expect(await probe(cache, TOKEN, NAME)).toEqual(KEPT(TEXT));
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it("shares one signing between callers that come while it runs", async () => {
    const cache = createSignedPlaylistCache(1_000);
    const { sign, finish } = running();
    const callers = [cache.get(TOKEN, NAME, EXPIRES, sign, NOW), cache.get(TOKEN, NAME, EXPIRES, sign, NOW)];
    finish(TEXT);
    expect(await Promise.all(callers)).toEqual([TEXT, TEXT]);
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it("keeps each token and each name apart", async () => {
    const cache = createSignedPlaylistCache(1_000);
    await cache.get(TOKEN, NAME, EXPIRES, signing(TEXT), NOW);
    expect(await probe(cache, OTHER_TOKEN, NAME)).toEqual(GONE);
    expect(await probe(cache, TOKEN, OTHER_NAME)).toEqual(GONE);
    // Run together without a boundary, these two pairs would make one key.
    await cache.get("token-a", "b.m3u8", EXPIRES, signing(TEXT), NOW);
    expect(await probe(cache, "token-ab", ".m3u8")).toEqual(GONE);
    // Nor would a pair split either side of a separator, whichever character a key put between them.
    for (const separator of ["|", ":", "/", " ", ",", "\n"]) {
      await cache.get(`a${separator}b`, "c", EXPIRES, signing(TEXT), NOW);
      expect(await probe(cache, "a", `b${separator}c`)).toEqual(GONE);
      expect(await probe(cache, `a${separator}b`, "c")).toEqual(KEPT(TEXT));
    }
    expect(await probe(cache, TOKEN, NAME)).toEqual(KEPT(TEXT));
  });

  it("forgets a kept text when its token expires, and not before", async () => {
    const cache = createSignedPlaylistCache(1_000);
    await cache.get(TOKEN, NAME, EXPIRES, signing(TEXT), NOW);
    expect(await probe(cache, TOKEN, NAME, EXPIRES - 1)).toEqual(KEPT(TEXT));
    expect(await probe(cache, TOKEN, NAME, EXPIRES)).toEqual(GONE);
  });

  // The playlist route passes no clock, so the cache's own default decides when its texts expire.
  it("reads the wall clock when no clock is passed in, as the playlist route calls it", async () => {
    const cache = createSignedPlaylistCache(1_000);
    const clock = jest.spyOn(Date, "now").mockReturnValue(NOW);
    await cache.get(TOKEN, NAME, EXPIRES, signing(TEXT));
    clock.mockReturnValue(EXPIRES - 1);
    const before = signing(null);
    expect(await cache.get(TOKEN, NAME, EXPIRES, before)).toBe(TEXT);
    expect(before).not.toHaveBeenCalled();
    clock.mockReturnValue(EXPIRES);
    const at = signing(null);
    expect(await cache.get(TOKEN, NAME, EXPIRES, at)).toBeNull();
    expect(at).toHaveBeenCalledTimes(1);
  });

  it("keeps nothing from a signing whose token expires while it runs, so it pushes out no text that is still good", async () => {
    const cache = createSignedPlaylistCache(10);
    const later = NOW + 1_000;
    const slow = running();
    const late = cache.get(TOKEN, "r.m3u8", later, slow.sign, NOW);
    // This get's sweep drops the running signing, whose token has expired by now.
    await cache.get(TOKEN, "b.m3u8", EXPIRES, signing("bbbbbb"), later);
    slow.finish("rrrrrr");
    expect(await late).toBe("rrrrrr");
    expect(await probe(cache, TOKEN, "b.m3u8", later)).toEqual(KEPT("bbbbbb"));
  });

  it("keeps nothing when the signing gives null", async () => {
    const cache = createSignedPlaylistCache(1_000);
    const { sign, finish } = running();
    const callers = [cache.get(TOKEN, NAME, EXPIRES, sign, NOW), cache.get(TOKEN, NAME, EXPIRES, sign, NOW)];
    finish(null);
    expect(await Promise.all(callers)).toEqual([null, null]);
    expect(sign).toHaveBeenCalledTimes(1);
    const again = signing(TEXT);
    expect(await cache.get(TOKEN, NAME, EXPIRES, again, NOW)).toBe(TEXT);
    expect(again).toHaveBeenCalledTimes(1);
  });

  it("keeps nothing when the signing fails, and gives every caller that shared it the same error", async () => {
    const cache = createSignedPlaylistCache(1_000);
    const failure = new Error("presign refused");
    const { sign, fail } = running();
    const callers = [cache.get(TOKEN, NAME, EXPIRES, sign, NOW), cache.get(TOKEN, NAME, EXPIRES, sign, NOW)];
    fail(failure);
    const errors = await Promise.all(callers.map(rejectionOf));
    expect(errors[0]).toBe(failure);
    expect(errors[1]).toBe(failure);
    expect(sign).toHaveBeenCalledTimes(1);
    // A sign that throws before it returns is a failed signing too: get still answers with a promise.
    const throwing = jest.fn((): Promise<string | null> => {
      throw failure;
    });
    const thrown = [cache.get(TOKEN, NAME, EXPIRES, throwing, NOW), cache.get(TOKEN, NAME, EXPIRES, throwing, NOW)];
    const thrownErrors = await Promise.all(thrown.map(rejectionOf));
    expect(thrownErrors[0]).toBe(failure);
    expect(thrownErrors[1]).toBe(failure);
    expect(throwing).toHaveBeenCalledTimes(1);
    const again = signing(TEXT);
    expect(await cache.get(TOKEN, NAME, EXPIRES, again, NOW)).toBe(TEXT);
    expect(again).toHaveBeenCalledTimes(1);
  });

  // In this test and the next three, a text that stays is checked before the one pushed out, as the
  // plan orders them. A probe signs null, which is never kept, so the order pushes nothing out.
  it("pushes out the oldest finished text once the total passes the cap", async () => {
    const cache = createSignedPlaylistCache(10);
    await cache.get(TOKEN, "a.m3u8", EXPIRES, signing("aaaaaa"), NOW);
    await cache.get(TOKEN, "b.m3u8", EXPIRES, signing("bbbbbb"), NOW);
    expect(await probe(cache, TOKEN, "b.m3u8")).toEqual(KEPT("bbbbbb"));
    expect(await probe(cache, TOKEN, "a.m3u8")).toEqual(GONE);
  });

  it("never pushes out a text that is still being signed", async () => {
    const cache = createSignedPlaylistCache(10);
    const c = running();
    const first = cache.get(TOKEN, "c.m3u8", EXPIRES, c.sign, NOW);
    await cache.get(TOKEN, "a.m3u8", EXPIRES, signing("aaaaaa"), NOW);
    await cache.get(TOKEN, "b.m3u8", EXPIRES, signing("bbbbbb"), NOW);
    expect(await probe(cache, TOKEN, "b.m3u8")).toEqual(KEPT("bbbbbb"));
    const join = signing(null);
    const joined = cache.get(TOKEN, "c.m3u8", EXPIRES, join, NOW);
    expect(join).not.toHaveBeenCalled();
    expect(await probe(cache, TOKEN, "a.m3u8")).toEqual(GONE);
    c.finish("cccc");
    expect(await Promise.all([first, joined])).toEqual(["cccc", "cccc"]);
  });

  it("counts age from when a text finished, not when its signing began", async () => {
    const cache = createSignedPlaylistCache(10);
    const c = running();
    const first = cache.get(TOKEN, "c.m3u8", EXPIRES, c.sign, NOW);
    await cache.get(TOKEN, "a.m3u8", EXPIRES, signing("aaaaaa"), NOW);
    c.finish("cccccc");
    expect(await first).toBe("cccccc");
    expect(await probe(cache, TOKEN, "c.m3u8")).toEqual(KEPT("cccccc"));
    expect(await probe(cache, TOKEN, "a.m3u8")).toEqual(GONE);
  });

  it("pushes out the text that finished first, even one read since, and only as many as the cap needs", async () => {
    const cache = createSignedPlaylistCache(18);
    for (const name of ["a", "b", "c"]) await cache.get(TOKEN, `${name}.m3u8`, EXPIRES, signing(name.repeat(6)), NOW);
    // A read signs nothing, so A still finished first.
    expect(await probe(cache, TOKEN, "a.m3u8")).toEqual(KEPT("aaaaaa"));
    await cache.get(TOKEN, "d.m3u8", EXPIRES, signing("dddddd"), NOW);
    expect(await probe(cache, TOKEN, "b.m3u8")).toEqual(KEPT("bbbbbb"));
    expect(await probe(cache, TOKEN, "c.m3u8")).toEqual(KEPT("cccccc"));
    expect(await probe(cache, TOKEN, "d.m3u8")).toEqual(KEPT("dddddd"));
    expect(await probe(cache, TOKEN, "a.m3u8")).toEqual(GONE);
  });

  it("frees an expired text's bytes", async () => {
    const cache = createSignedPlaylistCache(12);
    const later = NOW + 1_000;
    await cache.get(TOKEN, "a.m3u8", later, signing("aaaaaa"), NOW);
    await cache.get(TOKEN, "b.m3u8", EXPIRES, signing("bbbbbb"), NOW);
    await cache.get(TOKEN, "c.m3u8", EXPIRES, signing("cccccc"), later);
    expect(await probe(cache, TOKEN, "b.m3u8", later)).toEqual(KEPT("bbbbbb"));
    expect(await probe(cache, TOKEN, "c.m3u8", later)).toEqual(KEPT("cccccc"));
    expect(await probe(cache, TOKEN, "a.m3u8", later)).toEqual(GONE);
  });

  it("keeps no text longer than the whole cap", async () => {
    const cache = createSignedPlaylistCache(10);
    const long = "x".repeat(11);
    expect(await cache.get(TOKEN, NAME, EXPIRES, signing(long), NOW)).toBe(long);
    expect(await probe(cache, TOKEN, NAME)).toEqual(GONE);
    // A text of exactly the cap fits.
    await cache.get(TOKEN, OTHER_NAME, EXPIRES, signing("y".repeat(10)), NOW);
    expect(await probe(cache, TOKEN, OTHER_NAME)).toEqual(KEPT("y".repeat(10)));
  });

  it("clear forgets every text and the total, and keeps no signing that finishes after it", async () => {
    const cache = createSignedPlaylistCache(10);
    await cache.get(TOKEN, "a.m3u8", EXPIRES, signing("aaaaaa"), NOW);
    const late = running();
    const lateText = cache.get(TOKEN, "r.m3u8", EXPIRES, late.sign, NOW);
    cache.clear();
    await cache.get(TOKEN, "b.m3u8", EXPIRES, signing("bbbbb"), NOW);
    await cache.get(TOKEN, "c.m3u8", EXPIRES, signing("ccccc"), NOW);
    expect(await probe(cache, TOKEN, "b.m3u8")).toEqual(KEPT("bbbbb"));
    expect(await probe(cache, TOKEN, "c.m3u8")).toEqual(KEPT("ccccc"));
    late.finish("r");
    expect(await lateText).toBe("r");
    expect(await probe(cache, TOKEN, "r.m3u8")).toEqual(GONE);
    expect(await probe(cache, TOKEN, "a.m3u8")).toEqual(GONE);
    // A signing from before clear that fails after it leaves alone a new signing of the same pair.
    const before = running();
    const beforeText = cache.get(TOKEN, NAME, EXPIRES, before.sign, NOW);
    cache.clear();
    const after = running();
    const afterText = cache.get(TOKEN, NAME, EXPIRES, after.sign, NOW);
    const failure = new Error("presign refused");
    before.fail(failure);
    expect(await rejectionOf(beforeText)).toBe(failure);
    const join = signing(null);
    const joined = cache.get(TOKEN, NAME, EXPIRES, join, NOW);
    expect(join).not.toHaveBeenCalled();
    after.finish(TEXT);
    expect(await Promise.all([afterText, joined])).toEqual([TEXT, TEXT]);
    // And one that finishes after it keeps nothing over a new signing of the same pair.
    const old = running();
    const oldText = cache.get(TOKEN, OTHER_NAME, EXPIRES, old.sign, NOW);
    cache.clear();
    const fresh = running();
    const freshText = cache.get(TOKEN, OTHER_NAME, EXPIRES, fresh.sign, NOW);
    old.finish("old");
    expect(await oldText).toBe("old");
    const joinFresh = signing(null);
    const joinedFresh = cache.get(TOKEN, OTHER_NAME, EXPIRES, joinFresh, NOW);
    expect(joinFresh).not.toHaveBeenCalled();
    fresh.finish(TEXT);
    expect(await Promise.all([freshText, joinedFresh])).toEqual([TEXT, TEXT]);
    expect(await probe(cache, TOKEN, OTHER_NAME)).toEqual(KEPT(TEXT));
  });

  it.each([0, -1, 1.5, NaN, Infinity, 2 ** 53, "32"])("refuses a cap of %p", (cap) => {
    expect(isRefusalOf(thrownBy(() => createSignedPlaylistCache(loose<number>(cap))), "maxBytes")).toBe(true);
  });

  it.each([1, Number.MAX_SAFE_INTEGER])("accepts a cap of %p, a positive safe integer", (cap) => {
    expect(createSignedPlaylistCache(cap).maxBytes).toBe(cap);
  });

  it("refuses an expiry that is not a whole number, and a sign that is not a function", () => {
    const cache = createSignedPlaylistCache(1_000);
    const sign = signing(TEXT);
    for (const expiresAt of [1.5, NaN, Infinity, 2 ** 53, String(EXPIRES), undefined]) {
      expect(isRefusalOf(thrownBy(() => cache.get(TOKEN, NAME, loose<number>(expiresAt), sign, NOW)), "expiresAt")).toBe(true);
    }
    // A promise of the text, as a caller that signed first would pass, is not a way to sign.
    for (const bad of [undefined, null, TEXT, Promise.resolve(TEXT)]) {
      expect(isRefusalOf(thrownBy(() => cache.get(TOKEN, NAME, EXPIRES, loose<Sign>(bad), NOW)), "sign")).toBe(true);
    }
    expect(sign).not.toHaveBeenCalled();
  });
});

describe("signedPlaylists", () => {
  it("gives the playlist route a 32 MiB cache", () => {
    expect(SIGNED_PLAYLIST_CACHE_BYTES).toBe(32 * 1024 * 1024);
    expect(signedPlaylists.maxBytes).toBe(SIGNED_PLAYLIST_CACHE_BYTES);
  });
});

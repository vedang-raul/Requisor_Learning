// Asking for a lesson's playback session (plan tasks 4.2.4 and 4.2.13). The module takes fetch as
// an argument, so these tests hand it a stand-in that writes down each call and answers with Node's
// own Response objects. The route's answer is built as route.ts:61-68 builds it, with the server's own
// link and token helpers, so a change to those helpers fails here too. route.ts itself isn't run:
// its field names and its toISOString call are copied below, so a change there still passes here.
// Only a check in the route's own test could catch that. Task 4.2.13b added a time limit, which is
// a setTimeout, so its tests run on Jest's fake timers. Task 5.1d keeps the route's caption tracks,
// and pins the caption rules the player copies to fields.ts's own, which a test may load. Task E1
// keeps the route's edit, as the server's own mediaEdit writes it, and refuses a session without one.
import { createSecretKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  readPlaybackSession, requestPlaybackSession, sessionPath, type FetchFn, type PlaybackSession, type SessionResult,
} from "@/lib/player/playback-session";
import { CAPTION_LABEL_MAX, CAPTION_LANGUAGES_MAX, isCaptionLanguage } from "@/lib/server/media/fields";
import {
  MASTER_PLAYLIST, captionPath, captionVersion, mediaEdit, mediaVersion, playlistPath, posterPath,
} from "@/lib/server/media/playback-links";
import { issuePlaybackToken } from "@/lib/server/media/playback-token";
import { CAPTION_FILE, fileIdOf } from "../media/fixtures/captions";

const LESSON = "intro-course-lesson-1";
const ASSET_ID = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
const RENDER_ID = "8e7d6c5b-4a39-4281-9f0e-1d2c3b4a5968";
// Friday 20 November 2026, 12:00:00 UTC: when the route issued the token.
const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);

const { token, claims } = issuePlaybackToken(
  createSecretKey(Buffer.alloc(32, 7)),
  { playbackUrlTtlSeconds: 600 },
  { userId: 7, lessonId: LESSON, assetId: ASSET_ID, renderId: RENDER_ID },
  NOW,
);

/** The route's answer, as route.ts:61-68 builds it. */
const ROUTE_ANSWER = Object.freeze({
  src: playlistPath(token, MASTER_PLAYLIST),
  poster: posterPath(LESSON),
  captions: [],
  expiresAt: new Date(claims.exp).toISOString(),
  version: mediaVersion(ASSET_ID),
  edit: mediaEdit(RENDER_ID),
});

/** What the player takes from that answer. */
const SESSION: PlaybackSession = {
  src: ROUTE_ANSWER.src, poster: ROUTE_ANSWER.poster, captions: [], expiresAt: ROUTE_ANSWER.expiresAt, version: ROUTE_ANSWER.version,
  edit: ROUTE_ANSWER.edit,
};

// A caption track's ?v=, as the route makes it for the fixture's file and the live render.
const CAPTION_V = captionVersion(CAPTION_FILE, RENDER_ID);
// An emoji outside the Basic Multilingual Plane: one character, two UTF-16 units. Built from its
// code, so this file stays ASCII.
const EMOJI = String.fromCodePoint(0x1f600);
// The longest name media_captions.label takes: as many characters as fields.ts allows, the last an
// emoji, so one UTF-16 unit more.
const LONGEST_LABEL = `${"a".repeat(CAPTION_LABEL_MAX - 1)}${EMOJI}`;

/** A caption track as the route lists it (route.ts:83-85): at the caption route, with a version of its file and the render. */
const trackOf = (language: string, label: string, fileId: string = CAPTION_FILE) =>
  ({ language, label, src: captionPath(LESSON, language, captionVersion(fileId, RENDER_ID)) });

/** The caption route's path for a language, written by hand, as for a tag captionPath refuses. */
const pathByHand = (language: string): string => `/api/media/lessons/${LESSON}/captions/${language}/?v=${CAPTION_V}`;

type Body = Readonly<Record<string, unknown>>;

/** The route's answer with one field set to the value. */
const answerWith = (field: string, value: unknown): Body => ({ ...ROUTE_ANSWER, [field]: value });

/** The route's answer without the field. */
const answerWithout = (field: string): Body => Object.fromEntries(Object.entries(ROUTE_ANSWER).filter(([name]) => name !== field));

/** Each value beside what readPlaybackSession makes of the answer holding it, so a failure names the value. */
const readEach = (field: string, values: readonly unknown[]): readonly unknown[] =>
  values.map((value) => [value, readPlaybackSession(answerWith(field, value))]);

/** What readEach gives when every value is refused. */
const allRefused = (values: readonly unknown[]): readonly unknown[] => values.map((value) => [value, null]);

type FetchCall = readonly [url: string, init: RequestInit];

/** A stand-in for fetch that writes down each call and answers with a fresh Response from respond. */
function answering(respond: () => Response): { readonly fetchFn: FetchFn; readonly calls: readonly FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchFn: FetchFn = (url, init) => {
    calls.push([url, init]);
    return Promise.resolve(respond());
  };
  return { fetchFn, calls };
}

const anySignal = (): AbortSignal => new AbortController().signal;

/** Checks one call to fetch: the lesson's session path, the request's settings and this very signal. */
function expectSessionRequest([url, init]: readonly [unknown, RequestInit?], signal: AbortSignal): void {
  const { signal: sent, ...settings } = init ?? {};
  expect(url).toBe("/api/media/lessons/intro-course-lesson-1/playback/");
  expect(settings).toStrictEqual({ method: "GET", cache: "no-store", credentials: "same-origin", redirect: "error" });
  // Compared in a boolean: two signals look alike to toEqual, and Jest's diff can't print Node's signals.
  expect(sent === signal).toBe(true);
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe("sessionPath", () => {
  it("builds the path with the trailing slash", () => {
    expect(sessionPath(LESSON)).toBe("/api/media/lessons/intro-course-lesson-1/playback/");
    // The route refuses any id that isn't a lesson id (400). Encoded, this one stays one path
    // segment; the next test has the ids that wouldn't.
    expect(sessionPath("a b/../c?d#e%")).toBe("/api/media/lessons/a%20b%2F..%2Fc%3Fd%23e%25/playback/");
  });

  // Encoding leaves these as they are. fetch's URL parser drops "." and pops "..", and Next answers
  // the empty id's double slash with a 308 to the path without it. So none would reach the session
  // route: "." and "" would reach the lesson's status route, and ".." /api/media/playback/, where
  // no route is.
  it("refuses an id that wouldn't stay one path segment: empty, . or ..", () => {
    expect(() => sessionPath("")).toThrow(TypeError);
    expect(() => sessionPath(".")).toThrow(TypeError);
    expect(() => sessionPath("..")).toThrow(TypeError);
  });
});

describe("readPlaybackSession", () => {
  it("accepts the route's answer", () => {
    expect(readPlaybackSession(ROUTE_ANSWER)).toEqual({
      src: ROUTE_ANSWER.src,
      poster: "/api/media/lessons/intro-course-lesson-1/poster/",
      captions: [],
      expiresAt: "2026-11-20T12:10:00.000Z",
      version: ROUTE_ANSWER.version,
      edit: ROUTE_ANSWER.edit,
    });
  });

  // The fixture's token holds neither - nor _: its first half is base64url of ASCII JSON, which
  // gives them only for the bytes >, ?, ~ and DEL, none of which the claims hold. Only a signature
  // can hold them, and about 3 in 4 real ones do. This token has both on each side of the dot.
  it("accepts a token with - and _ in both halves", () => {
    const src = playlistPath("Az09-_.Az09-_", MASTER_PLAYLIST);
    expect(readPlaybackSession(answerWith("src", src))).toEqual({ ...SESSION, src });
  });

  it("refuses a src that is not a master playlist under /api/media/play/", () => {
    const { src } = ROUTE_ANSWER;
    // master_720p.m3u8 is a rendition's playlist, which the same route serves: hls.js would then
    // play one quality only. checkToken in playback-links.ts throws on the tokens a.b.c and a?b.c.
    const bad = [
      `https://cdn.example${src}`,
      `//cdn.example${src}`,
      src.replace("master.m3u8", "720p.m3u8"),
      src.replace("master.m3u8", "master_720p.m3u8"),
      `${src}?start=0`,
      `${src}/`,
      "/api/media/play/not-a-token/master.m3u8",
      "/api/media/play/a.b.c/master.m3u8",
      "/api/media/play/a?b.c/master.m3u8",
      `/api/media/play/../${token}/master.m3u8`,
      `/api/media/lessons/${LESSON}/master.m3u8`,
      null,
      42,
    ];
    expect(readEach("src", bad)).toEqual(allRefused(bad));
    expect(readPlaybackSession(answerWithout("src"))).toBeNull();
  });

  it("refuses a token longer than the 1,024 characters playback-links.ts allows", () => {
    const atLimit = `${"a".repeat(512)}.${"b".repeat(511)}`;
    const overLimit = `${atLimit}b`;
    const src = playlistPath(atLimit, MASTER_PLAYLIST);
    expect(readPlaybackSession(answerWith("src", src))).toEqual({ ...SESSION, src });
    expect(readPlaybackSession(answerWith("src", `/api/media/play/${overLimit}/master.m3u8`))).toBeNull();
    // The server's own rule, which every token the route hands out passes.
    expect(() => playlistPath(overLimit, MASTER_PLAYLIST)).toThrow(TypeError);
  });

  it("accepts a null poster or a poster route path, and nothing else", () => {
    const good = [null, ROUTE_ANSWER.poster, posterPath("abc"), posterPath("a".repeat(120))];
    expect(good.map((poster) => readPlaybackSession(answerWith("poster", poster)))).toEqual(good.map((poster) => ({ ...SESSION, poster })));
    const { poster } = ROUTE_ANSWER;
    // From /api/media/lessons/ab/poster/ on, the strings start with /api/media/lessons/ and end with
    // /poster/, yet aren't the poster route. A URL parser reads %2e as a dot, so %2e%2e and .%2e
    // are dot segments too.
    const bad = [
      `https://cdn.example${poster}`,
      `//cdn.example${poster}`,
      poster.slice(0, -1),
      `${poster}?v=${ROUTE_ANSWER.version}`,
      `/api/media/play/${token}/poster/`,
      "",
      42,
      {},
      "/api/media/lessons/ab/poster/",
      `/api/media/lessons/${"a".repeat(121)}/poster/`,
      "/api/media/lessons/a/b/poster/",
      `/api/media/lessons/${LESSON}/../../../somewhere/poster/`,
      "/api/media/lessons/%2e%2e/poster/",
      "/api/media/lessons/.%2e/poster/",
      "/api/media/lessons/abc?x/poster/",
      "/api/media/lessons/abc.def/poster/",
    ];
    expect(readEach("poster", bad)).toEqual(allRefused(bad));
    expect(readPlaybackSession(answerWithout("poster"))).toBeNull();
  });

  it("refuses a version that is not 16 hex characters", () => {
    const bad = ["0123456789abcde", "0123456789abcdef0", "0123456789abcdeg", "0123456789abcde ", "", 1234567890123456, null];
    expect(readEach("version", bad)).toEqual(allRefused(bad));
    expect(readPlaybackSession(answerWithout("version"))).toBeNull();
  });

  it("refuses a version in capitals, which mediaVersion never writes", () => {
    expect(readPlaybackSession(answerWith("version", "0123456789abcdef"))).toEqual({ ...SESSION, version: "0123456789abcdef" });
    expect(readPlaybackSession(answerWith("version", "0123456789ABCDEF"))).toBeNull();
  });

  // Task E1. As strict as the version, on purpose: a session without the route's edit could never
  // tell the player that the tutor's edit went live, so it is refused, where a captions list that
  // isn't the route's only costs the captions. mediaEdit writes the version's form, so a letter
  // outside hex, a space in place of the last character or after it, and an empty string are
  // refused too. The number would read as 16 digits if the check turned it into text.
  it("refuses an answer whose edit is missing, in capitals, 15 or 17 characters long, or not a string", () => {
    expect(readPlaybackSession(answerWith("edit", "0123456789abcdef"))).toEqual({ ...SESSION, edit: "0123456789abcdef" });
    const bad = [
      "0123456789ABCDEF", "0123456789abcde", "0123456789abcdef0", "0123456789abcdeg", "0123456789abcde ", "0123456789abcdef ", "",
      1234567890123456, null,
    ];
    expect(readEach("edit", bad)).toEqual(allRefused(bad));
    expect(readPlaybackSession(answerWithout("edit"))).toBeNull();
  });

  it("refuses an expiresAt that doesn't parse", () => {
    const bad = ["not a time", "", "2026-13-01T00:00:00.000Z", NOW + 600_000, null];
    expect(readEach("expiresAt", bad)).toEqual(allRefused(bad));
    expect(readPlaybackSession(answerWithout("expiresAt"))).toBeNull();
  });

  // Date.parse reads all three, but the route writes only toISOString's form (route.ts:65). A time
  // without a zone would be read as the learner's local time, and 30 February rolls over into March.
  it("refuses an expiresAt the route would not write: no zone, another form, or a day that rolls over", () => {
    const bad = ["2026-11-20T12:10:00", "Fri, 20 Nov 2026 12:10:00 GMT", "2026-02-30T12:00:00.000Z"];
    expect(bad.map((text) => Number.isFinite(Date.parse(text)))).toEqual([true, true, true]);
    expect(readEach("expiresAt", bad)).toEqual(allRefused(bad));
  });

  it("refuses captions that is not an array", () => {
    const bad = [null, {}, "[]", 0];
    expect(readEach("captions", bad)).toEqual(allRefused(bad));
    expect(readPlaybackSession(answerWithout("captions"))).toBeNull();
  });

  it("refuses JSON that is not an object", () => {
    const bad = [null, [], "session", 42, true];
    expect(bad.map((body) => [body, readPlaybackSession(body)])).toEqual(allRefused(bad));
  });

  it("keeps only the session's six fields: nothing else in the answer rides along", () => {
    expect(readPlaybackSession({ ...ROUTE_ANSWER, assetId: ASSET_ID, renderId: RENDER_ID })).toEqual(SESSION);
  });
});

// Task 5.1d. A captions list that isn't exactly what the route sends costs the captions, never the
// video: the session comes back with none, so a drift between the server and the player still plays.
describe("readPlaybackSession's captions", () => {
  /** What readEach gives when each list costs the captions and nothing else. */
  const allDropped = (lists: readonly unknown[]): readonly unknown[] => lists.map((list) => [list, { ...SESSION, captions: [] }]);
  // A good track the bad entry comes beside, so a reader that dropped only the bad entry fails too.
  const GERMAN = trackOf("de", "Deutsch", fileIdOf(1));
  const besideGerman = (entries: readonly unknown[]): readonly unknown[] => entries.map((entry) => [GERMAN, entry]);
  const EN = trackOf("en", "English");
  /** EN with each src given, each beside GERMAN. */
  const withSrcs = (srcs: readonly unknown[]): readonly unknown[] => besideGerman(srcs.map((src) => ({ ...EN, src })));

  it("keeps the route's captions, in order", () => {
    // listCaptions orders by language, but the reader keeps the order the route sends.
    const list = [
      trackOf("zh-Hant-TW", "Chinese (Taiwan)", fileIdOf(1)),
      trackOf("en", LONGEST_LABEL),
      trackOf("es-419", "Spanish (Latin America)", fileIdOf(2)),
      trackOf("de", "Deutsch", fileIdOf(3)),
    ];
    const session = readPlaybackSession(answerWith("captions", list));
    expect(session).toEqual({ ...SESSION, captions: list });
    // Each entry a new object: nothing the answer holds is handed on.
    expect(session?.captions.map((caption, index) => caption === list[index])).toEqual([false, false, false, false]);
  });

  it("keeps an entry's language, label and src, and leaves out any other key it holds", () => {
    const answer = answerWith("captions", [{ ...EN, fileId: CAPTION_FILE, default: true }]);
    expect(readPlaybackSession(answer)).toEqual({ ...SESSION, captions: [EN] });
  });

  // fields.test.ts's lists. The good tags' paths come from captionPath, which refuses the others,
  // so theirs are written by hand, and a tag that isn't text gets en's path. Whatever the server's
  // rule says of a tag, the player's copy must say too.
  it("keeps a caption exactly when the server's isCaptionLanguage takes its language", () => {
    const good = ["en", "fil", "en-US", "pt-BR", "zh-Hans", "zh-Hant-TW", "es-419"];
    const bad = [
      "EN", "en-us", "zh-hans", "en_US", "english", "e", "en-USA", "en-US-x", "", " en", "en ", "en\n", "abcd", "zh-Han",
      "zh-Hanss", "en-U", "es-41", "es-4190", "en-US-GB", "zh-Hans-Hant",
    ];
    const notText = [7, null, ["en"], { toString: () => "en" }];
    expect([good.every(isCaptionLanguage), [...bad, ...notText].some(isCaptionLanguage)]).toEqual([true, false]);
    const entries = [
      ...good.map((language) => trackOf(language, "Captions")),
      ...bad.map((language) => ({ language, label: "Captions", src: pathByHand(language) })),
      ...notText.map((language) => ({ language, label: "Captions", src: EN.src })),
    ];
    expect(entries.map((entry) => [entry.language, readPlaybackSession(answerWith("captions", [entry]))]))
      .toEqual(entries.map((entry) => [entry.language, { ...SESSION, captions: isCaptionLanguage(entry.language) ? [entry] : [] }]));
  });

  // The tags above can't see a change to fields.ts's rule outside them, after which the player would
  // drop every list holding the new kind of tag. So the copy is held to the rule's own text as well.
  it("copies fields.ts's caption language rule word for word", () => {
    const ruleIn = (file: string, declaration: RegExp): string | undefined =>
      declaration.exec(readFileSync(join(__dirname, "..", "..", "..", file), "utf8"))?.[1];
    const server = ruleIn("src/lib/server/media/fields.ts", /^const CAPTION_LANGUAGE = \/(.+)\/;$/m);
    const player = ruleIn("src/lib/player/playback-session.ts", /^const CAPTION_LANGUAGE = "(.+)";$/m);
    expect(player).toEqual(expect.any(String));
    expect(server).toBe(`^${player}$`);
  });

  it("keeps as many languages as the server allows, and drops the captions, not the session, for one more", () => {
    // Two-letter tags of their own, aa, ab, ac and on, each with a file of its own.
    const tracks = Array.from({ length: CAPTION_LANGUAGES_MAX + 1 }, (_, index) =>
      trackOf(`a${String.fromCharCode(0x61 + index)}`, `Track ${index + 1}`, fileIdOf(index + 1)));
    const allowed = tracks.slice(0, CAPTION_LANGUAGES_MAX);
    expect(readPlaybackSession(answerWith("captions", allowed))).toEqual({ ...SESSION, captions: allowed });
    expect(readEach("captions", [tracks])).toEqual(allDropped([tracks]));
  });

  it("drops the captions, not the session, for a language listed twice", () => {
    const twice = [[GERMAN, EN, trackOf("de", "German", fileIdOf(2))]];
    expect(readEach("captions", twice)).toEqual(allDropped(twice));
  });

  it("drops the captions, not the session, for an entry that is not an object", () => {
    const lists = besideGerman([null, EN.src, [EN.language, EN.label, EN.src]]);
    expect(readEach("captions", lists)).toEqual(allDropped(lists));
  });

  // fields.ts counts a name's characters with Array.from, as media_captions.label's VARCHAR(40) does.
  // The shortest name it takes is one character, as fields.test.ts's "E" is: here the first of
  // Chinese's own name, U+4E2D, built from its code. An array holding a name isn't text, though
  // Array.from would count it as one character.
  it("keeps a name from one character to the server's longest, an emoji as one, and drops the captions for a longer, empty or non-text name", () => {
    expect([Array.from(LONGEST_LABEL).length, LONGEST_LABEL.length]).toEqual([CAPTION_LABEL_MAX, CAPTION_LABEL_MAX + 1]);
    const longest = trackOf("en", LONGEST_LABEL);
    const shortest = trackOf("zh", String.fromCodePoint(0x4e2d));
    expect([longest, shortest].map((track) => readPlaybackSession(answerWith("captions", [track]))))
      .toEqual([longest, shortest].map((track) => ({ ...SESSION, captions: [track] })));
    const lists = besideGerman([`a${LONGEST_LABEL}`, "", 42, ["English"]].map((label) => ({ ...longest, label })));
    expect(readEach("captions", lists)).toEqual(allDropped(lists));
  });

  it("drops the captions, not the session, for a src on another host", () => {
    const lists = withSrcs([`https://cdn.example${EN.src}`, `//cdn.example${EN.src}`]);
    expect(readEach("captions", lists)).toEqual(allDropped(lists));
  });

  it("drops the captions, not the session, for a src with another query, a fragment, or a version not 16 lowercase hex characters", () => {
    const path = `/api/media/lessons/${LESSON}/captions/en/`;
    expect(`${path}?v=${CAPTION_V}`).toBe(EN.src);
    const lists = withSrcs([
      `${path}?v=${CAPTION_V}&x=1`, `${path}?v=${CAPTION_V}#t=10`, path, `${path}?x=${CAPTION_V}`,
      `${path}?v=0123456789abcde`, `${path}?v=0123456789abcdef0`, `${path}?v=0123456789abcdeg`, `${path}?v=0123456789ABCDEF`,
    ]);
    expect(readEach("captions", lists)).toEqual(allDropped(lists));
  });

  // A URL parser reads %2e as a dot, so %2e%2e and .%2e are dot segments too. fields.ts reads a
  // lesson id in either case, so capitals pass, but no _, which the token's class takes.
  it("drops the captions, not the session, for a src whose lesson id is not one", () => {
    const at = (lessonId: string): string => `/api/media/lessons/${lessonId}/captions/en/?v=${CAPTION_V}`;
    const edges = ["abc", "a".repeat(120), "Intro-Lesson-1"];
    expect(edges.map((lessonId) => readPlaybackSession(answerWith("captions", [{ ...EN, src: at(lessonId) }]))?.captions))
      .toEqual(edges.map((lessonId) => [{ ...EN, src: captionPath(lessonId, "en", CAPTION_V) }]));
    const lists = withSrcs([
      at(".."), at("%2e%2e"), at(".%2e"), at("ab"), at("a".repeat(121)), at("abc.def"), at("abc?x"), at("abc_def"),
    ]);
    expect(readEach("captions", lists)).toEqual(allDropped(lists));
  });

  // An array holding the path isn't text, though a regex reads it as the path.
  it("drops the captions, not the session, for a src with no slash before ?v=, another route's path, or a src that is not text", () => {
    const lists = withSrcs([
      `/api/media/lessons/${LESSON}/captions/en?v=${CAPTION_V}`, posterPath(LESSON), playlistPath(token, MASTER_PLAYLIST),
      42, null, [EN.src],
    ]);
    expect(readEach("captions", lists)).toEqual(allDropped(lists));
  });

  // The language in the path is the whole segment, and it must be the entry's own.
  it("drops the captions, not the session, for a src whose language is not its entry's", () => {
    const lists = besideGerman([
      { language: "fr", label: "French", src: EN.src },
      { language: "en", label: "English", src: captionPath(LESSON, "en-US", CAPTION_V) },
      { language: "en", label: "English", src: pathByHand("en-us") },
    ]);
    expect(readEach("captions", lists)).toEqual(allDropped(lists));
  });
});

describe("requestPlaybackSession", () => {
  it("asks with no-store, same-origin credentials and the signal", async () => {
    const { fetchFn, calls } = answering(() => Response.json(ROUTE_ANSWER));
    const { signal } = new AbortController();
    await requestPlaybackSession(LESSON, signal, fetchFn);
    expect(calls).toHaveLength(1);
    expectSessionRequest(calls[0], signal);
  });

  // Security review F2, note 1. A redirect would hand the request to another path, whose answer
  // could pass the check and play something else. No normal flow redirects this route: sessionPath
  // already has the trailing slash Next would redirect to, and the app's own redirects are for
  // /login and for pages, never /api/. The stand-in acts as the browser's fetch does on a 307: it
  // follows the redirect unless told redirect: "error", and then rejects with a TypeError.
  it("refuses to follow a redirect", async () => {
    const asked: RequestInit[] = [];
    const browserFetch: FetchFn = (_url, init) => {
      asked.push(init);
      if (init.redirect === "error") return Promise.reject(new TypeError("Failed to fetch"));
      // Where the redirect led: a session the check lets through, though not this lesson's.
      return Promise.resolve(Response.json(ROUTE_ANSWER));
    };
    await expect(requestPlaybackSession(LESSON, anySignal(), browserFetch)).resolves.toEqual({ kind: "failed" });
    expect(asked.map(({ redirect }) => redirect)).toEqual(["error"]);
  });

  it("reads the server's clock from the Date header, or null without one", async () => {
    const dated = answering(() => Response.json(ROUTE_ANSWER, { headers: { Date: "Fri, 20 Nov 2026 12:00:00 GMT" } }));
    await expect(requestPlaybackSession(LESSON, anySignal(), dated.fetchFn)).resolves.toEqual({ kind: "ok", session: SESSION, serverNow: NOW });
    const undated = answering(() => Response.json(ROUTE_ANSWER));
    await expect(requestPlaybackSession(LESSON, anySignal(), undated.fetchFn)).resolves.toEqual({ kind: "ok", session: SESSION, serverNow: null });
  });

  it("reads no clock from a Date header that does not parse", async () => {
    const { fetchFn } = answering(() => Response.json(ROUTE_ANSWER, { headers: { Date: "not a date" } }));
    await expect(requestPlaybackSession(LESSON, anySignal(), fetchFn)).resolves.toEqual({ kind: "ok", session: SESSION, serverNow: null });
  });

  // RFC 9110 has every sender write IMF-fixdate, as in "Fri, 20 Nov 2026 12:00:00 GMT". Date.parse
  // also reads the obsolete asctime form and an ISO time without a zone, but as local time, so the
  // server's clock would move by the learner's offset from UTC, and the renewal with it (D2). Such
  // a header counts as none, whatever zone the test runs in.
  it("reads no clock from a Date header without a zone, which Date.parse reads as local time", async () => {
    const dates = ["Fri Nov 20 12:00:00 2026", "2026-11-20T12:00:00"];
    const results = await Promise.all(dates.map((date) =>
      requestPlaybackSession(LESSON, anySignal(), answering(() => Response.json(ROUTE_ANSWER, { headers: { Date: date } })).fetchFn)));
    expect(results).toEqual(dates.map(() => ({ kind: "ok", session: SESSION, serverNow: null })));
  });

  it("returns refused with the status for 400, 401, 403, 404, 429, 500 and 503", async () => {
    const statuses = [400, 401, 403, 404, 429, 500, 503];
    const results = await Promise.all(statuses.map((status) =>
      requestPlaybackSession(LESSON, anySignal(), answering(() => Response.json({ error: "Refused." }, { status })).fetchFn)));
    expect(results).toEqual(statuses.map((status) => ({ kind: "refused", status })));
  });

  // A proxy in front of the app can answer with a status and a page of its own. The body is never read.
  it("returns refused with any other status, such as a proxy's 502 page", async () => {
    const page = (): Response => new Response("<html><body>Bad gateway</body></html>", { status: 502, headers: { "Content-Type": "text/html" } });
    await expect(requestPlaybackSession(LESSON, anySignal(), answering(page).fetchFn)).resolves.toEqual({ kind: "refused", status: 502 });
  });

  it("returns failed for a 200 whose body fails the check", async () => {
    const bodies = [answerWith("src", `https://cdn.example${ROUTE_ANSWER.src}`), answerWithout("version"), {}, null, [], "session", 42];
    const results = await Promise.all(bodies.map((body) =>
      requestPlaybackSession(LESSON, anySignal(), answering(() => Response.json(body)).fetchFn)));
    expect(results).toEqual(bodies.map(() => ({ kind: "failed" })));
  });

  it("returns failed for a network error, a JSON error or an abort, without throwing", async () => {
    // The connection drops partway through the body.
    const cutOff = (): Response => new Response(new ReadableStream({
      start(stream) {
        stream.enqueue(new TextEncoder().encode('{"src":'));
        stream.error(new TypeError("network error"));
      },
    }));
    const signInPage = (): Response => new Response("<!doctype html><title>Sign in</title>", { headers: { "Content-Type": "text/html" } });
    const fetches: readonly FetchFn[] = [
      () => Promise.reject(new TypeError("Failed to fetch")),
      () => {
        throw new TypeError("fetch is not a function");
      },
      () => Promise.reject(new DOMException("This operation was aborted", "AbortError")),
      answering(cutOff).fetchFn,
      answering(signInPage).fetchFn,
    ];
    const results = await Promise.all(fetches.map((fetchFn) => requestPlaybackSession(LESSON, anySignal(), fetchFn)));
    expect(results).toEqual(fetches.map(() => ({ kind: "failed" })));

    // Like the real fetch, this one rejects with the signal's reason once the signal aborts.
    const untilAborted: FetchFn = (_url, init) => new Promise<Response>((_resolve, reject) => {
      if (init.signal?.aborted) reject(init.signal.reason);
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    });
    const controller = new AbortController();
    const aborted = requestPlaybackSession(LESSON, controller.signal, untilAborted);
    controller.abort();
    await expect(aborted).resolves.toEqual({ kind: "failed" });
  });

  it("returns failed, without asking, for a lesson id that can't go into a URL", async () => {
    // Empty, . or .., none of which would reach the session route, and a lone surrogate, which
    // encodeURIComponent refuses with a URIError. The surrogate is built from its code, so this
    // file stays ASCII.
    const lessonIds = ["", ".", "..", String.fromCharCode(0xd800)];
    const { fetchFn, calls } = answering(() => Response.json(ROUTE_ANSWER));
    const results = await Promise.all(lessonIds.map((lessonId) => requestPlaybackSession(lessonId, anySignal(), fetchFn)));
    expect(results).toEqual(lessonIds.map(() => ({ kind: "failed" })));
    expect(calls).toEqual([]);
  });

  it("uses the global fetch when none is given", async () => {
    const globalFetch = jest.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(ROUTE_ANSWER));
    const { signal } = new AbortController();
    await expect(requestPlaybackSession(LESSON, signal)).resolves.toEqual({ kind: "ok", session: SESSION, serverNow: null });
    expect(globalFetch).toHaveBeenCalledTimes(1);
    expectSessionRequest(globalFetch.mock.calls[0], signal);
  });

  // D14: the player never logs src, tokens or URLs. Each way a request ends runs here once.
  it("says nothing on the console, however the request ends", async () => {
    const spies = (["error", "warn", "info", "log", "debug"] as const).map((name) =>
      jest.spyOn(console, name).mockImplementation(() => undefined));
    const fetches: readonly FetchFn[] = [
      answering(() => Response.json(ROUTE_ANSWER)).fetchFn,
      answering(() => Response.json({ error: "Refused." }, { status: 403 })).fetchFn,
      answering(() => Response.json(answerWithout("version"))).fetchFn,
      () => Promise.reject(new TypeError("Failed to fetch")),
    ];
    const results = await Promise.all(fetches.map((fetchFn) => requestPlaybackSession(LESSON, anySignal(), fetchFn)));
    expect(results.map(({ kind }) => kind)).toEqual(["ok", "refused", "failed", "failed"]);
    expect(spies.flatMap((spy) => spy.mock.calls)).toEqual([]);
  });
});

/**
 * A stand-in for fetch that never answers. Like the browser's fetch, it rejects with the signal's
 * reason once the signal aborts, at once if it already has. It writes down each call.
 */
function unanswered(): { readonly fetchFn: FetchFn; readonly calls: readonly FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchFn: FetchFn = (url, init) => {
    calls.push([url, init]);
    return new Promise<Response>((_resolve, reject) => {
      if (init.signal?.aborted) reject(init.signal.reason);
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    });
  };
  return { fetchFn, calls };
}

/**
 * A stand-in for fetch whose answer comes at once but whose body never ends, as on a connection
 * held partway through. Like the browser's, the body fails with the signal's reason once it aborts.
 */
const stalledBody: FetchFn = (_url, init) => Promise.resolve(new Response(new ReadableStream<Uint8Array>({
  start(stream) {
    stream.enqueue(new TextEncoder().encode('{"src":'));
    init.signal?.addEventListener("abort", () => stream.error(init.signal?.reason));
  },
})));

/** A stand-in for fetch that holds its one request until the test answers it. */
function answerLater(): { readonly fetchFn: FetchFn; readonly answer: (response: Response) => void } {
  let answer: (response: Response) => void = () => undefined;
  const fetchFn: FetchFn = () => new Promise<Response>((resolve) => {
    answer = resolve;
  });
  return { fetchFn, answer: (response) => answer(response) };
}

/**
 * Reads the request's result without waiting for it: undefined while it is out. A rejection is
 * kept as { threw }, so a request that throws, which it promises never to do, fails the test
 * instead of slipping by.
 */
function resultOf(request: Promise<SessionResult>): () => unknown {
  let result: unknown;
  void request.then(
    (settled) => {
      result = settled;
    },
    (error: unknown) => {
      result = { threw: error };
    },
  );
  return () => result;
}

/** Lets every promise callback run, on Jest's fake timers, without moving their clock. */
const settle = (): Promise<void> => jest.advanceTimersByTimeAsync(0);

/** Takes AbortSignal.any and AbortSignal.timeout away, as Safari 15 lacks both, and returns what puts them back. */
function withoutNewerAbortSignals(): () => void {
  const saved = (["any", "timeout"] as const).map((name) => [name, Object.getOwnPropertyDescriptor(AbortSignal, name)] as const);
  saved.forEach(([name]) => Reflect.deleteProperty(AbortSignal, name));
  return () => saved.forEach(([name, descriptor]) => descriptor && Object.defineProperty(AbortSignal, name, descriptor));
}

// Task 4.2.13b (Y18): a time limit, which the caller sets for a renewal's and a refusal's requests.
// Safari 15 is in scope (Y17), so the limit runs on an AbortController of the module's own, never
// on AbortSignal.any (Safari 17.4) or AbortSignal.timeout (Safari 16). The limit is a setTimeout,
// so these tests run on Jest's fake timers and count the live ones with jest.getTimerCount().
describe("requestPlaybackSession with a time limit", () => {
  const SECOND = 1000;
  // Any limit will do: player-effects.ts sets 20 s for renewals and refusals, and its test pins that.
  const LIMIT_MS = 5 * SECOND;

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("a request with a time limit that gets no answer ends as failed when the limit passes", async () => {
    const { fetchFn, calls } = unanswered();
    const caller = new AbortController();
    const result = resultOf(requestPlaybackSession(LESSON, caller.signal, fetchFn, LIMIT_MS));
    await jest.advanceTimersByTimeAsync(LIMIT_MS - 1);
    expect(result()).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    expect(result()).toEqual({ kind: "failed" });
    expect(jest.getTimerCount()).toBe(0);
    // The same request as without a limit, on a signal of its own. The limit aborted that one, not
    // the caller's, which is how the caller tells a request the limit ended from one it aborted.
    expect(calls).toHaveLength(1);
    const [[url, { signal: sent, ...settings }]] = calls;
    expect(url).toBe("/api/media/lessons/intro-course-lesson-1/playback/");
    expect(settings).toStrictEqual({ method: "GET", cache: "no-store", credentials: "same-origin", redirect: "error" });
    expect([sent === caller.signal, sent?.aborted, caller.signal.aborted]).toEqual([false, true, false]);
    // The limit lasts until the body has been read: an answer whose body never ends fails at it too.
    const stalled = resultOf(requestPlaybackSession(LESSON, caller.signal, stalledBody, LIMIT_MS));
    await jest.advanceTimersByTimeAsync(LIMIT_MS - 1);
    expect(stalled()).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    expect(stalled()).toEqual({ kind: "failed" });
    expect(jest.getTimerCount()).toBe(0);
  });

  it("a request with a time limit that is answered in time leaves no timer behind", async () => {
    // A session, and a refusal, which returns before the body is read: both must release the limit.
    const answers: ReadonlyArray<readonly [response: Response, result: SessionResult]> = [
      [Response.json(ROUTE_ANSWER), { kind: "ok", session: SESSION, serverNow: null }],
      [Response.json({ error: "Not found." }, { status: 404 }), { kind: "refused", status: 404 }],
    ];
    for (const [response, result] of answers) {
      const { fetchFn, answer } = answerLater();
      const caller = new AbortController();
      const added = jest.spyOn(caller.signal, "addEventListener");
      const removed = jest.spyOn(caller.signal, "removeEventListener");
      const request = requestPlaybackSession(LESSON, caller.signal, fetchFn, LIMIT_MS);
      // While it is out, the limit is one live timer.
      expect(jest.getTimerCount()).toBe(1);
      await jest.advanceTimersByTimeAsync(LIMIT_MS - 1);
      answer(response);
      await expect(request).resolves.toEqual(result);
      expect(jest.getTimerCount()).toBe(0);
      // Its one listener comes off the caller's signal as it went on, so a signal that outlives the
      // request keeps nothing of it.
      expect(added.mock.calls).toStrictEqual([["abort", expect.any(Function)]]);
      expect(removed.mock.calls).toStrictEqual([["abort", added.mock.calls[0][1]]]);
      expect(caller.signal.aborted).toBe(false);
    }
  });

  it("the caller's abort still ends a request with a time limit, and clears its timer", async () => {
    const { fetchFn, calls } = unanswered();
    const caller = new AbortController();
    const result = resultOf(requestPlaybackSession(LESSON, caller.signal, fetchFn, LIMIT_MS));
    await jest.advanceTimersByTimeAsync(SECOND);
    expect([result(), jest.getTimerCount()]).toEqual([undefined, 1]);
    caller.abort();
    // A second later, well before the limit: the abort went on to the request's own signal.
    await jest.advanceTimersByTimeAsync(SECOND);
    expect(result()).toEqual({ kind: "failed" });
    expect(calls[0][1].signal?.aborted).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
    // A caller's signal that has already aborted ends the request at once.
    const late = unanswered();
    const lateResult = resultOf(requestPlaybackSession(LESSON, caller.signal, late.fetchFn, LIMIT_MS));
    await settle();
    expect(lateResult()).toEqual({ kind: "failed" });
    expect(late.calls[0][1].signal?.aborted).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  it("a request with a time limit works without AbortSignal.any or AbortSignal.timeout", async () => {
    const restore = withoutNewerAbortSignals();
    try {
      expect(["any", "timeout"].filter((name) => name in AbortSignal)).toEqual([]);
      // The limit ends it.
      const limited = unanswered();
      const byLimit = resultOf(requestPlaybackSession(LESSON, new AbortController().signal, limited.fetchFn, LIMIT_MS));
      await jest.advanceTimersByTimeAsync(LIMIT_MS - 1);
      expect(byLimit()).toBeUndefined();
      await jest.advanceTimersByTimeAsync(1);
      expect(byLimit()).toEqual({ kind: "failed" });
      // The caller's abort ends it.
      const caller = new AbortController();
      const aborted = unanswered();
      const byCaller = resultOf(requestPlaybackSession(LESSON, caller.signal, aborted.fetchFn, LIMIT_MS));
      await settle();
      expect(byCaller()).toBeUndefined();
      caller.abort();
      await settle();
      expect(byCaller()).toEqual({ kind: "failed" });
      expect([limited.calls.length, aborted.calls.length, jest.getTimerCount()]).toEqual([1, 1, 0]);
    } finally {
      restore();
    }
    expect([typeof AbortSignal.any, typeof AbortSignal.timeout]).toEqual(["function", "function"]);
  });
});

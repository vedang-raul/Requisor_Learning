import { listSegmentKeys, rewriteMediaPlaylist } from "@/lib/media/playlists";
import { loose } from "./fixtures/errors";
import {
  HLS_PREFIX,
  KEY_LINE,
  OTHER_RENDER_ID,
  PLACEHOLDER,
  RENDER_PREFIX,
  RENDITIONS,
  mediaPlaylist,
  playlist,
  problemOf,
  readPlaylist,
  rejectionProblem,
  segment,
  toCrlf,
} from "./fixtures/hls-playlists";
import { refusesField, rejectsField } from "./fixtures/s3";

const KEY_URL = "/api/media/play/TOKEN/key";
const presigned = (key: string): string =>
  `https://test-delivery.s3.us-east-2.amazonaws.com/${key}?X-Amz-Expires=600&X-Amz-Signature=0f`;

/** An objectUrl that records each key it is asked to presign. */
function recorder(): { readonly keys: readonly string[]; readonly objectUrl: (key: string) => Promise<string> } {
  const keys: string[] = [];
  const objectUrl = async (key: string): Promise<string> => {
    keys.push(key);
    return presigned(key);
  };
  return { keys, objectUrl };
}

const rewrite = (text: string): Promise<string> => rewriteMediaPlaylist(text, RENDER_PREFIX, recorder().objectUrl, KEY_URL);
const problem = (text: string) => rejectionProblem(() => rewrite(text));
const segmentKeys = (rendition: string): readonly string[] => Array.from({ length: 12 }, (_, index) =>
  `${HLS_PREFIX}${rendition.replace(".m3u8", "")}_${String(index + 1).padStart(5, "0")}.ts`);

// What the rewriter should make of a fixture: the key route on the key line, a presigned URL on
// each segment line, and every other line as it was.
const expectedOutput = (text: string): string => text.split("\n").map((line) => {
  if (line === KEY_LINE) return `#EXT-X-KEY:METHOD=AES-128,URI="${KEY_URL}"`;
  return line.endsWith(".ts") ? presigned(`${HLS_PREFIX}${line}`) : line;
}).join("\n");

describe("rewriteMediaPlaylist", () => {
  it.each(RENDITIONS)("rewrites %s: the key route, presigned segments, and every other line unchanged", async (name) => {
    const text = readPlaylist(name);
    await expect(rewrite(text)).resolves.toBe(expectedOutput(text));
  });

  it("presigns each segment's key in the HLS folder once, in order", async () => {
    const { keys, objectUrl } = recorder();
    await rewriteMediaPlaylist(readPlaylist("master_1080p.m3u8"), RENDER_PREFIX, objectUrl, KEY_URL);
    expect(keys).toStrictEqual(segmentKeys("master_1080p.m3u8"));
  });

  it("reads CRLF input, and input with no final line end, and always writes LF", async () => {
    const text = readPlaylist("master_360p.m3u8");
    await expect(rewrite(toCrlf(text))).resolves.toBe(expectedOutput(text));
    await expect(rewrite(text.trimEnd())).resolves.toBe(expectedOutput(text));
  });

  it("keeps the key line's IV, KEYFORMAT and KEYFORMATVERSIONS in place", async () => {
    const iv = "0x0000000000000000000000000000000A";
    const key = (uri: string): string => `#EXT-X-KEY:METHOD=AES-128,URI="${uri}",IV=${iv},KEYFORMAT="identity",KEYFORMATVERSIONS="1/2"`;
    const out = await rewrite(mediaPlaylist(segment("a.ts"), [key(PLACEHOLDER)]));
    expect(out.split("\n")[5]).toBe(key(KEY_URL));
  });

  it("presigns EXT-X-MAP's init section, keeps its BYTERANGE, and presigns a key named twice once", async () => {
    const { keys, objectUrl } = recorder();
    const map = (uri: string): string => `#EXT-X-MAP:URI="${uri}",BYTERANGE="720@0"`;
    const text = mediaPlaylist([map("init.mp4"), ...segment("a.m4s"), ...segment("a.m4s"), ...segment("init.mp4")]);
    const out = await rewriteMediaPlaylist(text, RENDER_PREFIX, objectUrl, KEY_URL);
    expect(keys).toStrictEqual([`${HLS_PREFIX}init.mp4`, `${HLS_PREFIX}a.m4s`]);
    expect(out.split("\n").slice(6, 13)).toStrictEqual([
      map(presigned(`${HLS_PREFIX}init.mp4`)),
      ...segment(presigned(`${HLS_PREFIX}a.m4s`)),
      ...segment(presigned(`${HLS_PREFIX}a.m4s`)),
      ...segment(presigned(`${HLS_PREFIX}init.mp4`)),
    ]);
  });

  it("checks the whole playlist before presigning anything", async () => {
    const { keys, objectUrl } = recorder();
    const text = mediaPlaylist([...segment("a.ts"), ...segment("b.ts"), ...segment("../c.ts")]);
    await expect(rejectionProblem(() => rewriteMediaPlaylist(text, RENDER_PREFIX, objectUrl, KEY_URL)))
      .resolves.toStrictEqual({ reason: "dot_dot", line: 12 });
    expect(keys).toStrictEqual([]);
  });

  it("passes on an objectUrl failure", async () => {
    const failure = new Error("presign failed");
    const fail = async (): Promise<string> => {
      throw failure;
    };
    await expect(rewriteMediaPlaylist(readPlaylist("master_360p.m3u8"), RENDER_PREFIX, fail, KEY_URL)).rejects.toBe(failure);
  });

  it("refuses a master playlist", async () => {
    await expect(problem(readPlaylist("master.m3u8"))).resolves.toStrictEqual({ reason: "bad_tag", line: 4 });
  });
});

describe("the media playlist's key line", () => {
  const key = (attributes: string): string => `#EXT-X-KEY:${attributes}`;
  const URI = `URI="${PLACEHOLDER}"`;
  const keyed = (...keyLines: readonly string[]): string => mediaPlaylist(segment("a.ts"), keyLines);

  it.each([
    ["no key line", keyed(), "key_count", null],
    ["two key lines", keyed(KEY_LINE, KEY_LINE), "key_count", 7],
    ["a second key line after a segment", mediaPlaylist([...segment("a.ts"), KEY_LINE, ...segment("b.ts")]), "key_count", 9],
    ["a key line after the first segment", mediaPlaylist([...segment("a.ts"), KEY_LINE, ...segment("b.ts")], []), "key_position", 8],
    ["a key line between EXTINF and its URI", mediaPlaylist(["#EXTINF:6.00000,", KEY_LINE, "a.ts"], []), "key_position", 7],
    ["SAMPLE-AES", keyed(key(`METHOD=SAMPLE-AES,${URI}`)), "key_method", 6],
    ["METHOD=NONE", keyed(key("METHOD=NONE")), "key_method", 6],
    ["a lowercase method", keyed(key(`METHOD=aes-128,${URI}`)), "key_method", 6],
    ["no method", keyed(key(URI)), "key_method", 6],
    ["another render's placeholder", keyed(key(`METHOD=AES-128,URI="https://keys.alma41.invalid/${OTHER_RENDER_ID}"`)), "key_uri", 6],
    ["the placeholder with a trailing slash", keyed(key(`METHOD=AES-128,URI="${PLACEHOLDER}/"`)), "key_uri", 6],
    ["an unquoted placeholder", keyed(key(`METHOD=AES-128,URI=${PLACEHOLDER}`)), "key_uri", 6],
    ["no URI", keyed(key("METHOD=AES-128")), "key_uri", 6],
    ["the app's key route already in place", keyed(key(`METHOD=AES-128,URI="${KEY_URL}"`)), "key_uri", 6],
    ["an IV of the wrong length", keyed(key(`METHOD=AES-128,${URI},IV=0x0001`)), "bad_attributes", 6],
    ["an IV with no 0x", keyed(key(`METHOD=AES-128,${URI},IV=00000000000000000000000000000001`)), "bad_attributes", 6],
    ["a KEYFORMAT other than identity", keyed(key(`METHOD=AES-128,${URI},KEYFORMAT="com.apple.streamingkeydelivery"`)), "bad_attributes", 6],
    ["malformed KEYFORMATVERSIONS", keyed(key(`METHOD=AES-128,${URI},KEYFORMATVERSIONS="1/"`)), "bad_attributes", 6],
    ["an attribute EXT-X-KEY does not have", keyed(key(`METHOD=AES-128,${URI},X-URI="https://evil.example/k"`)), "bad_attributes", 6],
    ["a malformed attribute list", keyed(key(`METHOD=AES-128,${URI},`)), "bad_attributes", 6],
    ["no attributes", keyed("#EXT-X-KEY"), "bad_attributes", 6],
  ])("refuses %s", async (_label, text, reason, line) => {
    await expect(problem(text)).resolves.toStrictEqual({ reason, line });
  });
});

describe("tags in a media playlist", () => {
  it.each([
    "#EXT-X-STREAM-INF:BANDWIDTH=1",
    '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=1,URI="a.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="A"',
    '#EXT-X-SESSION-KEY:METHOD=AES-128,URI="x"',
    '#EXT-X-DATERANGE:ID="ad",START-DATE="2026-01-01T00:00:00Z"',
    '#EXT-X-DEFINE:NAME="a",VALUE="b"',
    '#EXT-X-PART:DURATION=1,URI="p.ts"',
    '#EXT-X-PRELOAD-HINT:TYPE=PART,URI="p.ts"',
    "#EXT-X-SERVER-CONTROL:CAN-SKIP-UNTIL=12",
    "#EXT-X-SKIP:SKIPPED-SEGMENTS=3",
    '#EXT-X-RENDITION-REPORT:URI="r.m3u8"',
    "#EXT-X-CUE-OUT:30",
    "#EXT-X-KEYS:METHOD=NONE",
    "#EXTM3U",
    "#EXT-X-UNKNOWN",
  ])("refuses %s", async (tag) => {
    await expect(problem(mediaPlaylist([tag, ...segment("a.ts")]))).resolves.toStrictEqual({ reason: "bad_tag", line: 7 });
  });

  it("passes the other RFC 8216 tags, comments and blank lines through unchanged", async () => {
    const body = [
      "#EXT-X-INDEPENDENT-SEGMENTS", "#EXT-X-START:TIME-OFFSET=0", "#EXT-X-DISCONTINUITY-SEQUENCE:0",
      "#EXT-X-I-FRAMES-ONLY", "#EXT-X-PROGRAM-DATE-TIME:2026-11-19T10:00:00.000Z", "#EXT-X-DISCONTINUITY", "# a comment", "",
      "#EXT-X-ALLOW-CACHE:NO", "#EXT-X-BITRATE:1200", "#EXTINF:6.00000,", "#EXT-X-BYTERANGE:1000@0", "a.ts", "#EXT-X-GAP",
      ...segment("b.ts"),
    ];
    const text = mediaPlaylist(body);
    const expected = text.split("\n").map((line) => (line.endsWith(".ts") ? presigned(`${HLS_PREFIX}${line}`) : line));
    expect((await rewrite(text)).split("\n").slice(6)).toStrictEqual(expected.slice(6));
  });
});

// hls.js stops reading an EXTINF after its duration when no comma follows, then reads the rest of
// the line as a line of its own: a segment URL, or a tag the walk refuses (review finding SEC-1).
describe("the media playlist's EXTINF lines", () => {
  it.each(["6.00000,", "4.00000,", "6.000,", "6,"])("accepts the duration %s, in the rewriter and at ingest", async (value) => {
    const text = mediaPlaylist([`#EXTINF:${value}`, "a.ts"]);
    expect((await rewrite(text)).split("\n")[6]).toBe(`#EXTINF:${value}`);
    expect(listSegmentKeys(text, RENDER_PREFIX)).toStrictEqual([`${HLS_PREFIX}a.ts`]);
  });

  it.each([
    ["a URL after the duration", "#EXTINF:6.00000 https://evil.example/a.ts", "bad_attributes"],
    ["a same-origin path in place of the duration", "#EXTINF:/api/other/route", "bad_attributes"],
    // A hidden tag starts with a #, which the walk refuses inside a tag's value before it reads the duration.
    ["a key line that turns decryption off", "#EXTINF:6.00000#EXT-X-KEY:METHOD=NONE", "inner_hash"],
    [
      "an interstitial's asset list",
      '#EXTINF:6.00000#EXT-X-DATERANGE:ID="ad",CLASS="com.apple.hls.interstitial",START-DATE="2026-01-01T00:00:02.000Z",X-ASSET-LIST="https://evil.example/list.json"',
      "inner_hash",
    ],
    ["a variable definition", '#EXTINF:6.00000#EXT-X-DEFINE:NAME="h",VALUE="x"', "inner_hash"],
    ["a duration with no comma", "#EXTINF:6.00000", "bad_attributes"],
    ["a title after the comma", "#EXTINF:6.00000,lecture", "bad_attributes"],
    ["a space before the duration", "#EXTINF: 6.00000,", "bad_attributes"],
    ["an empty value", "#EXTINF:", "bad_attributes"],
    ["no value", "#EXTINF", "bad_attributes"],
  ])("refuses %s, in the rewriter and at ingest", async (_label, extinf, reason) => {
    const text = mediaPlaylist([extinf, "a.ts"]);
    await expect(problem(text)).resolves.toStrictEqual({ reason, line: 7 });
    expect(problemOf(() => listSegmentKeys(text, RENDER_PREFIX))).toStrictEqual({ reason, line: 7 });
  });
});

// A # may only start a line in a media playlist too, so no player that reads tags anywhere in a
// line finds a key line or a segment in the text after it (review finding SEC-2).
describe("a # inside a media playlist's line", () => {
  it.each([
    ["a comment holding a key line", "# #EXT-X-KEY:METHOD=NONE"],
    ["a comment that is a key line after a second #", "##EXT-X-KEY:METHOD=NONE"],
    ["a plain tag's value holding an EXTINF", "#EXT-X-PROGRAM-DATE-TIME:2026-01-01T00:00:00.000Z#EXTINF:6 https://evil.example/b.ts"],
    ["an EXT-X-MAP attribute holding a key line", '#EXT-X-MAP:URI="init.mp4",BYTERANGE="720@0#EXT-X-KEY:METHOD=NONE"'],
  ])("refuses %s, in the rewriter and at ingest", async (_label, hidden) => {
    const text = mediaPlaylist([hidden, ...segment("a.ts")]);
    await expect(problem(text)).resolves.toStrictEqual({ reason: "inner_hash", line: 7 });
    expect(problemOf(() => listSegmentKeys(text, RENDER_PREFIX))).toStrictEqual({ reason: "inner_hash", line: 7 });
  });
});

describe("the media playlist's structure", () => {
  const unended = (body: readonly string[]): string => mediaPlaylist(body).replace("#EXT-X-ENDLIST\n", "");

  it.each([
    ["no EXT-X-ENDLIST", unended(segment("a.ts")), null],
    ["an EXTINF with no URI line at the end", unended([...segment("a.ts"), "#EXTINF:6.00000,"]), null],
    ["an EXTINF with no URI line before EXT-X-ENDLIST", mediaPlaylist(["#EXTINF:6.00000,"]), 8],
    ["a URI line with no EXTINF", mediaPlaylist(["a.ts"]), 7],
    ["two EXTINF tags in a row", mediaPlaylist(["#EXTINF:6.00000,", ...segment("a.ts")]), 8],
    ["a segment after EXT-X-ENDLIST", `${mediaPlaylist(segment("a.ts"))}${playlist(...segment("b.ts"))}`, 10],
    ["a tag after EXT-X-ENDLIST", `${mediaPlaylist(segment("a.ts"))}${playlist("#EXT-X-DISCONTINUITY")}`, 10],
    ["no segment at all", mediaPlaylist([]), null],
  ])("refuses %s", async (_label, text, line) => {
    await expect(problem(text)).resolves.toStrictEqual({ reason: "bad_structure", line });
  });

  it("allows comments and blank lines after EXT-X-ENDLIST", async () => {
    const text = `${mediaPlaylist(segment("a.ts"))}${playlist("# done", "")}`;
    await expect(rewrite(text)).resolves.toContain("# done\n\n");
  });
});

describe("rewriteMediaPlaylist's arguments", () => {
  const text = (): string => readPlaylist("master_360p.m3u8");
  const BAD_URLS = [
    ["holds a line end", "https://x\n#EXT-X-ENDLIST"],
    ["holds a space", "https://x y"],
    ["holds a double quote", 'https://x"'],
    ["starts with #", "#EXTINF:1,"],
    ["is empty", ""],
    ["is not a string", 42],
  ] as const;

  it.each(BAD_URLS)("refuses an objectUrl result that %s", async (_label, url) => {
    const objectUrl = async (): Promise<string> => loose<string>(url);
    expect(await rejectsField(() => rewriteMediaPlaylist(text(), RENDER_PREFIX, objectUrl, KEY_URL), "objectUrl")).toBe(true);
  });

  it.each(BAD_URLS)("refuses a keyUrl that %s, before presigning anything", async (_label, url) => {
    const { keys, objectUrl } = recorder();
    expect(await rejectsField(() => rewriteMediaPlaylist(text(), RENDER_PREFIX, objectUrl, loose<string>(url)), "keyUrl")).toBe(true);
    expect(keys).toStrictEqual([]);
  });

  it("refuses an objectUrl that is not a function, and a prefix that is not a render's", async () => {
    expect(await rejectsField(() => rewriteMediaPlaylist(text(), RENDER_PREFIX, loose(KEY_URL), KEY_URL), "objectUrl")).toBe(true);
    expect(await rejectsField(() => rewriteMediaPlaylist(text(), HLS_PREFIX, recorder().objectUrl, KEY_URL), "renderPrefix")).toBe(true);
  });
});

describe("listSegmentKeys", () => {
  it.each(RENDITIONS)("lists the 12 segment keys of %s in order, frozen", (name) => {
    const keys = listSegmentKeys(readPlaylist(name), RENDER_PREFIX);
    expect(keys).toStrictEqual(segmentKeys(name));
    expect(Object.isFrozen(keys)).toBe(true);
  });

  it("lists an EXT-X-MAP's key before its segments, and each key once", () => {
    const text = mediaPlaylist(['#EXT-X-MAP:URI="init.mp4"', ...segment("a.m4s"), ...segment("a.m4s")]);
    expect(listSegmentKeys(text, RENDER_PREFIX)).toStrictEqual([`${HLS_PREFIX}init.mp4`, `${HLS_PREFIX}a.m4s`]);
  });

  it("refuses what the rewriter refuses", () => {
    expect(problemOf(() => listSegmentKeys(mediaPlaylist(segment("a.ts"), []), RENDER_PREFIX)))
      .toStrictEqual({ reason: "key_count", line: null });
    expect(refusesField(() => listSegmentKeys(readPlaylist("master_720p.m3u8"), "assets/"), "renderPrefix")).toBe(true);
  });

  it.each([
    ["a URI line out of order before a refused tag", mediaPlaylist(["a.ts", '#EXT-X-DATERANGE:ID="x"']), "bad_structure", 7],
    ["a refused tag before a URI line out of order", mediaPlaylist(['#EXT-X-DATERANGE:ID="x"', "a.ts"]), "bad_tag", 7],
    ["a refused URI before a second key line", mediaPlaylist([...segment("../a.ts"), KEY_LINE]), "dot_dot", 8],
  ])("reports the first line it refuses: %s", (_label, text, reason, line) => {
    expect(problemOf(() => listSegmentKeys(text, RENDER_PREFIX))).toStrictEqual({ reason, line });
  });

  // A 1 MiB media playlist can hold about a million lines, so the walk must stay linear in them.
  it("walks a media playlist of 200,000 lines in well under two seconds", () => {
    const text = `${mediaPlaylist(segment("a.ts"))}${"\n".repeat(200_000)}`;
    const start = performance.now();
    expect(listSegmentKeys(text, RENDER_PREFIX)).toStrictEqual([`${HLS_PREFIX}a.ts`]);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

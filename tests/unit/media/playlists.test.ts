import { PlaylistError } from "@/lib/media/playlist-syntax";
import {
  listRenditionPlaylists,
  listSegmentKeys,
  rewriteMasterPlaylist,
  rewriteMediaPlaylist,
} from "@/lib/media/playlists";
import { loose, thrownBy } from "./fixtures/errors";
import {
  ASSET_ID,
  HLS_PREFIX,
  REFUSED_URIS,
  RENDER_ID,
  RENDER_PREFIX,
  RENDITIONS,
  masterPlaylist,
  mediaPlaylist,
  playlist,
  problemOf,
  readPlaylist,
  rejectionProblem,
  segment,
  toCrlf,
  variant,
} from "./fixtures/hls-playlists";
import { rejectsField, refusesField } from "./fixtures/s3";

const PLAY = "/api/media/play/TOKEN/";
const playlistUrl = (uri: string): string => `${PLAY}${uri}`;
const presign = async (key: string): Promise<string> => `https://test-delivery.s3.us-east-2.amazonaws.com/${key}?X-Amz-Expires=600`;
const KEY_URL = `${PLAY}key`;

const FIXTURE_MASTER_OUT = playlist(
  "#EXTM3U",
  "#EXT-X-VERSION:3",
  "#EXT-X-INDEPENDENT-SEGMENTS",
  '#EXT-X-STREAM-INF:BANDWIDTH=2250752,AVERAGE-BANDWIDTH=2088546,VIDEO-RANGE=SDR,CODECS="avc1.640028,mp4a.40.2",RESOLUTION=1920x1080,FRAME-RATE=30.000',
  `${PLAY}master_1080p.m3u8`,
  '#EXT-X-STREAM-INF:BANDWIDTH=1143552,AVERAGE-BANDWIDTH=1069969,VIDEO-RANGE=SDR,CODECS="avc1.64001f,mp4a.40.2",RESOLUTION=1280x720,FRAME-RATE=30.000',
  `${PLAY}master_720p.m3u8`,
  '#EXT-X-STREAM-INF:BANDWIDTH=527424,AVERAGE-BANDWIDTH=498955,VIDEO-RANGE=SDR,CODECS="avc1.64001e,mp4a.40.2",RESOLUTION=640x360,FRAME-RATE=30.000',
  `${PLAY}master_360p.m3u8`,
);

const AUDIO = '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="English",DEFAULT=YES,URI="audio_en.m3u8"';
const IFRAME = '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=86000,CODECS="avc1.64001e",URI="master_360p_iframe.m3u8"';
const CAPTIONS = '#EXT-X-MEDIA:TYPE=CLOSED-CAPTIONS,GROUP-ID="cc",NAME="CC1",INSTREAM-ID="CC1"';
const masterWithExtras = (): string => masterPlaylist(AUDIO, CAPTIONS, ...variant("master_360p.m3u8"), IFRAME);
const list = (text: string): unknown => listRenditionPlaylists(text, RENDER_PREFIX);

describe("listRenditionPlaylists", () => {
  it("lists the fixture master's renditions in order, each with its key in the HLS folder", () => {
    const found = listRenditionPlaylists(readPlaylist("master.m3u8"), RENDER_PREFIX);
    expect(found).toStrictEqual(RENDITIONS.map((uri) => ({ uri, key: `${HLS_PREFIX}${uri}` })));
    expect(Object.isFrozen(found)).toBe(true);
    expect(found.every((rendition) => Object.isFrozen(rendition))).toBe(true);
  });

  it("lists EXT-X-MEDIA and I-frame playlists too, each once, in order of first appearance", () => {
    const text = masterPlaylist(AUDIO, ...variant("master_360p.m3u8"), IFRAME, ...variant("master_360p.m3u8"));
    expect(listRenditionPlaylists(text, RENDER_PREFIX).map(({ uri }) => uri))
      .toStrictEqual(["audio_en.m3u8", "master_360p.m3u8", "master_360p_iframe.m3u8"]);
  });

  it.each([
    ["EXTINF", "#EXTINF:6.00000,"],
    ["EXT-X-KEY", '#EXT-X-KEY:METHOD=AES-128,URI="x"'],
    ["EXT-X-MAP", '#EXT-X-MAP:URI="init.mp4"'],
    ["EXT-X-TARGETDURATION", "#EXT-X-TARGETDURATION:6"],
    ["EXT-X-ENDLIST", "#EXT-X-ENDLIST"],
    ["EXT-X-SESSION-KEY", '#EXT-X-SESSION-KEY:METHOD=AES-128,URI="x"'],
    ["EXT-X-SESSION-DATA", '#EXT-X-SESSION-DATA:DATA-ID="com.example",URI="x.json"'],
    ["EXT-X-DEFINE", '#EXT-X-DEFINE:NAME="host",VALUE="evil.example"'],
    ["EXT-X-CONTENT-STEERING", '#EXT-X-CONTENT-STEERING:SERVER-URI="https://evil.example/steer"'],
    ["EXT-X-DATERANGE", '#EXT-X-DATERANGE:ID="ad",X-ASSET-URI="https://evil.example/ad.m3u8"'],
    ["a second EXTM3U", "#EXTM3U"],
    ["an unknown tag", "#EXT-X-SOMETHING-NEW:YES"],
  ])("refuses %s in a master playlist", (_label, tag) => {
    expect(problemOf(() => list(masterPlaylist(tag, ...variant("master_360p.m3u8")))))
      .toStrictEqual({ reason: "bad_tag", line: 3 });
  });

  it("refuses a variant that is not an .m3u8 playlist", () => {
    expect(problemOf(() => list(masterPlaylist(...variant("master_360p_00001.ts")))))
      .toStrictEqual({ reason: "not_playlist", line: 4 });
  });

  it.each([
    ["an EXT-X-STREAM-INF with no URI line", masterPlaylist(...variant("master_360p.m3u8"), "#EXT-X-STREAM-INF:BANDWIDTH=1"), null],
    ["a URI line with no EXT-X-STREAM-INF", masterPlaylist("master_360p.m3u8"), 3],
    ["two EXT-X-STREAM-INF tags in a row", masterPlaylist("#EXT-X-STREAM-INF:BANDWIDTH=1", ...variant("master_360p.m3u8")), 4],
    ["no variant at all", masterPlaylist("#EXT-X-INDEPENDENT-SEGMENTS"), null],
  ])("refuses %s", (_label, text, line) => {
    expect(problemOf(() => list(text))).toStrictEqual({ reason: "bad_structure", line });
  });

  it("allows comments and blank lines between an EXT-X-STREAM-INF and its URI line", () => {
    const text = masterPlaylist("#EXT-X-STREAM-INF:BANDWIDTH=1", "# note", "", "master_360p.m3u8");
    expect(listRenditionPlaylists(text, RENDER_PREFIX)).toHaveLength(1);
  });

  it.each([
    ["a refused tag before a refused URI", masterPlaylist("#EXT-X-SESSION-KEY:METHOD=NONE", ...variant("../x.m3u8")), "bad_tag", 3],
    ["a refused URI before a refused tag", masterPlaylist(...variant("../x.m3u8"), "#EXT-X-SESSION-KEY:METHOD=NONE"), "dot_dot", 4],
    ["a line out of order before a malformed tag", masterPlaylist("a.m3u8", "#EXT-X-MEDIA:TYPE=AUDIO,,"), "bad_structure", 3],
  ])("reports the first line it refuses: %s", (_label, text, reason, line) => {
    expect(problemOf(() => list(text))).toStrictEqual({ reason, line });
  });

  // A 1 MiB master can hold about a million lines, so the walk must stay linear in them.
  it("walks a master of 200,000 lines in well under two seconds", () => {
    const text = masterPlaylist(...variant("master_360p.m3u8")).replace("#EXT-X-VERSION:3\n", `#EXT-X-VERSION:3\n${"\n".repeat(200_000)}`);
    const start = performance.now();
    expect(listRenditionPlaylists(text, RENDER_PREFIX)).toHaveLength(1);
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it("refuses a master that is not text, or a prefix that is not a render's", () => {
    expect(refusesField(() => listRenditionPlaylists(loose<string>(undefined), RENDER_PREFIX), "master")).toBe(true);
    expect(refusesField(() => listRenditionPlaylists(readPlaylist("master.m3u8"), HLS_PREFIX), "renderPrefix")).toBe(true);
  });
});

describe("rewriteMasterPlaylist", () => {
  it("points each rendition at the app's route and leaves every other line unchanged", () => {
    expect(rewriteMasterPlaylist(readPlaylist("master.m3u8"), RENDER_PREFIX, playlistUrl)).toBe(FIXTURE_MASTER_OUT);
  });

  it("gives playlistUrl each URI as the master writes it, once each, in order", () => {
    const seen: string[] = [];
    rewriteMasterPlaylist(readPlaylist("master.m3u8"), RENDER_PREFIX, (uri) => {
      seen.push(uri);
      return playlistUrl(uri);
    });
    expect(seen).toStrictEqual([...RENDITIONS]);
  });

  it("reads CRLF input, and input with no final line end, and always writes LF", () => {
    const text = readPlaylist("master.m3u8");
    expect(rewriteMasterPlaylist(toCrlf(text), RENDER_PREFIX, playlistUrl)).toBe(FIXTURE_MASTER_OUT);
    expect(rewriteMasterPlaylist(text.trimEnd(), RENDER_PREFIX, playlistUrl)).toBe(FIXTURE_MASTER_OUT);
  });

  it("rewrites the URI attribute of EXT-X-MEDIA and EXT-X-I-FRAME-STREAM-INF in place", () => {
    expect(rewriteMasterPlaylist(masterWithExtras(), RENDER_PREFIX, playlistUrl)).toBe(masterPlaylist(
      `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="English",DEFAULT=YES,URI="${PLAY}audio_en.m3u8"`,
      CAPTIONS,
      ...variant(`${PLAY}master_360p.m3u8`),
      `#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=86000,CODECS="avc1.64001e",URI="${PLAY}master_360p_iframe.m3u8"`,
    ));
  });

  it("checks the whole master before building any URL", () => {
    const seen: string[] = [];
    const text = masterPlaylist(...variant("master_360p.m3u8"), ...variant("../x.m3u8"));
    const build = (uri: string): string => {
      seen.push(uri);
      return playlistUrl(uri);
    };
    expect(problemOf(() => rewriteMasterPlaylist(text, RENDER_PREFIX, build))).toStrictEqual({ reason: "dot_dot", line: 6 });
    expect(seen).toStrictEqual([]);
  });

  it.each([
    ["holds a line end", `${PLAY}x\n#EXT-X-ENDLIST`],
    ["holds a space", `${PLAY}x y`],
    ["holds a double quote", `${PLAY}x"`],
    ["starts with #", "#EXT-X-ENDLIST"],
    ["is empty", ""],
    ["is not a string", 42],
  ])("refuses a playlistUrl result that %s", (_label, url) => {
    const text = readPlaylist("master.m3u8");
    expect(refusesField(() => rewriteMasterPlaylist(text, RENDER_PREFIX, () => loose<string>(url)), "playlistUrl")).toBe(true);
  });

  it("refuses a playlistUrl that is not a function, and the arguments listRenditionPlaylists refuses", () => {
    const text = readPlaylist("master.m3u8");
    expect(refusesField(() => rewriteMasterPlaylist(text, RENDER_PREFIX, loose(PLAY)), "playlistUrl")).toBe(true);
    expect(refusesField(() => rewriteMasterPlaylist(loose(null), RENDER_PREFIX, playlistUrl), "master")).toBe(true);
    expect(refusesField(() => rewriteMasterPlaylist(text, `${RENDER_PREFIX}x/`, playlistUrl), "renderPrefix")).toBe(true);
  });
});

// Every place a playlist can name a URI, with the line that names it.
const CONTEXTS = [
  ["a variant line", (uri: string) => masterPlaylist(...variant(uri)), "master", 4],
  ["an EXT-X-MEDIA URI", (uri: string) => masterPlaylist(`#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="A",URI="${uri}"`, ...variant("a.m3u8")), "master", 3],
  ["an I-frame playlist URI", (uri: string) => masterPlaylist(...variant("a.m3u8"), `#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=1,URI="${uri}"`), "master", 5],
  ["a segment line", (uri: string) => mediaPlaylist(segment(uri)), "media", 8],
  ["an EXT-X-MAP URI", (uri: string) => mediaPlaylist([`#EXT-X-MAP:URI="${uri}"`, ...segment("a.ts")]), "media", 7],
] as const;

const rewrite = (kind: "master" | "media", text: string) => async (): Promise<unknown> =>
  kind === "master" ? rewriteMasterPlaylist(text, RENDER_PREFIX, playlistUrl) : rewriteMediaPlaylist(text, RENDER_PREFIX, presign, KEY_URL);

const check = (kind: "master" | "media", text: string) => (): unknown =>
  kind === "master" ? listRenditionPlaylists(text, RENDER_PREFIX) : listSegmentKeys(text, RENDER_PREFIX);

describe.each(CONTEXTS)("a URI in %s", (_label, build, kind, line) => {
  it("is accepted when it is a plain file name", async () => {
    await expect(rewrite(kind, build("a.m3u8"))()).resolves.toContain(kind === "master" ? `${PLAY}a.m3u8` : `/${HLS_PREFIX}a.m3u8`);
  });

  it.each(REFUSED_URIS)("is refused by the rewriter and at ingest when it is %s (%s)", async (uri, reason) => {
    await expect(rejectionProblem(rewrite(kind, build(uri)))).resolves.toStrictEqual({ reason, line });
    expect(problemOf(check(kind, build(uri)))).toStrictEqual({ reason, line });
  });

  it("is never named in the error message, nor are the folder and ids", () => {
    for (const [uri] of REFUSED_URIS) {
      const error = thrownBy(check(kind, build(uri)));
      expect(error).toBeInstanceOf(PlaylistError);
      const message = (error as Error).message;
      for (const value of [uri, HLS_PREFIX, ASSET_ID, RENDER_ID]) expect(message).not.toContain(value);
    }
  });
});

describe("URI attributes the rewriters do not check", () => {
  it.each([
    ["an EXT-X-MEDIA with a second URI attribute", masterPlaylist(`${AUDIO},X-ASSET-URI="https://evil.example/x"`, ...variant("a.m3u8")), "master", 3],
    ["an I-frame tag with a second URI attribute", masterPlaylist(...variant("a.m3u8"), `${IFRAME},SERVER-URI="https://evil.example/x"`), "master", 5],
    ["an EXT-X-STREAM-INF with a URI attribute", masterPlaylist('#EXT-X-STREAM-INF:BANDWIDTH=1,URI="https://evil.example/x.m3u8"', "a.m3u8"), "master", 3],
    ["an EXT-X-START with a URI attribute", masterPlaylist('#EXT-X-START:TIME-OFFSET=0,URI="https://evil.example/x"', ...variant("a.m3u8")), "master", 3],
    ["an EXT-X-MAP with a second URI attribute", mediaPlaylist(['#EXT-X-MAP:URI="init.mp4",X-URI="https://evil.example/x"', ...segment("a.ts")]), "media", 7],
    ["an EXTINF title holding uri=", mediaPlaylist(["#EXTINF:6.00000,uri=https://evil.example/x", "a.ts"]), "media", 7],
  ] as const)("refuses %s", async (_label, text, kind, line) => {
    await expect(rejectionProblem(rewrite(kind, text))).resolves.toStrictEqual({ reason: "unchecked_uri", line });
  });

  it.each([
    ["an unquoted EXT-X-MEDIA URI", masterPlaylist('#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="A",URI=audio.m3u8', ...variant("a.m3u8")), "master", 3],
    ["an I-frame tag with no URI", masterPlaylist(...variant("a.m3u8"), "#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=1"), "master", 5],
    ["a malformed EXT-X-MEDIA", masterPlaylist("#EXT-X-MEDIA:TYPE=AUDIO,,", ...variant("a.m3u8")), "master", 3],
    ["an EXT-X-MAP with no attributes", mediaPlaylist(["#EXT-X-MAP", ...segment("a.ts")]), "media", 7],
    ["an EXT-X-MAP with no URI", mediaPlaylist(["#EXT-X-MAP:BYTERANGE=720@0", ...segment("a.ts")]), "media", 7],
  ] as const)("refuses %s", async (_label, text, kind, line) => {
    await expect(rejectionProblem(rewrite(kind, text))).resolves.toStrictEqual({ reason: "bad_attributes", line });
  });
});

// hls.js finds master tags anywhere in the text, not only at the start of a line. A # inside a
// comment, a tag's value or an attribute value could give the player a tag the walk refuses: an
// audio rendition at any URL, a steering server or a session key (review finding SEC-2).
describe("a # inside a master playlist's line", () => {
  const AUDIO_VARIANT = ['#EXT-X-STREAM-INF:BANDWIDTH=936800,RESOLUTION=640x360,AUDIO="g"', "master_360p.m3u8"];
  const HIDDEN: readonly (readonly [string, readonly string[]])[] = [
    ["a comment holding an EXT-X-MEDIA", [
      '# #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="g",NAME="x",DEFAULT=YES,AUTOSELECT=YES,URI="https://evil.example/a.m3u8"', ...AUDIO_VARIANT,
    ]],
    ["a comment holding a quoted steering server", [
      '# #EXT-X-CONTENT-STEERING:SERVER-URI="https://evil.example/steer.json"', ...variant("master_360p.m3u8"),
    ]],
    ["a comment holding an unquoted same-origin steering server", [
      "# #EXT-X-CONTENT-STEERING:SERVER-URI=/api/same-origin/steer", ...variant("master_360p.m3u8"),
    ]],
    ["a comment holding a session key", ['##EXT-X-SESSION-KEY:METHOD=AES-128,URI="https://evil.example/k"', ...variant("master_360p.m3u8")]],
    ["an EXT-X-MEDIA NAME holding a steering server", [
      '#EXT-X-MEDIA:TYPE=CLOSED-CAPTIONS,GROUP-ID="cc",NAME="#EXT-X-CONTENT-STEERING:SERVER-URI=https://evil.example/steer.json,X=1",INSTREAM-ID="CC1"',
      ...variant("master_360p.m3u8"),
    ]],
    ["an I-frame NAME holding an EXT-X-MEDIA", [
      '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=1,URI="master_iframe.m3u8",NAME="#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=g,NAME=x,DEFAULT=YES,URI=https://evil.example/a.m3u8,X=1"',
      ...AUDIO_VARIANT,
    ]],
    ["an EXT-X-STREAM-INF value holding an EXT-X-MEDIA", ['#EXT-X-STREAM-INF:BANDWIDTH=936800,NAME="#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=g,NAME=x"', "master_360p.m3u8"]],
  ];

  it.each(HIDDEN)("refuses %s, in the rewriter and at ingest", (_label, lines) => {
    const text = masterPlaylist(...lines);
    expect(problemOf(() => rewriteMasterPlaylist(text, RENDER_PREFIX, playlistUrl))).toStrictEqual({ reason: "inner_hash", line: 3 });
    expect(problemOf(() => list(text))).toStrictEqual({ reason: "inner_hash", line: 3 });
  });

  it("never names the hidden tag or its URL in the error message", () => {
    for (const [, lines] of HIDDEN) {
      const error = thrownBy(() => list(masterPlaylist(...lines)));
      expect(error).toBeInstanceOf(PlaylistError);
      expect((error as Error).message).toMatch(/^playlist line 3: /);
      expect((error as Error).message).not.toMatch(/evil|same-origin|EXT-X-(MEDIA|CONTENT-STEERING|SESSION-KEY)/);
    }
  });
});

describe("playlist text", () => {
  it.each([
    ["master", readPlaylist("master.m3u8")],
    ["media", readPlaylist("master_720p.m3u8")],
  ] as const)("is held to the text rules in a %s playlist", async (kind, text) => {
    const withTab = text.replace("#EXT-X-VERSION:3", `#EXT-X-VERSION:3${String.fromCharCode(9)}`);
    await expect(rejectionProblem(rewrite(kind, withTab))).resolves.toStrictEqual({ reason: "not_text", line: 2 });
    await expect(rejectionProblem(rewrite(kind, text.slice(1)))).resolves.toStrictEqual({ reason: "no_header", line: 1 });
  });

  it("refuses a media playlist that is not text", async () => {
    expect(await rejectsField(() => rewriteMediaPlaylist(loose(42), RENDER_PREFIX, presign, KEY_URL), "media")).toBe(true);
    expect(refusesField(() => listSegmentKeys(loose([]), RENDER_PREFIX), "media")).toBe(true);
  });
});

import {
  PlaylistError,
  classifyLine,
  keyForUri,
  parseAttributes,
  playlistLines,
  quotedText,
  renderFolder,
} from "@/lib/media/playlist-syntax";
import { loose, thrownBy } from "./fixtures/errors";
import {
  ASSET_ID,
  HLS_PREFIX,
  OTHER_RENDER_ID,
  REFUSED_URIS,
  RENDER_ID,
  RENDER_PREFIX,
  problemOf,
} from "./fixtures/hls-playlists";
import { refusesField } from "./fixtures/s3";

const char = (code: number): string => String.fromCodePoint(code);

describe("PlaylistError", () => {
  it("names the line and the rule it broke", () => {
    const error = new PlaylistError("dot_dot", 7);
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("PlaylistError");
    expect(error.reason).toBe("dot_dot");
    expect(error.line).toBe(7);
    expect(error.message).toMatch(/^playlist line 7: a URI must not /);
  });

  it("leaves the line out when the problem is the whole playlist", () => {
    const error = new PlaylistError("key_count", null);
    expect(error.line).toBeNull();
    expect(error.message).toMatch(/^playlist: a media playlist must have exactly one EXT-X-KEY/);
  });

  it("has a fixed message for a # inside a line", () => {
    expect(new PlaylistError("inner_hash", 3).message).toMatch(/^playlist line 3: a # may only start a line/);
  });
});

describe("playlistLines", () => {
  const LF = "#EXTM3U\n#EXT-X-VERSION:3\nmaster_1080p.m3u8\n";

  it("splits on LF and CRLF alike and drops the empty line after the last line end", () => {
    expect(playlistLines(LF)).toStrictEqual(["#EXTM3U", "#EXT-X-VERSION:3", "master_1080p.m3u8"]);
    expect(playlistLines(LF.split("\n").join("\r\n"))).toStrictEqual(playlistLines(LF));
    expect(playlistLines("#EXTM3U\r\n#EXT-X-VERSION:3\nmaster_1080p.m3u8")).toStrictEqual(playlistLines(LF));
  });

  it("keeps blank lines inside the playlist and returns a frozen list", () => {
    const lines = playlistLines("#EXTM3U\n\n#EXT-X-VERSION:3\n\n");
    expect(lines).toStrictEqual(["#EXTM3U", "", "#EXT-X-VERSION:3", ""]);
    expect(Object.isFrozen(lines)).toBe(true);
  });

  // Players and URL parsers end lines or drop characters at more than LF, so any of these
  // could hide a URI from the checks.
  it.each([
    ["a lone CR", 13],
    ["a tab", 9],
    ["NUL", 0],
    ["a vertical tab", 11],
    ["a form feed", 12],
    ["DEL", 127],
    ["U+0085", 0x85],
    ["a no-break space", 0xa0],
    ["U+2028", 0x2028],
    ["U+2029", 0x2029],
    ["a byte order mark", 0xfeff],
  ])("refuses %s, naming its line", (_label, code) => {
    const text = `#EXTM3U\n#EXT-X-VERSION:3\nmaster${char(code)}1080p.m3u8\n`;
    expect(problemOf(() => playlistLines(text))).toStrictEqual({ reason: "not_text", line: 3 });
  });

  it("refuses a byte order mark before the header", () => {
    expect(problemOf(() => playlistLines(`${char(0xfeff)}#EXTM3U\n`))).toStrictEqual({ reason: "not_text", line: 1 });
  });

  it("takes up to 1 MiB of text and refuses more before reading its lines", () => {
    const filler = (length: number): string => `#EXTM3U\n${"#".repeat(length - 8)}`;
    expect(playlistLines(filler(1_048_576))).toHaveLength(2);
    expect(problemOf(() => playlistLines(`${filler(1_048_577)}${char(0)}`))).toStrictEqual({ reason: "too_long", line: null });
  });

  it.each([
    ["a playlist with no header", "#EXT-X-VERSION:3\n"],
    ["an empty text", ""],
    ["a lowercase header", "#extm3u\n"],
    ["a header with a trailing space", "#EXTM3U \n"],
    ["a blank line before the header", "\n#EXTM3U\n"],
  ])("refuses %s", (_label, text) => {
    expect(problemOf(() => playlistLines(text))).toStrictEqual({ reason: "no_header", line: 1 });
  });
});

describe("classifyLine", () => {
  it("reads a tag's name and value", () => {
    expect(classifyLine("#EXTINF:6.00000,", 4)).toStrictEqual({
      kind: "tag", line: 4, text: "#EXTINF:6.00000,", name: "EXTINF", value: "6.00000,",
    });
    expect(classifyLine("#EXT-X-ENDLIST", 9)).toStrictEqual({
      kind: "tag", line: 9, text: "#EXT-X-ENDLIST", name: "EXT-X-ENDLIST", value: undefined,
    });
  });

  it("passes comments and blank lines through as other lines", () => {
    expect(classifyLine("# written by hand", 2)).toStrictEqual({ kind: "other", line: 2, text: "# written by hand" });
    expect(classifyLine("#EX", 2)).toStrictEqual({ kind: "other", line: 2, text: "#EX" });
    expect(classifyLine("", 3)).toStrictEqual({ kind: "other", line: 3, text: "" });
  });

  // hls.js finds master tags anywhere in the text, so a comment may not hold a second # (review finding SEC-2).
  it.each(["# #EXT-X-MEDIA:TYPE=AUDIO", "##EXT-X-SESSION-KEY:METHOD=AES-128", "#EX#T-X-KEY:METHOD=NONE", "# see #2"])(
    "refuses the comment %p, which holds a second #",
    (text) => {
      expect(problemOf(() => classifyLine(text, 4))).toStrictEqual({ reason: "inner_hash", line: 4 });
    },
  );

  it("treats every other line as a URI line, even one that looks like a tag after a space", () => {
    expect(classifyLine("master_1080p.m3u8", 5)).toStrictEqual({ kind: "uri", line: 5, text: "master_1080p.m3u8" });
    expect(classifyLine(" #EXT-X-ENDLIST", 5)).toStrictEqual({ kind: "uri", line: 5, text: " #EXT-X-ENDLIST" });
  });

  // A player may read #ext-x-key or #Ext-X-Key as the tag, so a tag must be spelled exactly.
  it.each([
    "#ext-x-key:METHOD=NONE",
    "#Ext-X-Key:METHOD=NONE",
    "#EXT-x-KEY:METHOD=NONE",
    "#EXTinf:6,",
    "#EXT-X-KEY METHOD=NONE",
    "#EXT_X_KEY:METHOD=NONE",
  ])("refuses the tag spelling %s", (text) => {
    expect(problemOf(() => classifyLine(text, 6))).toStrictEqual({ reason: "bad_tag", line: 6 });
  });
});

describe("parseAttributes", () => {
  it("reads names and values in order, keeping quotes and the commas inside them", () => {
    expect(parseAttributes('BANDWIDTH=936800,CODECS="avc1.64001e,mp4a.40.2",RESOLUTION=640x360')).toStrictEqual([
      { name: "BANDWIDTH", value: "936800" },
      { name: "CODECS", value: '"avc1.64001e,mp4a.40.2"' },
      { name: "RESOLUTION", value: "640x360" },
    ]);
  });

  it("returns a frozen list of frozen attributes, and allows an empty quoted string", () => {
    const attributes = parseAttributes('NAME="",DEFAULT=YES');
    expect(attributes).toStrictEqual([{ name: "NAME", value: '""' }, { name: "DEFAULT", value: "YES" }]);
    expect(Object.isFrozen(attributes)).toBe(true);
    expect(attributes?.every((attribute) => Object.isFrozen(attribute))).toBe(true);
  });

  it.each([
    ["an empty list", ""],
    ["a trailing comma", "METHOD=AES-128,"],
    ["a leading comma", ",METHOD=AES-128"],
    ["two commas in a row", "METHOD=AES-128,,IV=0x1"],
    ["a space after a comma", 'METHOD=AES-128, URI="x"'],
    ["a space before =", "METHOD =AES-128"],
    ["a lowercase name", "method=AES-128"],
    ["a name with no =", "METHOD"],
    ["an empty value", "METHOD="],
    ["a space in a plain value", "METHOD=AES 128"],
    ["an unclosed quote", 'URI="x.m3u8'],
    ["text after a closing quote", 'URI="x"y,METHOD=AES-128'],
    ["a quote inside a plain value", 'URI=x"y"'],
    ["the same name twice", 'URI="a.m3u8",URI="b.m3u8"'],
    ["a name repeated after a thousand others", [...Array.from({ length: 1_000 }, (_, index) => `A${index}=1`), "A0=2"].join(",")],
  ])("refuses %s", (_label, list) => {
    expect(parseAttributes(list)).toBeNull();
  });

  // A playlist may hold a 1 MiB line, and checking each name against every earlier one takes
  // seconds on a long list of distinct names, so the check must take linear time.
  it("reads a list of 50,000 distinct names in well under a second", () => {
    const list = Array.from({ length: 50_000 }, (_, index) => `A${index}=1`).join(",");
    const started = performance.now();
    const attributes = parseAttributes(list);
    const elapsed = performance.now() - started;
    expect(attributes).toHaveLength(50_000);
    expect(elapsed).toBeLessThan(1_000);
  });
});

describe("quotedText", () => {
  it("returns the text inside a quoted value", () => {
    expect(quotedText('"master_720p.m3u8"')).toBe("master_720p.m3u8");
    expect(quotedText('""')).toBe("");
  });

  it.each(["AES-128", '"', 'a"', '"a'])("returns undefined for %s, which is not a quoted string", (value) => {
    expect(quotedText(value)).toBeUndefined();
  });
});

describe("renderFolder", () => {
  it("reads a render's prefix into the render folder, its HLS folder and the render id", () => {
    const folder = renderFolder(RENDER_PREFIX);
    expect(folder).toStrictEqual({ renderPrefix: RENDER_PREFIX, hlsPrefix: HLS_PREFIX, renderId: RENDER_ID });
    expect(Object.isFrozen(folder)).toBe(true);
  });

  it("accepts production's empty key prefix", () => {
    const prefix = `assets/${ASSET_ID}/renders/${RENDER_ID}/`;
    expect(renderFolder(prefix).hlsPrefix).toBe(`${prefix}hls/`);
  });

  it.each([
    ["no trailing slash", RENDER_PREFIX.slice(0, -1)],
    ["the HLS folder", HLS_PREFIX],
    ["the asset's folder", `dev-test/assets/${ASSET_ID}/`],
    ["an uppercase render id", `dev-test/assets/${ASSET_ID}/renders/${RENDER_ID.toUpperCase()}/`],
    ["an asset id that is not a UUID", `dev-test/assets/not-a-uuid/renders/${RENDER_ID}/`],
    ["a key prefix the settings refuse", `Dev/assets/${ASSET_ID}/renders/${RENDER_ID}/`],
    ["a key prefix of two folders", `dev/test/assets/${ASSET_ID}/renders/${RENDER_ID}/`],
    ["a leading slash", `/${RENDER_PREFIX}`],
    ["a climb", `../${RENDER_PREFIX}`],
    ["an empty string", ""],
  ])("refuses %s", (_label, prefix) => {
    expect(refusesField(() => renderFolder(prefix), "renderPrefix")).toBe(true);
  });

  it.each([undefined, null, 42, {}])("refuses %p", (value) => {
    expect(refusesField(() => renderFolder(loose<string>(value)), "renderPrefix")).toBe(true);
  });
});

describe("keyForUri", () => {
  const folder = () => renderFolder(RENDER_PREFIX);

  it.each(["master_1080p_00001.ts", "master_1080p.m3u8", "a", "A-1_b.TS", "x".repeat(255)])(
    "returns the key of %s in the render's HLS folder",
    (uri) => {
      expect(keyForUri(folder(), uri, 8)).toBe(`${HLS_PREFIX}${uri}`);
    },
  );

  it.each(REFUSED_URIS)("refuses %s with %s", (uri, reason) => {
    expect(problemOf(() => keyForUri(folder(), uri, 8))).toStrictEqual({ reason, line: 8 });
  });

  // Kept apart from REFUSED_URIS: an empty line in a playlist is a blank line, never a URI.
  it.each([
    ["", "bad_uri"],
    ["x".repeat(256), "bad_uri"],
    [".x.ts", "bad_uri"],
    ["-x.ts", "bad_uri"],
    ["_x.ts", "bad_uri"],
    ["a:b", "absolute_uri"],
  ])("refuses %p with %s", (uri, reason) => {
    expect(problemOf(() => keyForUri(folder(), uri, 3))).toStrictEqual({ reason, line: 3 });
  });

  it("never puts the URI, the folder or an id in its message", () => {
    const messages = REFUSED_URIS.map(([uri]) => {
      const error = thrownBy(() => keyForUri(folder(), uri, 8));
      return { uri, message: error instanceof Error ? error.message : "" };
    });
    for (const { uri, message } of messages) {
      expect(message).toMatch(/^playlist line 8: /);
      for (const value of [uri, HLS_PREFIX, ASSET_ID, RENDER_ID, "dev-test"]) expect(message).not.toContain(value);
    }
  });
});

// playlists.ts checks its own arguments first; these checks hold any other caller of the helpers.
describe("the helpers' arguments", () => {
  const folder = () => renderFolder(RENDER_PREFIX);

  it.each([
    ["an unknown name", "nope"],
    ["a name every object inherits", "toString"],
    ["a number", 42],
    ["nothing", undefined],
  ])("PlaylistError refuses %s as the reason", (_label, reason) => {
    expect(refusesField(() => new PlaylistError(loose(reason), 1), "reason")).toBe(true);
  });

  it.each([0, -1, 1.5, "3", Number.NaN, undefined])("PlaylistError refuses the line %p", (line) => {
    expect(refusesField(() => new PlaylistError("dot_dot", loose(line)), "line")).toBe(true);
  });

  it.each([42, null, undefined, {}])("playlistLines refuses the text %p", (text) => {
    expect(refusesField(() => playlistLines(loose(text)), "text")).toBe(true);
  });

  it.each([42, null, undefined])("classifyLine refuses the text %p", (text) => {
    expect(refusesField(() => classifyLine(loose(text), 1), "text")).toBe(true);
  });

  it.each([0, -1, 1.5, "3", undefined])("classifyLine refuses the line %p", (line) => {
    expect(refusesField(() => classifyLine("#EXTM3U", loose(line)), "line")).toBe(true);
  });

  it.each([42, null, undefined])("parseAttributes refuses the list %p", (list) => {
    expect(refusesField(() => parseAttributes(loose(list)), "list")).toBe(true);
  });

  it.each([42, null, {}])("quotedText refuses the value %p", (value) => {
    expect(refusesField(() => quotedText(loose(value)), "value")).toBe(true);
  });

  it.each([
    ["nothing", undefined],
    ["null", null],
    ["the prefix itself", RENDER_PREFIX],
    ["an empty object", {}],
    ["a folder widened to the key prefix", { renderPrefix: "dev-test/", hlsPrefix: "dev-test/", renderId: RENDER_ID }],
    ["a folder whose HLS folder is moved", { ...renderFolder(RENDER_PREFIX), hlsPrefix: `${RENDER_PREFIX}other/` }],
    ["a folder with another render's id", { ...renderFolder(RENDER_PREFIX), renderId: OTHER_RENDER_ID }],
  ])("keyForUri refuses %s as the folder", (_label, value) => {
    expect(refusesField(() => keyForUri(loose(value), "a.ts", 1), "folder")).toBe(true);
  });

  it.each([42, null, undefined])("keyForUri refuses the uri %p", (uri) => {
    expect(refusesField(() => keyForUri(folder(), loose(uri), 1), "uri")).toBe(true);
  });

  it.each([0, 2.5, "8", undefined])("keyForUri refuses the line %p", (line) => {
    expect(refusesField(() => keyForUri(folder(), "a.ts", loose(line)), "line")).toBe(true);
  });

  it("accepts a copy of a folder that renderFolder returned", () => {
    expect(keyForUri({ ...folder() }, "a.ts", 1)).toBe(`${HLS_PREFIX}a.ts`);
  });
});

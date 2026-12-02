import { createCipheriv } from "node:crypto";
import { PlaylistError } from "@/lib/media/playlist-syntax";
import {
  allowsOrigin,
  captureProblem,
  checkSegment,
  firstSegment,
  keyLineCount,
  listsName,
  looksLikeTs,
  placeholderKeyLines,
  sequenceIv,
} from "../../smoke/smoke-hls";
import { SmokeFailure } from "../../smoke/smoke-report";
import { loose, thrownBy } from "./fixtures/errors";
import {
  type FixtureName,
  HLS_PREFIX,
  KEY_LINE,
  masterPlaylist,
  mediaPlaylist,
  OTHER_RENDER_ID,
  PLACEHOLDER,
  playlist,
  readPlaylist,
  RENDER_PREFIX,
  RENDITIONS,
  segment,
  toCrlf,
  variant,
} from "./fixtures/hls-playlists";
import { PACKET, packetOf, PAT_SECTION, tsPackets } from "./fixtures/ts-packets";

// The smoke run's checks on a render's HLS output (plan task 1.13, steps 5 to 7): key lines,
// the first segment and the IV a player would use for it, whether the render's content key
// decrypts that segment, and the CORS headers S3 sends back.

const KEY = Buffer.from("00112233445566778899aabbccddeeff", "hex");
const IV_HEX = "0123456789abcdef0123456789abcdef";

/** AES-128-CBC with PKCS#7 padding, as HLS AES-128 encrypts a whole segment. */
const encrypt = (plain: Uint8Array, key: Uint8Array, iv: Uint8Array): Buffer => {
  const cipher = createCipheriv("aes-128-cbc", key, iv);
  return Buffer.concat([cipher.update(plain), cipher.final()]);
};

const withIv = (iv: string): string => `${KEY_LINE},IV=0x${iv}`;
const ivOf = (sequence: number): string => sequence.toString(16).padStart(32, "0");

describe("keyLineCount and placeholderKeyLines", () => {
  it("count the one key line of a MediaConvert-shaped playlist", () => {
    const media = readPlaylist("master_360p.m3u8");
    expect(keyLineCount(media)).toBe(1);
    expect(placeholderKeyLines(media, PLACEHOLDER)).toBe(1);
  });

  it("count a key line per segment, as an IV that follows the segment number could give", () => {
    const media = mediaPlaylist([...segment("a_00001.ts"), withIv(ivOf(2)), ...segment("a_00002.ts")], [withIv(ivOf(1))]);
    expect(keyLineCount(media)).toBe(2);
    expect(keyLineCount(toCrlf(media))).toBe(2);
    expect(placeholderKeyLines(media, PLACEHOLDER)).toBe(2);
  });

  it("count no key line in a playlist without one", () => {
    expect(keyLineCount(mediaPlaylist(segment("a_00001.ts"), []))).toBe(0);
  });

  it("do not count a key line that names another render's placeholder", () => {
    const other = `#EXT-X-KEY:METHOD=AES-128,URI="https://keys.alma41.invalid/${OTHER_RENDER_ID}"`;
    expect(placeholderKeyLines(mediaPlaylist(segment("a_00001.ts"), [other]), PLACEHOLDER)).toBe(0);
  });
});

describe("sequenceIv", () => {
  it("writes a media sequence number as 16 bytes, big-endian, as RFC 8216 5.2 says", () => {
    expect(sequenceIv(1).toString("hex")).toBe(ivOf(1));
    expect(sequenceIv(2 ** 40 + 5).toString("hex")).toBe(ivOf(2 ** 40 + 5));
    expect(sequenceIv(0)).toHaveLength(16);
  });

  it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1])("refuses %p", (sequence) => {
    expect(thrownBy(() => sequenceIv(sequence))).toBeInstanceOf(SmokeFailure);
  });
});

describe("firstSegment", () => {
  it("gives the first segment's key and the IV from its media sequence number", () => {
    const first = firstSegment(readPlaylist("master_360p.m3u8"), RENDER_PREFIX);
    expect(first).toEqual({ key: `${HLS_PREFIX}master_360p_00001.ts`, iv: sequenceIv(1), ivFromPlaylist: false });
  });

  it("takes the IV of the key line when it has one", () => {
    const first = firstSegment(mediaPlaylist(segment("a_00001.ts"), [withIv(IV_HEX.toUpperCase())]), RENDER_PREFIX);
    expect(first.iv.toString("hex")).toBe(IV_HEX);
    expect(first.ivFromPlaylist).toBe(true);
  });

  it("takes the last key line before the segment", () => {
    const media = mediaPlaylist([...segment("a_00001.ts"), withIv(ivOf(9)), ...segment("a_00002.ts")], [withIv(ivOf(7))]);
    expect(firstSegment(media, RENDER_PREFIX).iv.toString("hex")).toBe(ivOf(7));
    const reset = mediaPlaylist(segment("a_00001.ts"), [withIv(ivOf(7)), KEY_LINE]);
    expect(firstSegment(reset, RENDER_PREFIX)).toMatchObject({ iv: sequenceIv(1), ivFromPlaylist: false });
  });

  it("counts from 0 without EXT-X-MEDIA-SEQUENCE", () => {
    const media = playlist("#EXTM3U", "#EXT-X-TARGETDURATION:6", KEY_LINE, ...segment("a_00001.ts"), "#EXT-X-ENDLIST");
    expect(firstSegment(media, RENDER_PREFIX).iv).toEqual(sequenceIv(0));
  });

  it("checks the segment's URI as the rewriters do", () => {
    const error = thrownBy(() => firstSegment(mediaPlaylist(segment("../../../x.ts")), RENDER_PREFIX));
    expect(error).toBeInstanceOf(PlaylistError);
    expect((error as PlaylistError).reason).toBe("outside_render");
  });

  it.each([
    ["no segment", playlist("#EXTM3U", KEY_LINE, "#EXT-X-ENDLIST")],
    ["a media sequence that is not a whole number", playlist("#EXTM3U", "#EXT-X-MEDIA-SEQUENCE:x", ...segment("a.ts"))],
    ["an IV that is not 32 hex digits", mediaPlaylist(segment("a.ts"), [withIv("0123")])],
    ["a key line whose attributes do not parse", mediaPlaylist(segment("a.ts"), ["#EXT-X-KEY:METHOD=AES-128,,URI=x"])],
  ])("refuses a playlist with %s", (_label, media) => {
    expect(thrownBy(() => firstSegment(media, RENDER_PREFIX))).toBeInstanceOf(SmokeFailure);
  });

  // classifyLine gives a tag with no colon no value at all, and an empty list does not parse.
  it("refuses a bare key line with no attribute list", () => {
    const error = thrownBy(() => firstSegment(mediaPlaylist(segment("a.ts"), ["#EXT-X-KEY"]), RENDER_PREFIX));
    expect(error).toBeInstanceOf(SmokeFailure);
    expect((error as SmokeFailure).message).toBe("an EXT-X-KEY line has an attribute list that does not parse");
  });
});

describe("looksLikeTs", () => {
  it("is true when packets start with the sync byte at 0, 188 and 376", () => {
    expect(looksLikeTs(tsPackets())).toBe(true);
  });

  it("is false for other bytes or too few of them", () => {
    expect(looksLikeTs(Buffer.alloc(8 * PACKET, 0x47).fill(0, PACKET, PACKET + 1))).toBe(false);
    expect(looksLikeTs(tsPackets().subarray(0, 2 * PACKET))).toBe(false);
  });
});

describe("checkSegment", () => {
  const iv = Buffer.from(IV_HEX, "hex");

  it("passes a segment the render's key and IV decrypt to TS packets that start with a whole PAT", () => {
    expect(checkSegment(encrypt(tsPackets(), KEY, iv), KEY, iv))
      .toEqual({ encrypted: true, keyWorks: true, ivWorks: true, padded: true, firstPacket: "pat" });
  });

  it("tells a wrong IV from a wrong key: CBC garbles only the first block", () => {
    const segmentBytes = encrypt(tsPackets(), KEY, iv);
    expect(checkSegment(segmentBytes, KEY, sequenceIv(1)))
      .toEqual({ encrypted: true, keyWorks: true, ivWorks: false, padded: true, firstPacket: "garbled" });
    const wrongKey = Buffer.from("ffeeddccbbaa99887766554433221100", "hex");
    expect(checkSegment(segmentBytes, wrongKey, iv)).toMatchObject({ encrypted: true, keyWorks: false, ivWorks: false });
  });

  // The likeliest real mismatch: MediaConvert's IV follows the segment number, so one counted
  // from another start changes only the last bytes of the first block and leaves the sync byte.
  it.each([
    [2, 1],
    [0, 1],
    [256, 255],
  ])("finds an IV off by a segment number: encrypted with %i, decrypted with %i", (used, told) => {
    expect(checkSegment(encrypt(tsPackets(), KEY, sequenceIv(used)), KEY, sequenceIv(told)))
      .toEqual({ encrypted: true, keyWorks: true, ivWorks: false, padded: true, firstPacket: "bad-pat" });
  });

  it("reads a PAT after an adaptation field and a pointer field", () => {
    const first = packetOf(`474000300100020000${PAT_SECTION}`);
    expect(checkSegment(encrypt(tsPackets(8, first), KEY, iv), KEY, iv)).toMatchObject({ ivWorks: true, firstPacket: "pat" });
  });

  it.each([
    ["another PID", "4741001000"],
    ["PID 0 without the start of a table", `4700001000${PAT_SECTION}`],
    ["PID 0 without a payload", "47400020b7"],
  ])("cannot check the IV past the sync byte when the first packet has %s", (_label, hex) => {
    expect(checkSegment(encrypt(tsPackets(8, packetOf(hex)), KEY, iv), KEY, iv))
      .toEqual({ encrypted: true, keyWorks: true, ivWorks: false, padded: true, firstPacket: "not-pat" });
  });

  it.each([
    ["a CRC that does not hold", "4740001000" + "00b00d0001c100000002f0002ab104b2"],
    ["a table that is not a PAT", "4740001000" + "02b00d0001c100000001f0002ab104b2"],
    ["a section longer than the packet", "4740001000" + "00bfff0001c100000001f0002ab104b2"],
    ["a section too short for a CRC", "4740001000" + "00b0050001c100000001f0002ab104b2"],
    ["an adaptation field that fills the packet", "47400030b7"],
    ["a pointer field past the packet", "47400010b6"],
  ])("finds a PAT with %s", (_label, hex) => {
    expect(checkSegment(encrypt(tsPackets(8, packetOf(hex)), KEY, iv), KEY, iv)).toMatchObject({ ivWorks: false, firstPacket: "bad-pat" });
  });

  it("finds padding that is not PKCS#7", () => {
    const cipher = createCipheriv("aes-128-cbc", KEY, iv).setAutoPadding(false);
    const unpadded = Buffer.concat([cipher.update(Buffer.concat([tsPackets(), Buffer.alloc(16, 0x00)])), cipher.final()]);
    expect(checkSegment(unpadded, KEY, iv)).toMatchObject({ keyWorks: true, padded: false });
  });

  it.each([
    ["a plain TS segment", tsPackets()],
    ["a length that is not whole AES blocks", Buffer.alloc(8 * PACKET + 1, 0x22)],
    ["no bytes", Buffer.alloc(0)],
  ])("finds %s not encrypted", (_label, bytes) => {
    expect(checkSegment(bytes, KEY, iv)).toEqual({ encrypted: false, keyWorks: false, ivWorks: false, padded: false, firstPacket: null });
  });

  it("refuses a key or IV that is not 16 bytes", () => {
    expect(thrownBy(() => checkSegment(encrypt(tsPackets(), KEY, iv), KEY.subarray(0, 8), iv))).toBeInstanceOf(SmokeFailure);
    expect(thrownBy(() => checkSegment(encrypt(tsPackets(), KEY, iv), KEY, iv.subarray(0, 8)))).toBeInstanceOf(SmokeFailure);
  });
});

// The repo is public, so a captured playlist is saved only when no line holds what a playlist
// must never carry there. The fixtures' masters put the URI on line 4 and media playlists the
// first segment's URI on line 8, after the key line on line 6.
describe("captureProblem", () => {
  const OTHER_KEY_LINE = `#EXT-X-KEY:METHOD=AES-128,URI="https://keys.alma41.invalid/${OTHER_RENDER_ID}"`;
  const FIXTURES: readonly FixtureName[] = ["master.m3u8", ...RENDITIONS];

  it.each(FIXTURES)("passes %s, with LF and with CRLF line ends", (name) => {
    expect(captureProblem(readPlaylist(name), PLACEHOLDER)).toBeNull();
    expect(captureProblem(toCrlf(readPlaylist(name)), PLACEHOLDER)).toBeNull();
  });

  it("passes the render's own key placeholder, which is the one URL a playlist may name", () => {
    expect(captureProblem(mediaPlaylist(segment("a_00001.ts"), [`${KEY_LINE},IV=0x${"0".repeat(32)}`]), PLACEHOLDER)).toBeNull();
  });

  it.each([
    ["another render's key placeholder", mediaPlaylist(segment("a_00001.ts"), [OTHER_KEY_LINE]), "url", 6],
    ["an absolute URL", masterPlaylist(...variant("https://evil.example/x.m3u8")), "url", 4],
    ["a protocol-relative URL", masterPlaylist(...variant("//evil.example/x.m3u8")), "url", 4],
    ["an S3 URL", mediaPlaylist(segment("s3://test-delivery/x.ts")), "url", 8],
    ["the placeholder with a host after it", mediaPlaylist(segment("a.ts"), [`${KEY_LINE.slice(0, -1)}//evil.example/"`]), "url", 6],
    ["a presigned query", mediaPlaylist(segment("x.ts?X-Amz-Credential=TESTACCESSKEYID")), "x_amz", 8],
    ["a presigned URL, named by its signature first", mediaPlaylist(segment("https://test-delivery.s3.amazonaws.com/x.ts?x-amz-signature=0")), "x_amz", 8],
    ["a path from the bucket's root", mediaPlaylist(segment("/dev-test/assets/x.ts")), "rooted", 8],
    ["a tab", playlist("#EXTM3U", "#EXT-X-VERSION:3\t"), "not_text", 2],
    ["a carriage return inside a line", playlist("#EXTM3U", "#EXT-X-VERSION:3\r#EXT-X-INDEPENDENT-SEGMENTS"), "not_text", 2],
    ["a character outside ASCII", playlist("#EXTM3U", '#EXT-X-SESSION-DATA:DATA-ID="x",VALUE="café"'), "not_text", 2],
    ["a byte order mark", "﻿#EXTM3U\n", "not_text", 1],
    ["a character no text decoder could read", playlist("#EXTM3U", "#EXT-X-VERSION:�"), "not_text", 2],
  ])("refuses a playlist with %s, and names its line", (_label, text, problem, line) => {
    expect(captureProblem(text, PLACEHOLDER)).toEqual({ problem, line });
  });

  it("names the first line that breaks a rule, and the first rule it breaks", () => {
    const media = mediaPlaylist([...segment("/x.ts"), ...segment("https://evil.example/y.ts?X-Amz-Date=1")]);
    expect(captureProblem(media, PLACEHOLDER)).toEqual({ problem: "rooted", line: 8 });
    expect(captureProblem(playlist("#EXTM3U", "https://evil.example/é"), PLACEHOLDER)).toEqual({ problem: "not_text", line: 2 });
  });

  it("returns a frozen refusal", () => {
    expect(Object.isFrozen(captureProblem(masterPlaylist(...variant("/x.m3u8")), PLACEHOLDER))).toBe(true);
  });

  it.each([
    ["a text that is not a string", loose<string>(Buffer.from("#EXTM3U\n")), PLACEHOLDER],
    ["an empty placeholder", "#EXTM3U\n", ""],
    ["a placeholder that is not a string", "#EXTM3U\n", loose<string>(null)],
  ])("refuses %s", (_label, text, placeholder) => {
    expect(thrownBy(() => captureProblem(text, placeholder))).toBeInstanceOf(SmokeFailure);
  });
});

describe("allowsOrigin and listsName", () => {
  const ORIGIN = "http://localhost:3000";

  it("allow the origin itself or *", () => {
    expect(allowsOrigin(new Headers({ "Access-Control-Allow-Origin": ORIGIN }), ORIGIN)).toBe(true);
    expect(allowsOrigin(new Headers({ "access-control-allow-origin": "*" }), ORIGIN)).toBe(true);
  });

  it("refuse another origin, or none", () => {
    expect(allowsOrigin(new Headers({ "access-control-allow-origin": "http://localhost:5000" }), ORIGIN)).toBe(false);
    expect(allowsOrigin(new Headers(), ORIGIN)).toBe(false);
  });

  it("find a name in a comma-separated header in any case", () => {
    const headers = new Headers({ "access-control-expose-headers": "Content-Length, ETag", "access-control-allow-methods": "PUT" });
    expect(listsName(headers, "access-control-expose-headers", "etag")).toBe(true);
    expect(listsName(headers, "access-control-allow-methods", "PUT")).toBe(true);
    expect(listsName(headers, "access-control-allow-methods", "GET")).toBe(false);
    expect(listsName(headers, "access-control-allow-headers", "content-type")).toBe(false);
  });
});

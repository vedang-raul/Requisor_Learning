import { join } from "node:path";
import { runMediaSmoke } from "../../smoke/smoke-flow";
import { sequenceIv } from "../../smoke/smoke-hls";
import { SMOKE_ORIGIN } from "../../smoke/smoke-http";
import { CAPTURE_FILES, captureTarget } from "../../smoke/smoke-outputs";
import { checkLabel, SmokeFailure } from "../../smoke/smoke-report";
import { loose, thrownBy } from "./fixtures/errors";
import {
  ASSET_ID,
  HLS_PREFIX,
  KEY_LINE,
  masterPlaylist,
  mediaPlaylist,
  OTHER_RENDER_ID,
  readPlaylist,
  RENDER_ID,
  segment,
  variant,
} from "./fixtures/hls-playlists";
import { isolateAwsEnvironment } from "./fixtures/s3";
import { packetOf, patPacket } from "./fixtures/ts-packets";
import {
  CAPTURED_NAMES,
  corsHeaders,
  DELIVERY_HOST,
  encryptSegment,
  leaksIn,
  okPut,
  ORIGINALS_HOST,
  PASSING_CHECKS,
  renderObject,
  type Routes,
  s3ErrorBody,
  type SavedCapture,
  SECRET_MESSAGE,
  smokeFakes,
  type SmokeSetup,
  SOURCE_KEY,
  tsSegment,
} from "./fixtures/smoke";

// Steps 5 to 7 of the smoke run (plan task 1.13): the capture and checks of the render's
// playlists, one decrypted segment and CORS on both buckets. A failed check here does not stop
// the run, so each case shows what one paid run would report. Steps 1 to 4 run against the
// stand-ins as in smoke-flow.test.ts.

isolateAwsEnvironment();

const MASTER = `${HLS_PREFIX}master.m3u8`;
const RENDITION_PLAYLIST = /^master_\d+p\.m3u8$/;
const ok = (body: string, origin: string | null): Response => new Response(body, { status: 200, headers: corsHeaders(origin) });
const refused = (code: string, status: number): Response => new Response(s3ErrorBody(code), { status });

/** Serves these media playlists for every rendition and the fixtures for everything else. */
const renditions = (media: (name: string) => string, segmentBytes?: Uint8Array): Partial<Routes> => ({
  object: (key, origin) => {
    const name = key.slice(HLS_PREFIX.length);
    return RENDITION_PLAYLIST.test(name) ? ok(media(name.replace(".m3u8", "")), origin) : renderObject(key, origin, segmentBytes);
  },
});

/** Serves `reply` for one key and the fixtures for everything else. */
const replacing = (target: string, reply: (origin: string | null) => Response): Partial<Routes> => ({
  object: (key, origin) => (key === target ? reply(origin) : renderObject(key, origin)),
});

async function run(routes: Partial<Routes>, setup: SmokeSetup = {}) {
  const fakes = smokeFakes({ ...setup, routes });
  const result = await runMediaSmoke(fakes.deps);
  return { fakes, result, labels: result.checks.map(checkLabel) };
}

const IDS_JSON = `{\n  "assetId": "${ASSET_ID}",\n  "renderId": "${RENDER_ID}"\n}\n`;
/** What the saver was handed, as [render id, name, text], in order. */
const savedFiles = (saved: readonly SavedCapture[]) => saved.map(({ renderId, name, text }) => [renderId, name, text]);
/** The files a run saves when the render's objects are the fixtures, with this master text. */
const fixtureFiles = (master = readPlaylist("master.m3u8"), skip: readonly string[] = []) => [
  [RENDER_ID, "ids.json", IDS_JSON],
  ...CAPTURED_NAMES.filter((name) => !skip.includes(name))
    .map((name) => [RENDER_ID, name, name === "master.m3u8" ? master : readPlaylist(name)]),
];

describe("steps 5 to 7 when the render is as expected", () => {
  it("pass every check, in order", async () => {
    const { result, labels } = await run({});
    expect(labels).toEqual(PASSING_CHECKS);
    expect(result.failed).toEqual([]);
  });

  it("save the render's ids and the raw text of every playlist lecture-v1 writes, into the render's own folder", async () => {
    const { fakes } = await run({});
    expect(savedFiles(fakes.saved)).toEqual(fixtureFiles());
  });

  it("read each playlist once, for the capture and the checks, and one segment, then check CORS on both buckets", async () => {
    const { fakes } = await run({});
    const reads = fakes.web.calls.filter(({ method }) => method !== "PUT");
    expect(reads.map(({ method, host, key }) => [method, host, key])).toEqual([
      ["GET", DELIVERY_HOST, MASTER],
      ["GET", DELIVERY_HOST, `${HLS_PREFIX}master_1080p.m3u8`],
      ["GET", DELIVERY_HOST, `${HLS_PREFIX}master_720p.m3u8`],
      ["GET", DELIVERY_HOST, `${HLS_PREFIX}master_360p.m3u8`],
      ["GET", DELIVERY_HOST, `${HLS_PREFIX}master_1080p_00001.ts`],
      ["GET", DELIVERY_HOST, MASTER],
      ["OPTIONS", ORIGINALS_HOST, SOURCE_KEY],
    ]);
    expect(reads.slice(0, 6).every(({ query }) => query.get("X-Amz-Expires") === "60")).toBe(true);
    expect(reads.slice(0, 5).every(({ headers }) => headers.get("origin") === null)).toBe(true);
    expect(reads[5].headers.get("origin")).toBe(SMOKE_ORIGIN);
    const preflight = reads[6].headers;
    expect([preflight.get("origin"), preflight.get("access-control-request-method"), preflight.get("access-control-request-headers")])
      .toEqual([SMOKE_ORIGIN, "PUT", "content-type"]);
    expect(reads[6].query.get("partNumber")).toBe("1");
    // The preflight's part URL signs its length too (K5e), as every live part URL does.
    expect(reads[6].query.get("X-Amz-SignedHeaders")).toBe("content-length;host");
  });
});

describe("step 5, the playlists", () => {
  const ivLine = (n: number): string => `0123456789abcdef0123456789abcd${n.toString(16).padStart(2, "0")}`;
  const keyedSegments = (name: string): string =>
    mediaPlaylist([1, 2, 3].flatMap((n) => [`${KEY_LINE},IV=0x${ivLine(n)}`, ...segment(`${name}_0000${n}.ts`)]), []);

  it("finds a key line per segment, which the rewriters refuse, and decrypts with the IV in the first one", async () => {
    const { result, labels } = await run(renditions(keyedSegments, encryptSegment(tsSegment(), Buffer.from(ivLine(1), "hex"))));
    expect(result.failed).toEqual([1, 2, 3].flatMap((n) => [
      `5 rendition ${n} has exactly one key line (found 3)`,
      `5 rendition ${n} passes the ingest check (PlaylistError key_count at line 9)`,
    ]));
    expect(labels).toContain("5 rendition 1's key lines name the placeholder");
    expect(labels).toContain("6 the IV in the key line fits");
  });

  it("finds a playlist without a key line", async () => {
    const { result } = await run(renditions((name) => mediaPlaylist(segment(`${name}_00001.ts`), [])));
    expect(result.failed).toEqual([1, 2, 3].flatMap((n) => [
      `5 rendition ${n} has exactly one key line (found 0)`,
      `5 rendition ${n}'s key lines name the placeholder`,
      `5 rendition ${n} passes the ingest check (PlaylistError key_count in the whole playlist)`,
    ]));
  });

  it("finds a key line that names another render's placeholder, without printing or saving it", async () => {
    const other = `#EXT-X-KEY:METHOD=AES-128,URI="https://keys.alma41.invalid/${OTHER_RENDER_ID}"`;
    const { fakes, result } = await run(renditions((name) => mediaPlaylist(segment(`${name}_00001.ts`), [other])));
    expect(result.failed).toEqual([
      ...CAPTURED_NAMES.slice(1).map((name) => `5 ${name} is saved (refused: url at line 6)`),
      ...[1, 2, 3].flatMap((n) => [
        `5 rendition ${n}'s key lines name the placeholder`,
        `5 rendition ${n} passes the ingest check (PlaylistError key_uri at line 6)`,
      ]),
    ]);
    expect(fakes.saved.map(({ name }) => name)).toEqual(["ids.json", "master.m3u8"]);
    expect(leaksIn(fakes.lines)).toEqual([]);
    expect(fakes.lines.join("\n")).not.toContain(OTHER_RENDER_ID);
  });

  // TQ-1: the one paid run must keep the real text even when the rewriters refuse it, so the
  // line its PlaylistError names can be read in the saved file.
  it("saves the raw text of every playlist when the rewriters refuse the master, before any check parses it", async () => {
    const master = masterPlaylist('#EXT-X-SESSION-DATA:DATA-ID="com.example.title",VALUE="Lecture"', ...variant("master_1080p.m3u8"));
    const { fakes, result } = await run(replacing(MASTER, (origin) => ok(master, origin)));
    expect(result.failed).toEqual([
      "5 read playlists ran to the end (PlaylistError bad_tag at line 3)",
      "6 fetch a segment ran to the end (step 5 read no media playlist)",
    ]);
    expect(savedFiles(fakes.saved)).toEqual(fixtureFiles(master));
  });

  it("refuses to save a playlist that carries a presigned query, names its line, and still checks it", async () => {
    const signed = (name: string): string => mediaPlaylist(segment(`${name}_00001.ts?X-Amz-Credential=TESTACCESSKEYID`));
    const { fakes, result } = await run(renditions(signed));
    expect(result.failed).toEqual([
      ...CAPTURED_NAMES.slice(1).map((name) => `5 ${name} is saved (refused: x_amz at line 8)`),
      ...[1, 2, 3].map((n) => `5 rendition ${n} passes the ingest check (PlaylistError query_or_fragment at line 8)`),
      "6 fetch a segment ran to the end (PlaylistError query_or_fragment at line 8)",
    ]);
    expect(fakes.saved.map(({ name }) => name)).toEqual(["ids.json", "master.m3u8"]);
    expect(leaksIn(fakes.lines)).toEqual([]);
  });

  it("reports a saver that fails by the error's name and code alone, and still checks every playlist", async () => {
    const exists = Object.assign(new Error(`EEXIST: file already exists, open '/Users/someone/${SECRET_MESSAGE}'`), { code: "EEXIST" });
    const { fakes, result } = await run({}, { saveCapture: () => { throw exists; } });
    expect(result.failed).toEqual([
      "5 the render's ids are saved (not written: Error, EEXIST)",
      ...CAPTURED_NAMES.map((name) => `5 ${name} is saved (not written: Error, EEXIST)`),
    ]);
    expect(leaksIn(fakes.lines)).toEqual([]);
  });

  it("reports a playlist GET that throws by the error's name and code alone", async () => {
    const reset = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(SECRET_MESSAGE), { code: "ECONNRESET" }) });
    const { fakes, result } = await run(replacing(`${HLS_PREFIX}master_360p.m3u8`, () => { throw reset; }));
    expect(result.failed).toEqual([
      "5 master_360p.m3u8 is saved (not read: TypeError, ECONNRESET)",
      "5 read playlists ran to the end (TypeError, ECONNRESET)",
      "6 fetch a segment ran to the end (step 5 read no media playlist)",
    ]);
    expect(savedFiles(fakes.saved)).toEqual(fixtureFiles(undefined, ["master_360p.m3u8"]));
    expect(leaksIn(fakes.lines)).toEqual([]);
  });

  it("reads only the renditions the master names, and says how many it found", async () => {
    const { result, labels } = await run(replacing(MASTER, (origin) => ok(masterPlaylist(...variant("master_360p.m3u8")), origin)));
    expect(result.failed).toEqual(["5 the master names three renditions (found 1)"]);
    expect(labels.filter((label) => label.startsWith("5 rendition"))).toHaveLength(3);
    expect(labels).toContain("6 the render's content key decrypts it");
  });

  it("stops step 5 and 6 at a master the rewriters refuse, saves the rest, and still checks CORS", async () => {
    const evil = masterPlaylist(...variant("https://evil.example/x.m3u8"));
    const { fakes, result, labels } = await run(replacing(MASTER, (origin) => ok(evil, origin)));
    expect(result.failed).toEqual([
      "5 master.m3u8 is saved (refused: url at line 4)",
      "5 read playlists ran to the end (PlaylistError absolute_uri at line 4)",
      "6 fetch a segment ran to the end (step 5 read no media playlist)",
    ]);
    expect(fakes.saved.map(({ name }) => name)).toEqual(["ids.json", ...CAPTURED_NAMES.slice(1)]);
    expect(labels.filter((label) => label.startsWith("7 "))).toEqual(PASSING_CHECKS.filter((label) => label.startsWith("7 ")));
    expect(leaksIn(fakes.lines)).toEqual([]);
  });

  it("names a refused master GET by its status and S3's code alone", async () => {
    const { fakes, result } = await run(replacing(MASTER, () => refused("AccessDenied", 403)));
    expect(result.failed).toEqual([
      "5 master.m3u8 is saved (not read: HTTP 403, AccessDenied)",
      "5 read playlists ran to the end (the master playlist GET: HTTP 403, AccessDenied)",
      "6 fetch a segment ran to the end (step 5 read no media playlist)",
      "7 a delivery GET from the app's origin returns 200 (HTTP 403)",
      "7 the delivery bucket allows the app's origin",
    ]);
    expect(leaksIn(fakes.lines)).toEqual([]);
  });

  it("names the rendition whose GET fails, and saves the others", async () => {
    const { fakes, result } = await run(replacing(`${HLS_PREFIX}master_720p.m3u8`, () => refused("NoSuchKey", 404)));
    expect(result.failed).toEqual([
      "5 master_720p.m3u8 is saved (not read: HTTP 404, NoSuchKey)",
      "5 read playlists ran to the end (rendition 2's playlist GET: HTTP 404, NoSuchKey)",
      "6 fetch a segment ran to the end (step 5 read no media playlist)",
    ]);
    expect(savedFiles(fakes.saved)).toEqual(fixtureFiles(undefined, ["master_720p.m3u8"]));
  });
});

describe("step 6, one segment", () => {
  // The fixtures' playlists start at media sequence 1, so a player would decrypt with sequenceIv(1).
  it.each([
    ["an IV off by one segment number", sequenceIv(2), patPacket(), "the first packet is a PAT whose CRC fails"],
    ["an IV that garbles the sync byte", Buffer.from("80000000000000000000000000000001", "hex"), patPacket(), "the first packet has no sync byte"],
    ["a first packet that is not a PAT", sequenceIv(1), packetOf("4741001000"), "the first packet is not a PAT, so the IV could not be checked"],
  ])("tells a wrong IV from a wrong key, and says what the first packet showed: %s", async (_label, iv, first, finding) => {
    const { result } = await run(renditions((name) => mediaPlaylist(segment(`${name}_00001.ts`)), encryptSegment(tsSegment(16, first), iv)));
    expect(result.failed).toEqual([`6 the IV from the media sequence number fits (${finding})`]);
  });

  it("finds a segment that is not encrypted", async () => {
    const { result } = await run(renditions((name) => mediaPlaylist(segment(`${name}_00001.ts`)), tsSegment()));
    expect(result.failed).toEqual([
      "6 the segment is encrypted",
      "6 the render's content key decrypts it",
      "6 the IV from the media sequence number fits",
      "6 the decrypted segment ends in PKCS#7 padding",
    ]);
  });

  it("names a refused segment GET by its status and S3's code alone", async () => {
    const { fakes, result } = await run(replacing(`${HLS_PREFIX}master_1080p_00001.ts`, () => refused("AccessDenied", 403)));
    expect(result.failed).toEqual(["6 fetch a segment ran to the end (the segment GET: HTTP 403, AccessDenied)"]);
    expect(leaksIn(fakes.lines)).toEqual([]);
  });
});

describe("step 7, CORS", () => {
  it("finds both buckets refusing the app's origin, and keeps going to the end", async () => {
    const { fakes, result } = await run({
      put: (partNumber) => okPut(partNumber, null),
      preflight: () => new Response(s3ErrorBody("AccessForbidden", "CORSResponse: This CORS request is not allowed."), { status: 403 }),
      object: (key) => renderObject(key, null),
    });
    expect(result.failed).toEqual([
      "7 the delivery bucket allows the app's origin",
      "7 the originals preflight for PUT returns 200 (HTTP 403)",
      "7 the originals preflight allows the app's origin",
      "7 the originals preflight allows PUT",
      "7 the originals preflight allows the content-type header",
      "7 the part PUT replies expose ETag to the app's origin",
    ]);
    expect(fakes.lines[fakes.lines.length - 1]).toBe("done: 27 checks, 6 failed");
  });

  it("checks the content-type header on its own", async () => {
    const { result } = await run({
      preflight: (headers) => new Response(null, {
        status: 200,
        headers: corsHeaders(headers.get("origin"), { "access-control-allow-methods": "GET, PUT" }),
      }),
    });
    expect(result.failed).toEqual(["7 the originals preflight allows the content-type header"]);
  });
});

describe("captureTarget, where the smoke test's saver writes", () => {
  const FOLDER = join("/", "repo", "captured");
  const NAME_RULE = "a capture's name must be one of the files step 5 saves";
  const ID_RULE = "a capture's render id must be a lowercase UUID";
  const FOLDER_RULE = "the captures folder must be a path";

  it("puts each file step 5 saves in its render's own folder", () => {
    expect(CAPTURE_FILES).toEqual(["ids.json", ...CAPTURED_NAMES]);
    expect(CAPTURE_FILES.map((name) => captureTarget(FOLDER, RENDER_ID, name)))
      .toEqual(CAPTURE_FILES.map((name) => ({ folder: join(FOLDER, RENDER_ID), file: join(FOLDER, RENDER_ID, name) })));
    expect(Object.isFrozen(captureTarget(FOLDER, RENDER_ID, "ids.json"))).toBe(true);
  });

  it.each([
    ["an id in capitals", FOLDER, RENDER_ID.toUpperCase(), "master.m3u8", ID_RULE],
    ["a path for an id", FOLDER, `../${RENDER_ID}`, "master.m3u8", ID_RULE],
    ["no id", FOLDER, "", "master.m3u8", ID_RULE],
    ["an id that is not text", FOLDER, loose<string>(42), "master.m3u8", ID_RULE],
    ["a name step 5 does not save", FOLDER, RENDER_ID, "evil.m3u8", NAME_RULE],
    ["a path for a name", FOLDER, RENDER_ID, "../master.m3u8", NAME_RULE],
    ["a name in a folder", FOLDER, RENDER_ID, "hls/master.m3u8", NAME_RULE],
    ["a name that is not text", FOLDER, RENDER_ID, loose<string>(null), NAME_RULE],
    ["no folder", "", RENDER_ID, "master.m3u8", FOLDER_RULE],
    ["a folder that is not text", loose<string>(7), RENDER_ID, "master.m3u8", FOLDER_RULE],
  ])("refuses %s, without naming it", (_label, folder, renderId, name, rule) => {
    const error = thrownBy(() => captureTarget(folder, renderId, name));
    expect(error).toBeInstanceOf(SmokeFailure);
    expect((error as Error).message).toBe(rule);
  });
});

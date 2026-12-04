// Reading hls.js's error events for the lesson player (plan task 4.2.6, decision D3). The error data
// here is built as hls.js 1.7.4 builds it, at the lines named under node_modules/hls.js/src, and is
// typed from hls.js's own declarations, so npx tsc --noEmit -p . fails if a field or a value used
// here isn't one hls.js has. Jest only transpiles, so tsc is that check. Fields the reader never
// looks at, such as networkDetails, stats and the loader's context, are left out.
import type { ErrorData } from "hls.js";
import { errorForStatus, readHlsError, type FatalHlsError } from "@/lib/player/playback-errors";
import { fakeHls } from "./fixtures/fake-hls";

/** The parts of hls.js's error data these tests build, under hls.js's own field names and values. */
type Emitted = Pick<ErrorData, "fatal" | "error" | "response"> & {
  readonly type: `${ErrorData["type"]}`;
  readonly details: `${ErrorData["details"]}`;
  readonly frag?: Pick<NonNullable<ErrorData["frag"]>, "start" | "duration">;
};

// The error types as the player hands them over; hls-names.test.ts holds the fake to hls.js's own.
const { ErrorTypes } = fakeHls().Hls;
const read = (data: unknown): FatalHlsError | null => readHlsError(data, ErrorTypes);

// Where the player's requests go. hls.js puts the absolute URL in response.url.
const PLAY = "http://localhost:3000/api/media/play/eyJ2IjoxfQ.c2lnbmF0dXJl";
const SEGMENT_URL = "https://delivery.example.test/hls/master_720p_00004.ts";

/** A loader's answer, as hls.js copies it into the error: { url, data: undefined, ...{ code, text } }. */
const answer = (url: string, code: number): NonNullable<ErrorData["response"]> => ({ url, data: undefined, code, text: "" });

// A segment, key or rendition playlist that fails starts non-fatal. hls.js then switches rendition
// or requests it again (after a 4xx, only once no rendition is left), and marks the error fatal
// only when no rendition is left and its retry limit has run out (error-controller.ts:278-353,
// 469-505; base-stream-controller.ts:2183-2240; base-playlist-controller.ts:412-455). It marks the
// object it sent before the player's listener hears it, since hls.js adds the listener that marks
// it in its constructor (hls.ts:354-356). So the builders below make the fatal form, and nonFatal
// makes the form hls.js sends first.

/** A segment request that failed, as fragment-loader.ts:118-131 reports it, with its fragment. */
const segmentError = (code: number, start: number): Emitted => ({
  type: "networkError",
  details: "fragLoadError",
  fatal: true,
  frag: { start, duration: 6 },
  response: answer(SEGMENT_URL, code),
  error: new Error(`HTTP Error ${code} `),
});

/** A key request that failed, as key-loader.ts:288-305 and 358-374 report it, with the fragment it unlocks. */
const keyError = (code: number, start: number): Emitted => ({
  type: "networkError",
  details: "keyLoadError",
  fatal: true,
  frag: { start, duration: 6 },
  response: answer(`${PLAY}/key/`, code),
  error: new Error(`HTTP Error ${code} loading key `),
});

/** A rendition playlist request that failed, as playlist-loader.ts:626-704 reports it: with no fragment. */
const playlistError = (code: number): Emitted => ({
  type: "networkError",
  details: "levelLoadError",
  fatal: true,
  response: answer(`${PLAY}/master_720p.m3u8`, code),
  error: new Error(`A network error (status ${code}) occurred while loading level: 1 id: 0`),
});

/** The master playlist request that failed, fatal at once since there is nothing to switch to (playlist-loader.ts:654-658). */
const manifestError = (code: number): Emitted => ({
  type: "networkError",
  details: "manifestLoadError",
  fatal: true,
  response: answer(`${PLAY}/master.m3u8`, code),
  error: new Error(`A network error (status ${code}) occurred while loading manifest`),
});

const nonFatal = (data: Emitted): Emitted => ({ ...data, fatal: false });

// Requests that timed out carry no response (fragment-loader.ts:147-159, key-loader.ts:307-322,
// playlist-loader.ts:626-704).
const segmentTimeout: Emitted = {
  type: "networkError",
  details: "fragLoadTimeOut",
  fatal: true,
  frag: { start: 54, duration: 6 },
  error: new Error("Timeout after 20000ms"),
};
const keyTimeout: Emitted = {
  type: "networkError",
  details: "keyLoadTimeOut",
  fatal: true,
  frag: { start: 54, duration: 6 },
  error: new Error("key loading timed out"),
};
const manifestTimeout: Emitted = {
  type: "networkError",
  details: "manifestLoadTimeOut",
  fatal: true,
  error: new Error("A network timeout occurred while loading manifest"),
};

/** A segment the browser's buffer wouldn't take, fatal once hls.js's retries ran out (buffer-controller.ts:1050-1085). */
const appendError: Emitted = {
  type: "mediaError",
  details: "bufferAppendError",
  fatal: true,
  frag: { start: 30, duration: 6 },
  error: new Error("The SourceBuffer refused the segment"),
};
/** Codecs the browser can't play: fatal at once, with no fragment (buffer-controller.ts:1856-1862). */
const codecsError: Emitted = {
  type: "mediaError",
  details: "bufferIncompatibleCodecsError",
  fatal: true,
  error: new Error("could not create source buffer for media codec(s)"),
};

// hls.js 1.7.4 sends key-system and other errors fatal, a DRM license server's refusal with its
// HTTP status (eme-controller.ts:786-794, 1661-1677; hls.ts:488-497). It sends a mux error
// non-fatal, with the fragment being remuxed (mp4-remuxer.ts:719-727, 1142-1150;
// transmuxer-interface.ts:55-73), and marks it fatal once no rendition is left to switch to
// (error-controller.ts:244-251, 477-505).
const noKeysError: Emitted = {
  type: "keySystemError",
  details: "keySystemNoKeys",
  fatal: true,
  error: new Error("Unsupported keySystem or supportedConfigurations."),
};
const licenseError: Emitted = {
  type: "keySystemError",
  details: "keySystemLicenseRequestFailed",
  fatal: true,
  response: answer("https://license.example.test/", 401),
  error: new Error("License Request XHR failed (https://license.example.test/). Status: 401 ()"),
};
const attachError: Emitted = {
  type: "otherError",
  details: "attachMediaError",
  fatal: true,
  error: new Error("attachMedia failed: invalid argument (null)"),
};
const muxError: Emitted = {
  type: "muxError",
  details: "remuxAllocError",
  fatal: true,
  frag: { start: 12, duration: 6 },
  error: new Error("fail allocating video mdat 1048576"),
};

describe("readHlsError", () => {
  // D3 acts on fatal errors only: until an error is fatal, hls.js is still switching rendition or
  // retrying, which it does even after a 4xx once no rendition is left.
  it("ignores every non-fatal error, whatever its status", () => {
    const errors = [
      keyError(401, 18),
      segmentError(403, 24),
      playlistError(429),
      segmentError(0, 42),
      playlistError(404),
      keyError(500, 36),
      segmentError(503, 48),
      segmentTimeout,
      appendError,
      muxError,
    ];
    expect(errors.map(nonFatal).map(read)).toEqual(errors.map(() => null));
  });

  // The key route answers 401 when the request has no sign-in (src/app/api/media/play/[token]/key/
  // route.ts:38-39). The key loader passes the status on in response.code, as the other loaders do.
  it("reads a fatal key 401 as refused 401", () => {
    expect(read(keyError(401, 18))).toEqual({ kind: "refused", status: 401, at: 18 });
  });

  it("reads fatal 403 and 429 as refusals", () => {
    expect([segmentError(403, 24), keyError(403, 36), manifestError(403), playlistError(429), keyError(429, 36)].map(read)).toEqual([
      { kind: "refused", status: 403, at: 24 },
      { kind: "refused", status: 403, at: 36 },
      { kind: "refused", status: 403, at: null },
      { kind: "refused", status: 429, at: null },
      { kind: "refused", status: 429, at: 36 },
    ]);
  });

  // A request that got no answer, such as a segment S3 sent back without CORS headers, has status 0
  // (xhr-loader.ts:215-235). D3 handles a 0 after the renewal time like a 403, so it must stay
  // apart from no status at all.
  it("keeps status 0 on a fatal network failure", () => {
    expect([segmentError(0, 42), playlistError(0)].map(read)).toEqual([
      { kind: "failed", status: 0, at: 42 },
      { kind: "failed", status: 0, at: null },
    ]);
  });

  // D4 tells a refusal at the same place from one elsewhere by the start of the fragment refused.
  // The first fragment, whose key and segment a first play asks for, starts at 0, and 0 is a place,
  // not a playlist's null.
  it("carries the refused or failed fragment's start, or null for a playlist error", () => {
    const errors = [
      segmentError(403, 24),
      keyError(403, 36),
      segmentError(503, 48),
      segmentError(403, 0),
      keyError(500, 0),
      playlistError(403),
      manifestError(404),
    ];
    expect(errors.map(read)).toEqual([
      { kind: "refused", status: 403, at: 24 },
      { kind: "refused", status: 403, at: 36 },
      { kind: "failed", status: 503, at: 48 },
      { kind: "refused", status: 403, at: 0 },
      { kind: "failed", status: 500, at: 0 },
      { kind: "refused", status: 403, at: null },
      { kind: "failed", status: 404, at: null },
    ]);
  });

  it("reads a fatal 404, 500 or 503 as failed with that status", () => {
    expect([playlistError(404), keyError(500, 36), segmentError(503, 48)].map(read)).toEqual([
      { kind: "failed", status: 404, at: null },
      { kind: "failed", status: 500, at: 36 },
      { kind: "failed", status: 503, at: 48 },
    ]);
  });

  // Only 401, 403 and 429 refuse (D3), so any other status must read as failed, with the status
  // kept for errorForStatus. That includes a 200: a master playlist answered with something that
  // isn't one comes as a fatal network error carrying that answer (playlist-loader.ts:604-624,
  // xhr-loader.ts:197-201).
  it("reads a fatal network error with any other status as failed with that status", () => {
    const parsingError: Emitted = {
      type: "networkError",
      details: "manifestParsingError",
      fatal: true,
      response: { url: `${PLAY}/master.m3u8`, data: "<!DOCTYPE html>", code: 200 },
      error: new Error("no EXTM3U delimiter"),
    };
    expect([segmentError(400, 60), playlistError(410), keyError(502, 36), parsingError].map(read)).toEqual([
      { kind: "failed", status: 400, at: 60 },
      { kind: "failed", status: 410, at: null },
      { kind: "failed", status: 502, at: 36 },
      { kind: "failed", status: 200, at: null },
    ]);
  });

  it("reads a fatal network error with no response as failed with no status", () => {
    expect([segmentTimeout, keyTimeout, manifestTimeout].map(read)).toEqual([
      { kind: "failed", status: null, at: 54 },
      { kind: "failed", status: null, at: 54 },
      { kind: "failed", status: null, at: null },
    ]);
  });

  // The player recovers from the first fatal media error and gives up on the second (D3), so the
  // reader only names the kind.
  it("reads a fatal media error as media", () => {
    expect([appendError, codecsError].map(read)).toEqual([
      { kind: "media", status: null, at: 30 },
      { kind: "media", status: null, at: null },
    ]);
  });

  // None of these comes from the app's own routes, so even the license server's 401 is no status.
  it("reads other fatal types as failed with no status", () => {
    expect([noKeysError, licenseError, attachError, muxError].map(read)).toEqual([
      { kind: "failed", status: null, at: null },
      { kind: "failed", status: null, at: null },
      { kind: "failed", status: null, at: null },
      { kind: "failed", status: null, at: 12 },
    ]);
  });

  it("returns null for junk input", () => {
    const junk: readonly unknown[] = [
      null,
      undefined,
      0,
      401,
      "",
      "hlsError",
      true,
      [],
      [keyError(401, 18)],
      {},
      { fatal: true },
      { type: "networkError", details: "keyLoadError", response: answer(`${PLAY}/key/`, 401) },
      { ...keyError(401, 18), fatal: "true" },
      { ...keyError(401, 18), type: 401 },
    ];
    expect(junk.map(read)).toEqual(junk.map(() => null));
  });

  // The reader takes hls.js's ErrorTypes as an argument instead of writing the strings itself, so
  // it follows the names of the hls.js it is handed.
  it("tells the error types apart by the names it is given", () => {
    const names = { NETWORK_ERROR: "network", MEDIA_ERROR: "media" };
    const errors = [{ ...keyError(401, 18), type: "network" }, { ...appendError, type: "media" }, keyError(401, 18)];
    expect(errors.map((data) => readHlsError(data, names))).toEqual([
      { kind: "refused", status: 401, at: 18 },
      { kind: "media", status: null, at: 30 },
      { kind: "failed", status: null, at: 18 },
    ]);
  });

  // HTTP statuses are whole numbers from 0 up. Anything else is no status, so the error still stops
  // playback and shows P4 a instead of being ignored.
  it("reads a fatal network error whose status can't be read as failed with no status", () => {
    const responses: readonly unknown[] = [
      null,
      "403",
      { url: SEGMENT_URL },
      { url: SEGMENT_URL, code: "403" },
      { url: SEGMENT_URL, code: 403.5 },
      { url: SEGMENT_URL, code: Number.NaN },
      { url: SEGMENT_URL, code: -1 },
    ];
    const reads = responses.map((response) => read({ ...segmentError(403, 24), response }));
    expect(reads).toEqual(responses.map(() => ({ kind: "failed", status: null, at: 24 })));
  });

  it("gives no fragment start when the fragment's start can't be read", () => {
    const fragments: readonly unknown[] = [null, "24", {}, { start: "24" }, { start: Number.NaN }, { start: Number.POSITIVE_INFINITY }];
    const reads = fragments.map((frag) => read({ ...segmentError(403, 24), frag }));
    expect(reads).toEqual(fragments.map(() => ({ kind: "refused", status: 403, at: null })));
  });
});

describe("errorForStatus", () => {
  // D3: 401 shows P4 d, 429 P4 c and 503 P4 b. Everything else shows P4 a, no status included, and
  // so does a 403 once its one new session is spent.
  it("maps 401 to d, 429 to c, 503 to b and every other status to a", () => {
    const statuses = [401, 429, 503, 0, 200, 400, 403, 404, 500, 502, 504, null];
    expect(statuses.map(errorForStatus)).toEqual(["d", "c", "b", "a", "a", "a", "a", "a", "a", "a", "a", "a"]);
  });
});

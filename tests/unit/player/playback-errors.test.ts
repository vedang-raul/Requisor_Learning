// Reading hls.js's error events for the lesson player (plan task 4.2.6, decision D3). The error data
// here is built as hls.js 1.7.4 builds it, at the lines named under node_modules/hls.js/src, and is
// typed from hls.js's own declarations, so npx tsc --noEmit -p . fails if a field or a value used
// here isn't one hls.js has. Jest only transpiles, so tsc is that check. Fields the reader never
// looks at, such as networkDetails, stats and the loader's context, are left out.
import type { ErrorData, IErrorAction } from "hls.js";
import {
  errorForStatus,
  readHlsError,
  readNonFatalRefusal,
  type FatalHlsError,
  type NonFatalRefusal,
} from "@/lib/player/playback-errors";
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

// Task 4.2.7a (D3, revised 2026-12-03, board D3R). Once hls.js has no rendition left, it retries a
// refused request for 3 to 30 s before the error turns fatal, so the player acts on the non-fatal
// error instead. hls.js's error controller writes its decision into errorAction before the other
// listeners run (error-controller.ts:138-151), and onErrorOut, the last of hls.js's own listeners
// (hls.ts:351-357), settles it. So the player's listener sees resolved true on every non-fatal
// attempt. The numbers are hls.js's NetworkErrorAction and ErrorActionFlags (hls.d.ts:4998-5005,
// 2516-2523): const enums, which isolatedModules can't read as values. Typed as IErrorAction, tsc
// still checks each is a member. retryConfig and retryCount, which the reader never looks at, are
// left out.

/** Error data as the player's listener gets it, errorAction included, and the reason hls.js gives for waiting. */
type Attempt = Emitted & Pick<ErrorData, "errorAction" | "reason">;

/** Still switching: SendAlternateToPenaltyBox (2) to the rendition in nextAutoLevel, with no flags (error-controller.ts:459-467). */
const SWITCHING: IErrorAction = { action: 2, flags: 0, nextAutoLevel: 1, resolved: true };
/**
 * No rendition left: SendAlternateToPenaltyBox (2) with MoveAllAlternatesMatchingHost (1) and no
 * nextAutoLevel (error-controller.ts:469-474), resolved by the retry hls.js schedules
 * (base-stream-controller.ts:2206-2212; base-playlist-controller.ts:417-455).
 */
const NO_RENDITION_LEFT: IErrorAction = { action: 2, flags: 1, resolved: true };
/** A retry in place, as for a 5xx or a timeout: RetryRequest (5), no flags and no nextAutoLevel (error-controller.ts:285-297, 328-340). */
const RETRYING: IErrorAction = { action: 5, flags: 0, resolved: true };

const attempt = (data: Emitted, errorAction: IErrorAction): Attempt => ({ ...data, fatal: false, errorAction });
const readLeft = (data: unknown): NonFatalRefusal | null => readNonFatalRefusal(data, ErrorTypes);

describe("readNonFatalRefusal", () => {
  // Only the key route answers 401; a playlist answers 403 (work/phase4/D3R/hls-retry-check.md).
  it("reads a non-fatal 401, 403 or 429 as refused once hls.js has no rendition left", () => {
    const errors = [keyError(401, 18), segmentError(403, 24), keyError(403, 0), playlistError(403), playlistError(429), segmentError(429, 30)];
    expect(errors.map((data) => readLeft(attempt(data, NO_RENDITION_LEFT)))).toEqual([
      { kind: "refused", status: 401, at: 18 },
      { kind: "refused", status: 403, at: 24 },
      { kind: "refused", status: 403, at: 0 },
      { kind: "refused", status: 403, at: null },
      { kind: "refused", status: 429, at: null },
      { kind: "refused", status: 429, at: 30 },
    ]);
  });

  // The switch heals a segment missing from one rendition, so the player waits for it. Rendition 0
  // counts as one left, though 0 is falsy.
  it("ignores a non-fatal refusal while hls.js still has a rendition to switch to", () => {
    const toFirst: IErrorAction = { ...SWITCHING, nextAutoLevel: 0 };
    const errors = [keyError(401, 18), segmentError(403, 24), playlistError(429), segmentError(0, 42)];
    const attempts = [SWITCHING, toFirst].flatMap((action) => errors.map((data) => attempt(data, action)));
    expect(attempts.map(readLeft)).toEqual(attempts.map(() => null));
  });

  // stopLoad aborts the loads in flight, and each still sends a non-fatal ERROR, with details
  // "aborted", no status and no errorAction (fragment-loader.ts:131-145, key-loader.ts:324-338,
  // base-stream-controller.ts:1249-1266). A timeout retried in place has no status either.
  it("ignores a non-fatal error with no status, as after an aborted load", () => {
    const segmentAborted: Emitted = {
      type: "networkError", details: "aborted", fatal: false, frag: { start: 24, duration: 6 }, error: new Error("Aborted"),
    };
    const keyAborted: Emitted = {
      type: "networkError", details: "aborted", fatal: false, frag: { start: 18, duration: 6 }, error: new Error("key loading aborted"),
    };
    const errors: readonly Attempt[] = [
      segmentAborted,
      keyAborted,
      attempt(keyAborted, NO_RENDITION_LEFT),
      attempt(segmentTimeout, RETRYING),
      attempt(keyTimeout, NO_RENDITION_LEFT),
    ];
    expect(errors.map(readLeft)).toEqual(errors.map(() => null));
  });

  // D3: after the renewal time a 0 may be an expired S3 link answered without CORS headers, handled
  // like a 403; before it, a 0 is more likely a blip that hls.js's retries ride out. Only the
  // player's container knows the time, so the reader passes a 0 on as failed.
  it("reads a non-fatal 0 with no rendition left as failed 0, for the caller to weigh", () => {
    const errors = [segmentError(0, 42), keyError(0, 36), playlistError(0)];
    expect(errors.map((data) => readLeft(attempt(data, NO_RENDITION_LEFT)))).toEqual([
      { kind: "failed", status: 0, at: 42 },
      { kind: "failed", status: 0, at: 36 },
      { kind: "failed", status: 0, at: null },
    ]);
  });

  // While the browser is offline, hls.js retries a 0 in place (error-helper.ts:86-97) and waits for
  // the connection, with reason "offline" (base-stream-controller.ts:2206-2218 for segments and
  // keys, base-playlist-controller.ts:436-442 for playlists). Its action then has no nextAutoLevel
  // either, but renditions may be left, and stopLoad would cancel the wait (D3: offline, only the
  // browser's spinner). The reason, not the flags, tells: hls.js forces flags 1 on an audio or
  // subtitle playlist's error even while it waits (error-controller.ts:199-221).
  it("ignores a 0 while hls.js waits for the connection", () => {
    const errors = [segmentError(0, 42), keyError(0, 36), playlistError(0)];
    const attempts = [RETRYING, NO_RENDITION_LEFT].flatMap((action) =>
      errors.map((data): Attempt => ({ ...attempt(data, action), reason: "offline" })));
    expect(attempts.map(readLeft)).toEqual(attempts.map(() => null));
  });

  // hls.js retries a 5xx in place (error-helper.ts:86-92): 6 times for a segment, 8 for a key.
  it("leaves a non-fatal 5xx alone: hls.js keeps retrying", () => {
    const errors = [segmentError(503, 48), keyError(500, 36), playlistError(502)];
    const attempts = [RETRYING, NO_RENDITION_LEFT].flatMap((action) => errors.map((data) => attempt(data, action)));
    expect(attempts.map(readLeft)).toEqual(attempts.map(() => null));
  });

  // Only 401, 403, 429 and 0 count (D3). Any other status, such as a 404 that S3 may send for a
  // missing segment, and any type but network wait for hls.js's fatal error, as before 4.2.7a.
  it("ignores a non-fatal error of any other status or type, even with no rendition left", () => {
    const errors = [segmentError(404, 24), playlistError(410), segmentError(400, 60), appendError, muxError];
    const attempts = errors.map((data) => attempt(data, NO_RENDITION_LEFT));
    expect(attempts.map(readLeft)).toEqual(attempts.map(() => null));
  });

  // As readHlsError does, the reader takes hls.js's ErrorTypes as an argument instead of writing
  // the strings itself, so it follows the names of the hls.js it is handed.
  it("tells a network error by the name it is given", () => {
    const names = { NETWORK_ERROR: "network", MEDIA_ERROR: "media" };
    const refused = attempt(keyError(401, 18), NO_RENDITION_LEFT);
    const errors = [{ ...refused, type: "network" }, refused];
    expect(errors.map((data) => readNonFatalRefusal(data, names))).toEqual([{ kind: "refused", status: 401, at: 18 }, null]);
  });

  // A fatal error is readHlsError's, so no error is read twice. onErrorOut marks only an unresolved
  // action fatal (error-controller.ts:477-490), so a fatal error's action has no resolved.
  it("leaves a fatal error to readHlsError", () => {
    const unresolved: IErrorAction = { action: 2, flags: 1 };
    const errors = [keyError(401, 18), segmentError(0, 42)].map((data): Attempt => ({ ...data, errorAction: unresolved }));
    expect(errors.map(readLeft)).toEqual([null, null]);
    expect(errors.map(read)).toEqual([{ kind: "refused", status: 401, at: 18 }, { kind: "failed", status: 0, at: 42 }]);
  });

  // errorAction is typed by hls.js but not promised, so anything unexpected is no refusal: hls.js
  // goes on as it would have before 4.2.7a, and its fatal error is still read.
  it("returns null for junk input", () => {
    const refused = attempt(segmentError(403, 24), NO_RENDITION_LEFT);
    const junk: readonly unknown[] = [
      null,
      undefined,
      403,
      "hlsError",
      [],
      [refused],
      {},
      { ...refused, fatal: undefined },
      { ...refused, fatal: "false" },
      { ...refused, fatal: 0 },
      { ...refused, type: 403 },
      { ...refused, errorAction: undefined },
      { ...refused, errorAction: null },
      { ...refused, errorAction: "none left" },
      { ...refused, errorAction: 1 },
      { ...refused, errorAction: { nextAutoLevel: null } },
      { ...refused, errorAction: { nextAutoLevel: "1" } },
      { ...refused, response: null },
      { ...refused, response: { url: SEGMENT_URL, code: "403" } },
    ];
    expect(junk.map(readLeft)).toEqual(junk.map(() => null));
  });
});

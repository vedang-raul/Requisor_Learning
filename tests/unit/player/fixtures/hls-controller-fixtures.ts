// The stand-ins and builders the hls.js controller's tests share (plan tasks 4.2.7, 4.2.7a and
// 4.2.12a): hls-controller.test.ts and hls-controller-errors.test.ts. Task 4.2.12c moved them here
// word for word, adding only export, when it split that file under 800 lines. Jest runs in node,
// with no DOM, so the element is a stand-in with listeners, the three fields the controller reads
// and a play() promise, and hls.js is fake-hls.ts's fake, made to reset the element where
// hls.js's detachMedia does. Since the quality core (after the 10 Dec demo) the element also has
// a default speed, which its reset honours, and a document whose window's screen caps Auto
// (hls-controller-quality.test.ts), and speedWrites writes down each speed a controller sets on
// it, and refuseSpeed makes it refuse one, for both controllers' tests. Event and error data are
// typed from hls.js's own declarations, so npx tsc --noEmit -p . fails on a field hls.js doesn't
// have. Builders only: a helper that calls Jest's expect stays in a test file.
import type { ErrorData, FragBufferedData, IErrorAction, MediaEndedData } from "hls.js";
import type { HlsLevel, HlsLibrary } from "@/lib/player/attach-hls";
import { startHlsController, type Carry, type Playback, type PlayerLink, type PlayerReport } from "@/lib/player/hls-controller";
import type { ScreenView } from "@/lib/player/playback-choices";
import { PLAYLIST_SRC, fakeHls, type Fake, type Step } from "./fake-hls";

/** The element events the controller listens to. Typed, so tsc rejects a misspelt one. */
export type MediaEvent = "play" | "playing" | "pause" | "seeking";
export const MEDIA_EVENTS: readonly MediaEvent[] = ["play", "playing", "pause", "seeking"];

export type PlayResult = "resolve" | "reject" | "abort" | "throw";

/** A window as the controller reads it to cap Auto: its screen in CSS pixels and its devicePixelRatio. */
export const windowWith = (width: number, height: number, devicePixelRatio: number): ScreenView =>
  ({ screen: { width, height }, devicePixelRatio });

/**
 * Stands in for the lesson's video element. play() acts as a browser's does: allowed, it unpauses
 * at once; refused by the autoplay rules, it leaves the element paused and rejects with
 * NotAllowedError. "abort" unpauses, then rejects with AbortError, as a pending play() does when
 * the element reloads or pause() comes first. "throw" stands for an element that breaks outright.
 * Its document has the window given, whose screen the controller reads to cap Auto, or none.
 */
export class FakeVideo {
  currentTime = 0;
  paused = true;
  playbackRate = 1;
  /** The speed the browser's load algorithm sets playbackRate back to on every new source. */
  defaultPlaybackRate = 1;
  plays = 0;
  /** The element's document: the window it is shown in, or none, as for a document without one. */
  ownerDocument: { readonly defaultView: ScreenView | null };
  /** Protected, so native-video.ts's stand-in can fire the events Safari's own HLS listens to (task 4.3). */
  protected listeners: ReadonlyArray<readonly [type: string, listener: () => void]> = [];

  constructor(private readonly playResult: PlayResult = "resolve", view: ScreenView | null = null) {
    this.ownerDocument = { defaultView: view };
  }

  addEventListener(type: string, listener: () => void): void {
    this.listeners = [...this.listeners, [type, listener]];
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners = this.listeners.filter(([t, l]) => t !== type || l !== listener);
  }

  play(): Promise<void> {
    this.plays += 1;
    if (this.playResult === "throw") throw new Error("the element broke");
    if (this.playResult === "reject") {
      return Promise.reject(Object.assign(new Error("play() needs a gesture"), { name: "NotAllowedError" }));
    }
    this.paused = false;
    if (this.playResult === "abort") {
      return Promise.reject(Object.assign(new Error("play() was interrupted by a new load"), { name: "AbortError" }));
    }
    return Promise.resolve();
  }

  /**
   * What hls.js's detachMedia does to the element: it takes the source away, so the browser's load
   * algorithm rewinds it to 0, pauses it and sets its speed back to the default, defaultPlaybackRate.
   */
  reset(): void {
    this.currentTime = 0;
    this.paused = true;
    this.playbackRate = this.defaultPlaybackRate;
  }

  /** The event types listened for, in the order they were added. */
  listening(): readonly string[] {
    return this.listeners.map(([type]) => type);
  }

  /** Fires an element event at its listeners, as the browser does. */
  fire(type: MediaEvent): void {
    if (!MEDIA_EVENTS.includes(type)) throw new Error(`these tests fire no element event ${type}`);
    this.listeners.filter(([t]) => t === type).forEach(([, listener]) => listener());
  }

  get element(): HTMLMediaElement {
    return this as unknown as HTMLMediaElement;
  }
}

/** The element's speed, and the default speed the browser's load algorithm sets it back to. */
export type SpeedField = "playbackRate" | "defaultPlaybackRate";

/**
 * Writes down each speed set on the element from now on, as [field, value], in order. The
 * stand-in's own reset is left out: that is the browser's load algorithm setting playbackRate back
 * to the default on a new source, which no controller writes.
 */
export function speedWrites(video: FakeVideo): ReadonlyArray<readonly [field: SpeedField, value: number]> {
  const writes: Array<readonly [field: SpeedField, value: number]> = [];
  let inReset = false;
  const reset = video.reset.bind(video);
  Object.defineProperty(video, "reset", {
    configurable: true,
    value: (): void => {
      inReset = true;
      try {
        reset();
      } finally {
        inReset = false;
      }
    },
  });
  const fields: readonly SpeedField[] = ["playbackRate", "defaultPlaybackRate"];
  fields.forEach((field) => {
    let speed = video[field];
    Object.defineProperty(video, field, {
      configurable: true,
      get: () => speed,
      set: (next: number) => {
        if (!inReset) writes.push([field, next]);
        speed = next;
      },
    });
  });
  return writes;
}

/**
 * Makes one of the element's speed setters throw, as an element refusing a speed might: one it
 * can't play throws NotSupportedError. Reading it still gives the speed it had.
 */
export function refuseSpeed(video: FakeVideo, field: SpeedField): void {
  const speed = video[field];
  Object.defineProperty(video, field, {
    configurable: true,
    get: () => speed,
    set: () => {
      throw new Error("the element refused the speed");
    },
  });
}

/**
 * The fake hls.js, made to reset the element where hls.js 1.7.4 detaches it: destroy() and
 * recoverMediaError() both call detachMedia (src/hls.ts:462-466, 699-715). So a controller that
 * reads the element after either call reads 0, paused and its default speed, as it would in a
 * browser.
 */
export function resetting(Hls: HlsLibrary, video: FakeVideo): HlsLibrary {
  return class extends Hls {
    destroy(): void {
      video.reset();
      super.destroy();
    }

    recoverMediaError(): void {
      video.reset();
      super.recoverMediaError();
    }
  };
}

/** An hls.js event the controller listens to, by its key in hls.js's Events, so tsc rejects a misspelt one. */
export type HlsEvent = keyof HlsLibrary["Events"];

/**
 * Fires an hls.js event on the player the fake made last. The fake's own emit takes any name, so a
 * misspelt one would reach no listener and a test that expects nothing to happen would pass on it.
 * This throws on a name hls.js's Events don't hold instead.
 */
export function emitHls(fake: Fake, name: HlsEvent, data: unknown): void {
  const event: unknown = fake.Hls.Events[name];
  if (typeof event !== "string") throw new Error(`hls.js has no event ${name}`);
  fake.emit(event, data);
}

/** An hls.js whose startLoad throws once it has written the call down. */
export const breakingStartLoad = (Hls: HlsLibrary): HlsLibrary =>
  class extends Hls {
    startLoad(position: number): void {
      super.startLoad(position);
      throw new Error("startLoad failed");
    }
  };

export type Settings = {
  readonly resume?: "start" | "carry";
  readonly carry?: Carry | null;
  readonly supported?: boolean;
  readonly play?: PlayResult;
  readonly report?: (report: PlayerReport, from: Playback) => void;
  /** Changes the fake hls.js further, after it is made to reset the element. */
  readonly extend?: (Hls: HlsLibrary) => HlsLibrary;
  /** The link's answer to whether the renewal is due or the session has expired (4.2.7a); not due unless given. */
  readonly renewalDue?: () => boolean;
  /** The window the element is shown in, whose screen the controller reads to cap Auto; none unless given. */
  readonly screen?: ScreenView;
  /** What the fake hls.js's bandwidthEstimate answers until it is set: NaN unless given. */
  readonly estimate?: number;
};

/** Starts a controller on a fresh fake hls.js and element, with a link that writes down every report, and gives back the playback it started with. */
export function setup({
  resume = "start", carry = null, supported = true, play = "resolve", report, extend, renewalDue, screen, estimate,
}: Settings = {}) {
  const fake = fakeHls({ supported, estimate });
  const video = new FakeVideo(play, screen ?? null);
  const reports: PlayerReport[] = [];
  const link: PlayerLink = { carry, media: null, report: report ?? ((sent) => { reports.push(sent); }), renewalDue: renewalDue ?? (() => false) };
  const Hls = resetting(fake.Hls, video);
  const playback: Playback = { src: PLAYLIST_SRC, resume };
  const cleanup = startHlsController({ Hls: extend === undefined ? Hls : extend(Hls), media: video.element, playback, link });
  const fire = (name: HlsEvent, data: unknown): void => emitHls(fake, name, data);
  return { fake, steps: fake.steps, video, link, reports, cleanup, fire, playback };
}

export const loads = (steps: readonly Step[]): readonly Step[] => steps.filter(([step]) => step === "startLoad");
export const recoveries = (steps: readonly Step[]): number => steps.filter(([step]) => step === "recoverMediaError").length;
export const ofKind = (reports: readonly PlayerReport[], kind: PlayerReport["kind"]): number =>
  reports.filter((report) => report.kind === kind).length;
// Lets a play() promise settle, and anything it chains.
export const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

// hls.js's MANIFEST_PARSED data, listing no levels. The controller reads none of it: the fake fills
// hls.levels from it, as hls.js does, and the controller reads that.
export const PARSED = { levels: [], firstLevel: 0 };

/** MANIFEST_PARSED's data listing the levels given, which should be lowest first, as hls.js sorts them. */
export const parsedWith = (levels: readonly HlsLevel[]): { readonly levels: readonly HlsLevel[]; readonly firstLevel: number } =>
  ({ levels, firstLevel: 0 });
export const PLAYING_CARRY: Carry = { time: 42, paused: false, rate: 1.5 };
export const PAUSED_CARRY: Carry = { time: 42, paused: true, rate: 2 };

/** FRAG_BUFFERED's data, with the fragment's start the controller reads (hls.d.ts:2819-2825). */
export const buffered = (start: number): { readonly id: `${FragBufferedData["id"]}`; readonly frag: Pick<FragBufferedData["frag"], "start" | "duration"> } =>
  ({ id: "main", frag: { start, duration: 6 } });

/** MEDIA_ENDED's data: stalled when hls.js saw the end before the browser said so (gap-controller.ts:328-341). */
export const end = (stalled: boolean): MediaEndedData => ({ stalled });

/** The parts of hls.js's error data these tests build, under hls.js's own field names and values. */
export type Emitted = Pick<ErrorData, "fatal" | "error" | "response"> & {
  readonly type: `${ErrorData["type"]}`;
  readonly details: `${ErrorData["details"]}`;
  readonly frag?: Pick<NonNullable<ErrorData["frag"]>, "start" | "duration">;
};

export const SEGMENT_URL = "https://delivery.example.test/hls/master_720p_00004.ts";
export const PLAY = "http://localhost:3000/api/media/play/eyJ2IjoxfQ.c2lnbmF0dXJl";
export const answer = (url: string, code: number): NonNullable<ErrorData["response"]> => ({ url, data: undefined, code, text: "" });

// The error shapes follow playback-errors.test.ts, which cites where hls.js builds each.
export const segmentError = (code: number, start: number): Emitted => ({
  type: "networkError", details: "fragLoadError", fatal: true, frag: { start, duration: 6 },
  response: answer(SEGMENT_URL, code), error: new Error(`HTTP Error ${code} `),
});
export const keyError = (code: number, start: number): Emitted => ({
  type: "networkError", details: "keyLoadError", fatal: true, frag: { start, duration: 6 },
  response: answer(`${PLAY}/key/`, code), error: new Error(`HTTP Error ${code} loading key `),
});
export const manifestError = (code: number): Emitted => ({
  type: "networkError", details: "manifestLoadError", fatal: true,
  response: answer(`${PLAY}/master.m3u8`, code), error: new Error(`A network error (status ${code}) occurred while loading manifest`),
});
export const segmentTimeout = (start: number): Emitted => ({
  type: "networkError", details: "fragLoadTimeOut", fatal: true, frag: { start, duration: 6 }, error: new Error("Timeout after 20000ms"),
});
/** A segment the browser couldn't append, fatal once hls.js's append retries run out (buffer-controller.ts:1050-1086). */
export const mediaError = (start: number): Emitted => ({
  type: "mediaError", details: "bufferAppendError", fatal: true, frag: { start, duration: 6 }, error: new Error("append failed"),
});
export const nonFatal = (data: Emitted): Emitted => ({ ...data, fatal: false });

// Task 4.2.7a: non-fatal errors as the player's listener gets them, with the errorAction hls.js's
// error controller has settled by then. playback-errors.test.ts cites where hls.js builds each.
export const playlistError = (code: number): Emitted => ({
  type: "networkError", details: "levelLoadError", fatal: true,
  response: answer(`${PLAY}/master_720p.m3u8`, code), error: new Error(`A network error (status ${code}) occurred while loading level: 1 id: 0`),
});
export type Attempt = Emitted & Pick<ErrorData, "errorAction" | "reason">;
/** Still switching: SendAlternateToPenaltyBox (2) to the rendition in nextAutoLevel, with no flags. */
export const SWITCHING: IErrorAction = { action: 2, flags: 0, nextAutoLevel: 1, resolved: true };
/** No rendition left: SendAlternateToPenaltyBox (2) with MoveAllAlternatesMatchingHost (1) and no nextAutoLevel. */
export const NO_RENDITION_LEFT: IErrorAction = { action: 2, flags: 1, resolved: true };
/** A retry in place: RetryRequest (5), no flags and no nextAutoLevel, as for a 0 while the browser is offline. */
export const RETRYING: IErrorAction = { action: 5, flags: 0, resolved: true };
export const attempt = (data: Emitted, errorAction: IErrorAction): Attempt => ({ ...data, fatal: false, errorAction });
/** An attempt hls.js answered by waiting for the connection, marked so before the player hears (playback-errors.test.ts). */
export const offline = (data: Emitted, errorAction: IErrorAction): Attempt => ({ ...attempt(data, errorAction), reason: "offline" });

export const stops = (steps: readonly Step[]): number => steps.filter(([step]) => step === "stopLoad").length;
export const errorReports = (reports: readonly PlayerReport[]): readonly PlayerReport[] =>
  reports.filter((report) => report.kind === "refused" || report.kind === "failed");

/** An hls.js whose stopLoad is written into the list given, where a test writes its reports too, so their order shows. */
export const recordingStopLoad = (order: Array<string | PlayerReport>) => (Hls: HlsLibrary): HlsLibrary =>
  class extends Hls {
    stopLoad(): void {
      order.push("stopLoad");
      super.stopLoad();
    }
  };

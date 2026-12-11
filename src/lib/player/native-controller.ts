// Plays the lesson's video through Safari's own HLS where hls.js can't run (plan task 4.3): in
// practice iPhones before iOS 17.1, which have neither MediaSource nor ManagedMediaSource. It
// follows the hls.js controller (hls-controller.ts) in what it reports, where it carries on from
// (D6) and how it cleans up, so the container and the reducer treat both paths alike. The element
// loads the playlist itself, so its src holds the playlist's URL, token included, as native HLS
// needs (playback-session.ts). It gets no crossOrigin, so its own request for the playlist is
// no-cors and carries the page's cookies. The key and segment requests come from Safari's media
// stack, and whether it sends the session cookie with the key request, which the key route needs
// (it answers 401 without it), is unchecked until task 4.5's checks on an iPhone. The element
// gives a MediaError code, never the HTTP status, so its first error goes to the container as
// nativeError, which the reducer sends through its refusal rule (D3, D4). Only types come in from
// hls-controller.ts, and nothing here names hls.js (tests/unit/player/player-boundary.test.ts).
import type { Carry, Playback, PlayerLink, PlayerReport } from "./hls-controller";

/** The playlist's type, as the playlist route sends it (src/app/api/media/play/[token]/[playlist]/route.ts). */
export const HLS_TYPE = "application/vnd.apple.mpegurl";

/**
 * Whether canPlayType's answer for HLS_TYPE means the element plays HLS itself: exactly "maybe" or
 * "probably". Desktop Safari and iPhones from iOS 17.1 answer "maybe" too, which is why
 * startHlsPlayer asks only where hls.js can't run.
 */
export function playsHlsNatively(answer: string): boolean {
  return answer === "maybe" || answer === "probably";
}

export type NativeControllerInput = {
  /** The lesson's video element. */
  readonly media: HTMLMediaElement;
  readonly playback: Playback;
  readonly link: PlayerLink;
};

// How far past where the instance began playback must get before a timeupdate counts as progress
// (task 4.3): hls.js's own forward buffer (maxBufferLength, hls-options.ts). A fault Safari fetches
// ahead then comes back first and spends D4's budget, and a failure after half a minute of good
// playback still asks for a new session.
const NATIVE_PROGRESS_S = 30;
// MediaError.MEDIA_ERR_ABORTED, written out since node has no MediaError: the load was stopped,
// which is no failure.
const MEDIA_ERR_ABORTED = 1;

type NativeEvent = "play" | "playing" | "pause" | "seeking" | "timeupdate" | "ended" | "error" | "loadedmetadata";
type Listening = readonly [event: NativeEvent, listener: () => void];

/** One instance's progress. The listeners share it, so it is the one record here that changes. */
type Progress = {
  stopped: boolean;
  /** Whether the element has loaded for this instance: from its first play, or a carry's metadata. */
  loading: boolean;
  /** Whether the first loadedmetadata has come. */
  metadata: boolean;
  /** Whether the element has seeked since its source was set. */
  seeked: boolean;
  endArmed: boolean;
  /** Whether this instance has reported its one progress. */
  progressed: boolean;
  reported: boolean;
};

type Context = {
  readonly media: HTMLMediaElement;
  /** The playback this instance was started with, which every report names: the caller's own object, never a copy. */
  readonly playback: Playback;
  readonly link: PlayerLink;
  /** The carry this instance carries on from: null in start mode, or when there is none to carry. */
  readonly carried: Carry | null;
  /** Where this instance began, in seconds: the carry's time, or 0. */
  readonly from: number;
  readonly progress: Progress;
};

/**
 * Runs a listener so that nothing it throws reaches the browser's event dispatch, where it would
 * be an uncaught error, as hls-controller.ts's guarded does.
 */
function guarded(listener: () => void): () => void {
  return () => {
    try {
      listener();
    } catch {
      // Dropped on purpose: playback goes on, and the container hears of what follows.
    }
  };
}

/**
 * Sends a report that names this instance's playback, unless the instance has stopped. A report
 * that throws is the container's fault and stops nothing here.
 */
function tell({ link, playback, progress }: Context, report: PlayerReport): void {
  if (progress.stopped) return;
  try {
    link.report(report, playback);
  } catch {
    // Dropped on purpose, as in guarded.
  }
}

/**
 * Where playback stands, in seconds. Setting src rewinds the element to 0, and a carry seeks only
 * once the metadata is in, so until the element has moved, by playing on or by a seek, where the
 * instance began is the answer. A seek counts even to 0, where a learner may go back to the start.
 */
function position({ media, progress, from }: Context): number {
  return progress.seeked || media.currentTime > 0 ? media.currentTime : from;
}

const where = (ctx: Context): Carry => ({ time: position(ctx), paused: ctx.media.paused, rate: ctx.media.playbackRate });

const isFields = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null;

/** A pending play() rejects with AbortError when the element loads again or pause() comes first: no refusal. */
const isAbort = (error: unknown): boolean => isFields(error) && error.name === "AbortError";

/**
 * Sets the element's speed, then makes it the element's default speed (keepSpeedAsDefault), as
 * hls-controller.ts's setSpeed does: the load algorithm sets the speed back to the default on every
 * new source, so with both set the next one keeps the speed instead of dropping to 1x until it is
 * put back. The speed goes first, so a carry is never worse off than before the quality core, which
 * set the speed alone: an element that won't take the default still gets the speed and its play or
 * its pause report, and the metadata still marks the instance loaded, so the next cleanup writes a
 * fresh carry. A speed of 0, or one below 0, which Safari accepts, is put back but never made the
 * default. A control that offers PLAYBACK_SPEEDS must set both speeds too, as this does, since on
 * hls.js's path a reload within one version sets the speed back to the default: hls.js's own
 * recoverMediaError detaches and re-attaches the element (hls-controller.ts's setSpeed).
 */
function setSpeed(media: HTMLMediaElement, rate: number): void {
  media.playbackRate = rate;
  keepSpeedAsDefault(media);
}

/**
 * Makes the element's speed its default speed and leaves the speed itself alone, as
 * hls-controller.ts's keepSpeedAsDefault does, so a reload keeps the speed. setSpeed calls it once
 * it has put a speed back, and the cleanup calls it, so the load() the cleanup runs, and the next
 * source, keep the speed the learner has, however it was set. Only a finite speed above 0 becomes
 * the default, so neither makes 0 the default nor a speed below 0. An element that won't take the
 * default is left as it is, and the carry or the cleanup goes on.
 */
function keepSpeedAsDefault(media: HTMLMediaElement): void {
  try {
    const rate = media.playbackRate;
    if (Number.isFinite(rate) && rate > 0) media.defaultPlaybackRate = rate;
  } catch {
    // Dropped on purpose: a carry goes on, and a cleanup still lets the source go and lets go of
    // the element.
  }
}

/**
 * Puts back the speed (as the default speed too, when it is above 0 and the element takes it; see
 * setSpeed) and the play state, which setting src has just reset: the load algorithm pauses the
 * element and sets its speed back to the default. A refused play() counts as a pause (D6). A paused
 * carry is reported as paused, since the container may never have heard that pause: the reducer
 * drops what a replaced instance sends, and the new source drops a pause event still queued. The
 * element is always paused here, so unlike hls-controller.ts's resume, which runs once the manifest
 * is parsed, this needs no check that it still is.
 */
function resume(ctx: Context, to: Carry): void {
  setSpeed(ctx.media, to.rate);
  if (to.paused) {
    tell(ctx, { kind: "pause" });
    return;
  }
  ctx.media.play().catch((error: unknown) => {
    if (!isAbort(error)) tell(ctx, { kind: "pause" });
  });
}

/**
 * A carry seeks once the element has its metadata, since before then it has nothing to seek in.
 * Only the first loadedmetadata counts, so a later one never takes the learner back. The speed goes
 * back once more (as the default speed too, when it is above 0 and the element takes it; see
 * setSpeed), in case the element set it back while loading. The instance has loaded from here, so
 * its cleanup writes the carry.
 */
function onMetadata(ctx: Context): void {
  const { media, carried, progress } = ctx;
  if (progress.metadata) return;
  progress.metadata = true;
  if (carried === null) return;
  if (carried.time > 0) media.currentTime = carried.time;
  setSpeed(media, carried.rate);
  progress.loading = true;
}

/**
 * The element gives no fragment positions, so progress for D4's budget is the first timeupdate,
 * outside a seek, at least NATIVE_PROGRESS_S past where the instance began, reported once as a
 * fragment buffered from there. One at playing would give the budget back with the first frame
 * after every carry, so a fault just ahead would ask again after each one, until the limiter's 429.
 */
function onTimeUpdate(ctx: Context): void {
  const { media, progress, from } = ctx;
  if (progress.progressed || media.seeking) return;
  const time = media.currentTime;
  if (time < from + NATIVE_PROGRESS_S) return;
  progress.progressed = true;
  tell(ctx, { kind: "buffered", start: time });
}

/**
 * The element's first error, with where playback stood. It carries no status, so the reducer sends
 * it through the refusal rule, and the new session's answer tells the causes apart. An error event
 * without a MediaError, or an aborted load, is no failure. MediaError's free-text message differs
 * between browsers, so it is never read.
 */
function onError(ctx: Context): void {
  const { error } = ctx.media;
  if (error === null || error.code === MEDIA_ERR_ABORTED || ctx.progress.reported) return;
  ctx.progress.reported = true;
  tell(ctx, { kind: "nativeError", at: position(ctx) });
}

/** One end is reported once: after an end, only playing or seeking arms the next (D10). */
function onEnded(ctx: Context): void {
  if (!ctx.progress.endArmed) return;
  ctx.progress.endArmed = false;
  tell(ctx, { kind: "ended" });
}

function elementListeners(ctx: Context): readonly Listening[] {
  const rearm = (): void => {
    ctx.progress.endArmed = true;
  };
  return [
    ["play", () => {
      ctx.progress.loading = true;
      tell(ctx, { kind: "play" });
    }],
    ["playing", () => {
      rearm();
      tell(ctx, { kind: "playing" });
    }],
    ["pause", () => tell(ctx, { kind: "pause" })],
    ["seeking", () => {
      rearm();
      ctx.progress.seeked = true;
    }],
    ["timeupdate", () => onTimeUpdate(ctx)],
    ["ended", () => onEnded(ctx)],
    ["error", () => onError(ctx)],
    ["loadedmetadata", () => onMetadata(ctx)],
  ];
}

/**
 * Stops the instance, once. The carry is read first, since load() rewinds and pauses the element.
 * An instance that never loaded leaves the carry alone, so Strict Mode's extra mount in dev can't
 * wipe the position (D6). Then the element's speed is made its default (keepSpeedAsDefault),
 * loaded or not, since load() sets the speed back to the default, and so does the next src. So a
 * new version, whose start mode leaves the speed alone, plays on at the speed the learner had,
 * however it was set. Removing src alone would leave the old source loading, so load() follows it
 * to let the source go.
 */
function stop(ctx: Context, listening: readonly Listening[]): void {
  const { media, link, progress } = ctx;
  if (progress.stopped) return;
  progress.stopped = true;
  if (progress.loading) link.carry = where(ctx);
  listening.forEach(([event, listener]) => media.removeEventListener(event, listener));
  keepSpeedAsDefault(media);
  media.removeAttribute("src");
  media.load();
  link.media = null;
}

/**
 * Plays the playlist in the element through its own HLS for one playback and returns the cleanup
 * that stops it. A missing or blank src is refused before anything is touched, with attachHls's
 * check and message. Setting src runs the browser's load algorithm; if it throws, its error goes on
 * as it is, with nothing set up but preload, since the listeners go on only after it (media events
 * are queued, so none is missed). Start mode sets preload "none", so before play only the poster
 * loads (D1), says ready at once, and clears link.carry, as the hls.js controller does. It leaves
 * the speed as setting src left it, at the element's default speed, which the old instance's
 * cleanup made the speed the learner had (stop). So a new version plays on at the speed the learner
 * had, however it was set. Carry mode loads the metadata, puts back the speed and play state at
 * once, and seeks once the metadata is in.
 */
export function startNativeController({ media, playback, link }: NativeControllerInput): () => void {
  const { src } = playback;
  if (typeof src !== "string" || src.trim() === "") throw new TypeError("src must be the playlist's URL");
  const carried = playback.resume === "carry" ? link.carry : null;
  media.preload = carried === null ? "none" : "metadata";
  media.setAttribute("src", src);
  const progress: Progress = {
    stopped: false, loading: false, metadata: false, seeked: false, endArmed: true, progressed: false, reported: false,
  };
  const ctx: Context = { media, playback, link, carried, from: carried?.time ?? 0, progress };
  const listening = elementListeners(ctx).map(([event, listener]): Listening => [event, guarded(listener)]);
  listening.forEach(([event, listener]) => media.addEventListener(event, listener));
  link.media = media;
  if (playback.resume === "start") link.carry = null;
  tell(ctx, { kind: "ready" });
  if (carried !== null) guarded(() => resume(ctx, carried))();
  return () => stop(ctx, listening);
}

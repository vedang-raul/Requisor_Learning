// Drives one hls.js instance on the lesson's video element (plan task 4.2.7, decisions D3, D6 and
// D10): when it starts loading, where it carries on from, how it recovers, what it tells the
// player's container and how it cleans up. Task 4.2.7a adds stopping it on a non-fatal refusal
// once hls.js has no rendition left, and task 4.2.12a names in every report the playback its
// instance was started with, and reports a pause that a carry or a recovery puts back. hls.js's
// class comes in as an argument and is reached only through attach-hls.ts's types, so this module
// never names hls.js (tests/unit/player/player-boundary.test.ts).
import { attachHls, type HlsLibrary, type HlsListener, type HlsPlayback } from "./attach-hls";
import { readHlsError, readNonFatalRefusal, type HlsRefusalStatus, type NonFatalRefusal } from "./playback-errors";

/** What the player plays (D6): the playlist, and whether to wait for play and start at 0, or carry on from link.carry. */
export type Playback = { readonly src: string; readonly resume: "start" | "carry" };

/** Where the element stood when its last hls.js instance stopped (D6): the time in seconds, whether it was paused, and its speed. */
export type Carry = { readonly time: number; readonly paused: boolean; readonly rate: number };

/**
 * What the controller tells the player's container. refused and failed come from the first fatal
 * hls.js error (D3, D4), with the start of the fragment it came with, or null without one. Since
 * task 4.2.7a they can also come from a non-fatal refusal once hls.js has no rendition left.
 * nativeError is the element's own error on Safari's native path (task 4.3, native-controller.ts),
 * with where playback stood; it carries no status, since the element never gives one.
 */
export type PlayerReport =
  | { readonly kind: "ready" | "play" | "playing" | "pause" | "ended" | "unsupported" }
  | { readonly kind: "buffered"; readonly start: number }
  | { readonly kind: "refused"; readonly status: HlsRefusalStatus; readonly at: number | null }
  | { readonly kind: "failed"; readonly status: number | null; readonly at: number | null }
  | { readonly kind: "nativeError"; readonly at: number | null };

/**
 * The one object the container shares with every hls.js instance it starts (D6), so its fields are
 * written to on purpose: the controller writes carry and media, and the container sets report and
 * renewalDue on each render, so each report goes to whatever report the link holds at that moment,
 * and each question goes to whatever renewalDue it holds.
 */
export type PlayerLink = {
  carry: Carry | null;
  /**
   * Hears each report with the playback its instance was started with, the very object, so the
   * container can tell what a replaced instance sends until React runs its cleanup from what the
   * current one sends (4.2.12's review, S1; task 4.2.12a).
   */
  report: (report: PlayerReport, from: Playback) => void;
  media: HTMLMediaElement | null;
  /**
   * Whether the session's renewal is due or it has expired, so a non-fatal 0 with no rendition left
   * counts (D3, task 4.2.7a). Asked only for such a 0, at the moment it comes. Required, so no link
   * can turn the rule off by leaving it out.
   */
  renewalDue: () => boolean;
};

export type HlsControllerInput = {
  /** hls.js's default export. */
  readonly Hls: HlsLibrary;
  /** The lesson's video element. */
  readonly media: HTMLMediaElement;
  readonly playback: Playback;
  readonly link: PlayerLink;
};

/** What this instance has already done about errors, and whether it has started loading. */
export type ErrorHistory = { readonly reported: boolean; readonly recovered: boolean; readonly loading: boolean };

/** What the controller does about one hls.js ERROR event. halt stops hls.js's loading, then reports. */
export type HlsErrorAction =
  | { readonly act: "ignore" }
  | { readonly act: "recover" }
  | { readonly act: "report"; readonly report: PlayerReport }
  | { readonly act: "halt"; readonly report: PlayerReport };

const IGNORE: HlsErrorAction = Object.freeze({ act: "ignore" });
const RECOVER: HlsErrorAction = Object.freeze({ act: "recover" });

/**
 * A non-fatal refusal with no rendition left halts the instance (D3, revised 2026-12-03): a 401,
 * 403 or 429 always, and a 0 only when renewalDue answers true. Before then a 0 is more likely a
 * network blip, which hls.js's own retries ride out.
 */
function haltOn(refusal: NonFatalRefusal | null, renewalDue: (() => boolean) | undefined): HlsErrorAction {
  if (refusal === null || (refusal.kind === "failed" && renewalDue?.() !== true)) return IGNORE;
  return { act: "halt", report: refusal };
}

/**
 * Decides what an hls.js ERROR event means for the player, and is the one place that does, so a
 * change to which errors count touches only this function and its tests. Fatal errors count, read
 * by readHlsError, and since task 4.2.7a so does a non-fatal refusal once hls.js has no rendition
 * left, read by readNonFatalRefusal (see haltOn). Only the first one is reported (D4): hls.js has
 * stopped loading by then, by itself or by the halt. A fatal media error is recovered once; the
 * next one is a failure. So is one before the instance has loaded: recovering loads again from
 * where playback stood, which start mode must not do before play (D6), and hls.js's
 * incompatible-codecs error comes before MANIFEST_PARSED with no levels to load
 * (level-controller.ts:230-259), so it would hang unseen. Without renewalDue, a 0 never counts.
 */
export function hlsErrorAction(
  data: unknown,
  errorTypes: HlsLibrary["ErrorTypes"],
  past: ErrorHistory,
  renewalDue?: () => boolean,
): HlsErrorAction {
  if (past.reported) return IGNORE;
  const error = readHlsError(data, errorTypes);
  if (error === null) return haltOn(readNonFatalRefusal(data, errorTypes), renewalDue);
  if (error.kind !== "media") return { act: "report", report: error };
  return past.recovered || !past.loading ? { act: "report", report: { kind: "failed", status: null, at: error.at } } : RECOVER;
}

type MediaEvent = "play" | "playing" | "pause" | "seeking";
type MediaListening = readonly [event: MediaEvent, listener: () => void];

/** One instance's progress. The listeners share it, so it is the one record here that changes. */
type Progress = {
  stopped: boolean;
  parsed: boolean;
  playAsked: boolean;
  loading: boolean;
  /** Where the last startLoad loaded from, in seconds. */
  from: number;
  /** Whether the element has seeked since the last startLoad. */
  seeked: boolean;
  endArmed: boolean;
  reported: boolean;
  recovered: boolean;
  /** Whether the controller stopped hls.js's loading after a non-fatal refusal (4.2.7a). It never loads again. */
  halted: boolean;
};

type Context = {
  readonly Hls: HlsLibrary;
  readonly media: HTMLMediaElement;
  /** The playback this instance was started with, which every report names: the caller's own object, never a copy. */
  readonly playback: Playback;
  readonly link: PlayerLink;
  /** The carry this instance carries on from: null in start mode, or when there is none to carry. */
  readonly carried: Carry | null;
  readonly progress: Progress;
};

/**
 * Runs a listener so that nothing it throws reaches whoever fired the event. In hls.js 1.7.4 a
 * listener that throws stops that event's later listeners and raises an internal error in their
 * place, fatal inside an ERROR listener (src/hls.ts:426-449), so a fault here would break hls.js.
 */
function guarded<A extends readonly unknown[]>(listener: (...args: A) => void): (...args: A) => void {
  return (...args) => {
    try {
      listener(...args);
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
 * Where playback stands, in seconds. Attaching and recovering both reload the element, which reads
 * 0 until hls.js moves it to where it loaded from, and hls.js does that only once the first
 * fragment has buffered (stream-controller.ts:998-1000, 1134-1180). So until the element has moved,
 * by playing on or by a seek, the load's own position is the answer. A seek counts even to 0, where
 * a learner may go back to the start.
 */
function position({ media, progress }: Context): number {
  return progress.seeked || media.currentTime > 0 ? media.currentTime : progress.from;
}

const where = (ctx: Context): Carry => ({ time: position(ctx), paused: ctx.media.paused, rate: ctx.media.playbackRate });

const isFields = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null;

/**
 * FRAG_BUFFERED comes with the type of playlist it buffered for, as id, and its fragment, whose
 * start is in seconds (hls.d.ts:2819-2825). Only the main playlist's count: an audio rendition's
 * fragment can buffer where the video's was refused, which would fool D4's same-place rule.
 * lecture-v1 muxes its audio, but the master rewriter passes audio groups through.
 */
function mainFragmentStart(data: unknown): number | null {
  if (!isFields(data) || data.id !== "main") return null;
  const frag = data.frag;
  const start = isFields(frag) ? frag.start : undefined;
  return typeof start === "number" && Number.isFinite(start) ? start : null;
}

/**
 * stopLoad zeroed every rendition's error counts (level-controller.ts:82-92), so an instance that
 * loaded again after a report would retry the refused links from scratch, with every error from
 * that run ignored. A halt reports too, and a recovery loads before any report. This is the one
 * call to startLoad.
 */
function load(ctx: Context, hls: HlsPlayback, from: number): void {
  if (ctx.progress.reported) return;
  hls.startLoad(from);
  ctx.progress.loading = true;
  ctx.progress.from = from;
  ctx.progress.seeked = false;
}

/**
 * A pending play() rejects with AbortError when the element reloads or pause() comes first. Neither
 * is a refusal: pause() fires its own pause, a recovery plays again, and destroy has stopped the
 * instance.
 */
const isAbort = (error: unknown): boolean => isFields(error) && error.name === "AbortError";

/**
 * Puts back the speed and the play state. A new source resets both, as the browser's load
 * algorithm does on every attach. A refused play() counts as a pause (D6). An element left paused
 * is reported as paused too, since the container may never have heard that pause (4.2.12a's
 * review, S1): the reducer drops what a replaced instance sends before its cleanup runs, and
 * hls.js's detach reloads the element, which drops a pause event still queued
 * (buffer-controller.ts:605-609). An element the learner has played since the attach plays, and its
 * play was reported.
 */
function resume(ctx: Context, to: Carry): void {
  ctx.media.playbackRate = to.rate;
  if (to.paused) {
    if (ctx.media.paused) tell(ctx, { kind: "pause" });
    return;
  }
  ctx.media.play().catch((error: unknown) => {
    if (!isAbort(error)) tell(ctx, { kind: "pause" });
  });
}

/** Start mode loads from 0 once the manifest is parsed and the learner has pressed play, whichever comes last. */
function loadOnPlay(ctx: Context, hls: HlsPlayback): void {
  const { parsed, playAsked, loading } = ctx.progress;
  if (ctx.carried === null && parsed && playAsked && !loading) load(ctx, hls, 0);
}

/** A halted instance has reported its refusal and will never load, so it has nothing to be ready for or to play. */
function onManifestParsed(ctx: Context, hls: HlsPlayback): void {
  if (ctx.progress.halted) return;
  ctx.progress.parsed = true;
  tell(ctx, { kind: "ready" });
  if (ctx.carried === null) {
    loadOnPlay(ctx, hls);
    return;
  }
  load(ctx, hls, ctx.carried.time);
  resume(ctx, ctx.carried);
}

/**
 * hls.js's own error handler runs first and has already stopped loading, so recoverMediaError
 * won't load again by itself (fact 11). The element is read first: recovering re-attaches it, which
 * rewinds and pauses it. A halt stops loading before the container hears, so no retry hls.js has
 * scheduled fires after (base-stream-controller.ts:181-199, base-playlist-controller.ts:60-63);
 * if stopLoad throws, nothing is marked, and the next attempt or the fatal error tries again.
 */
function onError(ctx: Context, hls: HlsPlayback, data: unknown): void {
  const action = hlsErrorAction(data, ctx.Hls.ErrorTypes, ctx.progress, () => ctx.link.renewalDue());
  if (action.act === "recover") {
    const before = where(ctx);
    ctx.progress.recovered = true;
    hls.recoverMediaError();
    load(ctx, hls, before.time);
    resume(ctx, before);
  } else if (action.act === "halt") {
    hls.stopLoad();
    ctx.progress.halted = true;
    ctx.progress.reported = true;
    tell(ctx, action.report);
  } else if (action.act === "report") {
    ctx.progress.reported = true;
    tell(ctx, action.report);
  }
}

/** One end can give two MEDIA_ENDED (fact 12), so after an end only playing or seeking arms the next (D10). */
function onMediaEnded(ctx: Context): void {
  if (!ctx.progress.endArmed) return;
  ctx.progress.endArmed = false;
  tell(ctx, { kind: "ended" });
}

function hlsListeners(ctx: Context, hls: HlsPlayback): ReadonlyArray<readonly [event: string, listener: HlsListener]> {
  const { Events } = ctx.Hls;
  return [
    [Events.MANIFEST_PARSED, () => onManifestParsed(ctx, hls)],
    [Events.FRAG_BUFFERED, (_event, data) => {
      const start = mainFragmentStart(data);
      if (start !== null) tell(ctx, { kind: "buffered", start });
    }],
    [Events.MEDIA_ENDED, () => onMediaEnded(ctx)],
    [Events.ERROR, (_event, data) => onError(ctx, hls, data)],
  ];
}

function mediaListeners(ctx: Context, hls: HlsPlayback): readonly MediaListening[] {
  const rearm = (): void => {
    ctx.progress.endArmed = true;
  };
  return [
    ["play", () => {
      ctx.progress.playAsked = true;
      tell(ctx, { kind: "play" });
      loadOnPlay(ctx, hls);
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
  ];
}

/**
 * Stops the instance, once. The carry is read (see where) before hls.js is destroyed, since
 * destroying detaches and rewinds the element. An instance that never loaded leaves the carry alone, so
 * Strict Mode's extra mount in dev can't wipe the position (D6).
 */
function stop(ctx: Context, destroy: () => void, listening: readonly MediaListening[]): void {
  const { media, link, progress } = ctx;
  if (progress.stopped) return;
  progress.stopped = true;
  if (progress.loading) link.carry = where(ctx);
  listening.forEach(([event, listener]) => media.removeEventListener(event, listener));
  destroy();
  link.media = null;
}

/**
 * Starts hls.js on the element for one playback and returns the cleanup that stops it. Where hls.js
 * can't play, it reports unsupported, touches nothing and returns no cleanup (D8). The element's
 * listeners go on only once hls.js is attached, so an attach that throws leaves none behind.
 * A start instance clears link.carry once attached: it plays a new version from 0 and waits for
 * play, so a carry instance after it that never loaded must not take the old version's place.
 */
export function startHlsController({ Hls, media, playback, link }: HlsControllerInput): (() => void) | undefined {
  const progress: Progress = {
    stopped: false, parsed: false, playAsked: false, loading: false, from: 0, seeked: false,
    endArmed: true, reported: false, recovered: false, halted: false,
  };
  const ctx: Context = { Hls, media, playback, link, carried: playback.resume === "carry" ? link.carry : null, progress };
  const listening: MediaListening[] = [];
  const attached = attachHls({
    Hls,
    media,
    src: playback.src,
    wire: (hls) => {
      hlsListeners(ctx, hls).forEach(([event, listener]) => hls.on(event, guarded(listener)));
      listening.push(...mediaListeners(ctx, hls).map(([event, listener]): MediaListening => [event, guarded(listener)]));
    },
  });
  if (attached.status === "unsupported") {
    tell(ctx, { kind: "unsupported" });
    return undefined;
  }
  listening.forEach(([event, listener]) => media.addEventListener(event, listener));
  link.media = media;
  if (playback.resume === "start") link.carry = null;
  return () => stop(ctx, attached.destroy, listening);
}

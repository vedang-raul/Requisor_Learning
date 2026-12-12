// Drives one hls.js instance on the lesson's video element (plan task 4.2.7, decisions D3, D6 and
// D10): when it starts loading, where it carries on from, how it recovers, what it tells the
// player's container and how it cleans up. Task 4.2.7a adds stopping it on a non-fatal refusal
// once hls.js has no rendition left, and task 4.2.12a names in every report the playback its
// instance was started with, and reports a pause that a carry or a recovery puts back. hls.js's
// class comes in as an argument and is reached only through attach-hls.ts's types, so this module
// never names hls.js (tests/unit/player/player-boundary.test.ts). The quality core (the owner's
// asks after the 10 Dec demo) caps Auto at the screen once the manifest is parsed, carries hls.js's
// bandwidth estimate to the next instance, and makes a speed it puts back the element's default
// when it is above 0. The quality menu (option B's step 2 of the owner's mock of 11 Dec) has each
// instance plug into the quality hub on the link once attached (quality-port.ts), which the
// learner's control bar reads and picks through: the instance offers the screen's sizes once the
// manifest is parsed, puts a pick kept for this video back before it loads, follows hls.js's level
// switches, and unplugs before hls.js is destroyed, all in plain numbers (hls-quality.ts).
import { attachHls, type HlsLibrary, type HlsListener, type HlsPlayback } from "./attach-hls";
import { capAuto, hlsQualitySource, screenOf, switchedHeight } from "./hls-quality";
import { readHlsError, readNonFatalRefusal, type HlsRefusalStatus, type NonFatalRefusal } from "./playback-errors";
import { UNPLUGGED, qualityHubOf, type QualityHub, type QualityPlug } from "./quality-port";

/** What the player plays (D6): the playlist, and whether to wait for play and start at 0, or carry on from link.carry. */
export type Playback = { readonly src: string; readonly resume: "start" | "carry" };

/**
 * Where the element stood when its last hls.js instance stopped (D6): the time in seconds, whether
 * it was paused, and its speed. Since the quality core, also hls.js's bandwidth estimate in bits
 * per second, which the next instance starts from. hls.js 1.7.4 always answers one (estimateOf),
 * so it is absent on Safari's own path, in a carry the container makes itself, such as
 * EAGER_CARRY (player-state.ts), and otherwise only where the defensive checks turn the answer
 * down.
 */
export type Carry = { readonly time: number; readonly paused: boolean; readonly rate: number; readonly estimate?: number };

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
 * and each question goes to whatever renewalDue it holds. The quality hub is made on it the first
 * time the controller or the learner's control bar asks for it (qualityHubOf), and stays.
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
  /**
   * The quality menu's hub (quality-port.ts), absent until the controller or the bar first asks for
   * it, then the same one for the link's life: every instance on the link plugs into it once
   * attached, and the bar, which the player hands this very link, reads and picks through it. So a
   * pick outlives each instance within a video, and a new video's instance takes it back to Auto.
   */
  quality?: QualityHub;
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
  /** The instance's line to the link's quality hub: UNPLUGGED until it is attached, and heard by no hub once the cleanup unplugs it. */
  quality: QualityPlug;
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

/** Whether a bandwidth estimate can start an instance: a positive, finite number of bits per second. */
const isEstimate = (value: number | undefined): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

/**
 * hls.js's bandwidth estimate, or undefined where it gives none an instance could start from.
 * hls.js 1.7.4 always answers one while it lives: its default (500 kbps, raised to the first
 * variant's bitrate, up to 5 Mbps, while the manifest is parsed) until it has measured, so an
 * unmeasured carry starts the next instance where it would have started anyway. The checks for NaN,
 * 0, a negative number or an infinity are defensive. A read that throws counts as none, so this
 * read never stops a cleanup from going on to destroy hls.js. That holds for the estimate read
 * alone: the carry read itself (where) has no guard, as before the quality core, so an element
 * whose currentTime, paused or playbackRate throws when read stops a loaded instance's cleanup
 * there, before its listeners come off and hls.js is destroyed.
 */
function estimateOf(hls: HlsPlayback): number | undefined {
  try {
    const estimate = hls.bandwidthEstimate;
    return isEstimate(estimate) ? estimate : undefined;
  } catch {
    return undefined;
  }
}

/** The carry a cleanup writes: where the element stood, with hls.js's estimate when it has one. */
function carryFrom(ctx: Context, hls: HlsPlayback): Carry {
  const estimate = estimateOf(hls);
  return estimate === undefined ? where(ctx) : { ...where(ctx), estimate };
}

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
 * Sets the element's speed, then makes it the element's default speed (keepSpeedAsDefault). The
 * browser's load algorithm sets the speed back to the default on every new source, as hls.js's
 * attach and detach give it, so with both set the next reload keeps the speed instead of dropping
 * to 1x until it is put back. The speed goes first, so a carry or a recovery is never worse off
 * than before the quality core, which set the speed alone: an element that won't take the default
 * still gets the speed, and resume goes on to its play or its pause report. A speed of 0, or one
 * below 0, which Safari accepts, is put back but never made the default. A control that offers
 * PLAYBACK_SPEEDS must set both speeds too, as this does, since a reload within one version, with
 * no cleanup before it, sets the speed back to the default: hls.js 1.7.4's own recoverMediaError
 * detaches and re-attaches the element (src/hls.ts:699-715), and hls.js calls it by itself on a
 * non-fatal error whose MediaSource needs a reset (error-controller.ts:252-257 and 497-500), which
 * the player doesn't act on. So the learner's control bar sets every speed through this one
 * (pickSpeed and watchBarMedia, bar-media.ts and bar-effects.ts), on Safari's own path too, whose
 * controller has the same two steps.
 */
export function setSpeed(media: Pick<HTMLMediaElement, "playbackRate" | "defaultPlaybackRate">, rate: number): void {
  media.playbackRate = rate;
  keepSpeedAsDefault(media);
}

/**
 * Makes the element's speed its default speed and leaves the speed itself alone, so a reload keeps
 * the speed. setSpeed calls it once it has put a speed back, and the cleanup calls it, so the
 * reload the cleanup causes, and the next instance's attach, keep the speed the learner has,
 * however it was set: Chrome's and Edge's own menu sets both speeds, but a control may set
 * playbackRate alone. Only a finite speed above 0 becomes the default, so neither makes 0 the
 * default, which would hold the next source still, nor a speed below 0. An element that won't take
 * the default is left as it is, and the carry, the recovery or the cleanup goes on.
 */
function keepSpeedAsDefault(media: Pick<HTMLMediaElement, "playbackRate" | "defaultPlaybackRate">): void {
  try {
    const rate = media.playbackRate;
    if (Number.isFinite(rate) && rate > 0) media.defaultPlaybackRate = rate;
  } catch {
    // Dropped on purpose: a carry or a recovery goes on, and a cleanup still destroys hls.js and
    // lets go of the element.
  }
}

/**
 * Puts back the speed (as the default speed too, when it is above 0 and the element takes it; see
 * setSpeed) and the play state. A new source resets both, as the browser's load algorithm does on
 * every attach. A refused play() counts as a pause (D6). An element left paused is reported as
 * paused too, since the container may never have heard that pause (4.2.12a's review, S1): the
 * reducer drops what a replaced instance sends before its cleanup runs, and hls.js's detach reloads
 * the element, which drops a pause event still queued (buffer-controller.ts:605-609). An element
 * the learner has played since the attach plays, and its play was reported.
 */
function resume(ctx: Context, to: Carry): void {
  setSpeed(ctx.media, to.rate);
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

/**
 * Caps Auto at the highest rendition the screen the element is shown on is offered, so the first
 * rendition and every later one hls.js picks by bandwidth stay within it: the connection first,
 * then the screen, in the owner's order. playback-choices.ts decides which: every rendition of 720
 * lines or fewer (FLOOR_LINES), and a higher one the screen counts as showing, which it does from
 * 80% of the rendition's size (FIT_MIN_ZOOM), since browsers that read the screen times the page
 * zoom must not lose 1080p to a slight zoom-out. It runs once the manifest has listed the
 * renditions and before anything loads, since loadSource sets the cap back to none. Without a
 * window to read the screen from, or with every rendition offered, Auto stays as hls.js has it:
 * capAuto writes a cap only where it differs from hls.js's (hls-quality.ts), which the quality
 * menu's source shares, so the menu and Auto read the screen alike. Nothing about the screen is
 * reported, but the cap limits which renditions hls.js asks the server for, so request logs can
 * hint whether the screen was offered the higher ones, mixed up with what the connection allows.
 */
function capAtScreen({ media }: Context, hls: HlsPlayback): void {
  capAuto(hls, screenOf(media));
}

/**
 * Starts hls.js's bandwidth estimate from the one the last instance carried, so a renewal's first
 * rendition follows the connection that instance measured, not hls.js's 500 kbps default or the
 * manifest's first variant. Setting bandwidthEstimate makes the value hls.js's
 * abrEwmaDefaultEstimate and starts its estimator again from it. While it parses the manifest,
 * hls.js lifts its starting estimate to the first variant's bitrate unless abrEwmaDefaultEstimate
 * was a setting, and hls.js is made from hlsOptions() alone, the same for every instance
 * (player-no-logging.test.ts). So the carried estimate goes in here, at MANIFEST_PARSED: after the
 * lift, and before the load picks the first rendition (hls-names.test.ts holds hls.js to both).
 */
function startFrom(hls: HlsPlayback, carried: Carry): void {
  if (isEstimate(carried.estimate)) hls.bandwidthEstimate = carried.estimate;
}

/**
 * A halted instance has reported its refusal and will never load, so it has nothing to be ready for
 * or to play. Quality comes before the load, and runs guarded: whatever it throws, the video loads.
 * The quality hub hears of the manifest then too, so the menu offers the screen's sizes before the
 * first play (P1), and a pick kept for this video through a renewal goes back to hls.js before the
 * carry loads, as the speed goes back.
 */
function onManifestParsed(ctx: Context, hls: HlsPlayback): void {
  if (ctx.progress.halted) return;
  ctx.progress.parsed = true;
  tell(ctx, { kind: "ready" });
  guarded(() => capAtScreen(ctx, hls))();
  guarded(() => ctx.progress.quality.parsed())();
  const { carried } = ctx;
  if (carried === null) {
    loadOnPlay(ctx, hls);
    return;
  }
  guarded(() => startFrom(hls, carried))();
  load(ctx, hls, carried.time);
  resume(ctx, carried);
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
    // What the picture plays now, for the quality button's label, by height alone (hls-quality.ts).
    [Events.LEVEL_SWITCHED, (_event, data) => ctx.progress.quality.switched(switchedHeight(hls.levels, data))],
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
 * destroying detaches and rewinds the element. hls.js's bandwidth estimate is read with it, though
 * hls.js 1.7.4's destroy keeps its estimator. An instance that never loaded leaves the carry alone,
 * so Strict Mode's extra mount in dev can't wipe the position (D6). Then the element's speed is
 * made its default (keepSpeedAsDefault), loaded or not, since destroying reloads the element and
 * the reload sets the speed back to the default. So the reload and the next instance's attach keep
 * the speed the learner had, however it was set, and a new version, whose start mode leaves the
 * speed alone, plays on at it. The instance unplugs from the quality hub before hls.js is
 * destroyed, so no pick reaches a destroyed hls.js: one made before the next instance plugs in
 * waits in the hub for it.
 */
function stop(ctx: Context, hls: HlsPlayback, destroy: () => void, listening: readonly MediaListening[]): void {
  const { media, link, progress } = ctx;
  if (progress.stopped) return;
  progress.stopped = true;
  if (progress.loading) link.carry = carryFrom(ctx, hls);
  listening.forEach(([event, listener]) => media.removeEventListener(event, listener));
  keepSpeedAsDefault(media);
  progress.quality.unplug();
  destroy();
  link.media = null;
}

/**
 * Starts hls.js on the element for one playback and returns the cleanup that stops it. Where hls.js
 * can't play, it reports unsupported, touches nothing and returns no cleanup (D8). The element's
 * listeners go on only once hls.js is attached, so an attach that throws leaves none behind.
 * A start instance clears link.carry once attached: it plays a new version from 0 and waits for
 * play, so a carry instance after it that never loaded must not take the old version's place. It
 * leaves the speed alone, as before the quality core: the attach sets it to the element's default
 * speed, and the old instance's cleanup made the speed the learner had the default before the
 * reload (stop). So a new version plays on at the speed the learner had, however it was set:
 * through Chrome's or Edge's own menu, which sets both speeds, or a control that sets playbackRate
 * alone. Once attached, the instance plugs into the link's quality hub too, with its playback's
 * mode, so a start instance, a new video, takes the hub back to Auto (Q5) and a carry keeps the
 * learner's pick; an attach that throws, or an hls.js that can't play, makes no hub and plugs
 * nothing in (on a learner's page the bar's effect has usually made the hub on the link already).
 */
export function startHlsController({ Hls, media, playback, link }: HlsControllerInput): (() => void) | undefined {
  const progress: Progress = {
    stopped: false, parsed: false, playAsked: false, loading: false, from: 0, seeked: false,
    endArmed: true, reported: false, recovered: false, halted: false, quality: UNPLUGGED,
  };
  const ctx: Context = { Hls, media, playback, link, carried: playback.resume === "carry" ? link.carry : null, progress };
  const listening: MediaListening[] = [];
  // wire runs before attachHls returns attached, so the cleanup, and the quality hub's plug once
  // attached, always have the instance it made: the ! tells tsc, which can't see into wire.
  let player!: HlsPlayback;
  const attached = attachHls({
    Hls,
    media,
    src: playback.src,
    wire: (hls) => {
      player = hls;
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
  progress.quality = qualityHubOf(link).plug(hlsQualitySource(player, media), playback.resume);
  return () => stop(ctx, player, attached.destroy, listening);
}

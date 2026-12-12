// The learner's control bar as one pure state (the owner's approved mock of 11 Dec,
// player-controls.html, option B, step 1), and barFacts, what the bar draws from it: P1 before the
// first play (our Play over the poster, the time 0:00, back, forward and the seek bar waiting), P2
// once the video has played, and P3 with the speed menu open. bar-effects.ts feeds it the element's
// readings and each new playback; nothing here touches the element, the page or React.
// A renewal rebuilds the player on the same element, which then reads 0, with no length, until the
// first fragment has buffered and hls.js moves it (hls-controller.ts's position; standingMedia in
// player-effects.ts). So a carry holds the carried time and the last length until the element
// moves, or the clock and the seek bar would flash 0:00 at every renewal. The next step adds the
// captions menu's state (P6), picture in picture's (Q3) and the bar's in the whole player's full
// screen (P8), where it sits over the picture and hides while the video plays, by
// fullScreenBarShown (Q6). While the seek bar has the focus, its spoken value says where the video
// stood when it last moved or stopped, or when the seek bar got the focus, never at each timeupdate,
// so a screen reader doesn't read the time out every second; without the focus it follows the video
// (spoken). Step 2 adds the quality button and its menu (P4, P5, P7): the state keeps what the
// quality port last said in its plain numbers alone, the sizes offered, the choice and the height
// that plays, whatever else a reading might carry, and barFacts draws the button from it
// (qualityFacts, bar-quality.ts). The quality menu opens only while its button is there, and closes
// when the button goes. Since the board's review of step 2, barFacts is told whether the bar is the
// compact one, P7 a's look, as it is told about full screen: the container reads the player's own
// width (bar-width.ts), so the state keeps no flag of its own. Since board row FBQ-MID (the owner's
// approved mock of 11 Dec, od-mocks-fbqmid-1211) it is told the bar's look of three, P2's wide bar,
// M1's middle bar or P7 a's phone bar, and whether the phone bar's buttons wrap onto a second row
// (M5 c). It runs in the browser, Safari 15 included (package.json's browserslist): none of .at,
// findLast or Object.hasOwn.
import { qualityFacts, type QualityFacts } from "./bar-quality";
import { clockTime, spokenPosition, timeReadout } from "./bar-time";
import { fullScreenBarShown } from "./bar-visibility";
import type { BarLook } from "./bar-width";
import type { Playback } from "./hls-controller";
import { PLAYBACK_SPEEDS } from "./playback-choices";
import { isHeight, NO_QUALITY, type QualityReading } from "./quality-port";

/** What the element reads, as the bar takes it (readBar, bar-media.ts). */
export type BarReading = {
  /** The position in seconds, finite. */
  readonly time: number;
  /** The length in seconds as the element gives it: NaN before the metadata, Infinity for a stream with no end. */
  readonly duration: number;
  /** Where the loaded part around the position ends, in seconds, or 0. */
  readonly bufferedEnd: number;
  readonly paused: boolean;
  /** 0 to 1. */
  readonly volume: number;
  readonly muted: boolean;
  /** The speed, playbackRate. */
  readonly rate: number;
};

/** The bar's menus: the captions menu (P6), the speed menu (P3) and the quality menu (P4), one open at a time. */
export type BarMenu = "speed" | "captions" | "quality";

/** Picture in picture's button (Q3): none where the browser doesn't offer it, else off, or on while the video is in it. */
export type PictureInPicture = "none" | "off" | "on";

export type BarState = {
  readonly reading: BarReading;
  /** Whether this video has played: from the element's first play, or a carry of a video that had loaded. */
  readonly started: boolean;
  /** The carried time shown while a renewal's element reads 0, until it moves; else null. */
  readonly hold: number | null;
  /** The last length the element gave for this video, shown while it gives none; NaN before. */
  readonly length: number;
  /** The speeds the menu offers (speedChoices, bar-speeds.ts). */
  readonly speeds: readonly number[];
  readonly menu: BarMenu | null;
  /** The language of the caption track that shows, as the element's text tracks last said, or null: off (P6). */
  readonly captions: string | null;
  /** The language the learner chose last, which C turns back on (toggledCaptions), or null before any. */
  readonly chosen: string | null;
  /** Whether the browser offers picture in picture for this element (Q3). */
  readonly pipOffered: boolean;
  /** Whether the video is in picture in picture. */
  readonly inPip: boolean;
  /**
   * In full screen: when the learner last moved the pointer, tapped or pressed a key, and when the
   * bar last looked at the time, in ms on one clock that never goes back (performance.now). 0 and 0
   * before any, which shows the bar.
   */
  readonly lastActivity: number;
  readonly now: number;
  /**
   * Whether the keyboard focus is in the bar, as noted when the focus came: it keeps the bar shown in
   * full screen, and a focused button there keeps its Space (bar-keys.ts).
   */
  readonly focusInside: boolean;
  /**
   * The position the seek bar says, its aria-valuetext, in seconds. While the seek bar has the focus:
   * where the video stood when it last moved or stopped, or when the seek bar got the focus. NVDA
   * says each change of the focused slider's value text, so one that followed every timeupdate would
   * read the time out once a second over the lecture. Without the focus it follows each timeupdate:
   * a reader whose cursor reaches the seek bar without moving the focus there (VoiceOver's swipe on an
   * iPhone, NVDA's and JAWS's browse mode, TalkBack) reads it as it stands.
   */
  readonly spoken: number;
  /** Whether the seek bar has the focus, which holds its spoken value still. */
  readonly seekFocused: boolean;
  /**
   * Whether the focus is in the player box, as its focus events last said. React hears no event
   * while it commits, so when a commit takes away the control that had the focus (the captions
   * button, for a new version without captions; Mute, the volume or picture in picture, as the bar
   * takes a narrower look) this still says the box had it, while the page reports the body: the new
   * playback's note, or the new look's, then puts it on the video (D16, notePlayback, noteLook).
   */
  readonly focusInBox: boolean;
  /**
   * What the quality port last said (quality-port.ts), in its three plain fields alone: the sizes the
   * screen is offered, by height, the choice, Auto or a height, and the height that plays now.
   */
  readonly quality: QualityReading;
};

/**
 * What changes the bar: the element's first reading once the bar has it, with the speeds it offers
 * and whether the browser offers picture in picture for it (none, left out); an element event, with
 * a fresh reading; a new playback, with where the carry stood; a menu opening or closing; the
 * captions the element's text tracks show, and a language the learner chose; in full screen, the
 * learner's activity and a later look at the time; the focus coming into the bar or leaving it; the
 * seek bar getting the focus, when it says where the video stands, and losing it; the focus coming
 * into the player box or leaving it; and the quality port's reading.
 */
export type BarUpdate =
  | { readonly type: "attached"; readonly reading: BarReading; readonly speeds: readonly number[]; readonly pictureInPicture?: boolean }
  | { readonly type: "event"; readonly event: string; readonly reading: BarReading }
  | { readonly type: "playback"; readonly resume: Playback["resume"] | null; readonly carried: number | null }
  | { readonly type: "menu"; readonly menu: BarMenu | null }
  | { readonly type: "captions"; readonly showing: string | null }
  | { readonly type: "chose"; readonly language: string }
  | { readonly type: "activity" | "tick"; readonly at: number }
  | { readonly type: "focus"; readonly inside: boolean }
  | { readonly type: "seekFocus" | "seekBlur" }
  | { readonly type: "boxFocus"; readonly inside: boolean }
  | { readonly type: "quality"; readonly reading: QualityReading };

/** The seek bar's values, as P2 draws them: whole seconds, the spoken value, and the two fills' widths. */
export type SeekFacts = {
  readonly max: number;
  readonly value: number;
  readonly valueText: string;
  /** The watched part's width, as "7.79%". */
  readonly played: string;
  /** The loaded part's width, never less than the watched part's. */
  readonly buffered: string;
};

/** What the bar draws. */
export type BarFacts = {
  /** P1: our Play over the poster, before the first play, while nothing covers the picture. */
  readonly bigPlay: boolean;
  /** Whether the play button reads Pause. */
  readonly playing: boolean;
  /** Back and forward work, and the seek bar once the length is known. */
  readonly started: boolean;
  /** The position shown, in seconds: the held one during a renewal. */
  readonly at: number;
  /** The length shown, in seconds, or NaN while unknown. */
  readonly span: number;
  /** The seek bar's values, or null for its P1 look: before the first play, or while the length is unknown. */
  readonly seek: SeekFacts | null;
  /** The clock in the row: "3:12 / 41:05", "0:00" before the first play. */
  readonly time: string;
  /** On the phone bar, as on a phone held upright, the position under the seek bar (P7). */
  readonly position: string;
  /** On the phone bar, as on a phone held upright, the length under the seek bar, or "" while unknown (P7). */
  readonly length: string;
  readonly muted: boolean;
  /** The volume slider's value, 0 to 100, and 0 while muted. */
  readonly volume: number;
  readonly speed: number;
  readonly speeds: readonly number[];
  readonly menu: BarMenu | null;
  /** The language of the caption track that shows, or null: off (P6). */
  readonly captions: string | null;
  /** The language the learner chose last, for C. */
  readonly chosen: string | null;
  readonly pictureInPicture: PictureInPicture;
  /** Whether the whole player is in full screen (P8): the bar sits over the picture, and its button reads Exit full screen. */
  readonly fullScreen: boolean;
  /** Whether the bar shows: always in the page; in full screen, by fullScreenBarShown (Q6). */
  readonly barShown: boolean;
  /**
   * Whether the keyboard's focus is in the bar, as noted when it came (focusInside): a focused button
   * there keeps its Space, which presses it (bar-keys.ts). The focus on our Play, outside the bar,
   * counts as none, and its own key handler plays from it, as pressing it does.
   */
  readonly keyboardInBar: boolean;
  /** The quality button and its menu (P4, P5, P7 a), or null for none: fewer than two sizes, or Safari's own player (P7 b). */
  readonly quality: QualityFacts | null;
  /**
   * The bar's look, as barFacts is told from the player's width (bar-width.ts): P2's wide bar; M1's
   * middle bar, P2's row without picture in picture, its quality button reading just "Auto" or the
   * size picked (Q1, Q3); or P7 a's phone bar, with the times under the seek bar, no volume and no
   * picture in picture, the menus right on their buttons, and the quality button's short words too.
   */
  readonly look: BarLook;
  /** Whether the phone bar's buttons wrap onto a second row, where its row would be cut (M5 c): only the phone bar's do. */
  readonly wrap: boolean;
};

/** The element as the bar takes it before it has read one: paused at 0, its own defaults. */
export const NO_READING: BarReading = Object.freeze({
  time: 0, duration: Number.NaN, bufferedEnd: 0, paused: true, volume: 1, muted: false, rate: 1,
});

const READING_FIELDS: readonly (keyof BarReading)[] = ["time", "duration", "bufferedEnd", "paused", "volume", "muted", "rate"];

/** Whether two readings say the same, NaN included. */
const sameReading = (a: BarReading, b: BarReading): boolean => READING_FIELDS.every((field) => Object.is(a[field], b[field]));

/** Whether a duration is a length the bar shows: a finite number of seconds above 0. */
const isLength = (duration: number): boolean => Number.isFinite(duration) && duration > 0;

/**
 * The element events after which the seek bar says where the video stands: each moves the video or
 * stops it, and none comes every second while it plays, as timeupdate and progress do.
 */
const SPOKEN_EVENTS: ReadonlySet<string> = new Set(["seeking", "seeked", "play", "pause", "ended", "emptied"]);

/** The position the bar shows: the held one during a renewal, else the element's. */
const shownAt = ({ hold, reading }: BarState): number => hold ?? reading.time;

/** The state with the changes made, or the very same state when they change nothing, so React skips the render. */
function update(state: BarState, changes: Partial<BarState>): BarState {
  const keys = Object.keys(changes) as (keyof BarState)[];
  return keys.every((key) => Object.is(changes[key], state[key])) ? state : { ...state, ...changes };
}

/** The bar before it has the element: P1, at the element's own defaults, offering every speed. */
export function initialBarState(): BarState {
  return {
    reading: NO_READING, started: false, hold: null, length: Number.NaN, speeds: PLAYBACK_SPEEDS, menu: null,
    captions: null, chosen: null, pipOffered: false, inPip: false, lastActivity: 0, now: 0, focusInside: false, spoken: 0,
    seekFocused: false, focusInBox: false, quality: NO_QUALITY,
  };
}

/** The state with the seek bar saying where the video stands now. */
const spokenNow = (state: BarState): BarState => update(state, { spoken: shownAt(state) });

/**
 * An element event. Its first play starts the video. A seek, even to 0, or a reading past 0 lets a
 * held time go: the element now stands where it reads. A length it gives is kept for when it gives
 * none. Going into picture in picture and coming out say whether the video is in it. A seek, a play,
 * a pause, the end and a reload have the seek bar say where the video stands, and so does each
 * timeupdate while the seek bar doesn't have the focus.
 */
function onEvent(state: BarState, event: string, reading: BarReading): BarState {
  const next = update(state, {
    reading: sameReading(state.reading, reading) ? state.reading : reading,
    started: state.started || event === "play",
    hold: event === "seeking" || reading.time > 0 ? null : state.hold,
    length: isLength(reading.duration) ? reading.duration : state.length,
    inPip: event === "enterpictureinpicture" || (event !== "leavepictureinpicture" && state.inPip),
  });
  return SPOKEN_EVENTS.has(event) || (event === "timeupdate" && !state.seekFocused) ? spokenNow(next) : next;
}

/**
 * A new playback. A new video starts over as P1: unplayed, with nothing held, no length and no menu
 * open, and with the seek bar gone, nothing holds its spoken value. notePlayback has moved a focus
 * on a menu's items to the video first, where Escape, heard only on the menu, couldn't close it. A
 * carry of a video that had loaded counts as played, as after Try again's remount, and holds where
 * it stood when that is past 0, which the seek bar then says, even while the element reads 0. With
 * no playback, during an error or a re-read, nothing changes.
 */
function onPlayback(state: BarState, resume: Playback["resume"] | null, carried: number | null): BarState {
  if (resume === "start") return update(state, { started: false, hold: null, length: Number.NaN, menu: null, seekFocused: false });
  if (resume === null) return state;
  return spokenNow(update(state, { started: state.started || carried !== null, hold: carried !== null && carried > 0 ? carried : null }));
}

/** The port's reading in its three plain fields alone, frozen: only sizes, Auto or a size chosen, and a size or nothing playing. */
function plainQuality({ heights, choice, playing }: QualityReading): QualityReading {
  return Object.freeze({
    heights: Object.freeze(heights.filter(isHeight)), choice: isHeight(choice) ? choice : "auto", playing: isHeight(playing) ? playing : null,
  });
}

const sameQuality = (a: QualityReading, b: QualityReading): boolean => a.choice === b.choice && a.playing === b.playing
  && a.heights.length === b.heights.length && a.heights.every((height, index) => height === b.heights[index]);

/** The quality button and its menu the state draws, its words short (the middle and phone bars, Q3) or whole (the wide bar), or null for none. */
const qualityOf = ({ quality }: BarState, short: boolean): QualityFacts | null => qualityFacts({ ...quality, compact: short });

/** Whether the state draws a quality button: the bar's look changes its words, never whether it is there. */
const hasQualityButton = (state: BarState): boolean => qualityOf(state, false) !== null;

/**
 * The port's reading, kept in its plain fields alone, or the very same state for one that says what
 * the state holds. A reading that takes the button away, as a new video's, closes its menu.
 */
function onQuality(state: BarState, reading: QualityReading): BarState {
  const heard = plainQuality(reading);
  const next = update(state, { quality: sameQuality(heard, state.quality) ? state.quality : heard });
  return next.menu === "quality" && !hasQualityButton(next) ? update(next, { menu: null }) : next;
}

/** The bar's next state, for useReducer. An update that changes nothing gives back the very same state. */
export function barReducer(state: BarState, change: BarUpdate): BarState {
  switch (change.type) {
    case "attached":
      return spokenNow(update(state, {
        reading: sameReading(state.reading, change.reading) ? state.reading : change.reading,
        speeds: change.speeds,
        pipOffered: change.pictureInPicture === true,
      }));
    case "event":
      return onEvent(state, change.event, change.reading);
    case "playback":
      return onPlayback(state, change.resume, change.carried);
    case "menu":
      // Only its button opens the quality menu: without the button there is none to open.
      return change.menu === "quality" && !hasQualityButton(state) ? state : update(state, { menu: change.menu });
    case "captions":
      return update(state, { captions: change.showing });
    case "chose":
      return update(state, { chosen: change.language });
    case "activity":
      return update(state, { lastActivity: change.at, now: change.at });
    case "tick":
      return update(state, { now: change.at });
    case "focus":
      return update(state, { focusInside: change.inside });
    case "seekFocus":
      return spokenNow(update(state, { seekFocused: true }));
    case "seekBlur":
      return spokenNow(update(state, { seekFocused: false }));
    case "boxFocus":
      return update(state, { focusInBox: change.inside });
    case "quality":
      return onQuality(state, change.reading);
  }
}

/** A share of the length as a width, to two decimals, within 0% and 100%: "7.79%". */
const widthOf = (seconds: number, span: number): string => `${Number((Math.min(Math.max(seconds / span, 0), 1) * 100).toFixed(2))}%`;

/** The seek bar's values for a position within a known length, saying the spoken position (BarState's spoken). */
function seekFacts(at: number, span: number, bufferedEnd: number, spoken: number): SeekFacts {
  return {
    max: Math.floor(span),
    value: Math.floor(Math.min(at, span)),
    valueText: spokenPosition(spoken, span),
    played: widthOf(at, span),
    buffered: widthOf(Math.max(bufferedEnd, at), span),
  };
}

/** The volume slider's value: whole percents, 0 while muted, and 0 for a volume that isn't a number. */
const sliderVolume = ({ volume, muted }: BarReading): number =>
  muted || !Number.isFinite(volume) ? 0 : Math.round(Math.min(Math.max(volume, 0), 1) * 100);

/** Picture in picture's button: none where the browser doesn't offer it, else on while the video is in it. */
const pictureInPictureOf = ({ pipOffered, inPip }: BarState): PictureInPicture => {
  if (!pipOffered) return "none";
  return inPip ? "on" : "off";
};

/**
 * Whether the bar shows: always in the page, where it sits under the picture; in the whole player's
 * full screen, where it sits over it, by fullScreenBarShown (Q6): it hides 3 seconds after the last
 * pointer move, tap or key while the video plays, never while a menu is open or the focus is in it.
 */
const barShownOf = (state: BarState, fullScreen: boolean): boolean => !fullScreen || fullScreenBarShown({
  playing: !state.reading.paused, lastActivity: state.lastActivity, now: state.now, menuOpen: state.menu !== null, focusInside: state.focusInside,
});

/**
 * What the bar draws for the state, whether the container's loading or error look covers the
 * picture, which hides our Play, whether the whole player is in full screen (P8), and the bar's look
 * and whether the phone bar's buttons wrap, as the container read the player's width (bar-width.ts):
 * the wide bar on one row unless told, and no other look's buttons wrap. Until the first play the
 * time reads 0:00 and the seek bar is off (P1); after it, the position shown is the held one during
 * a renewal, and the length the element's own, or the last it gave.
 */
export function barFacts(state: BarState, covered: boolean, fullScreen = false, look: BarLook = "wide", wrap = false): BarFacts {
  const { reading, started, speeds, menu } = state;
  const at = shownAt(state);
  const span = isLength(reading.duration) ? reading.duration : state.length;
  const seekable = started && isLength(span);
  return {
    bigPlay: !started && !covered,
    playing: !reading.paused,
    started,
    at,
    span,
    seek: seekable ? seekFacts(at, span, reading.bufferedEnd, state.spoken) : null,
    time: started ? timeReadout(at, span) : clockTime(0),
    position: clockTime(started ? at : 0),
    length: seekable ? clockTime(span) : "",
    muted: reading.muted,
    volume: sliderVolume(reading),
    speed: reading.rate,
    speeds,
    menu,
    captions: state.captions,
    chosen: state.chosen,
    pictureInPicture: pictureInPictureOf(state),
    fullScreen,
    barShown: barShownOf(state, fullScreen),
    keyboardInBar: state.focusInside,
    quality: qualityOf(state, look !== "wide"),
    look,
    wrap: look === "phone" && wrap,
  };
}

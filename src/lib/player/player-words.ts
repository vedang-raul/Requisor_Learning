// Every word the lesson player shows (plan task 4.2.10, decisions D7 and D11), quoted from the
// approved mock (player.html, outside the repo; tests/unit/player/player-words.test.ts holds the
// literals). One module, so a change of wording is one edit: the P5 sentence is open question 1.
// Apostrophes are straight, and the loading line ends in one U+2026, as video-embed.tsx's does.
import type { PlayerError } from "./playback-errors";

/** An error screen's two lines: what happened, then what to do. */
export type ErrorWords = { readonly title: string; readonly detail: string };

export type PlayerWords = {
  /** P2: while the session or the first part of the video loads. */
  readonly loading: string;
  /** P2 c: added under the loading line after 10 s. */
  readonly stillLoading: string;
  /** P4 a to d. */
  readonly errors: Readonly<Record<PlayerError, ErrorWords>>;
  readonly tryAgain: string;
  readonly signIn: string;
  readonly dismiss: string;
  /** P5: under the video after it was replaced. */
  readonly videoUpdated: string;
  /** P6 b: under the video after the tutor's edit went live. */
  readonly videoEdited: string;
  /** P7: above a lesson that changed after a refused session. */
  readonly lessonUpdated: string;
};

export const PLAYER_WORDS: PlayerWords = {
  loading: "Loading video\u2026",
  stillLoading: "Still loading. A slow connection can take a little longer.",
  errors: {
    a: { title: "This video couldn't be played.", detail: "Check your connection, then try again." },
    b: { title: "Videos aren't available right now.", detail: "Try again later." },
    c: { title: "Too many tries in a short time.", detail: "Wait a minute, then try again." },
    d: { title: "You've been signed out.", detail: "Sign in again to keep watching." },
  },
  tryAgain: "Try again",
  signIn: "Sign in",
  dismiss: "Dismiss",
  // The approved frame's full sentence rather than the P5 heading's shorter one: it tells the
  // learner why the time went back to the start (open question 1).
  videoUpdated: "This video was updated, so it starts from the beginning.",
  // The video carries on at the same time, which the edit may have moved to another part of the
  // talk, so the note says why (decision 24, the mock's option b).
  videoEdited: "The tutor edited this video, so some parts may have moved.",
  lessonUpdated: "This lesson was updated.",
};

/** A unit of a time the seek bar says (P2): "1 hour", "2 minutes", "12 seconds". */
export type SpokenUnit = "hour" | "minute" | "second";

// Each unit's word for exactly 1, and for any other count, 0 included.
const UNIT_WORDS: Readonly<Record<SpokenUnit, readonly [one: string, other: string]>> = {
  hour: ["hour", "hours"],
  minute: ["minute", "minutes"],
  second: ["second", "seconds"],
};

/**
 * The control bar's words (the owner's approved mock of 11 Dec, player-controls.html, option B), as
 * P1 to P8 list them: the buttons' and sliders' names, which a screen reader says, the menus'
 * headings and choices, and the words of the seek bar's spoken value. Since B's second step, the
 * quality button's and its menu's too (P1, P2, P4, P5 and P7 a), which bar-quality.ts puts
 * together. The speeds read as speedLabel gives them ("1.5x", bar-speeds.ts), and bar-time.ts puts
 * the spoken times together from these words.
 */
export type PlayerBarWords = {
  /** P1: the Play button, over the poster before the first play, and on the bar while paused. */
  readonly play: string;
  /** P2: the same button while the video plays. */
  readonly pause: string;
  readonly back: string;
  readonly forward: string;
  /** P2: the mute button. There is no "Unmute": the button reports its state with aria-pressed. */
  readonly mute: string;
  /** P2: the volume slider. */
  readonly volume: string;
  /** P3: the speed menu's heading. */
  readonly speed: string;
  /** P2 and P3: the speed button's name, with the speed it shows, as "Speed: 1x". */
  readonly speedButton: (speed: string) => string;
  /** P2: the captions button's name, and P6: its menu's heading. */
  readonly captions: string;
  /** P6: the captions menu's first choice. */
  readonly captionsOff: string;
  /**
   * P6: the English track, as the captions menu lists it. The menu lists each track by the label its
   * session gives it, and the automatic English captions' is this word (AUTO_CAPTION_LABEL).
   */
  readonly english: string;
  readonly pictureInPicture: string;
  /** P2: the full screen button's name outside full screen. */
  readonly fullScreen: string;
  /** P8: the same button's name in full screen. */
  readonly exitFullScreen: string;
  /** P2: the seek bar's name. Its spoken value is spokenPosition's (bar-time.ts), in the two words below. */
  readonly position: string;
  /** P2: a count of a unit in the seek bar's spoken value, in the singular for exactly 1: "1 minute", "12 seconds". */
  readonly counted: (unit: SpokenUnit, count: number) => string;
  /** P2: the seek bar's spoken value, the position of the length: "3 minutes 12 seconds of 41 minutes 5 seconds". */
  readonly positionOf: (position: string, length: string) => string;
  /** P4: the quality menu's heading. */
  readonly quality: string;
  /** P2, P4 and P5: the quality button's name, with the text it shows, as "Quality: Auto (720p)". */
  readonly qualityButton: (quality: string) => string;
  /** P1: the quality button before the video starts; P7 a: the button on the phone bar, as on a phone held upright; and M1: on the middle bar (FBQ-MID, Q3). */
  readonly auto: string;
  /** P2, P4 and P5: Auto with the size it plays now, on the button and in the menu, as "Auto (720p)". */
  readonly autoPlaying: (size: string) => string;
  /** P4 and P5: a size the video is made in, named by its height, as "720p". */
  readonly size: (height: number) => string;
};

export const PLAYER_BAR_WORDS: PlayerBarWords = {
  play: "Play",
  pause: "Pause",
  back: "Back 10 seconds",
  forward: "Forward 10 seconds",
  mute: "Mute",
  volume: "Volume",
  speed: "Speed",
  speedButton: (speed) => `Speed: ${speed}`,
  captions: "Captions",
  captionsOff: "Off",
  english: "English",
  pictureInPicture: "Picture in picture",
  fullScreen: "Full screen",
  exitFullScreen: "Exit full screen",
  position: "Video position",
  counted: (unit, count) => `${count} ${UNIT_WORDS[unit][count === 1 ? 0 : 1]}`,
  positionOf: (position, length) => `${position} of ${length}`,
  quality: "Quality",
  qualityButton: (quality) => `Quality: ${quality}`,
  auto: "Auto",
  autoPlaying: (size) => `Auto (${size})`,
  size: (height) => `${height}p`,
};

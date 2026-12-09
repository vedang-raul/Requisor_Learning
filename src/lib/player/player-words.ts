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

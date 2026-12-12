"use client";

// The learner's control bar (the owner's approved mock of 11 Dec, player-controls.html, option B,
// step 1, which reverses decision 24 for learners only): the thin client component that puts it
// together. The bar's state lives in one reducer (bar-state.ts), barFacts says what it draws, and
// playerBox draws it (bar-view.tsx). Seven one-line effects hand the work to their helpers: the
// element, from the moment React has attached it, which is when the kept speed is applied, once for
// each new bar, that is each lesson's video (Q5), and when the captions it shows and whether the
// browser offers picture in picture are read (bar-effects.ts); each new playback, with where the
// carry stood, whose new video's start moves a focus in the bar to the video, as does any new
// playback for a focus that fell to the page with the control that had it, while the box had it
// (D16); the open menu, the speed's, the captions' or the quality's; while the whole player is in
// full screen, the learner's activity, which the bar hides 3 seconds after (Q6, bar-activity.ts),
// with the player box, where a tap that finds the bar hidden only brings it back; the bar showing
// or hiding, which is noted for that tap, and moves a focus a mouse click left in it to the video
// as it hides (noteBarShown); since step 2, the quality port on the link, once for the link's life
// (watchQuality, P4); and since the verify of the board's fix, the bar turning compact, which takes
// Mute, the volume and picture in picture away, so a focus that fell to the page with one goes to
// the video (D16), and since board row FBQ-MID every change of its look that takes a control away
// (noteLook), the bar noting the look it last drew. The bar keeps the port's readings, plain
// numbers, in its state, never the port: its handlers reach the port through the link as they run.
// The handlers come from bar-handlers.ts, and every speed goes through the controllers' setSpeed.
// The container tells the bar whether the whole player is in full screen and hands it the frame to
// put there (P8), and, since the board's review of step 2, the bar's look, which it reads from the
// player's own width (bar-width.ts): since FBQ-MID one of three, P2's wide bar, M1's middle bar or
// P7 a's phone bar, with whether the phone bar's buttons wrap onto a second row (M5 c), and barFacts
// is told both. HlsPlayer renders it, around the video, for a learner's page only: the tutor's
// editors keep the browser's own controls. Its window and document are read only as an effect or a
// handler runs, since a server render has neither.
import { useEffect, useReducer, useRef, type ReactNode } from "react";
import { watchActivity } from "@/lib/player/bar-activity";
import { noteBarShown, noteLook, notePlayback, watchBarMedia, watchMenu, watchQuality } from "@/lib/player/bar-effects";
import { barHandlers } from "@/lib/player/bar-handlers";
import { barFacts, barReducer, initialBarState } from "@/lib/player/bar-state";
import type { BarLook } from "@/lib/player/bar-width";
import type { Playback, PlayerLink } from "@/lib/player/hls-controller";
import { qualityPortOf } from "@/lib/player/quality-port";
import { playerBox } from "./bar-view";
import type { CaptionChoice } from "./captions-menu";

/** What the container tells a learner's player about its bar. */
export type LearnerBar = {
  /** Whether the container's loading or error look covers the picture, which hides our Play over the poster. */
  readonly covered: boolean;
  /** Whether the whole player, the container's frame, is in full screen, as the page last said (P8). */
  readonly fullScreen: boolean;
  /**
   * The bar's look, as the container read the player's width from its frame (watchPlayerWidth), in
   * the page or in full screen: P2's wide bar, M1's middle bar or P7 a's phone bar. The wide one until
   * the frame's width is read.
   */
  readonly look: BarLook;
  /** Whether the phone bar's buttons wrap onto a second row, where its row at its longest would be cut (M5 c). */
  readonly wrap: boolean;
  /** The container's frame: the whole player, with the overlay and the note, which the full-screen button puts in full screen. */
  readonly frame: { readonly current: HTMLElement | null };
};

export type PlayerBarProps = {
  /** The video's ref, which React fills before any effect runs. */
  readonly video: { readonly current: HTMLVideoElement | null };
  /** The playback request the player plays, whose each new object is a new instance. */
  readonly playback: Playback | null;
  /**
   * The container's link, whose carry says where a renewal's instance carries on from, and whose
   * quality hub every hls.js instance plugs into, made there by whichever asks first (qualityPortOf).
   */
  readonly link: Pick<PlayerLink, "carry" | "quality">;
  /** Whether Safari's own HLS plays the element, which stops the speeds at 2x (bar-speeds.ts). */
  readonly nativeHls: (media: Pick<HTMLMediaElement, "canPlayType">) => boolean;
  readonly covered: boolean;
  readonly fullScreen: boolean;
  readonly look: LearnerBar["look"];
  /** Drawn on two rows (M5 c); the focus rule needs none of it, since the wrap takes no control away. */
  readonly wrap: LearnerBar["wrap"];
  readonly frame: LearnerBar["frame"];
  /** The video's caption tracks, as its <track> children list them, for the captions menu (P6). */
  readonly captions: readonly CaptionChoice[];
  /** The video element. */
  readonly children: ReactNode;
};

/** The window's own timer functions, as they are, since the helper calls them bare. Read only as an effect runs. */
const windowTimers = () => ({ setTimer: window.setTimeout, clearTimer: window.clearTimeout });

export function PlayerBar({ video, playback, link, nativeHls, covered, fullScreen, look, wrap, frame, captions, children }: PlayerBarProps) {
  const [state, dispatch] = useReducer(barReducer, undefined, initialBarState);
  const box = useRef<HTMLDivElement>(null);
  const speed = { anchor: useRef<HTMLDivElement>(null), button: useRef<HTMLButtonElement>(null), menu: useRef<HTMLDivElement>(null) };
  const captionsRefs = { anchor: useRef<HTMLDivElement>(null), button: useRef<HTMLButtonElement>(null), menu: useRef<HTMLDivElement>(null) };
  // Whether the last bar drawn showed, as noteBarShown notes it after each change, for the activity watcher.
  const seen = useRef(true);
  const qualityRefs = { anchor: useRef<HTMLDivElement>(null), button: useRef<HTMLButtonElement>(null), menu: useRef<HTMLDivElement>(null) };
  // The look the bar last drew, which noteLook weighs each new look against. Made last, so the other refs keep their places.
  const drawnLook = useRef(look);
  const menus = { speed, captions: captionsRefs, quality: qualityRefs };
  const open = state.menu === null ? null : menus[state.menu];
  const facts = barFacts(state, covered, fullScreen, look, wrap);

  // Once for the bar's life: the element stays the same through every playback, so full screen and
  // the volume stay too (D5), and a remount, after Try again, is a new bar.
  useEffect(() => watchBarMedia({ media: video.current, nativeHls, view: window, doc: document, dispatch }), []);
  useEffect(() => notePlayback({ playback, link, dispatch, doc: document, box: box.current, media: video.current, boxHadFocus: state.focusInBox }), [playback]);
  useEffect(() => watchMenu({ open: open !== null, doc: document, box: box.current, anchor: open?.anchor.current ?? null, menu: open?.menu.current ?? null, dispatch }), [state.menu]);
  useEffect(() => watchActivity({ on: fullScreen, doc: document, box: box.current, now: () => performance.now(), shown: () => seen.current, ...windowTimers(), dispatch }), [fullScreen]);
  useEffect(() => noteBarShown({ shown: facts.barShown, seen, doc: document, box: box.current, media: video.current }), [facts.barShown]);
  useEffect(() => watchQuality({ port: qualityPortOf(link), dispatch }), [link]);
  useEffect(() => noteLook({ look, drawn: drawnLook, boxHadFocus: state.focusInBox, doc: document, media: video.current, dispatch }), [look]);

  const languages = captions.map(({ language }) => language);
  const handlers = barHandlers({
    media: () => video.current, facts, dispatch, view: () => window, menus, doc: () => document, frame, languages, quality: () => qualityPortOf(link),
  });
  return playerBox({ facts, handlers, refs: { box, speed, captions: captionsRefs, quality: qualityRefs }, tracks: captions, children });
}

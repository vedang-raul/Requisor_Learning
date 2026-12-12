// The learner's player with our own control bar (the owner's approved mock of 11 Dec,
// player-controls.html, option B, step 1): the player box, which holds the keyboard focus for the
// player's keys (Q4), the video, our Play over the poster before the first play (P1), and the bar
// under the picture (P2): the seek bar, then play or pause, back 10 s, forward 10 s, mute and the
// volume, and the time, then captions (P6), the speed (P3), since step 2 the quality (P4, P5, P7),
// picture in picture (Q3) and full screen (P8); or, while the player is too narrow for that row, by
// the look the facts say (bar-width.ts, board row FBQ-MID): M1's middle bar, P2's row without picture
// in picture, or P7 a's phone bar, with the times under the seek bar and no volume, clock or picture
// in picture in the row, whose buttons wrap onto a second row where even that row would be cut
// (M5 c). In the page the bar sits just below the box, in the room the frame keeps for it
// (bar-room.ts), so it never covers the slides or the captions, and the container's loading and
// error looks cover the picture alone. In the whole player's full screen the box fills the screen
// and the bar sits over the picture's bottom, on a fade to black, hiding while the video plays
// (Q6), with the pointer. Its marks are white, and it carries the on-dark marker, so the
// high-contrast rules keep its greys light (globals.css). Plain functions, no hooks, so the tests
// render them as they are; no "use client": only the bar's client component renders them.
import type { ReactElement, ReactNode, Ref } from "react";
import { Pause, Play, RotateCcw, RotateCw, type LucideIcon } from "lucide-react";
import type { BarHandlers } from "@/lib/player/bar-handlers";
import type { BarFacts } from "@/lib/player/bar-state";
import { PLAYER_BAR_WORDS } from "@/lib/player/player-words";
import { FOCUS_RING, ICON, ICON_BUTTON } from "./bar-look";
import { barHeight } from "./bar-room";
import { phoneTimes, seekBar, volumeControl } from "./bar-sliders";
import { captionsMenu, type CaptionChoice } from "./captions-menu";
import type { MenuRefs } from "./menu-parts";
import { qualityMenu } from "./quality-menu";
import { fullScreenButton, pictureInPictureButton } from "./screen-buttons";
import { speedMenu } from "./speed-menu";

/** Where React writes the bar's elements: the player box, and each menu's. */
export type BarRefs = { readonly box: Ref<HTMLDivElement>; readonly speed: MenuRefs; readonly captions: MenuRefs; readonly quality: MenuRefs };

export type PlayerBoxProps = {
  readonly facts: BarFacts;
  readonly handlers: BarHandlers;
  readonly refs: BarRefs;
  /** The video's caption tracks, for the captions menu (P6); with none, the bar has no captions button. */
  readonly tracks: readonly CaptionChoice[];
  /** The video element. */
  readonly children: ReactNode;
};

const BOX = "relative focus:outline-none";
// P8: in the whole player's full screen the box fills the screen, and the pointer hides with the bar.
const FULL_SCREEN_BOX = "relative h-full w-full focus:outline-none";
const BAR = "absolute inset-x-0 top-full flex flex-col bg-zinc-950 px-2.5 pb-1.5 pt-0.5 text-white on-dark";
// P8 (.fsbar): over the picture's bottom, on a fade from clear to black at 84%, with 44 px of the
// fade above the seek bar, 20 px in from the sides and 10 px up from the bottom, drawn over the
// overlay's loading wash. It fades out and in by its opacity alone. Hidden, it takes no pointer, so a
// tap lands on the picture, but its controls stay in the tab order and before a screen reader:
// hidden with visibility, Chrome and Edge would drop a focus a mouse click had left in it to the
// page, where the player's keys stop. The keyboard's focus coming into it shows it again
// (onBarFocus), and a focus the mouse left there goes to the video as it hides (noteBarShown).
const FULL_SCREEN_BAR = "absolute inset-x-0 bottom-0 z-10 flex flex-col bg-gradient-to-b from-black/0 to-black/[.84] px-5 pb-2.5 pt-11"
  + " text-white on-dark transition-opacity duration-300";
const HIDDEN = "pointer-events-none opacity-0";
const ROW = "flex h-10 items-center gap-0.5";
// The phone bar's one row is relative: its menus open from its right edge, as the wrapped row's do
// (below; menu-parts.tsx), since FB-LANGS D7 (U13 (a)). The middle and wide rows don't change.
const ROW_PHONE = `relative ${ROW}`;
// M5 c: the phone bar's buttons on two rows of h-10, h-20 in all, as the bar's height counts them
// (bar-room.ts), in the one row element, so React keeps each button, and the focus on it, as the bar
// wraps and unwraps (noteLook runs for no wrap). Play, back and forward keep the first row, and a
// full-width break sends captions, the speed, the quality and full screen to the second, at its
// right: full screen too, so the Tab order is the drawn order (Q6). The break is a line of its own,
// 0 px high, so content-evenly leaves an equal 0.125 rem above the first row, on each side of the
// break and below the second: each row's 2.25 rem buttons sit in the middle of its 2.5 rem, as
// items-center puts them in a row of h-10. The row is relative: while it wraps its menus open from
// its right edge, so none runs past the frame, whichever button it belongs to (menu-parts.tsx).
const ROW_WRAPPED = "relative flex h-20 flex-wrap content-evenly items-center justify-end gap-x-0.5";
const ROW_BREAK = "basis-full";
// P1: the approved player mock's Play over the poster (.bigplay), as a real button. It sits on the
// picture, so its white focus ring stands 2 px off its white edge, on black.
const BIG_PLAY = "absolute left-1/2 top-1/2 flex aspect-square w-[clamp(40px,11%,72px)] -translate-x-1/2 -translate-y-1/2 items-center"
  + ` justify-center rounded-full border-2 border-white/85 bg-zinc-950/55 p-0 text-white ${FOCUS_RING} focus-visible:ring-offset-2`
  + " focus-visible:ring-offset-black";
const BIG_PLAY_ICON = "ml-[8%] h-2/5 w-2/5";
// The 10 on the back and forward arrows, as the mock sets it: 8 px bold, in the middle of the icon.
const TEN = "absolute inset-x-0 top-1/2 -mt-[3px] text-center text-[8px] font-bold leading-[8px]";
const TIME = "flex-none whitespace-nowrap px-2 text-[13px] font-medium tabular-nums text-zinc-200";
const GROW = "min-w-2 flex-1";

/** The box: as the video in the page; the whole screen in full screen, where the pointer hides with the bar. */
function boxLook({ fullScreen, barShown }: BarFacts): string {
  if (!fullScreen) return BOX;
  return barShown ? FULL_SCREEN_BOX : `${FULL_SCREEN_BOX} cursor-none`;
}

/** The row of buttons: two rows where the phone bar wraps (M5 c), else one, relative on the phone bar so its menus open from its right end (U13 (a)). */
function rowLook({ look, wrap }: BarFacts): string {
  if (wrap) return ROW_WRAPPED;
  return look === "phone" ? ROW_PHONE : ROW;
}

/** The bar: under the picture in the page, as high as its look and its rows make it; over it in full screen, hidden while barShown says so (Q6). */
function barLook({ fullScreen, barShown, look, wrap }: BarFacts): string {
  if (!fullScreen) return `${BAR} ${barHeight(look, wrap)}`;
  return barShown ? FULL_SCREEN_BAR : `${FULL_SCREEN_BAR} ${HIDDEN}`;
}

/**
 * Our Play over the poster (P1): pressing it, as pressing the picture, starts the video. It goes as
 * the video plays, so its handler moves the focus to the video (D16), and so does its key handler,
 * which hears K, and Space where the player takes it, before the box does.
 */
function bigPlay({ onBigPlay, onBigPlayKey }: BarHandlers): ReactElement {
  return (
    <button type="button" aria-label={PLAYER_BAR_WORDS.play} onClick={onBigPlay} onKeyDown={onBigPlayKey} className={BIG_PLAY}>
      <Play className={BIG_PLAY_ICON} fill="currentColor" aria-hidden="true" />
    </button>
  );
}

/** Play while paused, Pause while playing. */
function playButton({ playing }: BarFacts, { onPlay }: BarHandlers): ReactElement {
  return (
    <button type="button" aria-label={playing ? PLAYER_BAR_WORDS.pause : PLAYER_BAR_WORDS.play} onClick={onPlay} className={ICON_BUTTON}>
      {playing ? <Pause className={ICON} fill="currentColor" stroke="none" aria-hidden="true" /> : <Play className={ICON} fill="currentColor" aria-hidden="true" />}
    </button>
  );
}

/** Back or forward 10 s, waiting until the first play (P1). */
function skipButton(name: string, Icon: LucideIcon, started: boolean, onSkip: () => void): ReactElement {
  return (
    <button type="button" aria-label={name} disabled={!started} onClick={onSkip} className={ICON_BUTTON}>
      <Icon className={ICON} aria-hidden="true" />
      <span aria-hidden="true" className={TEN}>10</span>
    </button>
  );
}

/**
 * The bar (P1 to P8, M1, M5 c). The focus coming in and leaving keeps it shown in full screen (Q6).
 * Each control keeps its slot in the row whatever the look and the wrap, so React keeps it.
 */
function controlBar(facts: BarFacts, handlers: BarHandlers, refs: BarRefs, tracks: readonly CaptionChoice[]): ReactElement {
  return (
    <div className={barLook(facts)} onFocus={handlers.onBarFocus} onBlur={handlers.onBarBlur}>
      {seekBar(facts, handlers)}
      {phoneTimes(facts)}
      <div className={rowLook(facts)}>
        {playButton(facts, handlers)}
        {skipButton(PLAYER_BAR_WORDS.back, RotateCcw, facts.started, handlers.onBack)}
        {skipButton(PLAYER_BAR_WORDS.forward, RotateCw, facts.started, handlers.onForward)}
        {volumeControl(facts, handlers)}
        {facts.look === "phone" ? null : <span className={TIME}>{facts.time}</span>}
        <span className={GROW} />
        {facts.wrap ? <span className={ROW_BREAK} /> : null}
        {captionsMenu(facts, handlers, refs.captions, tracks)}
        {speedMenu(facts, handlers, refs.speed)}
        {qualityMenu(facts, handlers, refs.quality)}
        {pictureInPictureButton(facts, handlers)}
        {fullScreenButton(facts, handlers)}
      </div>
    </div>
  );
}

/**
 * The player box: the video, our Play over the poster until the first play while nothing covers the
 * picture, and the bar. A click on the picture puts the focus in it, on the video, so the keys work
 * from then on, and only while the focus is in it. It notes whether it holds the focus, for a control
 * that goes with the focus on it (D16).
 */
export function playerBox({ facts, handlers, refs, tracks, children }: PlayerBoxProps): ReactElement {
  return (
    <div
      ref={refs.box}
      tabIndex={-1}
      onKeyDown={handlers.onKeyDown}
      onClick={handlers.onClick}
      onFocus={handlers.onBoxFocus}
      onBlur={handlers.onBoxBlur}
      className={boxLook(facts)}
    >
      {children}
      {facts.bigPlay ? bigPlay(handlers) : null}
      {controlBar(facts, handlers, refs, tracks)}
    </div>
  );
}

// What the learner's control bar does when it is used (the owner's approved mock of 11 Dec,
// player-controls.html, option B), as the handlers its view takes: the keys while the player has
// focus (Q4, bar-keys.ts's decisions), a click on the picture (P1: pressing anywhere on it starts the
// video; after that it pauses and plays, as the browser's own controls did), the buttons, the two
// sliders, the speed menu (P3) and the captions menu (P6), picture in picture (Q3) and full screen
// (P8). Every speed goes through the controllers' setSpeed and is kept for the next lesson
// (pickSpeed, bar-media.ts). Back and forward, by button, key or the seek bar's arrows, wait for the
// first play, as P1 draws their buttons, and move from the position the bar shows. The two menus
// follow one pattern: a menu's pick, Escape and Tab close it and put the focus back on its own
// button. C turns captions off while a track shows, and back on in the language chosen last
// (toggledCaptions); F and the full-screen button put the whole player's frame in full screen, or
// take it out (toggleFullScreen). Step 2's quality menu (P4, P5, P7) follows the same pattern: its
// button reads the sizes again through the quality port each time it opens the menu, so a window
// moved to a bigger screen gets 1080p (P4's notes), and a pick goes through the port; no key reaches
// it (Q4). The port is reached as a handler runs, never while the bar draws. The events come in as
// the fields a keydown, a click or a blur has, so React's fit and Jest can stand in for them.
import type { BarDispatch } from "./bar-effects";
import { showCaptions, type CaptionTracks } from "./bar-captions";
import { barKeyDecision, keyboardFocus, toggledCaptions, type BarAction, type BarKeyPress } from "./bar-keys";
import {
  pickSpeed, seekTo, setVolume, skipFrom, toggleMute, togglePictureInPicture, togglePlay, type BarMedia, type PictureVideo,
} from "./bar-media";
import { menuMove, moveMenuFocus, type MenuElement } from "./bar-menu";
import { steppedSpeed } from "./bar-speeds";
import type { BarFacts, BarMenu } from "./bar-state";
import type { StorageView } from "./kept-speed";
import { focusQuietly, toggleFullScreen } from "./page-actions";
import { SKIP_SECONDS } from "./playback-choices";
import type { QualityChoice, QualityPort } from "./quality-port";

/** A keydown as the handlers read it. React's KeyboardEvent fits it. */
export type BarKeyEvent = BarKeyPress & { preventDefault(): void; stopPropagation(): void };

/** A click as the handlers read it. React's MouseEvent fits it. */
export type BarClick = { readonly target: unknown; readonly defaultPrevented?: boolean };

/** A focus as the bar reads it: the element that got it. React's FocusEvent fits it. */
export type BarFocus = { readonly target: unknown };

/** A blur as the bar reads it: where the focus left and where it went. React's FocusEvent fits it. */
export type BarBlur = { readonly currentTarget: Pick<Node, "contains">; readonly relatedTarget: unknown };

/** The handlers the bar's view takes. */
export type BarHandlers = {
  /** The player box's keys, while the focus is anywhere in it. */
  readonly onKeyDown: (event: BarKeyEvent) => void;
  /** A click in the player box: on the picture it plays or pauses. */
  readonly onClick: (event: BarClick) => void;
  /** The bar's Play or Pause. */
  readonly onPlay: () => void;
  /**
   * Our Play over the poster (P1): plays, then moves the focus to the video, since the button goes
   * once the video plays or the loading look covers the picture (D16).
   */
  readonly onBigPlay: () => void;
  /** Our Play's own keys, heard before the box's: one that plays from it, K or Space, presses it (D16). */
  readonly onBigPlayKey: (event: BarKeyEvent) => void;
  readonly onBack: () => void;
  readonly onForward: () => void;
  /** The seek bar, with the second it gives. */
  readonly onSeek: (seconds: number) => void;
  /** The seek bar's own keys: its arrows move 10 s, as J and L do. */
  readonly onSeekKey: (event: BarKeyEvent) => void;
  /** The seek bar getting the focus: its spoken value, which stays put while the video plays, says where the video stands. */
  readonly onSeekFocus: () => void;
  /** The seek bar losing the focus: its spoken value follows the video again. */
  readonly onSeekBlur: () => void;
  readonly onMute: () => void;
  /** The volume slider, with its value, 0 to 100. */
  readonly onVolume: (value: number) => void;
  /** The speed button: opens the menu, or closes it. */
  readonly onSpeedButton: () => void;
  /** A speed picked in the menu. */
  readonly onSpeed: (speed: number) => void;
  /** The captions button: opens its menu, or closes it (P6). */
  readonly onCaptionsButton: () => void;
  /** A choice in the captions menu: a track's language, or null for Off. */
  readonly onCaptions: (language: string | null) => void;
  /** The quality button: reads the sizes again and opens its menu with them, or closes it (P4). */
  readonly onQualityButton: () => void;
  /** A choice in the quality menu: Auto, or a size by its height. */
  readonly onQuality: (choice: QualityChoice) => void;
  /** The keys of a menu's button and its menu, together, for any of the menus. */
  readonly onMenuKey: (event: BarKeyEvent) => void;
  /** The picture-in-picture button (Q3). */
  readonly onPictureInPicture: () => void;
  /** The full-screen button, which reads Exit full screen in full screen (P8). */
  readonly onFullScreen: () => void;
  /** The focus coming to something in the bar: the keyboard's keeps it shown in full screen (Q6). */
  readonly onBarFocus: (event: BarFocus) => void;
  /** The focus leaving something in the bar: for somewhere outside it, the bar may hide again. */
  readonly onBarBlur: (event: BarBlur) => void;
  /** The focus coming to anything in the player box, which notes it holds the focus (D16). */
  readonly onBoxFocus: () => void;
  /** The focus leaving something in the player box: for somewhere outside it, the box notes it no longer holds it. */
  readonly onBoxBlur: (event: BarBlur) => void;
};

/** One menu's button, which gets the focus back when the menu closes, and the menu, while it is open. */
export type MenuHandles = {
  readonly button: { readonly current: Pick<HTMLElement, "focus"> | null };
  readonly menu: { readonly current: MenuElement | null };
};

/**
 * The video element as the handlers move it: what the bar moves, picture in picture, its text
 * tracks, an iPhone's own full screen, and the focus, which it takes when our Play goes (D16).
 */
export type HandledMedia = BarMedia & PictureVideo & Pick<HTMLElement, "focus"> & {
  readonly textTracks?: CaptionTracks;
  readonly webkitEnterFullscreen?: () => unknown;
};

export type BarHandlerInput = {
  /** The video element, read as each handler runs, or null before React has attached it. */
  readonly media: () => HandledMedia | null;
  /** What this render draws: the position shown, the length, the speeds, the captions and the menu. */
  readonly facts: BarFacts;
  readonly dispatch: BarDispatch;
  /** Where a picked speed is kept: the window, read as a handler runs, since a server render has none. */
  readonly view: () => StorageView | null | undefined;
  /** Each menu's button and menu. */
  readonly menus: Readonly<Record<BarMenu, MenuHandles>>;
  /** The page's document, read as a handler runs: picture in picture and full screen ask it. */
  readonly doc: () => Document | null;
  /** The whole player's frame, which the full-screen button puts in full screen (P8). */
  readonly frame: { readonly current: HTMLElement | null };
  /** The languages of the video's caption tracks, in the menu's order, for C. */
  readonly languages: readonly string[];
  /** The quality port on the player's link (qualityPortOf), reached as a handler runs. */
  readonly quality: () => QualityPort;
};

/** The step the seek bar's own keys move by, in skips: back for ArrowLeft and ArrowDown, forward for ArrowRight and ArrowUp. */
const SEEK_KEYS: ReadonlyMap<string, number> = new Map([["ArrowLeft", -1], ["ArrowDown", -1], ["ArrowRight", 1], ["ArrowUp", 1]]);

/** What the handlers share: playing, skipping, showing captions, full screen, and closing the open menu. */
type Moves = {
  readonly play: () => void;
  readonly skip: (step: number) => void;
  readonly showLanguage: (language: string | null) => void;
  readonly fullScreen: () => void;
  readonly closeMenu: () => void;
};

function movesFor({ media, facts, dispatch, menus, doc, frame }: BarHandlerInput): Moves {
  return {
    play: () => togglePlay(media()),
    skip: (step) => {
      if (facts.started) skipFrom(media(), facts.at, step, facts.span);
    },
    // A language the learner turns on is remembered, so C turns it back on after Off.
    showLanguage: (language) => {
      showCaptions(media()?.textTracks, language);
      if (language !== null) dispatch({ type: "chose", language });
    },
    fullScreen: () => {
      const page = doc();
      if (page !== null) toggleFullScreen(page, frame.current, media());
    },
    closeMenu: () => {
      dispatch({ type: "menu", menu: null });
      if (facts.menu !== null) focusQuietly(menus[facts.menu].button.current);
    },
  };
}

/** What a key the player takes does. */
function keyAction(input: BarHandlerInput, moves: Moves, action: BarAction): void {
  const { media, facts, view, languages } = input;
  switch (action) {
    case "playPause":
      return moves.play();
    case "back":
      return moves.skip(-SKIP_SECONDS);
    case "forward":
      return moves.skip(SKIP_SECONDS);
    case "faster":
    case "slower":
      return pickSpeed(media(), steppedSpeed(facts.speed, action, facts.speeds), view());
    case "mute":
      return toggleMute(media());
    case "captions":
      return moves.showLanguage(toggledCaptions(facts.captions, facts.chosen, languages));
    case "fullScreen":
      return moves.fullScreen();
  }
}

/** The menus' buttons, picks and keys (P3, P4, P6), after the ARIA menu button pattern. */
function menuHandlers({ media, facts, dispatch, view, menus, quality }: BarHandlerInput, moves: Moves) {
  const toggle = (menu: BarMenu) => (): void => dispatch({ type: "menu", menu: facts.menu === menu ? null : menu });
  return {
    onSpeedButton: toggle("speed"),
    onSpeed: (speed: number) => {
      pickSpeed(media(), speed, view());
      moves.closeMenu();
    },
    onCaptionsButton: toggle("captions"),
    onCaptions: (language: string | null) => {
      moves.showLanguage(language);
      moves.closeMenu();
    },
    // The fresh reading comes before the menu opens, so the menu opens with the sizes the screen
    // can show now: the port's listener hears the same reading, which then changes nothing.
    onQualityButton: () => {
      if (facts.menu === "quality") {
        dispatch({ type: "menu", menu: null });
        return;
      }
      dispatch({ type: "quality", reading: quality().refresh() });
      dispatch({ type: "menu", menu: "quality" });
    },
    onQuality: (choice: QualityChoice) => {
      quality().choose(choice);
      moves.closeMenu();
    },
    onMenuKey: (event: BarKeyEvent) => {
      if (facts.menu === null) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        moves.closeMenu();
        return;
      }
      // The focus goes back to the button first, so Tab goes on from there once the menu has gone.
      if (event.key === "Tab") {
        moves.closeMenu();
        return;
      }
      const move = menuMove(event.key);
      if (move === null) return;
      event.preventDefault();
      moveMenuFocus(menus[facts.menu].menu.current, event.target, move);
    },
  };
}

/** The handlers for one render of the bar. */
export function barHandlers(input: BarHandlerInput): BarHandlers {
  const { media, facts, dispatch, doc } = input;
  const moves = movesFor(input);
  // The focus a click, Tab or a screen reader put on our Play would fall to the page as it goes,
  // where Space scrolls the lesson: the video, inside the player box, keeps it (D16).
  const bigPlay = (): void => {
    moves.play();
    focusQuietly(media());
  };
  // A focused button keeps Space only where the bar noted the keyboard's focus as it came.
  const decide = (event: BarKeyEvent) => barKeyDecision(event, facts.keyboardInBar);
  return {
    onKeyDown: (event) => {
      const { action, preventDefault } = decide(event);
      if (preventDefault) event.preventDefault();
      if (action !== null) keyAction(input, moves, action);
    },
    // With a menu open, the document's listener closes it and marks the click handled (watchMenu),
    // which then does no more, even where React has already drawn the menu closed.
    onClick: (event) => {
      if (event.defaultPrevented === true || facts.menu !== null) return;
      if (event.target !== null && event.target === media()) moves.play();
    },
    onPlay: moves.play,
    onBigPlay: bigPlay,
    // K, a player key no button keeps, and Space wherever the player takes it (the focus on our Play,
    // outside the bar, counts as no keyboard's) play from our Play as pressing it does, so the focus
    // goes to the video with them. Marked handled, the box's onKeyDown then leaves the key.
    onBigPlayKey: (event) => {
      if (decide(event).action !== "playPause") return;
      event.preventDefault();
      bigPlay();
    },
    onBack: () => moves.skip(-SKIP_SECONDS),
    onForward: () => moves.skip(SKIP_SECONDS),
    onSeek: (seconds) => seekTo(media(), seconds),
    onSeekKey: (event) => {
      const step = SEEK_KEYS.get(event.key);
      if (step === undefined) return;
      event.preventDefault();
      moves.skip(step * SKIP_SECONDS);
    },
    onSeekFocus: () => dispatch({ type: "seekFocus" }),
    onSeekBlur: () => dispatch({ type: "seekBlur" }),
    onMute: () => toggleMute(media()),
    onVolume: (value) => setVolume(media(), value),
    ...menuHandlers(input, moves),
    onPictureInPicture: () => togglePictureInPicture(doc(), media()),
    onFullScreen: moves.fullScreen,
    onBarFocus: ({ target }) => dispatch({ type: "focus", inside: keyboardFocus(target) }),
    onBarBlur: ({ currentTarget, relatedTarget }) => {
      if (!currentTarget.contains(relatedTarget as Node | null)) dispatch({ type: "focus", inside: false });
    },
    onBoxFocus: () => dispatch({ type: "boxFocus", inside: true }),
    onBoxBlur: ({ currentTarget, relatedTarget }) => {
      if (!currentTarget.contains(relatedTarget as Node | null)) dispatch({ type: "boxFocus", inside: false });
    },
  };
}

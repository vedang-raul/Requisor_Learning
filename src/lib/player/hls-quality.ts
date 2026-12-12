// The quality port's hls.js side (the owner's approved mock of 11 Dec, player-controls.html, option
// B's step 2): what one hls.js instance lends the link's quality hub (quality-port.ts) while it
// plays. It turns hls.js's levels into plain numbers on the way out, the sizes a screen is offered,
// by height, and the height that plays now, and a height back into a level's index on the way in.
// hls.js's Level objects hold the rendition's URLs, with the playback token's path, and once loaded
// the segment URLs (level.details), so they go no further than the functions here (the board's
// note for the menu). The screen rules are playback-choices.ts's, the core's: Auto by the
// connection first, never above what the screen can show, which a pick doesn't change. The cap
// saves data; it is not an access control, so a size the menu offered on a bigger screen still
// plays after the window has moved to a smaller one. hls.js comes in as the parts of an instance
// attach-hls.ts types, so this module never names hls.js (player-boundary.test.ts). Nothing here
// logs. It runs in the browser, Safari 15 included: no .at or findLast.
import type { HlsLevel, HlsPlayback } from "./attach-hls";
import { autoCapIndex, renditionsForScreen, screenPixels, type ScreenPixels, type ScreenView } from "./playback-choices";
import { isHeight, type QualitySource } from "./quality-port";

/** The parts of an hls.js instance the quality source uses. HlsPlayback fits it. */
export type QualityHls = Pick<HlsPlayback, "levels" | "autoLevelCapping" | "nextLevel">;

/** The parts of the element the screen is read from. An HTMLMediaElement fits it. */
export type ScreenMedia = { readonly ownerDocument: { readonly defaultView: ScreenView | null } | null };

const isFields = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null;

/**
 * The heights of the levels the screen is offered (renditionsForScreen), highest first, each once,
 * in a frozen list. Levels of one height, as a ladder with two bitrates per size would have, are one
 * size. A level hls.js couldn't size can't be named "<height>p" and is left out, so the editing
 * preview's one unsized copy offers none. The Level objects go no further than this function.
 */
export function offeredHeights(levels: readonly HlsLevel[], screen: ScreenPixels | null): readonly number[] {
  const heights = renditionsForScreen(levels, screen).map(({ height }) => height).filter(isHeight);
  return Object.freeze(Array.from(new Set(heights)).sort((a, b) => b - a));
}

/**
 * The index, in hls.js's levels, of the level a height plays from: the last of that height. hls.js
 * lists the levels of one height by frame rate, codecs, range and then bitrate, lowest first (its
 * levels' sort, hls.d.ts), so the last is the richest of them; lecture-v1 makes one of each. -1
 * where no level has the height.
 */
export function levelOfHeight(levels: readonly HlsLevel[], height: number): number {
  for (let index = levels.length - 1; index >= 0; index -= 1) {
    if (levels[index].height === height) return index;
  }
  return -1;
}

/** The height of the level at an index in hls.js's levels, or null for an index no level has, or a level hls.js couldn't size. */
export function heightOfLevel(levels: readonly HlsLevel[], index: unknown): number | null {
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= levels.length) return null;
  const { height } = levels[index];
  return isHeight(height) ? height : null;
}

/**
 * The height of the level LEVEL_SWITCHED names. hls.js sends it when the fragment that plays is of
 * another level than the one before it, so it says what the picture shows now, and its data names
 * that level by its index alone (LevelSwitchedData; hls-names.test.ts holds hls.js to both).
 * LEVEL_SWITCHING, which says what hls.js loads next, carries the level's URLs, and the player
 * never listens to it.
 */
export function switchedHeight(levels: readonly HlsLevel[], data: unknown): number | null {
  return heightOfLevel(levels, isFields(data) ? data.level : undefined);
}

/**
 * The cap Auto takes on the screen: autoCapIndex's, or -1, none, where the screen is offered every
 * level, so a window moved to a bigger screen lifts an earlier cap. Null without a screen reading,
 * which leaves the cap as it is.
 */
export function capOnScreen(levels: readonly HlsLevel[], screen: ScreenPixels | null): number | null {
  if (screen === null) return null;
  return autoCapIndex(levels, screen) ?? -1;
}

/**
 * The screen the element is shown on (screenPixels): null without a document or a window, or where
 * reading the screen throws, as a privacy-hardened browser's or an extension's getter may.
 */
export function screenOf(media: ScreenMedia): ScreenPixels | null {
  try {
    return screenPixels(media.ownerDocument?.defaultView);
  } catch {
    return null;
  }
}

/**
 * Sets the cap on Auto for the screen, only where it differs from hls.js's, so a cap already right
 * writes nothing, and never without a screen reading. hls-controller.ts's capAtScreen sets it this
 * way once the manifest is parsed, and the quality source each time it reads the screen.
 */
export function capAuto(hls: Pick<HlsPlayback, "levels" | "autoLevelCapping">, screen: ScreenPixels | null): void {
  const cap = capOnScreen(hls.levels, screen);
  if (cap !== null && cap !== hls.autoLevelCapping) hls.autoLevelCapping = cap;
}

/** capAuto, with what it throws dropped: the cap saves data, and the menu and the pick go on without it. */
function capQuietly(hls: QualityHls, screen: ScreenPixels | null): void {
  try {
    capAuto(hls, screen);
  } catch {
    // Dropped on purpose: hls.js plays on within the cap it had.
  }
}

/**
 * What one hls.js instance on the element lends the link's quality hub. fitScreen reads the screen
 * once, caps Auto at it and answers the heights it is offered, so the menu and Auto never part
 * (playback-choices.ts); the hub asks it once the manifest is parsed and each time the menu opens.
 * apply plays a height through hls.js's nextLevel, the one of its three ways to pick a level that
 * shows a pick soon without stopping the video. Setting nextLevel makes the level hls.js's manual
 * one, which Auto's choice and its cap no longer touch, and switches at the next fragment, flushing
 * only the buffer past the one that plays (hls.js src/hls.ts:777-787,
 * controller/base-stream-controller.ts:2830-2858); before anything loads, hls.js starts from it.
 * currentLevel would flush the whole buffer and stall the picture to load it again, even for a
 * smaller size picked because the video stalled (hls.ts:761-768). loadLevel flushes nothing and
 * shows the pick only once everything already loaded has played (hls.ts:796-805): on a fast
 * connection up to minutes ahead, as hls.js buffers 60 MB, about 3 minutes at 720p
 * (getMaxBufferLength, base-stream-controller.ts:1480-1491; P2's notes), so the pick would seem to
 * do nothing. Auto takes up the screen's cap afresh, then nextLevel -1 gives the choice back to
 * hls.js the same way.
 */
export function hlsQualitySource(hls: QualityHls, media: ScreenMedia): QualitySource {
  return {
    fitScreen: () => {
      const screen = screenOf(media);
      capQuietly(hls, screen);
      return offeredHeights(hls.levels, screen);
    },
    apply: (choice) => {
      if (choice === "auto") {
        capQuietly(hls, screenOf(media));
        hls.nextLevel = -1;
        return true;
      }
      const level = levelOfHeight(hls.levels, choice);
      if (level === -1) return false;
      hls.nextLevel = level;
      return true;
    },
  };
}

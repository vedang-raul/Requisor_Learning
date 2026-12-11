// The choices the learner's player offers, as pure rules (the owner's asks after the 10 Dec demo,
// with the defaults the owner accepted): play at 0.75x to 3x, skip 10 s back or forward, and pick
// a resolution, where Auto follows the connection first and then the screen. Every rendition of
// 720 lines or fewer is offered (FLOOR_LINES), and a higher one when the screen counts as showing
// it: when it reads at least 80% of the rendition's size (FIT_MIN_ZOOM). Chrome, Edge and Safari
// 26.4+ read the screen times the page zoom (Firefox doesn't), so a 1080p laptop keeps 1080p down
// to 80% zoom, and zoomed out further still gets 720p. The controls that offer them wait for the
// owner's mock review; until then hls-controller.ts caps Auto at the screen with autoCapIndex.
// Nothing here touches the page, hls.js or React: a window and hls.js's levels come in as plain
// values. It runs in the browser, Safari 15 included (package.json's browserslist): none of .at,
// findLast, toSorted or Object.hasOwn.

/**
 * The speeds offered, slowest first. A control that offers them must set both playbackRate and
 * defaultPlaybackRate, as the controllers' setSpeed does, since a reload within one version sets
 * the speed back to the default: hls.js 1.7.4's own recoverMediaError detaches and re-attaches the
 * element (src/hls.ts:699-715), and hls.js calls it by itself when its MediaSource needs a reset.
 */
export const PLAYBACK_SPEEDS: readonly number[] = Object.freeze([0.75, 1, 1.25, 1.5, 2, 3]);

/** How far one skip moves, in seconds, back or forward. */
export const SKIP_SECONDS = 10;

/**
 * The lowest browser zoom the screen rule allows for: a screen counts as showing a rendition when
 * it reads at least this share of the rendition's long side, and of its short side. Chrome, Edge
 * and Safari 26.4+ multiply devicePixelRatio by the page zoom but leave screen.width and
 * screen.height as they are, so there screenPixels reads the panel times the zoom: a 1920x1080
 * panel at 90% reads 1728x972. Firefox scales both by its zoom, so its reading stays the panel's.
 * At 0.8 such a panel keeps 1080p down to 80% zoom, as at Windows' 125% scaling with the page at
 * 80%. At 75% it reads 1440x810 and Auto is capped at 720p: the accepted limit, and FLOOR_LINES
 * holds 720p however far the page is zoomed out. The costs, taken on purpose: a screen that reads
 * 80% of a rendition counts as showing it, so 1600x900 and 1680x1050 screens get 1080p even at
 * 100% zoom, which they show scaled down. And those browsers report a zoomed-in page as a bigger
 * screen, so a 1366x768 laptop at 125% reads 1708x960 and gets 1080p, and a 1440x900 one at 110%
 * too.
 */
export const FIT_MIN_ZOOM = 0.8;

/**
 * How many pixels short of FIT_MIN_ZOOM's share of a rendition a screen may read and still show
 * it, for rounding. The browser reports the screen in whole CSS pixels, so the size in device
 * pixels worked out from it can fall a few pixels short of the panel's: a phone with a 1080-pixel
 * side at a devicePixelRatio of 2.625 reads 1079. 8 px allows for ratios up to 8. It doesn't cover
 * browser zoom, which in Chrome, Edge and Safari 26.4+ moves the reading by far more: FIT_MIN_ZOOM
 * allows for that.
 */
export const FIT_TOLERANCE_PX = 8;

/**
 * The floor: every rendition whose shorter side is at most this many pixels is offered, whatever
 * the screen reads, and on a ladder of one aspect ratio, as lecture-v1's, Auto is never capped
 * below the highest of them (autoCapIndex). A screen that reads too small for 720p, under 720
 * lines or too narrow, as a 1280x1024 panel at 75% zoom, which reads 960x768, is almost always a
 * page zoomed out in Chrome, Edge or Safari 26.4+, which report the panel times the zoom, or a
 * privacy-hardened browser reporting its window, as Tor Browser and Firefox's
 * resistFingerprinting do, not a real screen. Without the floor that panel, and a 1366x768 laptop
 * at 67% zoom, which reads about 911x512, would be capped at 360p: below what they show, and below
 * what they got before the quality core, when Auto had no cap. The cost, taken on purpose: a
 * screen really too small for 720p can't be told from a zoomed-out page, so it gets 720p too,
 * which it shows scaled down.
 */
export const FLOOR_LINES = 720;

/** One rendition's size in pixels, from the master playlist's RESOLUTION, as hls.js's levels hold it. */
export type Rendition = { readonly width: number; readonly height: number };

/** What the rules read from a window: its screen's size in CSS pixels, and its devicePixelRatio. A Window fits it. */
export type ScreenView = {
  readonly screen: { readonly width: number; readonly height: number };
  readonly devicePixelRatio: number;
};

/**
 * The screen in device pixels as the browser reports them, which at 100% zoom are the panel's
 * physical pixels, by its long and short sides, so it reads the same however a phone is held.
 */
export type ScreenPixels = { readonly long: number; readonly short: number };

/** Whether a size can be weighed: a positive, finite number of pixels. */
const isSize = (value: number): boolean => Number.isFinite(value) && value > 0;

/** A finite number as it is, and 0 in place of NaN or an infinity. */
const finiteOr0 = (value: number): number => (Number.isFinite(value) ? value : 0);

/**
 * Where a skip lands: the time moved by the step (a negative step goes back), kept between 0 and
 * the duration. A time or a step that isn't finite counts as 0. A duration that isn't a finite,
 * non-negative number of seconds, as NaN before the metadata is in or Infinity for a stream with
 * no end, sets no end: the element stops a seek at the end of what it has by itself. A time and a
 * step too large to add, which no element reports, land at the far end when the step goes forward:
 * the end, or without one the largest finite time. When it goes back, they land at 0. So the
 * answer is always a finite time, which an element can be set to.
 */
export function skipTarget(time: number, step: number, duration: number): number {
  const target = Math.max(Math.min(finiteOr0(time) + finiteOr0(step), Number.MAX_VALUE), 0);
  return Number.isFinite(duration) && duration >= 0 ? Math.min(target, duration) : target;
}

/**
 * The screen a window shows on, in device pixels as the browser reports them: the longer of
 * screen.width and screen.height times devicePixelRatio, rounded, and the shorter the same way. At
 * 100% zoom that is the panel's physical pixels. In Chrome, Edge and Safari 26.4+,
 * devicePixelRatio follows the page zoom and the screen's sides don't, so there it reads the panel
 * times the zoom, which FIT_MIN_ZOOM and FLOOR_LINES allow for; Firefox scales both, so its reading
 * stays the panel's. Null without a window, null or undefined, or without its screen, or where a
 * side or the ratio isn't a positive, finite number.
 */
export function screenPixels(view: ScreenView | null | undefined): ScreenPixels | null {
  if (!view?.screen) return null;
  const { screen: { width, height }, devicePixelRatio: ratio } = view;
  if (!isSize(width) || !isSize(height) || !isSize(ratio)) return null;
  return { long: Math.round(Math.max(width, height) * ratio), short: Math.round(Math.min(width, height) * ratio) };
}

/**
 * Whether the screen counts as showing the rendition: its long side reads at least FIT_MIN_ZOOM of
 * the rendition's long side, and its short side at least FIT_MIN_ZOOM of the rendition's short
 * side, each allowed FIT_TOLERANCE_PX. For lecture-v1's wide renditions, that is the width against
 * the long side and the height against the short side. A rendition whose size can't be weighed
 * fits, since nothing says the screen can't show it: hls.js gives a level without RESOLUTION a
 * width and height of 0.
 */
export function fitsScreen({ width, height }: Rendition, screen: ScreenPixels): boolean {
  if (!isSize(width) || !isSize(height)) return true;
  return Math.max(width, height) * FIT_MIN_ZOOM <= screen.long + FIT_TOLERANCE_PX
    && Math.min(width, height) * FIT_MIN_ZOOM <= screen.short + FIT_TOLERANCE_PX;
}

const isWeighable = ({ width, height }: Rendition): boolean => isSize(width) && isSize(height);
const linesOf = ({ width, height }: Rendition): number => Math.min(width, height);

/**
 * Whether the screen is offered the rendition: always at or under the floor (FLOOR_LINES), and
 * over it when the screen counts as showing it (fitsScreen). renditionsForScreen and autoCapIndex
 * both ask this, so on a ladder of one aspect ratio, as lecture-v1's, what the menu offers and
 * where Auto stops can't part (autoCapIndex).
 */
const isOffered = (rendition: Rendition, screen: ScreenPixels): boolean =>
  linesOf(rendition) <= FLOOR_LINES || fitsScreen(rendition, screen);

/** The index of the rendition with the fewest lines among those that can be weighed, the first of a tie, or -1 with none. */
const lowestIndex = (renditions: readonly Rendition[]): number => renditions.reduce(
  (lowest, rendition, index) => (isWeighable(rendition) && (lowest === -1 || linesOf(rendition) < linesOf(renditions[lowest])) ? index : lowest),
  -1,
);

/**
 * The renditions the screen is offered (isOffered), in the order given, and always the lowest, the
 * one with the fewest lines, so there is one to offer on any screen, even on a ladder with nothing
 * at or under the floor. Without a screen reading, all of them. It returns the very objects it is
 * given, whatever else they hold, and hls.js's Level objects hold the rendition's URLs, with the
 * playback token in them, and once loaded the segment URLs too (level.details). So a caller maps
 * them to sizes or indexes before anything reaches React state, props, logs, analytics or a report.
 */
export function renditionsForScreen<R extends Rendition>(renditions: readonly R[], screen: ScreenPixels | null): readonly R[] {
  if (screen === null) return renditions;
  const lowest = lowestIndex(renditions);
  return renditions.filter((rendition, index) => index === lowest || isOffered(rendition, screen));
}

/**
 * The cap for Auto: the index, in hls.js's levels, of the highest rendition the screen is offered
 * (isOffered), or null to leave Auto uncapped, when every rendition is offered or there is no
 * screen reading. hls.js lists its levels lowest first (sorted by RESOLUTION's height, hls.d.ts)
 * and lets Auto choose any level up to the cap's index (maxAutoLevel), so the cap is the level
 * before the first one the screen isn't offered, and never below 0: the lowest always plays. On a
 * ladder of one aspect ratio, as lecture-v1's, every level at or under the floor comes before that
 * one, so Auto is never capped below them. A cap that would hold nothing back, as for a lone level
 * over the floor, is null too. The editing preview's one copy never needs that rule: hls.js lists
 * it unsized, and an unsized rendition counts as shown.
 */
export function autoCapIndex(levels: readonly Rendition[], screen: ScreenPixels | null): number | null {
  if (screen === null) return null;
  const first = levels.findIndex((level) => !isOffered(level, screen));
  if (first === -1) return null;
  const cap = Math.max(first - 1, 0);
  return cap < levels.length - 1 ? cap : null;
}

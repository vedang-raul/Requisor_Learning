// The choices the learner's player will offer (the owner's asks after the 10 Dec demo, with the
// defaults accepted): speeds of 0.75x to 3x, a 10 s skip back or forward, and the renditions the
// screen is offered, those under the floor of 720 lines and those it counts as showing, with Auto
// capped at the highest of them. The renditions are lecture-v1's own, read from the job its
// profile builds (fixtures/lecture-renditions.ts). The controls that offer these wait for the
// owner's mock review; hls-controller-quality.test.ts holds the cap the hls.js controller sets from
// them today.
import {
  FIT_MIN_ZOOM, FIT_TOLERANCE_PX, FLOOR_LINES, PLAYBACK_SPEEDS, SKIP_SECONDS,
  autoCapIndex, fitsScreen, renditionsForScreen, screenPixels, skipTarget,
  type Rendition, type ScreenView,
} from "@/lib/player/playback-choices";
import {
  ABOVE_THE_FLOOR_LEVELS, EDITOR_LEVELS, HIGHEST_LEVEL_ALONE, LECTURE_V1_LEVELS, LECTURE_V1_RENDITIONS, LOWEST_LEVEL_ALONE,
} from "./fixtures/lecture-renditions";

/** A window as the rules read it: its screen in CSS pixels and its devicePixelRatio. */
const view = (width: number, height: number, devicePixelRatio: number): ScreenView => ({ screen: { width, height }, devicePixelRatio });

// Screens the owner's ask points at, as their browsers report them.
const LAPTOP_768 = view(1366, 768, 1); // a common campus laptop, below 1080p
const SCALED_1080 = view(1536, 864, 1.25); // a 1080p screen at Windows' 125% scaling
const MONITOR_1440 = view(2560, 1440, 1);
const PHONE_DPR_3 = view(390, 844, 3); // an iPhone 12 to 14: 1170x2532
const PHONE_DPR_2625 = view(411, 731, 2.625); // an Android phone with a 1080x1920 panel, which reads 1079x1919
const TINY = view(320, 240, 1); // smaller than every rendition
// Chrome, Edge and Safari 26.4+ multiply devicePixelRatio by the page zoom and leave the screen's
// sides as they are, so a zoomed page reads the panel times the zoom. Firefox doesn't.
const ZOOMED_90 = view(1920, 1080, 0.9); // a 1920x1080 panel at 90% zoom
const SCALED_ZOOMED_80 = view(1536, 864, 1); // a 1920x1080 panel at Windows' 125% scaling and 80% zoom
const ZOOMED_75 = view(1920, 1080, 0.75); // a 1920x1080 panel at 75% zoom
const LAPTOP_800 = view(1280, 800, 1);
const LAPTOP_900 = view(1600, 900, 1);

const heights = (renditions: readonly Rendition[]): readonly number[] => renditions.map(({ height }) => height);
const shown = (screen: ScreenView, renditions: readonly Rendition[] = LECTURE_V1_RENDITIONS): readonly number[] =>
  heights(renditionsForScreen(renditions, screenPixels(screen)));
const capOn = (screen: ScreenView, levels: readonly Rendition[] = LECTURE_V1_LEVELS): number | null =>
  autoCapIndex(levels, screenPixels(screen));

/** What lecture-v1's ladder offers the screen, and where Auto is capped: index 1 is 720p. */
const choices = (screen: ScreenView) => ({ shown: shown(screen), cap: capOn(screen) });
const EVERY_RENDITION = { shown: [1080, 720, 360], cap: null };
const UP_TO_720P = { shown: [720, 360], cap: 1 };

describe("the player's speeds and skips", () => {
  it("offers 0.75x to 3x, slowest first, 1x among them, in a list that can't be changed", () => {
    expect(PLAYBACK_SPEEDS).toEqual([0.75, 1, 1.25, 1.5, 2, 3]);
    expect(Object.isFrozen(PLAYBACK_SPEEDS)).toBe(true);
  });

  it("skips 10 s at a time", () => {
    expect(SKIP_SECONDS).toBe(10);
  });
});

describe("skipTarget", () => {
  it("moves the time by the step, back or forward", () => {
    expect([skipTarget(30, SKIP_SECONDS, 100), skipTarget(30, -SKIP_SECONDS, 100)]).toEqual([40, 20]);
  });

  it("never goes before the start or past the end", () => {
    expect([skipTarget(4, -10, 100), skipTarget(0, -10, 100), skipTarget(95, 10, 100), skipTarget(100, 10, 100)]).toEqual([0, 0, 100, 100]);
    expect(Object.is(skipTarget(4, -10, 100), 0)).toBe(true);
    // An empty video ends where it starts.
    expect(skipTarget(5, 10, 0)).toBe(0);
  });

  // NaN before the metadata is in, Infinity for a stream with no end. The element stops a seek at
  // the end of what it has by itself.
  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1])("a duration of %p sets no end", (duration) => {
    expect([skipTarget(95, 10, duration), skipTarget(4, -10, duration)]).toEqual([105, 0]);
  });

  it("a time or a step that isn't a finite number counts as 0", () => {
    const odd = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    expect(odd.map((time) => skipTarget(time, 10, 100))).toEqual([10, 10, 10]);
    expect(odd.map((step) => skipTarget(30, step, 100))).toEqual([30, 30, 30]);
  });

  // The grid, and a time and a step too large to add, whose sum overflows to an infinity.
  it("always lands on a finite time between 0 and the end, whatever it is given", () => {
    const values = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -10, 0, 10, 1e6];
    const grid = values.flatMap((time) => values.flatMap((step) => values.map((duration): readonly [number, number, number] => [time, step, duration])));
    const overflows: ReadonlyArray<readonly [number, number, number]> = [
      [Number.MAX_VALUE, Number.MAX_VALUE, Number.NaN],
      [1e308, 1e308, Number.NaN],
      [Number.MAX_VALUE, 10, Number.POSITIVE_INFINITY],
      [-Number.MAX_VALUE, -Number.MAX_VALUE, Number.NaN],
    ];
    const landings = [...grid, ...overflows].map(([time, step, duration]) => ({ duration, at: skipTarget(time, step, duration) }));
    expect(landings.filter(({ at }) => !Number.isFinite(at) || at < 0)).toEqual([]);
    expect(landings.filter(({ duration, at }) => Number.isFinite(duration) && duration >= 0 && at > duration)).toEqual([]);
  });

  // No element reports such a time, but a control would set the answer as the element's time, and
  // an infinity there throws. Forward stays at the far end, never back at the start.
  it("a time and a step too large to add land at the far end, the end or else the largest finite time, and back at 0", () => {
    expect([
      skipTarget(Number.MAX_VALUE, Number.MAX_VALUE, Number.NaN),
      skipTarget(1e308, 1e308, Number.POSITIVE_INFINITY),
      skipTarget(Number.MAX_VALUE, Number.MAX_VALUE, 100),
    ]).toEqual([Number.MAX_VALUE, Number.MAX_VALUE, 100]);
    expect([skipTarget(-Number.MAX_VALUE, -Number.MAX_VALUE, Number.NaN), skipTarget(-Number.MAX_VALUE, -Number.MAX_VALUE, 100)]).toEqual([0, 0]);
  });
});

describe("screenPixels", () => {
  it("reads the screen in device pixels, physical at 100% zoom: each side times devicePixelRatio, long side first", () => {
    expect([LAPTOP_768, SCALED_1080, MONITOR_1440, PHONE_DPR_3].map(screenPixels)).toEqual([
      { long: 1366, short: 768 },
      { long: 1920, short: 1080 },
      { long: 2560, short: 1440 },
      { long: 2532, short: 1170 },
    ]);
  });

  it("reads a phone the same whichever way it is held", () => {
    expect(screenPixels(view(844, 390, 3))).toEqual(screenPixels(PHONE_DPR_3));
  });

  // The browser reports the screen in whole CSS pixels, so a 1080-pixel side at 2.625 comes back short.
  it("rounds to whole pixels, so a DPR-2.625 phone reads 1079 for its 1080", () => {
    expect(screenPixels(PHONE_DPR_2625)).toEqual({ long: 1919, short: 1079 });
  });

  // A Window always has a screen, but the rules may run where a stand-in window has none. Render
  // code may pass globalThis.window, which lib.dom types as a Window though it is undefined while
  // the server renders.
  it.each<[string, ScreenView | null | undefined]>([
    ["no window", null],
    ["an undefined window", undefined],
    ["a window without a screen", { devicePixelRatio: 1 } as unknown as ScreenView],
    ["a window whose screen is null", { screen: null, devicePixelRatio: 1 } as unknown as ScreenView],
    ["a width of 0", view(0, 768, 1)],
    ["a height that isn't a number", view(1366, Number.NaN, 1)],
    ["an infinite width", view(Number.POSITIVE_INFINITY, 768, 1)],
    ["a negative height", view(1366, -768, 1)],
    ["a ratio of 0", view(1366, 768, 0)],
    ["a ratio that isn't a number", view(1366, 768, Number.NaN)],
    ["an infinite ratio", view(1366, 768, Number.POSITIVE_INFINITY)],
  ])("reads nothing from %s", (_label, reading) => {
    expect(screenPixels(reading)).toBeNull();
  });
});

describe("which renditions the screen is offered", () => {
  // These tests name screens by what they show of this ladder, so a new rung must come with a look at them.
  it("lecture-v1's ladder is 1080p, 720p and 360p, as these tests assume, and hls.js lists it lowest first", () => {
    expect(LECTURE_V1_RENDITIONS).toEqual([{ width: 1920, height: 1080 }, { width: 1280, height: 720 }, { width: 640, height: 360 }]);
    expect(heights(LECTURE_V1_LEVELS)).toEqual([360, 720, 1080]);
    expect([EDITOR_LEVELS, LOWEST_LEVEL_ALONE]).toEqual([[{ width: 0, height: 0 }], [{ width: 640, height: 360 }]]);
  });

  it("a 1366x768 laptop shows 720p and 360p, not 1080p", () => {
    expect(shown(LAPTOP_768)).toEqual([720, 360]);
  });

  it("a 1080p screen at 125%, a 2560x1440 screen and phones with a 1080-pixel side show all three", () => {
    expect([SCALED_1080, MONITOR_1440, PHONE_DPR_3, PHONE_DPR_2625].map((screen) => shown(screen)))
      .toEqual([[1080, 720, 360], [1080, 720, 360], [1080, 720, 360], [1080, 720, 360]]);
  });

  // 80% of 1920x1080 is 1536x864.
  it(`allows a screen ${FIT_TOLERANCE_PX} px short of 80% of a rendition on either side, and no more`, () => {
    expect(FIT_TOLERANCE_PX).toBe(8);
    const fullHd: Rendition = { width: 1920, height: 1080 };
    expect([
      fitsScreen(fullHd, { long: 1528, short: 856 }),
      fitsScreen(fullHd, { long: 1527, short: 1080 }),
      fitsScreen(fullHd, { long: 1920, short: 855 }),
    ]).toEqual([true, false, false]);
    expect(FIT_MIN_ZOOM).toBe(0.8);
  });

  it("weighs a rendition by its long and short sides, so a tall one fits a wide screen its size", () => {
    const tall: Rendition = { width: 1080, height: 1920 };
    expect([fitsScreen(tall, { long: 1920, short: 1080 }), fitsScreen(tall, { long: 1366, short: 768 })]).toEqual([true, false]);
  });

  // The floor offers lecture-v1's 360p and 720p on any screen (the floor's tests below), so this
  // rule shows on a ladder with nothing at or under 720 lines, listed either way round.
  it("always offers the lowest rendition, even on a screen smaller than it", () => {
    expect(shown(TINY, ABOVE_THE_FLOOR_LEVELS)).toEqual([1080]);
    expect(shown(TINY, [...ABOVE_THE_FLOOR_LEVELS].reverse())).toEqual([1080]);
  });

  // Two renditions with as few lines, as two 1080p copies at different bitrates, over the floor: the first is kept.
  it("keeps the first of two lowest renditions on a screen smaller than both", () => {
    const levels = [{ width: 1920, height: 1080, bitrate: 4_000_000 }, { width: 1920, height: 1080, bitrate: 6_000_000 }, { width: 3840, height: 2160, bitrate: 12_000_000 }];
    const offered = renditionsForScreen(levels, screenPixels(TINY));
    expect(offered).toHaveLength(1);
    expect(offered[0]).toBe(levels[0]);
  });

  // An unsized level has no lines to count, so it can't be the lowest: the real lowest stays beside it.
  it("keeps the real lowest beside an unsized level on a screen smaller than every sized one", () => {
    const levels: readonly Rendition[] = [{ width: 0, height: 0 }, { width: 1920, height: 1080 }, { width: 3840, height: 2160 }];
    expect(renditionsForScreen(levels, screenPixels(TINY))).toEqual([{ width: 0, height: 0 }, { width: 1920, height: 1080 }]);
  });

  it("the editing preview's one level is offered on every screen, unsized as hls.js lists it or sized", () => {
    expect([EDITOR_LEVELS, LOWEST_LEVEL_ALONE].map((levels) => [TINY, LAPTOP_768, MONITOR_1440].map((screen) => shown(screen, levels))))
      .toEqual([[[0], [0], [0]], [[360], [360], [360]]]);
  });

  it("keeps the order and the very objects it is given, whatever else they hold", () => {
    const levels = LECTURE_V1_LEVELS.map((level, index) => ({ ...level, bitrate: 800_000 * (index + 1) }));
    const offered = renditionsForScreen(levels, screenPixels(LAPTOP_768));
    expect(offered).toHaveLength(2);
    expect(offered[0]).toBe(levels[0]);
    expect(offered[1]).toBe(levels[1]);
  });

  it("offers every rendition without a screen reading", () => {
    expect(renditionsForScreen(LECTURE_V1_RENDITIONS, null)).toEqual(LECTURE_V1_RENDITIONS);
    expect(renditionsForScreen(LECTURE_V1_RENDITIONS, screenPixels(null))).toEqual(LECTURE_V1_RENDITIONS);
  });

  // hls.js gives a level without RESOLUTION a width and height of 0: nothing says the screen can't show it.
  it("offers a rendition whose size it can't weigh", () => {
    const unsized: readonly Rendition[] = [{ width: 0, height: 0 }, { width: Number.NaN, height: 2160 }, { width: 3840, height: -1 }];
    expect(renditionsForScreen(unsized, screenPixels(LAPTOP_768))).toEqual(unsized);
    expect(unsized.map((rendition) => fitsScreen(rendition, { long: 1, short: 1 }))).toEqual([true, true, true]);
  });

  it("offers nothing from no renditions", () => {
    expect(renditionsForScreen([], screenPixels(LAPTOP_768))).toEqual([]);
  });
});

describe("autoCapIndex", () => {
  it("a 1366x768 laptop at DPR 1 caps Auto below 1080p, at 720p", () => {
    const cap = capOn(LAPTOP_768);
    expect(cap).toBe(1);
    expect(LECTURE_V1_LEVELS[cap ?? -1].height).toBe(720);
  });

  it("a 2560x1440 screen leaves Auto uncapped", () => {
    expect(capOn(MONITOR_1440)).toBeNull();
  });

  it("a 390x844 phone at DPR 3 fits 1080p, so Auto stays uncapped", () => {
    expect(capOn(PHONE_DPR_3)).toBeNull();
  });

  it("a 1080p screen at 125% and a DPR-2.625 phone that reads 1079 keep 1080p", () => {
    expect([capOn(SCALED_1080), capOn(PHONE_DPR_2625)]).toEqual([null, null]);
  });

  // The floor holds lecture-v1's ladder at 720p there (the floor's tests below), so this rule shows
  // on a ladder with nothing at or under 720 lines.
  it("caps a ladder over the floor at its lowest on a screen smaller than every rendition", () => {
    expect(capOn(TINY, ABOVE_THE_FLOOR_LEVELS)).toBe(0);
  });

  // A cap that holds nothing back is no cap: a lone level plays on any screen. The editing
  // preview's one copy is unsized as hls.js lists it, so every screen shows it, and sized it is
  // under the floor. Over the floor, the one-level rule holds the cap back.
  it("never caps a lone level: the editing preview's, unsized as hls.js lists it or sized, or one over the floor", () => {
    expect([EDITOR_LEVELS, LOWEST_LEVEL_ALONE, HIGHEST_LEVEL_ALONE].map((levels) => [capOn(TINY, levels), capOn(LAPTOP_768, levels)]))
      .toEqual([[null, null], [null, null], [null, null]]);
  });

  it("leaves Auto uncapped without a screen reading or without renditions", () => {
    expect([autoCapIndex(LECTURE_V1_LEVELS, null), autoCapIndex([], screenPixels(LAPTOP_768))]).toEqual([null, null]);
  });

  // hls.js lets Auto choose any level up to the cap's index, so a level offered after one that isn't
  // can't raise the cap past it, not even one under the floor. hls.js sorts its levels by height,
  // so on a ladder of one aspect ratio, as lecture-v1's, no level under the floor comes that late.
  it("caps before the first rendition the screen isn't offered, since Auto may choose any up to the cap", () => {
    const levels: readonly Rendition[] = [{ width: 640, height: 360 }, { width: 0, height: 0 }, { width: 1920, height: 1080 }, { width: 1280, height: 720 }];
    expect(capOn(LAPTOP_768, levels)).toBe(1);
  });
});

// Chrome, Edge and Safari 26.4+ read the screen times the page zoom, so a screen counts as showing
// a rendition when it reads 80% of its size (FIT_MIN_ZOOM). Each case is what lecture-v1's ladder
// offers the screen, and where Auto is capped: index 1 is 720p.
describe("the allowance for browser zoom", () => {
  it("a 1920x1080 panel at 90% zoom in Chrome reads 1728x972 and still gets 1080p, with Auto uncapped", () => {
    expect(screenPixels(ZOOMED_90)).toEqual({ long: 1728, short: 972 });
    expect(choices(ZOOMED_90)).toEqual(EVERY_RENDITION);
  });

  it("a 1920x1080 panel at Windows' 125% and 80% zoom reads 1536x864, exactly 80% of 1080p, and still gets it uncapped", () => {
    expect(screenPixels(SCALED_ZOOMED_80)).toEqual({ long: 1536, short: 864 });
    expect(choices(SCALED_ZOOMED_80)).toEqual(EVERY_RENDITION);
  });

  it("the accepted limit: a 1920x1080 panel at 75% zoom reads 1440x810, and Auto is capped at 720p", () => {
    expect(screenPixels(ZOOMED_75)).toEqual({ long: 1440, short: 810 });
    expect(choices(ZOOMED_75)).toEqual(UP_TO_720P);
  });

  // The owner's rule: no option the screen can't show, but for what the floor and the 80% allowance
  // let through.
  it("1366x768 and 1280x800 laptops at DPR 1 are still capped at 720p, with 1080p not offered", () => {
    expect([LAPTOP_768, LAPTOP_800].map((screen) => choices(screen))).toEqual([UP_TO_720P, UP_TO_720P]);
  });

  it("the deliberate trade-off of the allowance: 1600x900 and 1680x1050 screens at DPR 1 get 1080p uncapped, which they show scaled down", () => {
    expect([LAPTOP_900, view(1680, 1050, 1)].map((screen) => choices(screen))).toEqual([EVERY_RENDITION, EVERY_RENDITION]);
  });

  // The same browsers report a zoomed-in page as a bigger screen, so a laptop below 1080p, zoomed
  // in, is offered 1080p, which it shows scaled down.
  it("the accepted cost of zooming in: a 1366x768 laptop at 125% and a 1440x900 one at 110% get 1080p uncapped", () => {
    const zoomedIn = [view(1366, 768, 1.25), view(1440, 900, 1.1)];
    expect(zoomedIn.map((screen) => screenPixels(screen))).toEqual([{ long: 1708, short: 960 }, { long: 1584, short: 990 }]);
    expect(zoomedIn.map((screen) => choices(screen))).toEqual([EVERY_RENDITION, EVERY_RENDITION]);
  });
});

// A screen that reads too small for 720p, under 720 lines or too narrow, is almost always a page
// zoomed out in Chrome, Edge or Safari 26.4+, or a privacy-hardened browser reporting its window,
// not a real screen. So every rendition of 720 lines or fewer is offered, whatever the screen
// reads, and on a ladder of one aspect ratio, as lecture-v1's, Auto is never capped below the
// highest of them (autoCapIndex).
describe("the floor at 720 lines", () => {
  it("is 720 lines, a rendition's shorter side", () => {
    expect(FLOOR_LINES).toBe(720);
  });

  // A rendition's lines are its shorter side, so a portrait 720x1280 has 720 lines and the floor
  // offers it where the screen reads too small for it, as it offers lecture-v1's 1280x720.
  it("counts a portrait rendition's lines by its shorter side, its width: a 1366x768 laptop at a devicePixelRatio of 0.67 is offered 360x640 and 720x1280, capped at 720x1280", () => {
    const portrait: readonly Rendition[] = [{ width: 360, height: 640 }, { width: 720, height: 1280 }, { width: 1080, height: 1920 }];
    const zoomedOut = view(1366, 768, 0.67);
    const reading = { long: 915, short: 515 };
    expect(screenPixels(zoomedOut)).toEqual(reading);
    expect(fitsScreen(portrait[1], reading)).toBe(false);
    expect(renditionsForScreen(portrait, screenPixels(zoomedOut))).toEqual([{ width: 360, height: 640 }, { width: 720, height: 1280 }]);
    expect(capOn(zoomedOut, portrait)).toBe(1);
  });

  it("a 1366x768 laptop at a devicePixelRatio of 0.67, about 67% zoom, reads 915x515 and still gets 720p, with 360p and 720p offered", () => {
    const zoomedOut = view(1366, 768, 0.67);
    expect(screenPixels(zoomedOut)).toEqual({ long: 915, short: 515 });
    expect(choices(zoomedOut)).toEqual(UP_TO_720P);
  });

  it("a 1280x800 laptop at 75% zoom, a window-sized report of 1000x700 and a 1920x1080 panel at 50% zoom are capped at 720p", () => {
    expect([view(1280, 800, 0.75), view(1000, 700, 1), view(1920, 1080, 0.5)].map((screen) => capOn(screen))).toEqual([1, 1, 1]);
  });

  // The floor holds at 720 lines or more too: 720p needs a long side that reads at least 1016 (80%
  // of 1280, less FIT_TOLERANCE_PX), so on these readings only the floor offers it.
  it("readings of 720 lines or more too narrow for 720p still get it, capped at 720p: a 1280x1024 panel at 75% zoom, which reads 960x768, and a window-sized report of 1000x900", () => {
    const narrow = [view(1280, 1024, 0.75), view(1000, 900, 1)];
    const readings = [{ long: 960, short: 768 }, { long: 1000, short: 900 }];
    expect(narrow.map((screen) => screenPixels(screen))).toEqual(readings);
    expect(readings.map((reading) => fitsScreen(LECTURE_V1_LEVELS[1], reading))).toEqual([false, false]);
    expect(narrow.map((screen) => choices(screen))).toEqual([UP_TO_720P, UP_TO_720P]);
  });

  // A screen under 720 lines can't be told from a zoomed-out page, so a real one gets 720p too,
  // which it shows scaled down.
  it("the deliberate cost: a 640x360 reading, and one smaller than every rendition, are offered 360p and 720p, capped at 720p", () => {
    expect([view(640, 360, 1), TINY].map((screen) => choices(screen))).toEqual([UP_TO_720P, UP_TO_720P]);
    expect(shown(view(640, 360, 1), LECTURE_V1_LEVELS)).toEqual([360, 720]);
  });

  it("a ladder with nothing at or under 720 lines is still capped at its lowest on a 1366x768 laptop", () => {
    expect({ shown: shown(LAPTOP_768, ABOVE_THE_FLOOR_LEVELS), cap: capOn(LAPTOP_768, ABOVE_THE_FLOOR_LEVELS) })
      .toEqual({ shown: [1080], cap: 0 });
  });

  it("leaves the rest as it was: 720p for a 1366x768 laptop at DPR 1, no cap for 1920x1080 or for the editor's one level", () => {
    expect([choices(LAPTOP_768), choices(view(1920, 1080, 1))]).toEqual([UP_TO_720P, EVERY_RENDITION]);
    expect(capOn(LAPTOP_768, EDITOR_LEVELS)).toBeNull();
  });
});

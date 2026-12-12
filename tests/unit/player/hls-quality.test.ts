// The quality port's hls.js side as pure rules (the owner's approved mock of 11 Dec,
// player-controls.html, option B's step 2): which sizes, by height, a screen is offered from
// hls.js's levels; which level a height plays from; the height of the level hls.js says plays now;
// the cap Auto takes on a screen; and the screen an element is shown on. Each turns hls.js's
// levels into plain numbers, so no Level object, with its URLs, goes further. The levels are
// lecture-v1's own, as hls.js lists them, lowest first (fixtures/lecture-renditions.ts).
// hls-quality-port.test.ts drives them through the controller.
import { capOnScreen, heightOfLevel, levelOfHeight, offeredHeights, screenOf, switchedHeight } from "@/lib/player/hls-quality";
import { screenPixels, type ScreenView } from "@/lib/player/playback-choices";
import { ABOVE_THE_FLOOR_LEVELS, EDITOR_LEVELS, LECTURE_V1_LEVELS } from "./fixtures/lecture-renditions";

const view = (width: number, height: number, devicePixelRatio: number): ScreenView => ({ screen: { width, height }, devicePixelRatio });

const LAPTOP_768 = screenPixels(view(1366, 768, 1));
const SCREEN_1080 = screenPixels(view(1920, 1080, 1));

describe("offeredHeights", () => {
  it("names the levels the screen is offered by their heights, highest first", () => {
    expect([offeredHeights(LECTURE_V1_LEVELS, LAPTOP_768), offeredHeights(LECTURE_V1_LEVELS, SCREEN_1080)]).toEqual([[720, 360], [1080, 720, 360]]);
  });

  it("offers every sized level without a screen reading, as renditionsForScreen does", () => {
    expect(offeredHeights(LECTURE_V1_LEVELS, null)).toEqual([1080, 720, 360]);
  });

  // Two levels of one height, as a ladder with two bitrates or codecs per size has, are one size.
  // A level hls.js couldn't size can't be named "<height>p".
  it("names each height once, and leaves out a level it can't name", () => {
    const levels = [{ width: 640, height: 360 }, { width: 1280, height: 720 }, { width: 1280, height: 720 }, { width: 0, height: 0 }];
    expect(offeredHeights(levels, SCREEN_1080)).toEqual([720, 360]);
    expect(offeredHeights(EDITOR_LEVELS, SCREEN_1080)).toEqual([]);
  });

  it("gives back a frozen list", () => {
    expect(Object.isFrozen(offeredHeights(LECTURE_V1_LEVELS, SCREEN_1080))).toBe(true);
  });
});

describe("levelOfHeight", () => {
  it("finds the level a height plays from, by its index in hls.js's levels", () => {
    expect([1080, 720, 360].map((height) => levelOfHeight(LECTURE_V1_LEVELS, height))).toEqual([2, 1, 0]);
  });

  // hls.js sorts the levels of one height by frame rate, codecs, range and then bitrate, lowest
  // first (hls.d.ts), so the last of them is the sharpest.
  it("takes the last level of that height, and -1 for a height no level has", () => {
    const levels = [{ width: 640, height: 360 }, { width: 1280, height: 720 }, { width: 1280, height: 720 }];
    expect([levelOfHeight(levels, 720), levelOfHeight(levels, 480), levelOfHeight([], 720)]).toEqual([2, -1, -1]);
  });
});

describe("heightOfLevel and switchedHeight", () => {
  it("reads the height of the level at an index", () => {
    expect([0, 1, 2].map((index) => heightOfLevel(LECTURE_V1_LEVELS, index))).toEqual([360, 720, 1080]);
  });

  it.each<unknown>([-1, 3, 1.5, Number.NaN, "1", null, undefined])("reads no height for the index %p", (index) => {
    expect(heightOfLevel(LECTURE_V1_LEVELS, index)).toBeNull();
  });

  it("reads no height for a level hls.js couldn't size", () => {
    expect(heightOfLevel(EDITOR_LEVELS, 0)).toBeNull();
  });

  // LEVEL_SWITCHED's data names the level by its index alone (LevelSwitchedData, hls-names.test.ts).
  it("reads LEVEL_SWITCHED's data as the height of the level it names", () => {
    expect(switchedHeight(LECTURE_V1_LEVELS, { level: 1 })).toBe(720);
    expect([{}, { level: "1" }, null, undefined, 1].map((data) => switchedHeight(LECTURE_V1_LEVELS, data))).toEqual([null, null, null, null, null]);
  });
});

describe("capOnScreen", () => {
  // As autoCapIndex, except that a screen offered every level lifts an earlier cap: -1, none.
  it("caps lecture-v1 at 720p on a 1366 x 768 laptop, and lifts the cap where the screen shows every level", () => {
    expect([capOnScreen(LECTURE_V1_LEVELS, LAPTOP_768), capOnScreen(LECTURE_V1_LEVELS, SCREEN_1080)]).toEqual([1, -1]);
    expect(capOnScreen(ABOVE_THE_FLOOR_LEVELS, LAPTOP_768)).toBe(0);
  });

  it("leaves the cap as it is without a screen reading", () => {
    expect(capOnScreen(LECTURE_V1_LEVELS, null)).toBeNull();
  });
});

describe("screenOf", () => {
  it("reads the screen of the window the element is shown in", () => {
    expect(screenOf({ ownerDocument: { defaultView: view(1366, 768, 1) } })).toEqual({ long: 1366, short: 768 });
  });

  it("reads none without a document or a window", () => {
    expect([screenOf({ ownerDocument: null }), screenOf({ ownerDocument: { defaultView: null } })]).toEqual([null, null]);
  });

  // A privacy-hardened browser or an extension can make the screen's getters throw.
  it("reads none where reading the screen throws", () => {
    const throwing = {
      get screen(): ScreenView["screen"] {
        throw new Error("no screen for you");
      },
      devicePixelRatio: 1,
    };
    expect(screenOf({ ownerDocument: { defaultView: throwing } })).toBeNull();
  });
});

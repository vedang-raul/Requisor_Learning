// The speed menu's rules (the owner's approved mock of 11 Dec, player-controls.html, option B: P3,
// P7 b and Q4): the six speeds, read as P3's menu lists them; the stop at 2x where the phone's own
// player plays the video, iPhones below iOS 17.1, until a real iPhone shows that 3x plays well
// there; and where Shift with > or < moves the speed. The stop follows usesNativeHls, the rule
// startHlsPlayer picks Safari's own HLS by, so the menu and the player can't disagree.
import { NATIVE_HLS_TOP_SPEED, speedChoices, speedLabel, steppedSpeed } from "@/lib/player/bar-speeds";
import { PLAYBACK_SPEEDS } from "@/lib/player/playback-choices";
import { usesNativeHls } from "@/lib/player/start-hls-player";
import { fakeHls } from "./fixtures/fake-hls";

const EVERY_SPEED = speedChoices(false);
const NATIVE_SPEEDS = speedChoices(true);

/** An element that answers canPlayType as given, whatever the type. */
const answering = (answer: string): Pick<HTMLMediaElement, "canPlayType"> => ({ canPlayType: () => answer as CanPlayTypeResult });

describe("speedChoices", () => {
  it("offers the six speeds wherever hls.js plays the video", () => {
    expect(EVERY_SPEED).toEqual([0.75, 1, 1.25, 1.5, 2, 3]);
    expect(EVERY_SPEED).toBe(PLAYBACK_SPEEDS);
  });

  it("stops at 2x where the phone's own player plays the video", () => {
    expect(NATIVE_HLS_TOP_SPEED).toBe(2);
    expect(NATIVE_SPEEDS).toEqual([0.75, 1, 1.25, 1.5, 2]);
    expect(Object.isFrozen(NATIVE_SPEEDS)).toBe(true);
  });

  // iPhones below iOS 17.1 have no MediaSource, so hls.js can't run there and Safari plays the
  // playlist itself; desktop Safari answers "maybe" too, but plays through hls.js and keeps 3x.
  it("stops at 2x exactly where the player plays through Safari's own HLS", () => {
    const where = (hlsRuns: boolean, answer: string): readonly number[] =>
      speedChoices(usesNativeHls(fakeHls({ supported: hlsRuns }).Hls, answering(answer)));
    expect([where(false, "maybe"), where(false, "probably")]).toEqual([NATIVE_SPEEDS, NATIVE_SPEEDS]);
    expect([where(true, "maybe"), where(true, ""), where(false, "")]).toEqual([EVERY_SPEED, EVERY_SPEED, EVERY_SPEED]);
  });
});

describe("speedLabel", () => {
  it("reads each speed as P3's menu lists it", () => {
    expect(PLAYBACK_SPEEDS.map(speedLabel)).toEqual(["0.75x", "1x", "1.25x", "1.5x", "2x", "3x"]);
  });

  // The element may hold another speed, as one the phone's own player set, which offers 0.5x.
  it("reads any other speed to at most two decimals", () => {
    expect([0.5, 1.1, 1 / 3, 2.125].map(speedLabel)).toEqual(["0.5x", "1.1x", "0.33x", "2.13x"]);
  });

  // An element never reports one, since setting one throws; the element's default speed is 1x.
  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])("reads %p as 1x", (speed) => {
    expect(speedLabel(speed)).toBe("1x");
  });
});

describe("steppedSpeed", () => {
  it("steps faster and slower through the speeds", () => {
    expect([0.75, 1, 1.25, 1.5, 2].map((speed) => steppedSpeed(speed, "faster", EVERY_SPEED))).toEqual([1, 1.25, 1.5, 2, 3]);
    expect([1, 1.25, 1.5, 2, 3].map((speed) => steppedSpeed(speed, "slower", EVERY_SPEED))).toEqual([0.75, 1, 1.25, 1.5, 2]);
  });

  it("stops at either end", () => {
    expect([steppedSpeed(3, "faster", EVERY_SPEED), steppedSpeed(0.75, "slower", EVERY_SPEED)]).toEqual([3, 0.75]);
    expect([steppedSpeed(2, "faster", NATIVE_SPEEDS), steppedSpeed(1.5, "faster", NATIVE_SPEEDS)]).toEqual([2, 2]);
  });

  // Never the wrong way: faster never slows the video, nor slower speed it up.
  it("moves a speed between the choices to the nearest one the way asked", () => {
    expect([steppedSpeed(1.1, "faster", EVERY_SPEED), steppedSpeed(1.1, "slower", EVERY_SPEED)]).toEqual([1.25, 1]);
    expect([steppedSpeed(0.5, "faster", EVERY_SPEED), steppedSpeed(0.5, "slower", EVERY_SPEED)]).toEqual([0.75, 0.5]);
    expect([steppedSpeed(3, "faster", NATIVE_SPEEDS), steppedSpeed(3, "slower", NATIVE_SPEEDS)]).toEqual([3, 2]);
    expect([steppedSpeed(4, "faster", EVERY_SPEED), steppedSpeed(4, "slower", EVERY_SPEED)]).toEqual([4, 3]);
  });

  it("takes the choices in any order", () => {
    expect([steppedSpeed(1, "faster", [3, 1, 2]), steppedSpeed(3, "slower", [3, 1, 2])]).toEqual([2, 2]);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])("counts %p as 1x", (speed) => {
    expect([steppedSpeed(speed, "faster", EVERY_SPEED), steppedSpeed(speed, "slower", EVERY_SPEED)]).toEqual([1.25, 0.75]);
  });

  it("stays put with nothing to choose", () => {
    expect([steppedSpeed(1.5, "faster", []), steppedSpeed(1.5, "slower", []), steppedSpeed(Number.NaN, "faster", [])]).toEqual([1.5, 1.5, 1]);
  });
});

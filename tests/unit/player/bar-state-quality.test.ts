// The learner's control bar's quality button in its one pure state (the owner's approved mock of 11
// Dec, player-controls.html, option B's step 2: P1, P4, P5 and P7, with Q5): what the quality port
// last said, in plain numbers alone, and the button and menu barFacts draws from it (qualityFacts,
// bar-quality.ts), on the compact bar or the wide one as barFacts is told from the player's width
// (the board's review of step 2: the container reads it, and the bar's state keeps none). The quality
// menu is one of the bar's menus, one open at a time, and opens only while its button is there. The
// sizes come from lecture-v1's own ladder (fixtures/lecture-renditions.ts) through the port's
// mapping, offeredHeights. Nothing here touches an element, the port or React.
import { barFacts, barReducer, initialBarState, type BarReading, type BarState, type BarUpdate } from "@/lib/player/bar-state";
import type { BarLook } from "@/lib/player/bar-width";
import { offeredHeights } from "@/lib/player/hls-quality";
import { PLAYBACK_SPEEDS, screenPixels, type ScreenView } from "@/lib/player/playback-choices";
import { NO_QUALITY, type QualityChoice, type QualityReading } from "@/lib/player/quality-port";
import { LECTURE_V1_LEVELS, LOWEST_LEVEL_ALONE } from "./fixtures/lecture-renditions";

const P2: BarReading = Object.freeze({ time: 192, duration: 2465, bufferedEnd: 384, paused: false, volume: 0.7, muted: false, rate: 1 });
const view = (width: number, height: number, devicePixelRatio: number): ScreenView => ({ screen: { width, height }, devicePixelRatio });
const LAPTOP_768 = view(1366, 768, 1); // P4
const PHONE = view(390, 844, 3); // P7 a: 1170 x 2532 real pixels

/** The sizes lecture-v1's ladder offers the screen, by height, as the port hands them to the bar. */
const offeredOn = (screen: ScreenView): readonly number[] => offeredHeights(LECTURE_V1_LEVELS, screenPixels(screen));
const quality = (heights: readonly number[], choice: QualityChoice = "auto", playing: number | null = null): BarUpdate =>
  ({ type: "quality", reading: { heights, choice, playing } });
const OPEN_QUALITY: BarUpdate = { type: "menu", menu: "quality" };

/** Played, at P2's 3:12, then the updates given. */
const played = (...updates: readonly BarUpdate[]): BarState => [
  { type: "attached", reading: P2, speeds: PLAYBACK_SPEEDS } as const,
  { type: "event", event: "play", reading: P2 } as const,
  ...updates,
].reduce(barReducer, initialBarState());

// Changed on purpose for board row FBQ-MID's view round: barFacts is told the bar's look of three,
// where it was told compact or not; P7 a's compact bar is the phone look.
/** The quality button as a screen reader and the eye meet it, and the menu's items as the eye reads them, on the wide bar unless told. */
const drawn = (state: BarState, look: BarLook = "wide") => {
  const shown = barFacts(state, false, false, look).quality;
  return shown === null ? null : { name: shown.name, text: shown.text, items: shown.items.map(({ label, checked }) => (checked ? `[x] ${label}` : label)) };
};

describe("the quality button in the bar's state", () => {
  // P1's notes: only the list of sizes is loaded before the first play, and before even that the
  // port has none, so there is no button yet: a one-size video, which has none, can't be told apart.
  // Changed on purpose for the board's review of step 2: the state keeps no compact flag of its own,
  // since the container reads the player's width; barFacts draws the wide bar unless told. Changed
  // on purpose for FBQ-MID's view round: nor does it keep the look, which barFacts is told.
  it("starts with no sizes, Auto chosen, the wide bar and no quality button", () => {
    const facts = barFacts(initialBarState(), false);
    expect([initialBarState().quality, "look" in initialBarState(), facts.look, facts.quality]).toEqual([NO_QUALITY, false, "wide", null]);
  });

  it("P4: draws Auto (720p), then 720p and 360p, from the port's reading on a 1366 x 768 laptop", () => {
    expect(drawn(played(quality(offeredOn(LAPTOP_768), "auto", 720)))).toEqual({
      name: "Quality: Auto (720p)", text: "Auto (720p)", items: ["[x] Auto (720p)", "720p", "360p"],
    });
  });

  // P7 a: the compact bar has room for "Auto" alone; its menu still says what Auto plays. Changed on
  // purpose for the board's review of step 2: barFacts is told the bar is compact, from the
  // player's width, where a reducer update from the window's media query told the state before.
  it("P7 a: on the compact bar of a phone held upright, the button reads just Auto, and its menu Auto (1080p)", () => {
    const phone = played(quality(offeredOn(PHONE), "auto", 1080));
    expect(barFacts(phone, false, false, "phone").look).toBe("phone");
    expect(drawn(phone, "phone")).toEqual({ name: "Quality: Auto", text: "Auto", items: ["[x] Auto (1080p)", "1080p", "720p", "360p"] });
    expect(drawn(phone)?.text).toBe("Auto (1080p)");
  });

  it("a size picked shows on the button and is checked in the menu; Auto picked again reads what Auto plays", () => {
    const picked = played(quality(offeredOn(LAPTOP_768), 720, 720));
    expect(drawn(picked)).toEqual({ name: "Quality: 720p", text: "720p", items: ["Auto", "[x] 720p", "360p"] });
    expect(drawn(barReducer(picked, quality(offeredOn(LAPTOP_768), "auto", 720)))?.name).toBe("Quality: Auto (720p)");
  });

  // P4's notes and P7 b: a video with only one size, or one the phone's own player plays, whose
  // controller offers no sizes, has no quality button.
  it("draws no button for one size, or none", () => {
    const one = offeredHeights(LOWEST_LEVEL_ALONE, screenPixels(LAPTOP_768));
    expect([drawn(played(quality(one, "auto", 360))), drawn(played(quality([], "auto", 720)))]).toEqual([null, null]);
  });
});

// The board's note for the menu: hls.js's Level objects hold the rendition's URLs with the playback
// token's path, and once loaded the segment URLs. The port maps them to heights inside the
// controller (hls-quality.ts); the bar keeps the three plain fields of what it hears and no more,
// so nothing else a reading object might carry reaches React state.
describe("what the bar keeps of the port's reading", () => {
  const carrying = {
    heights: [1080, 720, 360], choice: "auto", playing: 720,
    url: "/api/media/play/eyJ2IjoxfQ.c2lnbmF0dXJl/master_720p.m3u8",
    details: { fragments: [{ url: "https://delivery.example.test/hls/master_720p_00001.ts" }] },
    levels: [{ height: 720, url: ["/api/media/play/eyJ2IjoxfQ.c2lnbmF0dXJl/master_720p.m3u8"] }],
  } as unknown as QualityReading;

  it("keeps the sizes, the choice and the height that plays, in a frozen reading of its own, and nothing else", () => {
    const state = played({ type: "quality", reading: carrying });
    expect(state.quality).toStrictEqual({ heights: [1080, 720, 360], choice: "auto", playing: 720 });
    expect([Object.isFrozen(state.quality), Object.isFrozen(state.quality.heights)]).toEqual([true, true]);
    expect(state.quality).not.toBe(carrying);
    expect(JSON.stringify(state)).not.toMatch(/url|details|levels|m3u8|https?:|\/api\//);
  });

  it("keeps only sizes: a height that isn't a whole number of lines above 0 is dropped, an odd choice reads as Auto, an odd playing as none", () => {
    const odd = { heights: [720, 0, -360, 1.5, Number.NaN, "1080", 360], choice: "720", playing: "720" } as unknown as QualityReading;
    expect(played({ type: "quality", reading: odd }).quality).toStrictEqual({ heights: [720, 360], choice: "auto", playing: null });
  });

  it("gives back the very same state for a reading that says the same, so React skips the render", () => {
    const state = played(quality([720, 360], "auto", 720));
    expect(barReducer(state, quality([720, 360], "auto", 720))).toBe(state);
    expect(barReducer(state, { type: "quality", reading: carrying })).not.toBe(state);
    expect(barReducer(state, quality([720, 360], "auto", 360)).quality.playing).toBe(360);
    // Changed on purpose for the board's review of step 2: no compact update reaches the state any more;
    // the very same state draws the compact bar's words or the wide bar's, as barFacts is told.
    expect([drawn(state, "phone")?.text, drawn(state)?.text]).toEqual(["Auto", "Auto (720p)"]);
  });
});

describe("the quality menu", () => {
  it("is one of the bar's menus, one open at a time, and says so in the facts", () => {
    const open = played(quality(offeredOn(LAPTOP_768), "auto", 720), OPEN_QUALITY);
    expect([open.menu, barFacts(open, false).menu]).toEqual(["quality", "quality"]);
    expect(barReducer(open, { type: "menu", menu: "speed" }).menu).toBe("speed");
    expect(barReducer(open, { type: "menu", menu: null }).menu).toBeNull();
  });

  // Only its button opens it: with no button there is nothing to open it from or to close it to.
  it("opens only while its button is there", () => {
    const none = played();
    expect(barReducer(none, OPEN_QUALITY)).toBe(none);
    const one = played(quality([360], "auto", 360));
    expect(barReducer(one, OPEN_QUALITY)).toBe(one);
  });

  // Not drawn in the frames: a reading that takes the button away, as a new video's, closes its
  // menu, whose document listener (watchMenu) would otherwise stay. Another menu stays open.
  it("closes when its button goes, and leaves the speed or captions menu open", () => {
    const open = played(quality(offeredOn(LAPTOP_768), "auto", 720), OPEN_QUALITY);
    expect(barReducer(open, { type: "quality", reading: NO_QUALITY }).menu).toBeNull();
    expect(barReducer(open, quality([1080, 720, 360], "auto", 720)).menu).toBe("quality");
    const speed = played(quality(offeredOn(LAPTOP_768), "auto", 720), { type: "menu", menu: "speed" });
    expect(barReducer(speed, { type: "quality", reading: NO_QUALITY }).menu).toBe("speed");
  });

  // Q5: a size goes back to Auto on each new video; the port says so, and a new video closes any menu (P1).
  it("closes on a new video, and stays open through a renewal's carry", () => {
    const open = played(quality(offeredOn(LAPTOP_768), 360, 360), OPEN_QUALITY);
    expect(barReducer(open, { type: "playback", resume: "start", carried: null }).menu).toBeNull();
    expect(barReducer(open, { type: "playback", resume: "carry", carried: 192 }).menu).toBe("quality");
  });

  // In full screen an open menu keeps the bar over the picture (Q6), as the speed menu does.
  it("keeps the bar shown in full screen while it is open", () => {
    const idle = barReducer(barReducer(played(quality(offeredOn(LAPTOP_768), "auto", 720)), { type: "activity", at: 10_000 }), { type: "tick", at: 60_000 });
    expect([barFacts(idle, false, true).barShown, barFacts(barReducer(idle, OPEN_QUALITY), false, true).barShown]).toEqual([false, true]);
  });
});

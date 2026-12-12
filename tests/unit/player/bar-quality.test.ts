// The quality button and its menu as pure rules (the owner's approved mock of 11 Dec,
// player-controls.html, option B's step 2: P1, P2, P4, P5 and P7, with Q2 and Q5). The button
// shows what Auto plays now, "Auto (720p)", or the size the learner picked, "720p", and is named
// "Quality: " and that; on a phone held upright it reads just "Auto". Its menu lists Auto, then the
// sizes the screen is offered, highest first, the one in use checked. A video with one size has
// no button, nor does one Safari's own player plays (P7 b), whose controller offers no sizes. The
// sizes come from lecture-v1's own ladder (fixtures/lecture-renditions.ts) through the port's
// mapping, offeredHeights (hls-quality.ts), so these tests weigh what a screen really gets.
import { qualityFacts, type QualityFacts, type QualityMenuInput } from "@/lib/player/bar-quality";
import { offeredHeights } from "@/lib/player/hls-quality";
import { screenPixels, type ScreenView } from "@/lib/player/playback-choices";
import { PLAYER_BAR_WORDS } from "@/lib/player/player-words";
import { EDITOR_LEVELS, LECTURE_V1_LEVELS, LOWEST_LEVEL_ALONE } from "./fixtures/lecture-renditions";

/** A window as the rules read it: its screen in CSS pixels and its devicePixelRatio. */
const view = (width: number, height: number, devicePixelRatio: number): ScreenView => ({ screen: { width, height }, devicePixelRatio });

const LAPTOP_768 = view(1366, 768, 1); // P4
const SCREEN_1080 = view(1920, 1080, 1); // P5
const SCALED_1080 = view(1536, 864, 1.25); // P5's note: a 1920 x 1080 laptop set to 125%
const PHONE = view(390, 844, 3); // P7: a phone held upright, 1170 x 2532 real pixels

/** The sizes lecture-v1's ladder offers the screen, by height, as the port hands them to the bar. */
const offeredOn = (screen: ScreenView): readonly number[] => offeredHeights(LECTURE_V1_LEVELS, screenPixels(screen));

/** The facts for the input, with Auto chosen, nothing playing yet and the bar at its full width unless given. */
const facts = (input: Partial<QualityMenuInput> & Pick<QualityMenuInput, "heights">): QualityFacts | null =>
  qualityFacts({ choice: "auto", playing: null, compact: false, ...input });

/** The menu as the eye reads it: each item's label, after a tick when it is checked. */
const menuOf = (shown: QualityFacts | null): readonly string[] | undefined =>
  shown?.items.map(({ label, checked }) => (checked ? `[x] ${label}` : label));

/** The button as a screen reader and the eye meet it: its name, then its text. */
const buttonOf = (shown: QualityFacts | null): readonly string[] | undefined => (shown === null ? undefined : [shown.name, shown.text]);

describe("qualityFacts on the frames' screens", () => {
  it("P4, a 1366 x 768 laptop with Auto playing 720p: Auto (720p), then 720p and 360p, and no 1080p", () => {
    const shown = facts({ heights: offeredOn(LAPTOP_768), playing: 720 });
    expect(buttonOf(shown)).toEqual(["Quality: Auto (720p)", "Auto (720p)"]);
    expect(menuOf(shown)).toEqual(["[x] Auto (720p)", "720p", "360p"]);
    expect(shown?.items.map(({ choice }) => choice)).toEqual(["auto", 720, 360]);
  });

  // The list counts the screen's real pixels, so a 1080p laptop set to 125% gets 1080p too.
  it("P5, a 1920 x 1080 screen with Auto playing 1080p, and the same screen at 125%: 1080p offered", () => {
    const [plain, scaled] = [SCREEN_1080, SCALED_1080].map((screen) => facts({ heights: offeredOn(screen), playing: 1080 }));
    expect(buttonOf(plain)).toEqual(["Quality: Auto (1080p)", "Auto (1080p)"]);
    expect(menuOf(plain)).toEqual(["[x] Auto (1080p)", "1080p", "720p", "360p"]);
    expect(scaled).toEqual(plain);
  });

  // The compact bar has room for "Auto" alone; the menu, which has room, still says what Auto plays.
  it("P7 a, a phone held upright: the button reads just Auto, and its menu still says Auto (1080p)", () => {
    const shown = facts({ heights: offeredOn(PHONE), playing: 1080, compact: true });
    expect(buttonOf(shown)).toEqual(["Quality: Auto", "Auto"]);
    expect(menuOf(shown)).toEqual(["[x] Auto (1080p)", "1080p", "720p", "360p"]);
  });

  // Safari's own player picks the size, and its controller offers none (hls-quality-port.test.ts).
  it("P7 b, where the phone's own player plays the video: no sizes, so no button", () => {
    expect(facts({ heights: [] })).toBeNull();
    expect(facts({ heights: [], compact: true, playing: 720 })).toBeNull();
  });

  // Before the first play only the list of sizes is loaded, so Auto plays nothing yet.
  it("P1, before the video starts: the button reads Auto, and so does the menu's first item", () => {
    const shown = facts({ heights: offeredOn(LAPTOP_768) });
    expect(buttonOf(shown)).toEqual(["Quality: Auto", "Auto"]);
    expect(menuOf(shown)).toEqual(["[x] Auto", "720p", "360p"]);
  });
});

describe("qualityFacts with a size picked", () => {
  // The button shows the size the learner picked. Auto plays nothing while a size is picked, so
  // its item says just "Auto" (not drawn in the frames).
  it("shows the size picked, checked, and Auto without a size", () => {
    const shown = facts({ heights: offeredOn(LAPTOP_768), choice: 720, playing: 720 });
    expect(buttonOf(shown)).toEqual(["Quality: 720p", "720p"]);
    expect(menuOf(shown)).toEqual(["Auto", "[x] 720p", "360p"]);
  });

  it("shows the size picked on a phone too, which is as short as Auto", () => {
    const shown = facts({ heights: offeredOn(PHONE), choice: 360, playing: 1080, compact: true });
    expect(buttonOf(shown)).toEqual(["Quality: 360p", "360p"]);
    expect(menuOf(shown)).toEqual(["Auto", "1080p", "720p", "[x] 360p"]);
  });

  // A pick stays until Auto is picked again, so one the screen no longer offers, after the window
  // moved to a smaller screen, stays in the menu, checked, in its place.
  it("keeps a picked size the screen no longer offers in the menu, checked, in its place", () => {
    const shown = facts({ heights: offeredOn(LAPTOP_768), choice: 1080, playing: 1080 });
    expect(buttonOf(shown)).toEqual(["Quality: 1080p", "1080p"]);
    expect(menuOf(shown)).toEqual(["Auto", "[x] 1080p", "720p", "360p"]);
  });

  // So the learner can always pick Auto again.
  it("keeps the button while a size is picked, even with one size offered", () => {
    expect(menuOf(facts({ heights: [720], choice: 1080 }))).toEqual(["Auto", "[x] 1080p", "720p"]);
    expect(menuOf(facts({ heights: [], choice: 720 }))).toEqual(["Auto", "[x] 720p"]);
  });
});

describe("qualityFacts: when there is no button", () => {
  // lecture-v1's lowest rendition alone, and the editing preview's one unsized copy, which can't be
  // named by its height, so the port offers no size for it.
  it("a video with only one size has no quality button", () => {
    const sizes = [LOWEST_LEVEL_ALONE, EDITOR_LEVELS].map((levels) => offeredHeights(levels, screenPixels(SCREEN_1080)));
    expect(sizes).toEqual([[360], []]);
    expect(sizes.map((heights) => facts({ heights, playing: 360 }))).toEqual([null, null]);
  });

  it("two sizes are a choice, so they have a button", () => {
    expect(menuOf(facts({ heights: [720, 360] }))).toEqual(["[x] Auto", "720p", "360p"]);
  });
});

describe("qualityFacts' items", () => {
  it("lists the sizes highest first, each once, whatever order they come in", () => {
    expect(menuOf(facts({ heights: [360, 1080, 720, 360] }))).toEqual(["[x] Auto", "1080p", "720p", "360p"]);
  });

  // The port hands only whole heights above 0; anything else can't be named "<height>p".
  it("leaves out a height that isn't a whole number of lines above 0, and reads such a playing height as none", () => {
    const odd = [0, -720, 720.5, Number.NaN, Number.POSITIVE_INFINITY];
    expect(menuOf(facts({ heights: [720, ...odd, 360] }))).toEqual(["[x] Auto", "720p", "360p"]);
    expect(odd.map((playing) => facts({ heights: [720, 360], playing })?.text)).toEqual(Array(odd.length).fill("Auto"));
    expect(facts({ heights: odd })).toBeNull();
  });

  it("refuses a pick that isn't a height, reading it as Auto", () => {
    expect(menuOf(facts({ heights: [720, 360], choice: 0 }))).toEqual(["[x] Auto", "720p", "360p"]);
    expect(menuOf(facts({ heights: [720, 360], choice: Number.NaN, playing: 720 }))).toEqual(["[x] Auto (720p)", "720p", "360p"]);
  });

  it("gives each item its own key, and checks exactly one", () => {
    const { items } = facts({ heights: offeredOn(SCREEN_1080), choice: 720 }) as QualityFacts;
    expect(items.map(({ key }) => key)).toEqual(["auto", "1080", "720", "360"]);
    expect(items.filter(({ checked }) => checked).map(({ choice }) => choice)).toEqual([720]);
  });

  // Every word the button and the menu show is the words module's, so a change of wording is one edit.
  it("takes every label from the player's words", () => {
    const shown = facts({ heights: [1080, 720], playing: 720 }) as QualityFacts;
    expect(shown.items.map(({ label }) => label)).toEqual([
      PLAYER_BAR_WORDS.autoPlaying(PLAYER_BAR_WORDS.size(720)), PLAYER_BAR_WORDS.size(1080), PLAYER_BAR_WORDS.size(720),
    ]);
    expect([shown.name, shown.text]).toEqual([PLAYER_BAR_WORDS.qualityButton(shown.text), PLAYER_BAR_WORDS.autoPlaying(PLAYER_BAR_WORDS.size(720))]);
    expect(facts({ heights: [1080, 720], compact: true })?.text).toBe(PLAYER_BAR_WORDS.auto);
  });

  // The bar keeps its facts in React state, and the menu's items are drawn straight from them.
  it("gives back frozen facts", () => {
    const shown = facts({ heights: [720, 360] }) as QualityFacts;
    expect([Object.isFrozen(shown), Object.isFrozen(shown.items), shown.items.every(Object.isFrozen)]).toEqual([true, true, true]);
  });
});

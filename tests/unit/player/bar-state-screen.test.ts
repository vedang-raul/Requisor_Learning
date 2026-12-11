// The control bar's state for the captions menu, picture in picture and full screen (the owner's
// approved mock of 11 Dec, player-controls.html, option B): P6's captions, which start off and follow
// what the element shows; Q3's picture in picture, offered where the browser has it; and P8's bar
// over the picture in full screen, which hides while the video plays by plb-logic's rule
// (fullScreenBarShown, Q6): 3 seconds after the last pointer move, tap or key, never while paused,
// while a menu is open or while the focus is in the bar. Nothing here touches an element or React.
import { BAR_HIDE_AFTER_MS } from "@/lib/player/bar-visibility";
import { barFacts, barReducer, initialBarState, NO_READING, type BarReading, type BarState, type BarUpdate } from "@/lib/player/bar-state";
import { PLAYBACK_SPEEDS } from "@/lib/player/playback-choices";

const P2: BarReading = Object.freeze({ time: 192, duration: 2465, bufferedEnd: 384, paused: false, volume: 0.7, muted: false, rate: 1 });
const after = (...updates: readonly BarUpdate[]): BarState => updates.reduce(barReducer, initialBarState());
const attached = (pictureInPicture?: boolean): BarUpdate => ({ type: "attached", reading: NO_READING, speeds: PLAYBACK_SPEEDS, pictureInPicture });
const event = (name: string, reading: BarReading = P2): BarUpdate => ({ type: "event", event: name, reading });
const playing = (): BarState => after(attached(), event("play"));
const MOVED_AT = 60_000;

describe("the captions menu's state (P6)", () => {
  it("starts off, with nothing chosen, as today", () => {
    expect(barFacts(initialBarState(), false)).toMatchObject({ captions: null, chosen: null, menu: null });
  });

  it("follows the track the element shows, whoever turned it on", () => {
    const shown = after(attached(), { type: "captions", showing: "es" });
    expect(barFacts(shown, false).captions).toBe("es");
    expect(barFacts(barReducer(shown, { type: "captions", showing: null }), false).captions).toBeNull();
  });

  it("remembers the language the learner chose last, through Off, so C turns it back on", () => {
    const chose = after(attached(), { type: "chose", language: "es" }, { type: "captions", showing: "es" }, { type: "captions", showing: null });
    expect(barFacts(chose, false)).toMatchObject({ captions: null, chosen: "es" });
  });

  it("opens and closes as the speed menu does, one menu at a time", () => {
    const open = after(attached(), { type: "menu", menu: "captions" });
    expect(barFacts(open, false).menu).toBe("captions");
    expect(barFacts(barReducer(open, { type: "menu", menu: "speed" }), false).menu).toBe("speed");
  });

  it("news it already has is the very same state, so React skips the render", () => {
    const shown = after(attached(), { type: "captions", showing: "en" }, { type: "chose", language: "en" });
    expect([barReducer(shown, { type: "captions", showing: "en" }), barReducer(shown, { type: "chose", language: "en" })]).toEqual([shown, shown]);
    expect(barReducer(shown, { type: "captions", showing: "en" })).toBe(shown);
  });
});

describe("picture in picture's state (Q3)", () => {
  it("is none until the element says the browser offers it, and none where it doesn't", () => {
    expect(barFacts(initialBarState(), false).pictureInPicture).toBe("none");
    expect(barFacts(after(attached(false)), false).pictureInPicture).toBe("none");
    expect(barFacts(after(attached()), false).pictureInPicture).toBe("none");
    expect(barFacts(after(attached(false), event("enterpictureinpicture")), false).pictureInPicture).toBe("none");
  });

  it("is off where offered, on while the video is in picture in picture, and off again when it comes back", () => {
    const offered = after(attached(true));
    const inside = barReducer(offered, event("enterpictureinpicture"));
    expect([offered, inside, barReducer(inside, event("leavepictureinpicture"))].map((state) => barFacts(state, false).pictureInPicture)).toEqual(["off", "on", "off"]);
  });
});

describe("the bar in the whole player's full screen (P8, Q6)", () => {
  it("in the page, always shows, whatever the time", () => {
    const idle = after(attached(), event("play"), { type: "activity", at: MOVED_AT }, { type: "tick", at: MOVED_AT + 60_000 });
    expect(barFacts(idle, false)).toMatchObject({ fullScreen: false, barShown: true });
  });

  it("in full screen, shows at first, and while the learner was active in the last 3 seconds", () => {
    expect(barFacts(playing(), false, true)).toMatchObject({ fullScreen: true, barShown: true });
    const moved = barReducer(playing(), { type: "activity", at: MOVED_AT });
    const ticks = [0, BAR_HIDE_AFTER_MS - 1, BAR_HIDE_AFTER_MS, BAR_HIDE_AFTER_MS + 5000].map((wait) => barFacts(barReducer(moved, { type: "tick", at: MOVED_AT + wait }), false, true).barShown);
    expect(ticks).toEqual([true, true, false, false]);
  });

  it("comes back on the next activity", () => {
    const hidden = after(attached(), event("play"), { type: "activity", at: MOVED_AT }, { type: "tick", at: MOVED_AT + BAR_HIDE_AFTER_MS });
    expect(barFacts(barReducer(hidden, { type: "activity", at: MOVED_AT + 9000 }), false, true).barShown).toBe(true);
  });

  it("never hides while the video is paused, a menu is open, or the focus is in the bar", () => {
    const hidden = after(attached(), event("play"), { type: "activity", at: MOVED_AT }, { type: "tick", at: MOVED_AT + BAR_HIDE_AFTER_MS });
    const shown = [
      barReducer(hidden, event("pause", { ...P2, paused: true })),
      barReducer(hidden, { type: "menu", menu: "captions" }),
      barReducer(hidden, { type: "focus", inside: true }),
    ].map((state) => barFacts(state, false, true).barShown);
    expect(shown).toEqual([true, true, true]);
    expect(barFacts(barReducer(barReducer(hidden, { type: "focus", inside: true }), { type: "focus", inside: false }), false, true).barShown).toBe(false);
  });
});

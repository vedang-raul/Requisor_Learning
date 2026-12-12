// The learner's control bar as one pure state (the owner's approved mock of 11 Dec,
// player-controls.html, option B): what the element last read, whether this video has been
// played, the carried time held while a renewal rebuilds the player, the last length, the speeds
// offered and the open menu; and barFacts, what the bar draws from it. P1 is before the first play
// (our Play over the poster, 0:00, the seek bar off), P2 is 3:12 into a 41:05 lecture, and P3 has
// the speed menu open at 1.5x. Nothing here touches an element or React: bar-effects.ts feeds it.
import { speedChoices } from "@/lib/player/bar-speeds";
import { barFacts, barReducer, initialBarState, NO_READING, type BarReading, type BarState, type BarUpdate } from "@/lib/player/bar-state";
import { PLAYBACK_SPEEDS } from "@/lib/player/playback-choices";

/** P2: 3:12 into 41:05 (2465 s), 6:24 loaded, playing at 1x, the volume at 70%. */
const P2: BarReading = Object.freeze({ time: 192, duration: 2465, bufferedEnd: 384, paused: false, volume: 0.7, muted: false, rate: 1 });

/** The state after the updates given, from the bar's first. */
const after = (...updates: readonly BarUpdate[]): BarState => updates.reduce(barReducer, initialBarState());
const attached = (reading: BarReading = NO_READING, speeds: readonly number[] = PLAYBACK_SPEEDS): BarUpdate => ({ type: "attached", reading, speeds });
const event = (name: string, reading: BarReading): BarUpdate => ({ type: "event", event: name, reading });
const playback = (resume: "start" | "carry" | null, carried: number | null = null): BarUpdate => ({ type: "playback", resume, carried });
/** The element reloaded for a renewal: back at 0, with no length, until hls.js moves it. */
const RELOADED: BarReading = Object.freeze({ ...P2, time: 0, duration: Number.NaN, bufferedEnd: 0 });
/** Playing, as P2, once the first play has been seen. */
const playingP2 = (): BarState => after(attached(), event("play", P2), event("timeupdate", P2));

describe("the bar's state", () => {
  // Changed on purpose for the captions menu, picture in picture and full screen (P6, Q3, P8): the
  // facts gain captions off with nothing chosen, no picture in picture until the element is read,
  // and the bar in the page, showing. Changed on purpose again (Q4): they say whether the keyboard's
  // focus is in the bar, as noted when it came, which the keys read for a button's Space. Changed on
  // purpose for step 2 (P1, P4): they gain the quality button, none until the port offers sizes
  // (bar-state-quality.test.ts). Changed on purpose for the board's review of step 2: they say
  // whether the bar is the compact one, as barFacts is told from the player's width, the wide one
  // unless told (player-bar-compact-view.test.ts). Changed on purpose for board row FBQ-MID's view
  // round: the bar has three looks and the phone bar's wrap (bar-width.ts), so the facts say the
  // look and the wrap, the wide bar on one row unless told, in place of compact or not
  // (player-bar-looks-view.test.ts).
  it("starts as P1 draws it, before the element is read: our Play over the poster, 0:00, the seek bar off", () => {
    expect(barFacts(initialBarState(), false)).toStrictEqual({
      bigPlay: true, playing: false, started: false, at: 0, span: Number.NaN, seek: null, time: "0:00", position: "0:00", length: "",
      muted: false, volume: 100, speed: 1, speeds: PLAYBACK_SPEEDS, menu: null,
      captions: null, chosen: null, pictureInPicture: "none", fullScreen: false, barShown: true, keyboardInBar: false, quality: null,
      look: "wide", wrap: false,
    });
  });

  // Chrome's :focus-visible matches a button the mouse focused as soon as any key is pressed, so the
  // keys can't ask the button: the bar notes whose focus it is when the focus comes (onBarFocus).
  it("says whether the keyboard's focus is in the bar, as noted when the focus came", () => {
    const tabbed = barReducer(playingP2(), { type: "focus", inside: true });
    expect([barFacts(playingP2(), false).keyboardInBar, barFacts(tabbed, false).keyboardInBar]).toEqual([false, true]);
    expect(barFacts(barReducer(tabbed, { type: "focus", inside: false }), false).keyboardInBar).toBe(false);
  });

  it("hides our Play while the container's loading or error look covers the picture", () => {
    expect(barFacts(initialBarState(), true).bigPlay).toBe(false);
    expect(barFacts(after(attached(P2)), true).bigPlay).toBe(false);
  });

  it("takes the element's first reading and the speeds it offers, still before the first play", () => {
    const native = speedChoices(true);
    const facts = barFacts(after(attached({ ...P2, paused: true, rate: 1.5 }, native)), false);
    expect(facts).toMatchObject({ bigPlay: true, started: false, playing: false, speed: 1.5, speeds: native, volume: 70 });
  });

  // P1's notes: before the first play only the list of sizes is loaded, so the time reads 0:00 and
  // back, forward and the seek bar wait, whatever the element reads.
  it("reads 0:00 with the seek bar off until the first play, even with a position and a length", () => {
    const facts = barFacts(after(attached({ ...P2, paused: true })), false);
    expect(facts).toMatchObject({ seek: null, time: "0:00", position: "0:00", length: "", started: false });
  });

  it("after the first play, draws P2: the clock, the seek bar's values and its two fills", () => {
    const facts = barFacts(playingP2(), false);
    expect(facts).toMatchObject({ bigPlay: false, started: true, playing: true, at: 192, span: 2465, time: "3:12 / 41:05", position: "3:12", length: "41:05", volume: 70 });
    expect(facts.seek).toStrictEqual({
      max: 2465, value: 192, valueText: "3 minutes 12 seconds of 41 minutes 5 seconds", played: "7.79%", buffered: "15.58%",
    });
  });

  it("a play counts once seen, whatever comes after, and a pause reads as paused", () => {
    const paused = after(attached(), event("play", P2), event("pause", { ...P2, paused: true }));
    expect(barFacts(paused, false)).toMatchObject({ started: true, playing: false, bigPlay: false });
  });

  it("keeps the seek bar off while the length is unknown after play, and shows the position alone", () => {
    const facts = barFacts(after(attached(), event("play", { ...P2, time: 5, duration: Number.NaN, bufferedEnd: 0 })), false);
    expect(facts).toMatchObject({ started: true, seek: null, time: "0:05", position: "0:05", length: "" });
  });

  it("never draws the loaded part shorter than the watched part, nor either past the end", () => {
    const behind = barFacts(after(attached(), event("play", { ...P2, bufferedEnd: 0 })), false);
    expect(behind.seek).toMatchObject({ played: "7.79%", buffered: "7.79%" });
    const past = barFacts(after(attached(), event("play", { ...P2, time: 2500, bufferedEnd: 2600 })), false);
    expect(past.seek).toMatchObject({ value: 2465, played: "100%", buffered: "100%", valueText: "41 minutes 5 seconds of 41 minutes 5 seconds" });
  });

  it("shows a muted element's volume as 0, and rounds the volume to whole percents", () => {
    expect(barFacts(after(attached({ ...P2, muted: true })), false)).toMatchObject({ muted: true, volume: 0 });
    expect(barFacts(after(attached({ ...P2, volume: 0.333 })), false).volume).toBe(33);
    expect(barFacts(after(attached({ ...P2, volume: Number.NaN })), false).volume).toBe(0);
  });

  it("a new video starts over as P1: unplayed, with no length and nothing held", () => {
    const state = barReducer(playingP2(), playback("start"));
    expect(state).toMatchObject({ started: false, hold: null, length: Number.NaN });
    expect(barFacts(state, false)).toMatchObject({ bigPlay: true, seek: null, time: "0:00" });
  });

  // P1 has no menu open. notePlayback (bar-effects.ts) has already moved a focus on a menu's items to
  // the video, where Escape, heard only on the menu, could no longer close it, and in full screen an
  // open menu would keep the bar over the picture until a click. A renewal's carry leaves it open.
  it("a new video closes an open menu; a carry or no playback leaves it open", () => {
    const open = barReducer(playingP2(), { type: "menu", menu: "speed" });
    expect(barReducer(open, playback("start")).menu).toBeNull();
    expect([barReducer(open, playback("carry", 192)).menu, barReducer(open, playback(null)).menu]).toEqual(["speed", "speed"]);
  });

  // D16: React hears no focus event while it commits, so when a commit removes the control that had
  // the focus (the captions button, for a new version without captions), this still says the box had
  // it, while the page reports the body. notePlayback reads it then (bar-effects.ts).
  it("notes whether the focus is in the player box, as its focus events last said", () => {
    const inBox = barReducer(playingP2(), { type: "boxFocus", inside: true });
    expect([initialBarState().focusInBox, inBox.focusInBox, barReducer(inBox, { type: "boxFocus", inside: false }).focusInBox]).toEqual([false, true, false]);
    expect(barReducer(inBox, { type: "boxFocus", inside: true })).toBe(inBox);
  });

  // The investigation's finding: during a carry the element reads 0 until the first fragment has
  // buffered and hls.js moves it, so the clock and the seek bar would flash 0:00 at every renewal.
  it("holds the carried time and the last length while a renewal's element reads 0", () => {
    const held = after(attached(), event("play", P2), playback("carry", 192), event("emptied", RELOADED));
    expect(barFacts(held, false)).toMatchObject({ at: 192, span: 2465, time: "3:12 / 41:05", started: true });
    expect(barFacts(held, false).seek).toMatchObject({ value: 192, played: "7.79%", buffered: "7.79%" });
  });

  it("lets the hold go once the element seeks, even to 0, or reads past 0", () => {
    const held = after(attached(), event("play", P2), playback("carry", 192), event("emptied", RELOADED));
    expect(barReducer(held, event("seeking", RELOADED)).hold).toBeNull();
    expect(barFacts(barReducer(held, event("seeking", RELOADED)), false).time).toBe("0:00 / 41:05");
    const moved = barReducer(held, event("timeupdate", { ...RELOADED, time: 193 }));
    expect([moved.hold, barFacts(moved, false).time]).toEqual([null, "3:13 / 41:05"]);
    // A reading at 0 that is no seek, as a late timeupdate from before the reload, keeps it.
    expect(barReducer(held, event("timeupdate", RELOADED)).hold).toBe(192);
  });

  it("holds nothing for a carry from 0, or with no carry, and leaves it all alone with no playback", () => {
    expect(after(attached(), event("play", P2), playback("carry", 0)).hold).toBeNull();
    expect(after(attached(), event("play", P2), playback("carry", null)).hold).toBeNull();
    const state = playingP2();
    expect(barReducer(state, playback(null))).toBe(state);
  });

  // Try again remounts the player, and so the bar: a carry then means the learner had played.
  it("after a remount, a carry counts as played and holds its time; one with nothing carried waits for play", () => {
    expect(after(playback("carry", 600))).toMatchObject({ started: true, hold: 600 });
    expect(barFacts(after(playback("carry", 600)), false).bigPlay).toBe(false);
    expect(after(playback("carry", null)).started).toBe(false);
  });

  it("keeps the last length while the element reads none, and takes the element's own once it has one", () => {
    const state = after(attached(), event("play", P2), event("durationchange", { ...P2, duration: Number.NaN }));
    expect(state.length).toBe(2465);
    expect(barFacts(state, false).span).toBe(2465);
    expect(after(attached(), event("play", P2), event("durationchange", { ...P2, duration: 600 })).length).toBe(600);
    expect(after(attached(), event("play", { ...P2, duration: Number.POSITIVE_INFINITY })).length).toBeNaN();
  });

  it("gives back the very same state for a reading or an update that changes nothing, so React skips the render", () => {
    const state = playingP2();
    expect(barReducer(state, event("timeupdate", { ...P2 }))).toBe(state);
    expect(barReducer(state, { type: "menu", menu: null })).toBe(state);
    const open = barReducer(state, { type: "menu", menu: "speed" });
    expect([open.menu, barFacts(open, false).menu]).toEqual(["speed", "speed"]);
    expect(barReducer(open, { type: "menu", menu: null }).menu).toBeNull();
  });

  it("a new reading replaces the old one field by field, NaN included", () => {
    const state = after(attached({ ...P2, duration: Number.NaN }));
    expect(barReducer(state, attached({ ...P2, duration: Number.NaN }))).toBe(state);
    expect(barReducer(state, event("ratechange", { ...P2, duration: Number.NaN, rate: 2 })).reading.rate).toBe(2);
  });
});

// NVDA says each change of the focused slider's value: a spoken value that followed every
// timeupdate would read the time out once a second over the lecture to someone who seeked with the
// arrows and pressed Space. So while the seek bar has the focus it says where the video stood when
// it last moved or stopped: a seek, a play, a pause, the end and a reload. A reader whose cursor
// reaches the seek bar without moving the focus there (VoiceOver's swipe on an iPhone, NVDA's and
// JAWS's browse mode, TalkBack) reads it as it stands, so without the focus it follows the video.
describe("the seek bar's spoken value", () => {
  const spoken = (state: BarState): string | undefined => barFacts(state, false).seek?.valueText;
  const at250 = (): BarState => barReducer(playingP2(), event("timeupdate", { ...P2, time: 250 }));
  const SEEK_FOCUS: BarUpdate = { type: "seekFocus" };
  const SEEK_BLUR: BarUpdate = { type: "seekBlur" };

  // Changed on purpose: it stays put only while the seek bar has the focus. Without it, it said
  // 0 seconds to a VoiceOver user who swiped to it 10 minutes into the lecture.
  it("stays put while the seek bar has the focus: no timeupdate or progress changes it, while the slider's value moves on", () => {
    const later = [SEEK_FOCUS, event("timeupdate", { ...P2, time: 193 }), event("progress", { ...P2, time: 193.4, bufferedEnd: 400 }), event("timeupdate", { ...P2, time: 250 })]
      .reduce(barReducer, playingP2());
    expect([barFacts(later, false).seek?.value, spoken(later)]).toEqual([250, "3 minutes 12 seconds of 41 minutes 5 seconds"]);
  });

  it("follows each timeupdate while the seek bar doesn't have the focus, and again once it loses it", () => {
    expect(spoken(at250())).toBe("4 minutes 10 seconds of 41 minutes 5 seconds");
    const held = barReducer(barReducer(at250(), SEEK_FOCUS), event("timeupdate", { ...P2, time: 300 }));
    expect(spoken(held)).toBe("4 minutes 10 seconds of 41 minutes 5 seconds");
    const blurred = barReducer(held, SEEK_BLUR);
    expect(spoken(blurred)).toBe("5 minutes of 41 minutes 5 seconds");
    expect(spoken(barReducer(blurred, event("timeupdate", { ...P2, time: 310 })))).toBe("5 minutes 10 seconds of 41 minutes 5 seconds");
    expect(barReducer(blurred, SEEK_BLUR)).toBe(blurred);
  });

  // The seek bar goes as a new video starts over (P1), so it can't hold the focus any more.
  it("a new video lets it follow the video again", () => {
    const restarted = barReducer(barReducer(at250(), SEEK_FOCUS), playback("start"));
    const played = barReducer(barReducer(restarted, event("play", { ...P2, time: 0 })), event("timeupdate", { ...P2, time: 30 }));
    expect(spoken(played)).toBe("30 seconds of 41 minutes 5 seconds");
  });

  it("says where the video stands after a seek, so the arrows' 10 s steps are heard, and after a play, a pause and the end", () => {
    const after250 = (name: string, reading: BarReading): string | undefined => spoken(barReducer(at250(), event(name, reading)));
    expect([
      after250("seeking", { ...P2, time: 260 }), after250("seeked", { ...P2, time: 260 }), after250("pause", { ...P2, time: 251, paused: true }),
      after250("play", { ...P2, time: 251 }), after250("ended", { ...P2, time: 2465, paused: true }),
    ]).toEqual([
      "4 minutes 20 seconds of 41 minutes 5 seconds", "4 minutes 20 seconds of 41 minutes 5 seconds", "4 minutes 11 seconds of 41 minutes 5 seconds",
      "4 minutes 11 seconds of 41 minutes 5 seconds", "41 minutes 5 seconds of 41 minutes 5 seconds",
    ]);
  });

  it("says the held time once a renewal reloads the element", () => {
    const held = barReducer(barReducer(at250(), playback("carry", 250)), event("emptied", RELOADED));
    expect(spoken(held)).toBe("4 minutes 10 seconds of 41 minutes 5 seconds");
  });

  // Changed on purpose: without the focus the value text already follows each timeupdate, so the
  // focus brings it up to date only from a reading no timeupdate gave, as a progress event's.
  it("says where the video stands when the seek bar gets the focus", () => {
    const drifted = barReducer(playingP2(), event("progress", { ...P2, time: 193.4, bufferedEnd: 400 }));
    const focused = barReducer(drifted, SEEK_FOCUS);
    expect([spoken(drifted), spoken(focused)]).toEqual(["3 minutes 12 seconds of 41 minutes 5 seconds", "3 minutes 13 seconds of 41 minutes 5 seconds"]);
    expect(barReducer(focused, SEEK_FOCUS)).toBe(focused);
  });

  // Try again remounts the bar on an element that already stands where the learner was.
  it("starts from the element's first reading", () => {
    expect(spoken(after(attached({ ...P2, time: 600, paused: true }), playback("carry", 600)))).toBe("10 minutes of 41 minutes 5 seconds");
  });

  // Or on an element that reads 0 until hls.js moves it: the carry's held time is where the bar stands.
  it("says the held time as soon as a carry holds it, and changes nothing with no playback", () => {
    expect(spoken(after(attached({ ...P2, time: 0, paused: true }), playback("carry", 600)))).toBe("10 minutes of 41 minutes 5 seconds");
    const playing = at250();
    expect(barReducer(playing, playback(null))).toBe(playing);
  });
});

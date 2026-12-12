// What the learner's control bar does when it is used (option B of the owner's mock of 11 Dec):
// the keys while the player has focus (Q4, through bar-keys.ts's decisions), a click on the
// picture (P1: anywhere on it starts the video), the seek bar's own arrows, the volume, and the
// speed menu (P3: a pick sets the speed through the controllers' setSpeed and keeps it; Escape
// closes the menu and puts the focus back on its button). Jest runs in node, so the element, the
// button and the menu are stand-ins, and each event is an object with the fields a keydown has. The
// captions menu, C, picture in picture, full screen and F are bar-handlers-screen.test.ts's.
import { barHandlers, type BarHandlerInput, type BarKeyEvent } from "@/lib/player/bar-handlers";
import { barFacts, barReducer, initialBarState, type BarReading, type BarState, type BarUpdate } from "@/lib/player/bar-state";
import { speedChoices } from "@/lib/player/bar-speeds";
import { setSpeed } from "@/lib/player/hls-controller";
import { KEPT_SPEED_KEY } from "@/lib/player/kept-speed";
import { PLAYBACK_SPEEDS } from "@/lib/player/playback-choices";
import { makeQualityHub } from "@/lib/player/quality-port";
import { BarVideo, memoryStorage } from "./fixtures/bar-video";
import { fakeMenu } from "./fixtures/bar-menu-fixtures";

jest.mock("@/lib/player/hls-controller", () => {
  const actual = jest.requireActual<typeof import("@/lib/player/hls-controller")>("@/lib/player/hls-controller");
  return { ...actual, setSpeed: jest.fn(actual.setSpeed) };
});

const watchedSetSpeed = jest.mocked(setSpeed);
const P2: BarReading = Object.freeze({ time: 192, duration: 2465, bufferedEnd: 384, paused: false, volume: 0.7, muted: false, rate: 1 });
const after = (...updates: readonly BarUpdate[]): BarState => updates.reduce(barReducer, initialBarState());
/** Played, at P2's 3:12, offering the speeds given. */
const playedState = (speeds: readonly number[] = PLAYBACK_SPEEDS, reading: BarReading = P2): BarState =>
  after({ type: "attached", reading, speeds }, { type: "event", event: "play", reading });

type Rig = {
  readonly video: BarVideo;
  readonly input: BarHandlerInput;
  readonly dispatched: BarUpdate[];
  readonly kept: ReadonlyArray<readonly [string, string]>;
  readonly button: { readonly focus: jest.Mock };
  readonly menu: ReturnType<typeof fakeMenu>;
};

/** The handlers' input for a state: a playing element at its reading, the window's storage, a button and a menu of the state's speeds. */
function rig(state: BarState): Rig {
  const video = Object.assign(new BarVideo(), { currentTime: state.reading.time, paused: state.reading.paused, playbackRate: state.reading.rate });
  const dispatched: BarUpdate[] = [];
  const { view, writes } = memoryStorage();
  const button = { focus: jest.fn() };
  const menu = fakeMenu(state.speeds.map((speed) => speed === state.reading.rate));
  // Changed on purpose for the next step (P6, P8): each menu's button and menu come together, and the
  // document, the frame and the captions' languages join them; none of them is used here. Changed on
  // purpose for step 2: the quality menu's button and menu, and the quality port, join them too; an
  // empty hub, unused here (bar-handlers-quality.test.ts has the quality menu's handlers).
  const input: BarHandlerInput = {
    media: () => video.element, facts: barFacts(state, false), dispatch: (change) => { dispatched.push(change); }, view: () => view,
    menus: {
      speed: { button: { current: button }, menu: { current: menu.element } }, captions: { button: { current: null }, menu: { current: null } },
      quality: { button: { current: null }, menu: { current: null } },
    },
    doc: () => null, frame: { current: null }, languages: [], quality: () => makeQualityHub(),
  };
  return { video, input, dispatched, kept: writes, button, menu };
}

/** A keydown on the given target, with the modifiers given, that writes down preventDefault and stopPropagation. */
function key(name: string, target: unknown = { tagName: "DIV", getAttribute: () => null, closest: () => null }, extra: Partial<BarKeyEvent> = {}) {
  const event = { key: name, ctrlKey: false, altKey: false, metaKey: false, repeat: false, defaultPrevented: false, target, ...extra, preventDefault: jest.fn(), stopPropagation: jest.fn() };
  return event;
}
/** A keydown as React hands it to each handler on its way up: one object, which preventDefault marks handled for the next. */
function bubbling(name: string, target: unknown) {
  const event = key(name, target);
  event.preventDefault.mockImplementation(() => {
    event.defaultPrevented = true;
  });
  return event;
}
const SLIDER = { tagName: "INPUT", getAttribute: (name: string) => (name === "type" ? "range" : null), closest: () => null };
/** A button whose matches(":focus-visible") answers as visible() says at that moment. */
const buttonSaying = (visible: () => boolean) => ({
  tagName: "BUTTON", getAttribute: () => null, closest: () => null, matches: (selectors: string) => selectors === ":focus-visible" && visible(),
});
/** The state after the bar's handlers heard the focus come to the target, from the state given. */
function focusedOn(target: unknown, state: BarState): BarState {
  const heard: BarUpdate[] = [];
  barHandlers({ ...rig(state).input, dispatch: (change) => { heard.push(change); } }).onBarFocus({ target });
  return heard.reduce(barReducer, state);
}

beforeEach(() => watchedSetSpeed.mockClear());

describe("the keys while the player has focus", () => {
  it("Space and K play and pause, and Space never scrolls the page", () => {
    const { video, input } = rig(after({ type: "attached", reading: { ...P2, paused: true }, speeds: PLAYBACK_SPEEDS }));
    const space = key(" ");
    barHandlers(input).onKeyDown(space);
    expect([space.preventDefault.mock.calls.length, video.plays, video.paused]).toEqual([1, 1, false]);
    barHandlers(input).onKeyDown(key("K"));
    expect([video.pauses, video.paused]).toEqual([1, true]);
  });

  it("leaves a key held with Ctrl, Alt or Cmd to the page, and drops a held toggle's repeats", () => {
    const { video, input } = rig(playedState());
    const search = key("k", undefined, { ctrlKey: true });
    barHandlers(input).onKeyDown(search);
    const held = key(" ", undefined, { repeat: true });
    barHandlers(input).onKeyDown(held);
    expect([search.preventDefault.mock.calls.length, held.preventDefault.mock.calls.length, video.plays, video.pauses]).toEqual([0, 1, 0, 0]);
  });

  it("J, L and the arrows go back and forward 10 s from the position shown", () => {
    const { video, input } = rig(playedState());
    barHandlers(input).onKeyDown(key("j"));
    expect(video.currentTime).toBe(182);
    const { video: other, input: next } = rig(playedState());
    barHandlers(next).onKeyDown(key("ArrowRight"));
    expect(other.currentTime).toBe(202);
  });

  it("from the held time during a renewal, when the element reads 0", () => {
    const held = barReducer(playedState(), { type: "playback", resume: "carry", carried: 192 });
    const { video, input } = rig(barReducer(held, { type: "event", event: "emptied", reading: { ...P2, time: 0 } }));
    expect(video.currentTime).toBe(0);
    barHandlers(input).onKeyDown(key("l"));
    expect(video.currentTime).toBe(202);
  });

  it("before the first play back and forward wait, as their buttons do, and the arrows still don't scroll", () => {
    const { video, input } = rig(after({ type: "attached", reading: { ...P2, time: 0, paused: true }, speeds: PLAYBACK_SPEEDS }));
    video.currentTime = 0;
    const arrow = key("ArrowRight");
    barHandlers(input).onKeyDown(arrow);
    barHandlers(input).onForward();
    barHandlers(input).onBack();
    expect([arrow.preventDefault.mock.calls.length, video.currentTime]).toEqual([1, 0]);
  });

  it("> and < step the speed through the controllers' setSpeed and keep it, stopping at either end", () => {
    const { video, input, kept } = rig(playedState());
    barHandlers(input).onKeyDown(key(">"));
    expect(watchedSetSpeed.mock.calls).toEqual([[video.element, 1.25]]);
    expect(kept).toEqual([[KEPT_SPEED_KEY, "1.25"]]);
    const top = rig(playedState(speedChoices(true), { ...P2, rate: 2 }));
    barHandlers(top.input).onKeyDown(key(">"));
    const bottom = rig(playedState(PLAYBACK_SPEEDS, { ...P2, rate: 1 }));
    barHandlers(bottom.input).onKeyDown(key("<"));
    expect(watchedSetSpeed.mock.calls.slice(1)).toEqual([[top.video.element, 2], [bottom.video.element, 0.75]]);
  });

  // Changed on purpose for the next step (P6, P8): C and F no longer reach handlers handed in, but
  // turn captions on and off and switch full screen themselves (bar-handlers-screen.test.ts). Here,
  // with no captions and no document, they do nothing and throw nothing.
  it("M mutes; C and F, with no captions and no document, do nothing", () => {
    const { video, input } = rig(playedState());
    barHandlers(input).onKeyDown(key("m"));
    expect(video.muted).toBe(true);
    expect(() => [key("c"), key("f")].forEach((event) => barHandlers(input).onKeyDown(event))).not.toThrow();
  });

  it("leaves a slider's arrows to the slider", () => {
    const { video, input } = rig(playedState());
    const arrow = key("ArrowLeft", SLIDER);
    barHandlers(input).onKeyDown(arrow);
    expect([arrow.preventDefault.mock.calls.length, video.currentTime]).toEqual([0, 192]);
  });

  // Chrome, Edge and Firefox on Windows leave the focus on a button the mouse pressed: Space there
  // plays and pauses (Q4), and its preventDefault keeps the button from being pressed again.
  // Changed on purpose: whose focus it is comes from the bar's note, made as the focus came
  // (onBarFocus), not from the button at the key, so the keyboard's case notes its focus first.
  it("Space on a bar button a mouse click left the focus on plays and pauses; on one the keyboard is on, it presses the button", () => {
    const button = (focusVisible: boolean) => buttonSaying(() => focusVisible);
    const { video, input } = rig(focusedOn(button(false), playedState()));
    const clicked = key(" ", button(false));
    barHandlers(input).onKeyDown(clicked);
    expect([clicked.preventDefault.mock.calls.length, video.pauses]).toEqual([1, 1]);
    const tabbed = rig(focusedOn(button(true), playedState()));
    const typed = key(" ", button(true));
    barHandlers(tabbed.input).onKeyDown(typed);
    expect([typed.preventDefault.mock.calls.length, tabbed.video.plays, tabbed.video.pauses]).toEqual([0, 0, 0]);
  });

  // Selectors 4: once the learner uses the keyboard, the focused element matches :focus-visible,
  // whoever put the focus there. Asked at each key, the button the mouse clicked took Space back from
  // the next press on: Forward 10 seconds skipped again, Mute unmuted, Full screen left full screen.
  it("Space on a button the mouse clicked plays and pauses at every press, even once a key has made it match :focus-visible", () => {
    let visible = false;
    const forward = buttonSaying(() => visible);
    const { video, input } = rig(focusedOn(forward, playedState()));
    const presses = [1, 2, 3].map(() => {
      const space = key(" ", forward);
      barHandlers(input).onKeyDown(space);
      visible = true;
      return space.preventDefault.mock.calls.length;
    });
    expect([presses, video.pauses, video.plays]).toEqual([[1, 1, 1], 2, 1]);
  });

  it("a button the keyboard reached keeps its Space, which presses it, as the ARIA button pattern has it", () => {
    const tabbed = buttonSaying(() => true);
    const { video, input } = rig(focusedOn(tabbed, playedState()));
    const space = key(" ", tabbed);
    barHandlers(input).onKeyDown(space);
    expect([space.preventDefault.mock.calls.length, video.pauses, video.plays]).toEqual([0, 0, 0]);
  });
});

describe("the picture and the controls", () => {
  it("a click on the picture plays or pauses, a click anywhere else in the box does nothing", () => {
    const { video, input } = rig(after({ type: "attached", reading: { ...P2, paused: true }, speeds: PLAYBACK_SPEEDS }));
    barHandlers(input).onClick({ target: { name: "the bar" } });
    expect(video.plays).toBe(0);
    barHandlers(input).onClick({ target: video.element });
    expect(video.plays).toBe(1);
  });

  // P7 and Q6: in full screen, a finger's tap that finds the bar hidden only brings it back. The
  // activity watcher marks its click handled (bar-activity.ts), and the picture leaves it alone.
  it("a click a tap on the hidden bar made, marked handled, neither plays nor pauses; the next tap on the picture does", () => {
    const { video, input } = rig(playedState());
    barHandlers(input).onClick({ target: video.element, defaultPrevented: true });
    expect([video.plays, video.pauses]).toEqual([0, 0]);
    barHandlers(input).onClick({ target: video.element, defaultPrevented: false });
    expect(video.pauses).toBe(1);
  });

  it("a click on the picture while a menu is open only closes the menu, which the document's listener does", () => {
    const { video, input } = rig(barReducer(playedState(), { type: "menu", menu: "speed" }));
    barHandlers(input).onClick({ target: video.element });
    expect([video.plays, video.pauses]).toEqual([0, 0]);
    // React may already draw the menu closed when the click arrives: the listener marked the click handled.
    const { video: other, input: closed } = rig(playedState());
    barHandlers(closed).onClick({ target: other.element, defaultPrevented: true });
    expect([other.plays, other.pauses]).toEqual([0, 0]);
    const empty = { ...rig(playedState()).input, media: () => null };
    expect(() => barHandlers(empty).onClick({ target: null })).not.toThrow();
  });

  // D16: when the control that had the focus goes, the focus goes to the video. Our Play goes once
  // the video plays or the loading look covers the picture, and a click (Chrome, Edge, Firefox on
  // Windows), Tab or a screen reader had put the focus on it: left there, it would fall to the page,
  // where Space scrolls the lesson and K does nothing. The video, focusable but out of the tab order,
  // keeps it in the player box.
  it("our Play over the poster plays, then moves the focus to the video without scrolling", () => {
    const { video, input } = rig(after({ type: "attached", reading: { ...P2, time: 0, paused: true }, speeds: PLAYBACK_SPEEDS }));
    barHandlers(input).onBigPlay();
    expect([video.plays, video.focused]).toEqual([1, [{ options: { preventScroll: true }, afterPlays: 1 }]]);
    const empty = { ...input, media: () => null };
    expect(() => barHandlers(empty).onBigPlay()).not.toThrow();
    // The bar's own Play stays, so it keeps the focus.
    barHandlers(input).onPlay();
    expect(video.focused).toHaveLength(1);
  });

  // D16 again. Before the first play our Play is the player box's first tab stop, and K is a player
  // key no button keeps: played through the box alone, it left the focus on our Play as it went, so
  // the focus fell to the page. Space reaches the player there too where the bar holds no keyboard
  // focus, as when a press on our Play was dragged off it. React hands the keydown to our Play's own
  // handler first, which plays as pressing it does, and then to the box's, which leaves a key already
  // handled. Enter and a held key are left to the button and the box.
  it("K on our Play, and Space the player takes there, play as pressing our Play does: once, with the focus on the video", () => {
    const ourPlay = buttonSaying(() => false);
    const unplayed = after({ type: "attached", reading: { ...P2, time: 0, paused: true }, speeds: PLAYBACK_SPEEDS });
    const outcomes = ["k", "K", " "].map((name) => {
      const { video, input } = rig(unplayed);
      const handlers = barHandlers(input);
      const event = bubbling(name, ourPlay);
      handlers.onBigPlayKey(event);
      handlers.onKeyDown(event);
      return [name, video.plays, video.pauses, video.focused, event.preventDefault.mock.calls.length];
    });
    const played = [{ options: { preventScroll: true }, afterPlays: 1 }];
    expect(outcomes).toEqual([["k", 1, 0, played, 1], ["K", 1, 0, played, 1], [" ", 1, 0, played, 1]]);
    const { video, input } = rig(unplayed);
    const left = [bubbling("Enter", ourPlay), bubbling("k", ourPlay)];
    left[1].repeat = true;
    left.forEach((event) => barHandlers(input).onBigPlayKey(event));
    expect([video.plays, video.focused, left.map((event) => event.preventDefault.mock.calls.length)]).toEqual([0, [], [0, 0]]);
  });

  it("the buttons play, pause, go back, go forward and mute", () => {
    const { video, input } = rig(playedState());
    const handlers = barHandlers(input);
    handlers.onBack();
    expect(video.currentTime).toBe(182);
    handlers.onForward();
    expect(video.currentTime).toBe(202);
    handlers.onPlay();
    handlers.onMute();
    expect([video.pauses, video.muted]).toEqual([1, true]);
  });

  it("the seek bar moves to the second it gives, and its arrows, up and down too, move 10 s from the position shown", () => {
    const { video, input } = rig(playedState());
    const handlers = barHandlers(input);
    handlers.onSeek(1200);
    expect(video.currentTime).toBe(1200);
    const moves = ["ArrowRight", "ArrowUp", "ArrowLeft", "ArrowDown"].map((name) => {
      const event = key(name, SLIDER);
      handlers.onSeekKey(event);
      return [video.currentTime, event.preventDefault.mock.calls.length];
    });
    expect(moves).toEqual([[202, 1], [202, 1], [182, 1], [182, 1]]);
    const home = key("Home", SLIDER);
    handlers.onSeekKey(home);
    expect([video.currentTime, home.preventDefault.mock.calls.length]).toEqual([182, 0]);
  });

  // The seek bar's spoken value stays put while the video plays (bar-state.ts): getting the focus, it says where the video stands.
  it("the seek bar getting the focus has it say where the video stands", () => {
    const { input, dispatched } = rig(playedState());
    barHandlers(input).onSeekFocus();
    expect(dispatched).toEqual([{ type: "seekFocus" }]);
  });

  // It stays put only while the seek bar has the focus: losing it, the value text follows the video again.
  it("the seek bar losing the focus lets its spoken value follow the video again", () => {
    const { input, dispatched } = rig(playedState());
    barHandlers(input).onSeekBlur();
    expect(dispatched).toEqual([{ type: "seekBlur" }]);
  });

  // D16: React hears no focus event while it commits, so the box's note says it had the focus even
  // after a commit removed the control that held it (notePlayback, bar-effects.ts).
  it("the player box notes whether it holds the focus: coming in, and leaving for somewhere outside it", () => {
    const { input, dispatched } = rig(playedState());
    const inside = { name: "the captions button" };
    const box = { contains: (node: unknown) => node === inside };
    const handlers = barHandlers(input);
    handlers.onBoxFocus();
    handlers.onBoxBlur({ currentTarget: box, relatedTarget: inside });
    handlers.onBoxBlur({ currentTarget: box, relatedTarget: { name: "the lesson text" } });
    handlers.onBoxBlur({ currentTarget: box, relatedTarget: null });
    expect(dispatched).toEqual([{ type: "boxFocus", inside: true }, { type: "boxFocus", inside: false }, { type: "boxFocus", inside: false }]);
  });

  it("the volume slider sets the volume", () => {
    const { video, input } = rig(playedState());
    barHandlers(input).onVolume(40);
    expect([video.volume, video.muted]).toEqual([0.4, false]);
  });
});

describe("the speed menu", () => {
  it("its button opens the menu, and closes it when open", () => {
    const closed = rig(playedState());
    barHandlers(closed.input).onSpeedButton();
    const open = rig(barReducer(playedState(), { type: "menu", menu: "speed" }));
    barHandlers(open.input).onSpeedButton();
    expect([closed.dispatched, open.dispatched]).toEqual([[{ type: "menu", menu: "speed" }], [{ type: "menu", menu: null }]]);
  });

  it("a pick sets the speed through the controllers' setSpeed, keeps it, closes the menu and puts the focus back on its button", () => {
    const { video, input, kept, dispatched, button } = rig(barReducer(playedState(), { type: "menu", menu: "speed" }));
    barHandlers(input).onSpeed(1.5);
    expect(watchedSetSpeed.mock.calls).toEqual([[video.element, 1.5]]);
    expect([video.playbackRate, video.defaultPlaybackRate]).toEqual([1.5, 1.5]);
    expect(kept).toEqual([[KEPT_SPEED_KEY, "1.5"]]);
    expect(dispatched).toEqual([{ type: "menu", menu: null }]);
    expect(button.focus.mock.calls).toEqual([[{ preventScroll: true }]]);
  });

  it("Escape closes it and puts the focus back on its button, and goes no further", () => {
    const { input, dispatched, button } = rig(barReducer(playedState(), { type: "menu", menu: "speed" }));
    const escape = key("Escape");
    barHandlers(input).onMenuKey(escape);
    expect([escape.preventDefault.mock.calls.length, escape.stopPropagation.mock.calls.length]).toEqual([1, 1]);
    expect([dispatched, button.focus.mock.calls.length]).toEqual([[{ type: "menu", menu: null }], 1]);
  });

  it("Tab closes it and lets the focus go on from its button", () => {
    const { input, dispatched, button } = rig(barReducer(playedState(), { type: "menu", menu: "speed" }));
    const tab = key("Tab");
    barHandlers(input).onMenuKey(tab);
    expect([tab.preventDefault.mock.calls.length, dispatched, button.focus.mock.calls.length]).toEqual([0, [{ type: "menu", menu: null }], 1]);
  });

  it("the arrows move the focus among its items without scrolling the page; other keys are left to them", () => {
    const { input, menu } = rig(barReducer(playedState(), { type: "menu", menu: "speed" }));
    const down = key("ArrowDown", menu.items[1]);
    barHandlers(input).onMenuKey(down);
    const enter = key("Enter", menu.items[2]);
    barHandlers(input).onMenuKey(enter);
    expect([menu.focused(), down.preventDefault.mock.calls.length, enter.preventDefault.mock.calls.length]).toEqual([[2], 1, 0]);
  });

  it("with the menu closed, its keys go on to the player", () => {
    const { input, dispatched, button } = rig(playedState());
    const escape = key("Escape");
    barHandlers(input).onMenuKey(escape);
    expect([escape.preventDefault.mock.calls.length, escape.stopPropagation.mock.calls.length, dispatched, button.focus.mock.calls.length]).toEqual([0, 0, [], 0]);
  });
});

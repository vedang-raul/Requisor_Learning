// What the learner's control bar does with its quality button and menu (the owner's approved mock
// of 11 Dec, player-controls.html, option B's step 2: P4, P5 and P7, with Q4): the button reads the
// sizes again through the quality port each time it opens the menu, so a window moved to a bigger
// screen gets 1080p (P4's notes); a pick goes through the port and closes the menu; and the menu
// follows the speed and captions menus' pattern: Escape and Tab close it and put the focus back on
// its button, the arrows move among its items, and no key of the player's reaches it (Q4 gives
// quality none). The port is reached only as a handler runs, never while the bar draws. Jest runs
// in node, so the element, the buttons, the menu and the port are stand-ins.
import { barHandlers, type BarHandlerInput, type BarKeyEvent } from "@/lib/player/bar-handlers";
import { barFacts, barReducer, initialBarState, type BarReading, type BarState, type BarUpdate } from "@/lib/player/bar-state";
import { PLAYBACK_SPEEDS } from "@/lib/player/playback-choices";
import type { QualityChoice, QualityPort, QualityReading } from "@/lib/player/quality-port";
import { BarVideo } from "./fixtures/bar-video";
import { fakeMenu } from "./fixtures/bar-menu-fixtures";

const P2: BarReading = Object.freeze({ time: 192, duration: 2465, bufferedEnd: 384, paused: false, volume: 0.7, muted: false, rate: 1 });
const reading = (heights: readonly number[], choice: QualityChoice, playing: number | null): QualityReading =>
  Object.freeze({ heights: Object.freeze([...heights]), choice, playing });
/** P4: a 1366 x 768 laptop, Auto playing 720p. */
const P4 = reading([720, 360], "auto", 720);
/** The same window moved to a 1920 x 1080 screen: 1080p offered too. */
const MOVED = reading([1080, 720, 360], "auto", 720);

/** Played, at P2's 3:12, with the port's reading given, then the updates given. */
const played = (heard: QualityReading, ...updates: readonly BarUpdate[]): BarState => [
  { type: "attached", reading: P2, speeds: PLAYBACK_SPEEDS } as const,
  { type: "event", event: "play", reading: P2 } as const,
  { type: "quality", reading: heard } as const,
  ...updates,
].reduce(barReducer, initialBarState());
const OPEN: BarUpdate = { type: "menu", menu: "quality" };

/** A stand-in port that writes down each refresh and each choice; refresh answers the reading given. */
function standInPort(refreshed: QualityReading) {
  const calls: string[] = [];
  const chosen: QualityChoice[] = [];
  const port: QualityPort = {
    read: () => P4,
    refresh: () => {
      calls.push("refresh");
      return refreshed;
    },
    choose: (choice) => {
      chosen.push(choice);
    },
    watch: () => () => undefined,
  };
  return { port, calls, chosen };
}

/** The handlers' input for a state: a playing element, the three menus' buttons, the quality menu of the state's items, and the port. */
function rig(state: BarState, refreshed: QualityReading = P4) {
  const video = Object.assign(new BarVideo(), { currentTime: state.reading.time, paused: state.reading.paused });
  const dispatched: BarUpdate[] = [];
  const buttons = { speed: { focus: jest.fn() }, captions: { focus: jest.fn() }, quality: { focus: jest.fn() } };
  const facts = barFacts(state, false);
  const menu = fakeMenu((facts.quality?.items ?? []).map(({ checked }) => checked));
  const { port, calls, chosen } = standInPort(refreshed);
  const reached = jest.fn(() => port);
  const input: BarHandlerInput = {
    media: () => video.element, facts, dispatch: (change) => { dispatched.push(change); }, view: () => null,
    menus: {
      speed: { button: { current: buttons.speed }, menu: { current: null } },
      captions: { button: { current: buttons.captions }, menu: { current: null } },
      quality: { button: { current: buttons.quality }, menu: { current: menu.element } },
    },
    doc: () => null, frame: { current: null }, languages: [], quality: reached,
  };
  return { video, input, dispatched, buttons, menu, calls, chosen, reached };
}

/** A keydown on the given target that writes down preventDefault and stopPropagation. */
function key(name: string, target: unknown = { tagName: "DIV", getAttribute: () => null, closest: () => null }): BarKeyEvent & { preventDefault: jest.Mock; stopPropagation: jest.Mock } {
  return { key: name, ctrlKey: false, altKey: false, metaKey: false, repeat: false, defaultPrevented: false, target, preventDefault: jest.fn(), stopPropagation: jest.fn() };
}

describe("the quality button", () => {
  // P4's notes: the list is checked again each time the menu opens, so moving the window to a
  // bigger screen adds 1080p. The fresh reading comes before the menu opens, so it opens with it.
  it("reads the sizes again through the port and opens the menu with them", () => {
    const { input, dispatched, calls } = rig(played(P4), MOVED);
    barHandlers(input).onQualityButton();
    expect(calls).toEqual(["refresh"]);
    expect(dispatched).toEqual([{ type: "quality", reading: MOVED }, { type: "menu", menu: "quality" }]);
    const opened = dispatched.reduce(barReducer, played(P4));
    expect([opened.menu, barFacts(opened, false).quality?.items.map(({ label }) => label)]).toEqual(["quality", ["Auto (720p)", "1080p", "720p", "360p"]]);
  });

  it("closes the menu while it is open, reading nothing", () => {
    const { input, dispatched, calls } = rig(played(P4, OPEN));
    barHandlers(input).onQualityButton();
    expect([dispatched, calls]).toEqual([[{ type: "menu", menu: null }], []]);
  });

  it("reaches the port only as a handler runs, never while the bar draws", () => {
    const { input, reached } = rig(played(P4));
    const handlers = barHandlers(input);
    expect(reached).not.toHaveBeenCalled();
    handlers.onQualityButton();
    expect(reached).toHaveBeenCalledTimes(1);
  });
});

describe("a pick in the quality menu", () => {
  // P4's notes: picking 720p or 360p keeps that size until the learner picks Auto again.
  it("goes through the port, closes the menu and puts the focus back on its button, without scrolling", () => {
    const { input, dispatched, chosen, buttons } = rig(played(P4, OPEN));
    barHandlers(input).onQuality(360);
    expect([chosen, dispatched]).toEqual([[360], [{ type: "menu", menu: null }]]);
    expect(buttons.quality.focus.mock.calls).toEqual([[{ preventScroll: true }]]);
    expect([buttons.speed.focus.mock.calls.length, buttons.captions.focus.mock.calls.length]).toEqual([0, 0]);
  });

  it("Auto goes through the port as Auto", () => {
    const { input, chosen } = rig(played(reading([720, 360], 360, 360), OPEN));
    barHandlers(input).onQuality("auto");
    expect(chosen).toEqual(["auto"]);
  });
});

describe("the quality menu's keys, as the speed and captions menus have them", () => {
  it("Escape closes it, puts the focus back on its button, and goes no further", () => {
    const { input, dispatched, buttons } = rig(played(P4, OPEN));
    const escape = key("Escape");
    barHandlers(input).onMenuKey(escape);
    expect([escape.preventDefault.mock.calls.length, escape.stopPropagation.mock.calls.length]).toEqual([1, 1]);
    expect([dispatched, buttons.quality.focus.mock.calls]).toEqual([[{ type: "menu", menu: null }], [[{ preventScroll: true }]]]);
  });

  it("Tab closes it and lets the focus go on from its button", () => {
    const { input, dispatched, buttons } = rig(played(P4, OPEN));
    const tab = key("Tab");
    barHandlers(input).onMenuKey(tab);
    expect([tab.preventDefault.mock.calls.length, dispatched, buttons.quality.focus.mock.calls.length]).toEqual([0, [{ type: "menu", menu: null }], 1]);
  });

  it("the arrows, Home and End move the focus among its items, wrapping, without scrolling the page", () => {
    const { input, menu } = rig(played(P4, OPEN));
    const handlers = barHandlers(input);
    const moves = [key("ArrowDown", menu.items[0]), key("End", menu.items[1]), key("ArrowDown", menu.items[2]), key("ArrowUp", menu.items[0]), key("Home", menu.items[2])];
    moves.forEach((event) => handlers.onMenuKey(event));
    expect(menu.focused()).toEqual([1, 2, 0, 2, 0]);
    expect(moves.map((event) => event.preventDefault.mock.calls.length)).toEqual([1, 1, 1, 1, 1]);
  });

  // Q4 lists the player's keys, and none is the quality's.
  it("no key of the player's opens it or picks a size", () => {
    const { input, dispatched, calls, chosen } = rig(played(P4));
    const handlers = barHandlers(input);
    ["q", "Q", " ", "k", "j", "l", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", ">", "<", "m", "c", "f", "Enter", "1", "7"].forEach((name) => handlers.onKeyDown(key(name)));
    expect(dispatched.filter((change) => change.type === "quality" || (change.type === "menu" && change.menu === "quality"))).toEqual([]);
    expect([calls, chosen]).toEqual([[], []]);
  });
});

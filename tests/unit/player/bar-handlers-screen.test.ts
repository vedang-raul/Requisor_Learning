// What the learner's control bar does with its captions menu (P6 of the owner's approved mock of 11
// Dec, player-controls.html, option B), picture in picture (Q3) and full screen (P8): the captions
// button and its menu, which follow the speed menu's pattern; C, which turns captions off while a
// track shows and back on in the language chosen last (toggledCaptions); the picture-in-picture
// button; the full-screen button and F, which put the whole player's frame in full screen, or the
// video's own on an iPhone; and the focus in the bar, which keeps it shown in full screen (Q6). Jest
// runs in node, so the element, the document, the frame, the buttons and the menus are stand-ins.
import { barHandlers, type BarHandlerInput, type BarKeyEvent } from "@/lib/player/bar-handlers";
import { barFacts, barReducer, initialBarState, type BarReading, type BarState, type BarUpdate } from "@/lib/player/bar-state";
import { PLAYBACK_SPEEDS } from "@/lib/player/playback-choices";
import { makeQualityHub } from "@/lib/player/quality-port";
import { BarVideo, fakeTracks } from "./fixtures/bar-video";
import { fakeMenu } from "./fixtures/bar-menu-fixtures";

const P2: BarReading = Object.freeze({ time: 192, duration: 2465, bufferedEnd: 384, paused: false, volume: 0.7, muted: false, rate: 1 });
/** Played, at P2's 3:12, then the updates given. */
const played = (...updates: readonly BarUpdate[]): BarState => [
  { type: "attached", reading: P2, speeds: PLAYBACK_SPEEDS, pictureInPicture: true } as const,
  { type: "event", event: "play", reading: P2 } as const,
  ...updates,
].reduce(barReducer, initialBarState());

type Settings = { readonly fullScreen?: boolean; readonly languages?: readonly string[]; readonly canRequest?: boolean };

/** The handlers' input for a state: an element with an English and a Spanish track, the document, the frame, two buttons and two menus. */
function rig(state: BarState, { fullScreen = false, languages = ["en", "es"], canRequest = true }: Settings = {}) {
  const calls: Array<readonly [name: string, receiver: unknown]> = [];
  const method = (name: string) => function (this: unknown): Promise<void> {
    calls.push([name, this]);
    return Promise.resolve();
  };
  const video = Object.assign(new BarVideo(), {
    requestPictureInPicture: method("video.requestPictureInPicture"), webkitEnterFullscreen: method("video.webkitEnterFullscreen"),
  });
  video.textTracks = fakeTracks(...languages.map((language) => [language, language === state.captions ? "showing" : "disabled"] as const));
  const frame = canRequest ? { requestFullscreen: method("frame.requestFullscreen") } : {};
  const page = {
    fullscreenElement: fullScreen ? frame : null, exitFullscreen: method("document.exitFullscreen"),
    pictureInPictureElement: null as unknown, exitPictureInPicture: method("document.exitPictureInPicture"),
  };
  const dispatched: BarUpdate[] = [];
  const buttons = { speed: { focus: jest.fn() }, captions: { focus: jest.fn() } };
  const menus = { speed: fakeMenu(PLAYBACK_SPEEDS.map((speed) => speed === 1)), captions: fakeMenu([state.captions === null, ...languages.map((language) => language === state.captions)]) };
  const input: BarHandlerInput = {
    media: () => video.element,
    facts: barFacts(state, false, fullScreen),
    dispatch: (change) => { dispatched.push(change); },
    view: () => null,
    doc: () => page as unknown as Document,
    // Changed on purpose for step 2: the quality menu's button and menu, and the quality port, join
    // them; an empty hub, unused here (bar-handlers-quality.test.ts has the quality menu's handlers).
    menus: {
      speed: { button: { current: buttons.speed }, menu: { current: menus.speed.element } },
      captions: { button: { current: buttons.captions }, menu: { current: menus.captions.element } },
      quality: { button: { current: null }, menu: { current: null } },
    },
    frame: { current: frame as unknown as HTMLElement },
    languages,
    quality: () => makeQualityHub(),
  };
  const modes = (): readonly TextTrackMode[] => video.textTracks.map(({ mode }) => mode);
  return { video, input, dispatched, buttons, menus, calls, page, frame, modes };
}

function key(name: string, target: unknown = { tagName: "DIV", getAttribute: () => null, closest: () => null }): BarKeyEvent & { preventDefault: jest.Mock } {
  return { key: name, ctrlKey: false, altKey: false, metaKey: false, repeat: false, defaultPrevented: false, target, preventDefault: jest.fn(), stopPropagation: jest.fn() };
}

describe("the captions menu (P6)", () => {
  it("its button opens the menu, closes it when open, and takes the speed menu's place", () => {
    const opened = [played(), played({ type: "menu", menu: "captions" }), played({ type: "menu", menu: "speed" })].map((state) => {
      const { input, dispatched } = rig(state);
      barHandlers(input).onCaptionsButton();
      return dispatched;
    });
    expect(opened).toEqual([[{ type: "menu", menu: "captions" }], [{ type: "menu", menu: null }], [{ type: "menu", menu: "captions" }]]);
  });

  it("a choice shows that language's track, turns the rest off, is remembered, closes the menu and puts the focus back on its button", () => {
    const { input, dispatched, buttons, modes } = rig(played({ type: "menu", menu: "captions" }));
    barHandlers(input).onCaptions("es");
    expect(modes()).toEqual(["disabled", "showing"]);
    expect(dispatched).toEqual([{ type: "chose", language: "es" }, { type: "menu", menu: null }]);
    expect([buttons.captions.focus.mock.calls, buttons.speed.focus.mock.calls]).toEqual([[[{ preventScroll: true }]], []]);
  });

  it("Off turns every track off and forgets nothing: C turns the last language back on", () => {
    const { input, dispatched, modes } = rig(played({ type: "captions", showing: "es" }, { type: "chose", language: "es" }, { type: "menu", menu: "captions" }));
    barHandlers(input).onCaptions(null);
    expect(modes()).toEqual(["disabled", "disabled"]);
    expect(dispatched).toEqual([{ type: "menu", menu: null }]);
  });

  it("Escape and Tab close it with the focus back on its button, and the arrows move among its own items", () => {
    const open = played({ type: "menu", menu: "captions" });
    const escaped = rig(open);
    const escape = key("Escape");
    barHandlers(escaped.input).onMenuKey(escape);
    const tabbed = rig(open);
    barHandlers(tabbed.input).onMenuKey(key("Tab"));
    expect([escape.preventDefault.mock.calls.length, escaped.buttons.captions.focus.mock.calls.length, tabbed.buttons.captions.focus.mock.calls.length]).toEqual([1, 1, 1]);
    expect([escaped.dispatched, tabbed.dispatched]).toEqual([[{ type: "menu", menu: null }], [{ type: "menu", menu: null }]]);
    const moved = rig(open);
    barHandlers(moved.input).onMenuKey(key("ArrowDown", moved.menus.captions.items[0]));
    expect([moved.menus.captions.focused(), moved.menus.speed.focused()]).toEqual([[1], []]);
  });
});

describe("the captions menu with nothing to act on", () => {
  it("a pick that comes once no menu is open, as a stale click, still shows the track and focuses no button", () => {
    const { input, dispatched, buttons, modes } = rig(played());
    barHandlers(input).onCaptions("en");
    expect(modes()).toEqual(["showing", "disabled"]);
    expect(dispatched).toEqual([{ type: "chose", language: "en" }, { type: "menu", menu: null }]);
    expect([buttons.captions.focus.mock.calls, buttons.speed.focus.mock.calls]).toEqual([[], []]);
  });

  it("before React has attached the element, a choice and C change no track and throw nothing", () => {
    const { input, dispatched } = rig(played({ type: "menu", menu: "captions" }));
    const bare = barHandlers({ ...input, media: () => null });
    expect(() => [bare.onCaptions("es"), bare.onKeyDown(key("c"))]).not.toThrow();
    expect(dispatched).toEqual([{ type: "chose", language: "es" }, { type: "menu", menu: null }, { type: "chose", language: "en" }]);
  });
});

describe("C, the captions key (Q4)", () => {
  it("turns captions off while a track shows", () => {
    const { input, modes, dispatched } = rig(played({ type: "captions", showing: "en" }));
    barHandlers(input).onKeyDown(key("c"));
    expect([modes(), dispatched]).toEqual([["disabled", "disabled"], []]);
  });

  it("turns them back on in the language chosen last, else in the first the video has", () => {
    const again = rig(played({ type: "chose", language: "es" }));
    barHandlers(again.input).onKeyDown(key("c"));
    const first = rig(played());
    barHandlers(first.input).onKeyDown(key("C"));
    expect([again.modes(), first.modes()]).toEqual([["disabled", "showing"], ["showing", "disabled"]]);
    expect([again.dispatched, first.dispatched]).toEqual([[{ type: "chose", language: "es" }], [{ type: "chose", language: "en" }]]);
  });

  it("does nothing on a video without captions", () => {
    const { input, dispatched } = rig(played(), { languages: [] });
    expect(() => barHandlers(input).onKeyDown(key("c"))).not.toThrow();
    expect(dispatched).toEqual([]);
  });
});

describe("picture in picture (Q3) and full screen (P8)", () => {
  it("the picture-in-picture button asks for it on the video, and leaves it on the document while the video is in it", () => {
    const { input, calls, video, page } = rig(played());
    barHandlers(input).onPictureInPicture();
    page.pictureInPictureElement = video.element;
    barHandlers(input).onPictureInPicture();
    expect(calls).toEqual([["video.requestPictureInPicture", video.element], ["document.exitPictureInPicture", page]]);
  });

  it("the full-screen button and F put the whole player's frame in full screen, and F's key never scrolls or types", () => {
    const { input, calls, frame } = rig(played());
    barHandlers(input).onFullScreen();
    const f = key("f");
    barHandlers(input).onKeyDown(f);
    expect(calls).toEqual([["frame.requestFullscreen", frame], ["frame.requestFullscreen", frame]]);
    expect(f.preventDefault).toHaveBeenCalledTimes(1);
  });

  it("in the whole player's full screen they leave it", () => {
    const { input, calls, page } = rig(played(), { fullScreen: true });
    barHandlers(input).onFullScreen();
    barHandlers(input).onKeyDown(key("F"));
    expect(calls).toEqual([["document.exitFullscreen", page], ["document.exitFullscreen", page]]);
  });

  it("on an iPhone, which can put no element in full screen, they open the video's own, with the phone's controls", () => {
    const { input, calls, video } = rig(played(), { canRequest: false });
    barHandlers(input).onFullScreen();
    expect(calls).toEqual([["video.webkitEnterFullscreen", video.element]]);
  });

  it("do nothing without a document, as a server render has none", () => {
    const { input, calls } = rig(played());
    const handlers = barHandlers({ ...input, doc: () => null });
    expect(() => [handlers.onFullScreen(), handlers.onPictureInPicture()]).not.toThrow();
    expect(calls).toEqual([]);
  });
});

describe("the focus in the bar (Q6)", () => {
  /** An element the focus came to, which matches :focus-visible as the browser says. */
  const focused = (visible: boolean) => ({ matches: (selectors: string) => selectors === ":focus-visible" && visible });

  it("keeps the bar shown while the keyboard's focus is there, and lets it hide once it leaves for somewhere outside the bar", () => {
    const { input, dispatched } = rig(played());
    const inside = { name: "the speed button" };
    const bar = { contains: (node: unknown) => node === inside };
    const handlers = barHandlers(input);
    handlers.onBarFocus({ target: focused(true) });
    handlers.onBarBlur({ currentTarget: bar, relatedTarget: inside });
    handlers.onBarBlur({ currentTarget: bar, relatedTarget: { name: "the lesson text" } });
    handlers.onBarBlur({ currentTarget: bar, relatedTarget: null });
    expect(dispatched).toEqual([{ type: "focus", inside: true }, { type: "focus", inside: false }, { type: "focus", inside: false }]);
  });

  // Chrome and Firefox leave the focus on a button the mouse pressed, without :focus-visible. Counting
  // that would keep the bar over the picture for good after a click on Full screen.
  it("counts only focus the keyboard or a screen reader put there, not a click on a button", () => {
    const { input, dispatched } = rig(played());
    const handlers = barHandlers(input);
    handlers.onBarFocus({ target: focused(false) });
    handlers.onBarFocus({ target: focused(true) });
    // Safari before 15.4 doesn't know :focus-visible, and throws: there every focus counts, as before.
    handlers.onBarFocus({ target: { matches: (): never => { throw new SyntaxError("':focus-visible' is not a valid selector"); } } });
    handlers.onBarFocus({ target: null });
    expect(dispatched.map((change) => (change.type === "focus" ? change.inside : null))).toEqual([false, true, true, true]);
  });
});

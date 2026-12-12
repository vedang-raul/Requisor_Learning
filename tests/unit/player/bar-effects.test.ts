// What the learner's control bar does from its effects (option B of the owner's mock of 11 Dec): it
// watches the element, applying the kept speed once when it gets it (Q5: the speed carries on to
// the next lesson, in this browser), notes each new playback with where the carry stood, and while
// a menu is open puts the focus on its chosen item and closes it on a click outside. The next step
// adds what the element says of the captions it shows (P6) and of picture in picture (Q3). Jest
// runs in node, so the element, the document and the menu are stand-ins.
import { NO_READING, type BarUpdate } from "@/lib/player/bar-state";
import { noteBarShown, noteLook, notePlayback, watchBarMedia, watchMenu } from "@/lib/player/bar-effects";
import type { BarLook } from "@/lib/player/bar-width";
import { BAR_EVENTS } from "@/lib/player/bar-media";
import { speedChoices } from "@/lib/player/bar-speeds";
import { setSpeed, type Playback } from "@/lib/player/hls-controller";
import { KEPT_SPEED_KEY } from "@/lib/player/kept-speed";
import { PLAYBACK_SPEEDS } from "@/lib/player/playback-choices";
import { BarVideo, fakeTracks, memoryStorage } from "./fixtures/bar-video";
import { refuseSpeed, speedWrites } from "./fixtures/hls-controller-fixtures";
import { fakeMenu } from "./fixtures/bar-menu-fixtures";

// The controllers' own setSpeed, watched, so a test sees the kept speed handed to it.
jest.mock("@/lib/player/hls-controller", () => {
  const actual = jest.requireActual<typeof import("@/lib/player/hls-controller")>("@/lib/player/hls-controller");
  return { ...actual, setSpeed: jest.fn(actual.setSpeed) };
});

const watchedSetSpeed = jest.mocked(setSpeed);
const onHlsJs = (): boolean => false;
const onSafarisOwn = (): boolean => true;

/** A document whose capture-phase click listeners the test can fire, and count. */
function fakeDocument() {
  const listening: Array<readonly [type: string, listener: (event: Event) => void, capture: unknown]> = [];
  return {
    doc: {
      addEventListener: (type: string, listener: (event: Event) => void, capture?: unknown) => { listening.push([type, listener, capture]); },
      removeEventListener: (type: string, listener: (event: Event) => void, capture?: unknown) => {
        const at = listening.findIndex(([t, l, c]) => t === type && l === listener && c === capture);
        if (at >= 0) listening.splice(at, 1);
      },
    } as unknown as Pick<Document, "addEventListener" | "removeEventListener">,
    listening,
    /** Fires a click at the listeners, and says whether one called its preventDefault. */
    click: (target: unknown): boolean => {
      const event = { target, preventDefault: jest.fn() };
      listening.filter(([type]) => type === "click").forEach(([, listener]) => listener(event as unknown as Event));
      return event.preventDefault.mock.calls.length > 0;
    },
  };
}

beforeEach(() => watchedSetSpeed.mockClear());

describe("watching the element", () => {
  it("does nothing, and hands back a cleanup that does nothing, before the element is there", () => {
    const dispatch = jest.fn();
    const cleanup = watchBarMedia({ media: null, nativeHls: onHlsJs, view: memoryStorage().view, dispatch });
    cleanup();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("applies the kept speed through the controllers' setSpeed, once, before it reads the element", () => {
    const video = new BarVideo();
    const writes = speedWrites(video);
    const { view, writes: kept } = memoryStorage({ [KEPT_SPEED_KEY]: "1.5" });
    const dispatch = jest.fn();
    watchBarMedia({ media: video.element, nativeHls: onHlsJs, view, dispatch });
    expect(watchedSetSpeed.mock.calls).toEqual([[video.element, 1.5]]);
    expect(writes).toEqual([["playbackRate", 1.5], ["defaultPlaybackRate", 1.5]]);
    // Applied, not picked again: nothing is written back.
    expect(kept).toEqual([]);
    // Changed on purpose for picture in picture (Q3): the first reading also says whether the browser offers it, here not.
    expect(dispatch.mock.calls[0]).toEqual([{ type: "attached", reading: { ...NO_READING, rate: 1.5 }, speeds: PLAYBACK_SPEEDS, pictureInPicture: false }]);
    // The element's events after it apply nothing again; only a new bar, for a new video, does.
    BAR_EVENTS.forEach((event) => video.fire(event));
    expect(watchedSetSpeed).toHaveBeenCalledTimes(1);
  });

  it("stops the speeds at 2x where Safari's own HLS plays the video, so a kept 3x starts at 1x there", () => {
    const video = new BarVideo();
    const dispatch = jest.fn();
    watchBarMedia({ media: video.element, nativeHls: onSafarisOwn, view: memoryStorage({ [KEPT_SPEED_KEY]: "3" }).view, dispatch });
    expect(watchedSetSpeed.mock.calls).toEqual([[video.element, 1]]);
    expect(dispatch.mock.calls[0][0]).toMatchObject({ type: "attached", speeds: speedChoices(true) });
  });

  it("asks the bar's native rule about this element, with nothing kept starting at 1x", () => {
    const video = new BarVideo();
    const nativeHls = jest.fn(onHlsJs);
    watchBarMedia({ media: video.element, nativeHls, view: null, dispatch: jest.fn() });
    expect(nativeHls.mock.calls).toEqual([[video.element]]);
    expect(watchedSetSpeed.mock.calls).toEqual([[video.element, 1]]);
  });

  it("goes on when the element refuses the kept speed", () => {
    const video = new BarVideo();
    refuseSpeed(video, "playbackRate");
    const dispatch = jest.fn();
    expect(() => watchBarMedia({ media: video.element, nativeHls: onHlsJs, view: memoryStorage({ [KEPT_SPEED_KEY]: "2" }).view, dispatch })).not.toThrow();
    expect(dispatch.mock.calls[0][0]).toMatchObject({ type: "attached" });
  });

  it("hands each of its events to the bar with a fresh reading, until the cleanup takes every listener off", () => {
    const video = new BarVideo();
    const dispatched: BarUpdate[] = [];
    const cleanup = watchBarMedia({ media: video.element, nativeHls: onHlsJs, view: null, dispatch: (change) => { dispatched.push(change); } });
    expect(video.listenerCounts()).toEqual(BAR_EVENTS.map(() => 1));
    video.currentTime = 12;
    video.fire("timeupdate");
    video.paused = false;
    video.fire("play");
    // Changed on purpose for the captions menu (P6): the first reading is followed by the captions the element shows.
    expect(dispatched[1]).toEqual({ type: "captions", showing: null });
    expect(dispatched.slice(2)).toEqual([
      { type: "event", event: "timeupdate", reading: { ...NO_READING, time: 12 } },
      { type: "event", event: "play", reading: { ...NO_READING, time: 12, paused: false } },
    ]);
    cleanup();
    expect(video.listenerCounts()).toEqual(BAR_EVENTS.map(() => 0));
    video.fire("pause");
    expect(dispatched).toHaveLength(4);
  });

  it("tells the bar whether the browser offers picture in picture for this element (Q3)", () => {
    const offered = Object.assign(new BarVideo(), { requestPictureInPicture: () => Promise.resolve() });
    const dispatch = jest.fn();
    watchBarMedia({ media: offered.element, nativeHls: onHlsJs, view: null, doc: { pictureInPictureEnabled: true }, dispatch });
    // Firefox's document has no API, and a video may turn it off.
    watchBarMedia({ media: offered.element, nativeHls: onHlsJs, view: null, doc: {}, dispatch });
    const disabled = Object.assign(new BarVideo(), { requestPictureInPicture: () => Promise.resolve(), disablePictureInPicture: true });
    watchBarMedia({ media: disabled.element, nativeHls: onHlsJs, view: null, doc: { pictureInPictureEnabled: true }, dispatch });
    watchBarMedia({ media: offered.element, nativeHls: onHlsJs, view: null, dispatch });
    const attached = dispatch.mock.calls.map(([change]) => change).filter(({ type }) => type === "attached");
    expect(attached.map(({ pictureInPicture }) => pictureInPicture)).toEqual([true, false, false, false]);
  });

  it("an element without a text track list, as a stand-in may be, reads no captions, and its cleanup still works", () => {
    const bare = new BarVideo();
    Reflect.set(bare, "textTracks", undefined);
    const dispatched: BarUpdate[] = [];
    const cleanup = watchBarMedia({ media: bare.element, nativeHls: onHlsJs, view: null, dispatch: (change) => { dispatched.push(change); } });
    expect(dispatched.filter(({ type }) => type === "captions")).toEqual([{ type: "captions", showing: null }]);
    expect(() => cleanup()).not.toThrow();
    expect(bare.listenerCounts()).toEqual(BAR_EVENTS.map(() => 0));
  });

  it("reads the captions the element shows at once, and again whenever its text tracks change, until the cleanup (P6)", () => {
    const video = new BarVideo();
    video.textTracks = fakeTracks(["en", "disabled"], ["es", "showing"]);
    const dispatched: BarUpdate[] = [];
    const cleanup = watchBarMedia({ media: video.element, nativeHls: onHlsJs, view: null, dispatch: (change) => { dispatched.push(change); } });
    expect(video.textTracks.listening()).toEqual(["change", "addtrack", "removetrack"]);
    video.textTracks[1].mode = "disabled";
    video.textTracks.fire("change");
    video.textTracks[0].mode = "showing";
    video.textTracks.fire("addtrack");
    video.textTracks.fire("removetrack");
    expect(dispatched.filter(({ type }) => type === "captions")).toEqual([
      { type: "captions", showing: "es" }, { type: "captions", showing: null }, { type: "captions", showing: "en" }, { type: "captions", showing: "en" },
    ]);
    cleanup();
    expect(video.textTracks.listening()).toEqual([]);
  });
});

describe("noting each playback", () => {
  const START: Playback = { src: "/master.m3u8", resume: "start" };
  const CARRY: Playback = { src: "/master.m3u8", resume: "carry" };

  it("hands the bar the playback's mode and where the carry stood, and needs no cleanup", () => {
    const dispatch = jest.fn();
    const carry = { time: 192, paused: false, rate: 1.5 };
    notePlayback({ playback: CARRY, link: { carry }, dispatch })();
    notePlayback({ playback: START, link: { carry: null }, dispatch });
    notePlayback({ playback: null, link: { carry }, dispatch });
    expect(dispatch.mock.calls).toEqual([
      [{ type: "playback", resume: "carry", carried: 192 }],
      [{ type: "playback", resume: "start", carried: null }],
      [{ type: "playback", resume: null, carried: 192 }],
    ]);
  });

  // D16: when the control that had the focus goes, the focus goes to the video. A new video starts
  // over as P1: the seek bar goes, and back, forward and picture in picture wait again, so a focus on
  // one of them would fall to the page, where the player's keys stop. React runs this before it draws
  // the bar again, so the focus in the bar goes to the video first.
  it("a new video's start moves a focus in the player box to the video; a carry, no playback, or a focus elsewhere stays", () => {
    const video = new BarVideo();
    const seekBar = { name: "the seek bar" };
    const box = { contains: (node: unknown) => node === seekBar || node === video.element };
    const note = (activeElement: unknown, playback: Playback | null = START): void => {
      notePlayback({ playback, link: { carry: null }, dispatch: jest.fn(), doc: { activeElement: activeElement as Element | null }, box, media: video.element });
    };
    note(seekBar);
    expect(video.focused).toEqual([{ options: { preventScroll: true }, afterPlays: 0 }]);
    [CARRY, null].forEach((playback) => note(seekBar, playback));
    [{ name: "the lesson text" }, video.element, null].forEach((focus) => note(focus));
    expect(video.focused).toHaveLength(1);
    // Without the document, the box or the video, as before React has them, nothing moves.
    expect(() => notePlayback({ playback: START, link: { carry: null }, dispatch: jest.fn(), doc: { activeElement: seekBar as unknown as Element }, box: null, media: null })).not.toThrow();
    expect(video.focused).toHaveLength(1);
  });

  // D16: a new version without captions takes the captions button away, or an open captions
  // menu's items, in the very render that brings its playback, before this runs, and the page drops
  // the focus to the body. React hears no blur while it commits, so the box's note (focusInBox) still
  // says it had the focus. A caption edit's carry can take them away the same way.
  it("puts a focus that fell to the page with the control that had it on the video, where the box had it", () => {
    const video = new BarVideo();
    const body = { name: "the page's body" };
    const box = { contains: (node: unknown) => node === video.element };
    const note = (playback: Playback | null, boxHadFocus: boolean, activeElement: unknown = body): void => {
      notePlayback({ playback, link: { carry: null }, dispatch: jest.fn(), doc: { activeElement: activeElement as Element | null, body: body as unknown as HTMLElement }, box, media: video.element, boxHadFocus });
    };
    note(START, true);
    note(CARRY, true);
    note(START, true, null);
    expect(video.focused).toEqual([0, 0, 0].map((afterPlays) => ({ options: { preventScroll: true }, afterPlays })));
    // The learner had left the player, the focus is elsewhere on the page, or there is no playback: it stays.
    note(START, false);
    note(START, true, { name: "the lesson text" });
    note(null, true);
    expect(video.focused).toHaveLength(3);
    // Without the page's document, as on a server, nothing can be said to have fallen: nothing moves.
    [null, undefined].forEach((doc) => notePlayback({ playback: CARRY, link: { carry: null }, dispatch: jest.fn(), doc, box, media: video.element, boxHadFocus: true }));
    expect(video.focused).toHaveLength(3);
  });

  // The bar heard no blur either, so its note that the keyboard's focus is in it would keep the bar
  // over the picture in full screen for good once the video plays: the note says the focus left.
  it("tells the bar the focus left it, when the focus fell to the page with the control that had it", () => {
    const video = new BarVideo();
    const body = { name: "the page's body" };
    const dispatched: BarUpdate[] = [];
    notePlayback({
      playback: START, link: { carry: null }, dispatch: (change) => { dispatched.push(change); }, doc: { activeElement: body as unknown as Element, body: body as unknown as HTMLElement },
      box: { contains: () => false }, media: video.element, boxHadFocus: true,
    });
    expect(dispatched).toEqual([{ type: "focus", inside: false }, { type: "playback", resume: "start", carried: null }]);
  });
});

// D16 for the look the container chooses (the verify of the board's fix): as the bar turns compact,
// Mute, the volume slider and picture in picture leave it, as when a mid-size player leaves full
// screen, a window narrows or a tablet turns. A focus on one falls to the page's body with it, where
// Space scrolls the lesson and the player's keys stop. React hears no blur while it commits, so the
// box's note (focusInBox) still says it had the focus, and the bar's that the keyboard's focus is in it.
// Changed on purpose for FBQ-MID: the bar has three looks (M1), so noteLook takes noteCompact's place
// with the same rule for every change of look that takes a control away: picture in picture from the
// wide bar to the middle one, Mute and the volume from the middle bar to the phone one, all three from
// the wide bar to the phone one. It notes the look it is told, for the next change, as noteBarShown
// notes the bar shown. The phone bar's wrap moves its buttons but takes none away (M5 c): it is no
// change of look, so the focus stays on its control.
describe("noting the bar's look", () => {
  const body = { name: "the page's body" };
  const pageWith = (activeElement: unknown) => ({ activeElement: activeElement as Element | null, body: body as unknown as HTMLElement });
  const drawnAs = (look: BarLook): { current: BarLook } => ({ current: look });

  it("puts a focus that fell to the page with the control that had it on the video, tells the bar the focus left it, notes the new look, and needs no cleanup", () => {
    const video = new BarVideo();
    const dispatched: BarUpdate[] = [];
    const drawn = drawnAs("wide");
    const cleanup = noteLook({ look: "phone", drawn, boxHadFocus: true, doc: pageWith(body), media: video.element, dispatch: (change) => { dispatched.push(change); } });
    expect(video.focused).toEqual([{ options: { preventScroll: true }, afterPlays: 0 }]);
    expect(dispatched).toEqual([{ type: "focus", inside: false }]);
    expect(drawn.current).toBe("phone");
    expect(cleanup()).toBeUndefined();
    // A focus that fell to nothing has fallen to the page too.
    noteLook({ look: "phone", drawn: drawnAs("wide"), boxHadFocus: true, doc: pageWith(null), media: video.element, dispatch: jest.fn() });
    expect(video.focused).toHaveLength(2);
  });

  it("does so for each change of look that takes a control away: wide to middle, wide to phone, middle to phone", () => {
    const changes: ReadonlyArray<readonly [from: BarLook, to: BarLook]> = [["wide", "middle"], ["wide", "phone"], ["middle", "phone"]];
    const moved = changes.map(([from, to]) => {
      const video = new BarVideo();
      const dispatch = jest.fn();
      noteLook({ look: to, drawn: drawnAs(from), boxHadFocus: true, doc: pageWith(body), media: video.element, dispatch });
      return [video.focused.length, dispatch.mock.calls];
    });
    expect(moved).toEqual(changes.map(() => [1, [[{ type: "focus", inside: false }]]]));
  });

  it("leaves the focus where it is otherwise: the box hadn't it, it is on a control that stays or elsewhere, the bar widens or keeps its look, or there is no document", () => {
    const video = new BarVideo();
    const dispatch = jest.fn();
    noteLook({ look: "phone", drawn: drawnAs("wide"), boxHadFocus: false, doc: pageWith(body), media: video.element, dispatch });
    noteLook({ look: "phone", drawn: drawnAs("wide"), doc: pageWith(body), media: video.element, dispatch });
    noteLook({ look: "phone", drawn: drawnAs("wide"), boxHadFocus: true, doc: pageWith({ name: "the full-screen button, which stays" }), media: video.element, dispatch });
    noteLook({ look: "middle", drawn: drawnAs("wide"), boxHadFocus: true, doc: pageWith({ name: "the lesson text" }), media: video.element, dispatch });
    // A wider look takes nothing away that can hold the focus, and the same look, as at the bar's
    // first run or Strict Mode's second, takes nothing either: a focus on the page there is the learner's.
    const keeping: ReadonlyArray<readonly [from: BarLook, to: BarLook]> = [
      ["middle", "wide"], ["phone", "middle"], ["phone", "wide"], ["wide", "wide"], ["middle", "middle"], ["phone", "phone"],
    ];
    keeping.forEach(([from, to]) => noteLook({ look: to, drawn: drawnAs(from), boxHadFocus: true, doc: pageWith(body), media: video.element, dispatch }));
    [null, undefined].forEach((doc) => noteLook({ look: "phone", drawn: drawnAs("wide"), boxHadFocus: true, doc, media: video.element, dispatch }));
    expect([video.focused, dispatch.mock.calls]).toEqual([[], []]);
    // Without the video, as before React has it, nothing throws.
    expect(() => noteLook({ look: "phone", drawn: drawnAs("wide"), boxHadFocus: true, doc: pageWith(body), media: null, dispatch })).not.toThrow();
  });

  // M5 c: the phone bar's buttons wrap onto a second row and back without leaving it, so the wrap is
  // no change of look: the focus stays on the control that has it, which the view keeps in place.
  it("moves nothing for the phone bar's wrap, which keeps every control: the focus stays on its control", () => {
    const video = new BarVideo();
    const dispatch = jest.fn();
    const captions = { name: "the captions button, which moves to the second row" };
    const drawn = drawnAs("phone");
    noteLook({ look: "phone", drawn, boxHadFocus: true, doc: pageWith(captions), media: video.element, dispatch });
    expect([video.focused, dispatch.mock.calls, drawn.current]).toEqual([[], [], "phone"]);
  });
});

// In the whole player's full screen the bar hides while the video plays (Q6). Chrome, Edge and
// Firefox on Windows leave the focus on a bar button the mouse pressed, which isn't the keyboard's,
// so the bar hides with it there: Space would then press a button the learner can't see (Full
// screen: out of full screen). The video, inside the player box, takes it, so Space plays and pauses.
describe("following the bar as it shows and hides", () => {
  const video = (): BarVideo => new BarVideo();
  const BUTTON = { name: "the full-screen button" };

  function follow(shown: boolean, focused: unknown, media: BarVideo) {
    const seen = { current: !shown };
    const box = { contains: (node: unknown) => node === BUTTON || node === media.element };
    const cleanup = noteBarShown({ shown, seen, doc: { activeElement: focused as Element | null }, box, media: media.element });
    return { seen, cleanup };
  }

  it("notes whether the bar shows, for a tap that finds it hidden (watchActivity), and needs no cleanup", () => {
    const { seen, cleanup } = follow(false, null, video());
    expect(seen.current).toBe(false);
    expect(follow(true, null, video()).seen.current).toBe(true);
    expect(cleanup()).toBeUndefined();
  });

  it("as the bar hides, moves a focus left on one of its buttons to the video, without scrolling", () => {
    const media = video();
    follow(false, BUTTON, media);
    expect(media.focused).toEqual([{ options: { preventScroll: true }, afterPlays: 0 }]);
  });

  it("leaves the focus alone while the bar shows, on the video, outside the player box, or nowhere", () => {
    const media = video();
    follow(true, BUTTON, media);
    [media.element, { name: "the note's Dismiss" }, null].forEach((focused) => follow(false, focused, media));
    expect(media.focused).toEqual([]);
    expect(() => noteBarShown({ shown: false, seen: { current: true }, doc: { activeElement: BUTTON as unknown as Element }, box: null, media: null })).not.toThrow();
  });
});

describe("watching an open menu", () => {
  const NOWHERE = { contains: () => false };

  it("does nothing while no menu is open", () => {
    const { doc, listening } = fakeDocument();
    const menu = fakeMenu([false, true]);
    watchMenu({ open: false, doc, box: NOWHERE, anchor: NOWHERE, menu: menu.element, dispatch: jest.fn() })();
    expect([listening.length, menu.focused()]).toEqual([0, []]);
  });

  it("puts the focus on the chosen item as it opens, or on the first without one", () => {
    const { doc } = fakeDocument();
    const chosen = fakeMenu([false, false, false, true, false, false]);
    watchMenu({ open: true, doc, box: NOWHERE, anchor: { contains: () => true }, menu: chosen.element, dispatch: jest.fn() });
    expect(chosen.focused()).toEqual([3]);
    const none = fakeMenu([false, false]);
    watchMenu({ open: true, doc, box: NOWHERE, anchor: { contains: () => true }, menu: none.element, dispatch: jest.fn() });
    expect(none.focused()).toEqual([0]);
  });

  it("without its elements, still closes on any click, and marks none handled", () => {
    const { doc, click } = fakeDocument();
    const dispatch = jest.fn();
    expect(() => watchMenu({ open: true, doc, box: null, anchor: null, menu: null, dispatch })).not.toThrow();
    expect(click({ name: "anywhere" })).toBe(false);
    expect(dispatch.mock.calls).toEqual([[{ type: "menu", menu: null }]]);
  });

  it("closes the menu on a click outside its button and itself, heard first, and not on one inside", () => {
    const { doc, listening, click } = fakeDocument();
    const inside = { name: "a speed" };
    const dispatch = jest.fn();
    const anchor = { contains: (node: unknown) => node === inside };
    const cleanup = watchMenu({ open: true, doc, box: NOWHERE, anchor, menu: fakeMenu([true]).element, dispatch });
    expect(listening.map(([type, , capture]) => [type, capture])).toEqual([["click", true]]);
    expect(click(inside)).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
    expect(click({ name: "the page" })).toBe(false);
    expect(dispatch.mock.calls).toEqual([[{ type: "menu", menu: null }]]);
    cleanup();
    expect(listening).toEqual([]);
  });

  // React may draw the menu closed between this listener and the player's own click handler, so the
  // click itself carries the news: one in the player that closed the menu does nothing more there,
  // while one anywhere else on the page goes on as it would.
  it("marks a click in the player that closed the menu as handled, and leaves one elsewhere alone", () => {
    const { doc, click } = fakeDocument();
    const picture = { name: "the picture" };
    const box = { contains: (node: unknown) => node === picture };
    const dispatch = jest.fn();
    watchMenu({ open: true, doc, box, anchor: NOWHERE, menu: fakeMenu([true]).element, dispatch });
    expect([click(picture), click({ name: "the page" })]).toEqual([true, false]);
    expect(dispatch).toHaveBeenCalledTimes(2);
  });
});

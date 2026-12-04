// Starting hls.js from the lesson player's effect (plan tasks 4.1 and 4.2.8). hls-player.tsx's
// effect is useEffect(() => startHlsPlayer(Hls, videoRef.current, playback, link), [playback]),
// held to that form by player-boundary.test.ts, so what it does on mount, for a new playback
// request and on unmount is tested here. startHlsPlayer hands the work to the hls.js controller,
// whose own behaviour is hls-controller.test.ts's. Here the controller is the real one, watched
// through a stand-in that calls it, with attach-hls.test.ts's fake hls.js and a stand-in element
// with listeners: Jest runs in node, with no DOM.
import { startHlsController, type Playback, type PlayerLink, type PlayerReport } from "@/lib/player/hls-controller";
import { startHlsPlayer } from "@/lib/player/start-hls-player";
import { PLAYLIST_SRC, destroys, fakeHls, type Step } from "./fixtures/fake-hls";

// The real controller, watched, so a test sees what startHlsPlayer handed it and what came back.
jest.mock("@/lib/player/hls-controller", () => {
  const actual = jest.requireActual<typeof import("@/lib/player/hls-controller")>("@/lib/player/hls-controller");
  return { ...actual, startHlsController: jest.fn(actual.startHlsController) };
});

const controller = jest.mocked(startHlsController);

type Listening = readonly [type: string, listener: unknown];

/** Stands in for the video element. Until it loads, the controller only adds and removes listeners. */
function fakeVideo(): { readonly element: HTMLMediaElement; readonly listening: () => readonly string[] } {
  let listeners: readonly Listening[] = [];
  const element = {
    nodeName: "VIDEO",
    addEventListener: (type: string, listener: unknown): void => {
      listeners = [...listeners, [type, listener]];
    },
    removeEventListener: (type: string, listener: unknown): void => {
      listeners = listeners.filter(([t, l]) => t !== type || l !== listener);
    },
  };
  return { element: element as unknown as HTMLMediaElement, listening: () => listeners.map(([type]) => type) };
}

/** A link that writes down every report. Nothing here fails, so renewalDue is never asked. */
function fakeLink(): { readonly link: PlayerLink; readonly reports: readonly PlayerReport[] } {
  const reports: PlayerReport[] = [];
  const link: PlayerLink = { carry: null, media: null, report: (report) => { reports.push(report); }, renewalDue: () => false };
  return { link, reports };
}

const START: Playback = { src: PLAYLIST_SRC, resume: "start" };

// The controller's listeners on hls.js are hls-controller.test.ts's; these tests follow the calls
// that make, load and destroy the player.
const withoutListeners = (steps: readonly Step[]): readonly Step[] => steps.filter(([step]) => step !== "on");

beforeEach(() => {
  controller.mockClear();
});

describe("startHlsPlayer", () => {
  // The element is null until React attaches the ref, and the request is null until the session answers.
  it("starts nothing without an element or a playback request", () => {
    const cases: ReadonlyArray<readonly [media: HTMLMediaElement | null, playback: Playback | null]> = [
      [null, START],
      [fakeVideo().element, null],
      [null, null],
    ];
    cases.forEach(([media, playback]) => {
      const { Hls, steps } = fakeHls();
      const { link, reports } = fakeLink();
      expect(startHlsPlayer(Hls, media, playback, link)).toBeUndefined();
      expect(steps).toEqual([]);
      expect(reports).toEqual([]);
      expect(link.media).toBeNull();
    });
    expect(controller).not.toHaveBeenCalled();
  });

  it("hands the element, the request and the link to the controller", () => {
    const { Hls } = fakeHls();
    const { element } = fakeVideo();
    const { link } = fakeLink();
    startHlsPlayer(Hls, element, START, link);
    expect(controller.mock.calls).toEqual([[{ Hls, media: element, playback: START, link }]]);
    const [[input]] = controller.mock.calls;
    expect(input.media).toBe(element);
    expect(input.playback).toBe(START);
    // The container's own object, never a copy: the controller writes carry and media into it (D6).
    expect(input.link).toBe(link);
  });

  it("returns the controller's cleanup", () => {
    const { Hls } = fakeHls();
    const { link } = fakeLink();
    const cleanup = startHlsPlayer(Hls, fakeVideo().element, START, link);
    expect(cleanup).toBeInstanceOf(Function);
    expect(cleanup).toBe(controller.mock.results[0]?.value);
  });

  // No startLoad among the steps: the controller waits for the manifest and the first play
  // (hls-controller.test.ts). The fake hls.js loads nothing by itself, so only the settings step
  // pins autoStartLoad off, which keeps real hls.js from loading on its own too (hls-options.ts).
  it("attaches hls.js and hands React a cleanup that destroys the player, once however often it runs", () => {
    const { Hls, steps } = fakeHls();
    const video = fakeVideo();
    const { link } = fakeLink();
    const cleanup = startHlsPlayer(Hls, video.element, START, link);
    expect(withoutListeners(steps)).toEqual([
      ["isSupported"], ["new", { enableWorker: false, autoStartLoad: false }], ["loadSource", PLAYLIST_SRC], ["attachMedia", video.element],
    ]);
    expect(link.media).toBe(video.element);
    expect(destroys(steps)).toBe(0);
    cleanup?.();
    cleanup?.();
    expect(destroys(steps)).toBe(1);
    expect(link.media).toBeNull();
    expect(video.listening()).toEqual([]);
  });

  it("destroys the old player before a new playback request starts the next, as React runs the cleanup first", () => {
    const { Hls, steps } = fakeHls();
    const { element } = fakeVideo();
    const { link } = fakeLink();
    const next: Playback = { src: `${PLAYLIST_SRC}?session=2`, resume: "carry" };
    const first = startHlsPlayer(Hls, element, START, link);
    first?.();
    startHlsPlayer(Hls, element, next, link);
    const order = steps.filter(([step]) => step === "loadSource" || step === "destroy");
    expect(order).toEqual([["loadSource", PLAYLIST_SRC], ["destroy"], ["loadSource", next.src]]);
  });

  // The container then shows "This video couldn't be played." (D8); Safari's native HLS is task 4.3.
  it("starts nothing and hands React no cleanup where hls.js can't play, and says so", () => {
    const { Hls, steps } = fakeHls({ supported: false });
    const { link, reports } = fakeLink();
    expect(startHlsPlayer(Hls, fakeVideo().element, START, link)).toBeUndefined();
    expect(steps).toEqual([["isSupported"]]);
    expect(reports).toEqual([{ kind: "unsupported" }]);
  });

  it("passes an attach error on, with the half-made player already destroyed", () => {
    const { Hls, steps } = fakeHls({ failOn: "attachMedia" });
    const video = fakeVideo();
    const { link } = fakeLink();
    expect(() => startHlsPlayer(Hls, video.element, START, link)).toThrow("attachMedia failed");
    expect(destroys(steps)).toBe(1);
    expect(video.listening()).toEqual([]);
    expect(link.media).toBeNull();
  });
});

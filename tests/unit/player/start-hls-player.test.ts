// Starting hls.js from the lesson player's effect (plan tasks 4.1 and 4.2.8). hls-player.tsx's
// effect is useEffect(() => startHlsPlayer(Hls, videoRef.current, playback, link), [playback]),
// held to that form by player-boundary.test.ts, so what it does on mount, for a new playback
// request and on unmount is tested here. startHlsPlayer hands the work to the hls.js controller,
// whose own behaviour is hls-controller.test.ts's. Here the controller is the real one, watched
// through a stand-in that calls it, with attach-hls.test.ts's fake hls.js and a stand-in element
// with listeners: Jest runs in node, with no DOM. Since task 4.3, where hls.js can't run and the
// element plays HLS itself, it hands the element to Safari's own HLS instead, whose controller is
// native-controller.test.ts's; the test of that hand-over uses native-video.ts's stand-in element.
import { startHlsController, type Playback, type PlayerLink, type PlayerReport } from "@/lib/player/hls-controller";
import { startHlsPlayer, usesNativeHls } from "@/lib/player/start-hls-player";
import { PLAYLIST_SRC, destroys, fakeHls, type Step } from "./fixtures/fake-hls";
import { FakeNativeVideo } from "./fixtures/native-video";

// The real controller, watched, so a test sees what startHlsPlayer handed it and what came back.
jest.mock("@/lib/player/hls-controller", () => {
  const actual = jest.requireActual<typeof import("@/lib/player/hls-controller")>("@/lib/player/hls-controller");
  return { ...actual, startHlsController: jest.fn(actual.startHlsController) };
});

const controller = jest.mocked(startHlsController);

type Listening = readonly [type: string, listener: unknown];

type FakeVideoElement = {
  readonly element: HTMLMediaElement;
  readonly listening: () => readonly string[];
  /** The types canPlayType was asked about, in order. */
  readonly asked: readonly string[];
};

/**
 * Stands in for the video element. Until it loads, the hls.js controller only adds and removes
 * listeners. canPlayType writes down the type it is asked about and gives the answer given: "", as
 * a browser that can't play HLS itself gives, unless told otherwise.
 */
function fakeVideo(answer = ""): FakeVideoElement {
  let listeners: readonly Listening[] = [];
  const asked: string[] = [];
  const element = {
    nodeName: "VIDEO",
    addEventListener: (type: string, listener: unknown): void => {
      listeners = [...listeners, [type, listener]];
    },
    removeEventListener: (type: string, listener: unknown): void => {
      listeners = listeners.filter(([t, l]) => t !== type || l !== listener);
    },
    canPlayType: (type: string): string => {
      asked.push(type);
      return answer;
    },
  };
  return { element: element as unknown as HTMLMediaElement, listening: () => listeners.map(([type]) => type), asked };
}

// The type the playlist route sends, which the element is asked about (native-controller.test.ts
// holds HLS_TYPE to it).
const PLAYLIST_TYPE = "application/vnd.apple.mpegurl";

type FakeLink = {
  readonly link: PlayerLink;
  readonly reports: readonly PlayerReport[];
  /** The playback each report named, in order. */
  readonly froms: readonly Playback[];
};

/**
 * A link that writes down every report and the playback it named. Nothing here fails, so
 * renewalDue is never asked.
 */
function fakeLink(): FakeLink {
  const reports: PlayerReport[] = [];
  const froms: Playback[] = [];
  const link: PlayerLink = {
    carry: null, media: null, report: (report, from) => { reports.push(report); froms.push(from); }, renewalDue: () => false,
  };
  return { link, reports, froms };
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
  // hls.js is asked twice whether it runs: here first, to pick Safari's own HLS where it can't
  // (task 4.3), then by attachHls.
  it("attaches hls.js and hands React a cleanup that destroys the player, once however often it runs", () => {
    const { Hls, steps } = fakeHls();
    const video = fakeVideo();
    const { link } = fakeLink();
    const cleanup = startHlsPlayer(Hls, video.element, START, link);
    expect(withoutListeners(steps)).toEqual([
      ["isSupported"], ["isSupported"], ["new", { enableWorker: false, autoStartLoad: false }], ["loadSource", PLAYLIST_SRC],
      ["attachMedia", video.element],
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

  // iPhones before iOS 17.1 have neither MediaSource nor ManagedMediaSource, so hls.js can't run
  // there, and Safari plays the playlist itself (task 4.3). The hls.js controller never starts. The
  // request goes on as the very object the effect passed, since the reducer drops a report naming
  // any other, and React gets the native controller's own cleanup.
  it("hands the element to Safari's own HLS where hls.js can't run and the element can play HLS", () => {
    const { Hls, steps } = fakeHls({ supported: false });
    const video = new FakeNativeVideo({ answer: "maybe" });
    const { link, reports, froms } = fakeLink();
    const cleanup = startHlsPlayer(Hls, video.element, START, link);
    expect(cleanup).toBeInstanceOf(Function);
    expect(steps).toEqual([["isSupported"]]);
    expect(controller).not.toHaveBeenCalled();
    expect(video.asked).toEqual([PLAYLIST_TYPE]);
    expect(video.getAttribute("src")).toBe(PLAYLIST_SRC);
    expect(reports).toEqual([{ kind: "ready" }]);
    expect(froms).toEqual([START]);
    expect(froms[0]).toBe(START);
    expect(link.media).toBe(video.element);
    cleanup?.();
    expect({ src: video.getAttribute("src"), media: link.media, listening: video.listening() })
      .toEqual({ src: null, media: null, listening: [] });
  });

  // Where neither hls.js nor Safari's own HLS can play, the container shows "This video couldn't
  // be played." (D8).
  it("starts nothing and hands React no cleanup where neither hls.js nor the element can play, and says so", () => {
    const { Hls, steps } = fakeHls({ supported: false });
    const video = fakeVideo();
    const { link, reports } = fakeLink();
    expect(startHlsPlayer(Hls, video.element, START, link)).toBeUndefined();
    expect(steps).toEqual([["isSupported"], ["isSupported"]]);
    expect(video.asked).toEqual([PLAYLIST_TYPE]);
    expect(reports).toEqual([{ kind: "unsupported" }]);
  });

  // Desktop Safari and iPhones from iOS 17.1 answer "maybe" too, and must keep hls.js, so the
  // element is asked only where hls.js can't run.
  it("keeps hls.js first where both could play, and never asks the element", () => {
    const { Hls } = fakeHls();
    const video = fakeVideo("maybe");
    const { link } = fakeLink();
    startHlsPlayer(Hls, video.element, START, link);
    expect(controller).toHaveBeenCalledTimes(1);
    expect(video.asked).toEqual([]);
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

// The one rule startHlsPlayer picks Safari's own HLS by, exposed so the control bar can ask it too:
// its speeds stop at 2x where the phone's own player plays the video (bar-speeds.ts, the approved
// mock's P7 b). It reads the same two facts startHlsPlayer reads, in the same order, and no user agent.
describe("usesNativeHls", () => {
  const cases: ReadonlyArray<readonly [hlsRuns: boolean, answer: string, native: boolean]> = [
    [true, "", false],
    [true, "maybe", false],
    [true, "probably", false],
    [false, "", false],
    [false, "no", false],
    [false, "maybe", true],
    [false, "probably", true],
  ];

  it.each(cases)("where hls.js runs is %p and the element answers %p, says %p", (hlsRuns, answer, native) => {
    const { Hls } = fakeHls({ supported: hlsRuns });
    expect(usesNativeHls(Hls, fakeVideo(answer).element)).toBe(native);
  });

  // Desktop Safari and iPhones from iOS 17.1 answer "maybe" too, and keep hls.js.
  it("asks the element about the playlist's type only where hls.js can't run, as startHlsPlayer does", () => {
    const runs = fakeHls();
    const desktop = fakeVideo("maybe");
    usesNativeHls(runs.Hls, desktop.element);
    expect({ steps: runs.steps, asked: desktop.asked }).toEqual({ steps: [["isSupported"]], asked: [] });
    const cannot = fakeHls({ supported: false });
    const phone = fakeVideo("maybe");
    usesNativeHls(cannot.Hls, phone.element);
    expect({ steps: cannot.steps, asked: phone.asked }).toEqual({ steps: [["isSupported"]], asked: [PLAYLIST_TYPE] });
  });

  // startHlsPlayer hands the element to Safari's own HLS exactly where the rule says so.
  it("agrees with the controller startHlsPlayer starts", () => {
    const native = new FakeNativeVideo({ answer: "maybe" });
    const nativeHls = fakeHls({ supported: false });
    expect(usesNativeHls(nativeHls.Hls, native.element)).toBe(true);
    startHlsPlayer(nativeHls.Hls, native.element, START, fakeLink().link)?.();
    expect(controller).not.toHaveBeenCalled();
    const desktop = fakeVideo("maybe");
    const { Hls } = fakeHls();
    expect(usesNativeHls(Hls, desktop.element)).toBe(false);
    startHlsPlayer(Hls, desktop.element, START, fakeLink().link)?.();
    expect(controller).toHaveBeenCalledTimes(1);
  });
});

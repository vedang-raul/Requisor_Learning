// Playing an edit on the Phase 4 player's video by skipping what is not kept (plan task E2c,
// decision 18). Node can't play a video, so a stand-in element stands for it: the test moves its
// time and its state by hand, and only the engine writes currentTime, as a seek, which the
// stand-in writes down. The engine's timer runs on Jest's fake timers; one tick is 33 ms.
import { playEdit, type PlayMedia } from "@/lib/video/play-edit";
import type { Span } from "@/lib/video/video-editing";

const KEPT: readonly Span[] = Object.freeze([{ start: 4, end: 192 }, { start: 245, end: 520 }, { start: 545, end: 751 }]);
const TICK_MS = 33;

type State = { time: number; paused: boolean; ended: boolean; seeking: boolean; readyState: number };

/** A stand-in for the video element: paused at 0 with its data in, unless told otherwise. */
function standIn(given: Partial<State> = {}) {
  const state: State = { time: 0, paused: true, ended: false, seeking: false, readyState: 4, ...given };
  const seeks: number[] = [];
  const events: string[] = [];
  const element = {
    get currentTime(): number {
      return state.time;
    },
    // A seek, as a real one starts: the time moves, the element is seeking and no longer ended.
    set currentTime(value: number) {
      seeks.push(value);
      events.push(`seek ${value}`);
      Object.assign(state, { time: value, seeking: true, ended: false });
    },
    get paused(): boolean {
      return state.paused;
    },
    get ended(): boolean {
      return state.ended;
    },
    get seeking(): boolean {
      return state.seeking;
    },
    get readyState(): number {
      return state.readyState;
    },
    play: jest.fn((): Promise<void> => {
      events.push("play");
      state.paused = false;
      return Promise.resolve();
    }),
    pause: jest.fn((): void => {
      events.push("pause");
      state.paused = true;
    }),
  } satisfies PlayMedia;
  return { state, seeks, events, element };
}

type StandIn = ReturnType<typeof standIn>;

/** Starts the engine on the window's timers, as the shell will. */
function start(media: () => PlayMedia | null, kept: readonly Span[] = KEPT) {
  const onDone = jest.fn();
  const stop = playEdit({ media, kept, setTimer: (run, ms) => setTimeout(run, ms), clearTimer: (id) => clearTimeout(id), onDone });
  return { stop, onDone };
}

const tick = (count = 1): void => jest.advanceTimersByTime(TICK_MS * count);

/** The seek lands: the element is no longer seeking, at the time given or where it was sent. */
const land = ({ state }: StandIn, time?: number): void => {
  Object.assign(state, { seeking: false, time: time ?? state.time });
};

/** Moves the time while it plays, as the video does, and runs one tick. */
const playTo = (video: StandIn, time: number): void => {
  video.state.time = time;
  tick();
};

/** Lets a play() that was refused or aborted settle. */
const settlePlay = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

const refusal = (name: string): DOMException => new DOMException("The play() request was refused.", name);

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe("playEdit", () => {
  it("playing the edit seeks past each cut part and stops at the end of the last kept part", () => {
    const video = standIn();
    const { onDone } = start(() => video.element);
    expect([video.seeks, video.element.play.mock.calls.length]).toEqual([[4], 1]);
    land(video);
    playTo(video, 191.9);
    expect(video.seeks).toEqual([4]);
    playTo(video, 191.97);
    expect(video.seeks).toEqual([4, 245]);
    land(video);
    playTo(video, 519.97);
    land(video);
    expect(video.element.pause).not.toHaveBeenCalled();
    playTo(video, 750.97);
    expect([video.element.pause.mock.calls.length, onDone.mock.calls.length]).toEqual([1, 1]);
    expect(video.seeks).toEqual([4, 245, 545]);
    expect(video.element.play).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it("starts from where the playhead stands: on inside a kept part, at the next kept part from inside a cut part", () => {
    const inside = standIn({ time: 300 });
    start(() => inside.element);
    expect(inside.events).toEqual(["play"]);
    const inCut = standIn({ time: 530 });
    start(() => inCut.element);
    expect(inCut.events).toEqual(["seek 545", "play"]);
  });

  it("a playhead at or past the end of the last kept part, or a video that has ended, starts again from the first kept part", () => {
    // The ended copy stops a little short of the original's length, inside the last kept part.
    const videos = [standIn({ time: 751 }), standIn({ time: 760 }), standIn({ time: 750.5, ended: true })];
    const done = videos.map((video) => start(() => video.element).onDone);
    expect(videos.map(({ events }) => events)).toEqual(videos.map(() => ["seek 4", "play"]));
    expect(done.map((onDone) => onDone.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it("waits while the player has no element, and while the element is being rebuilt", () => {
    const video = standIn({ time: 300 });
    let current: PlayMedia | null = video.element;
    const { onDone } = start(() => current);
    current = null;
    tick(3);
    const rebuilt = standIn({ time: 0, readyState: 1, paused: false });
    current = rebuilt.element;
    tick(3);
    // A time that is not a finite number is waited out too.
    Object.assign(rebuilt.state, { time: NaN, readyState: 4 });
    tick();
    Object.assign(rebuilt.state, { time: 300, readyState: 1, seeking: true });
    tick();
    Object.assign(rebuilt.state, { seeking: false, readyState: 4 });
    tick();
    expect([video.seeks, rebuilt.seeks, onDone.mock.calls.length]).toEqual([[], [], 0]);
    expect(jest.getTimerCount()).toBe(1);
    // Data where it stands is readyState 2 (HAVE_CURRENT_DATA) or more: inside a cut, 1 still
    // waits, and 2 and 3, as a thin buffer reads while it plays, seek past the cut.
    Object.assign(rebuilt.state, { time: 530, readyState: 1 });
    tick(3);
    expect(rebuilt.seeks).toEqual([]);
    rebuilt.state.readyState = 2;
    tick();
    expect(rebuilt.seeks).toEqual([545]);
    land(rebuilt, 530);
    rebuilt.state.readyState = 3;
    tick();
    expect(rebuilt.seeks).toEqual([545, 545]);
  });

  it("waits while the element is seeking, and does not seek again for a seek that lands a little early", () => {
    const video = standIn({ time: 100 });
    start(() => video.element);
    playTo(video, 191.97);
    expect(video.seeks).toEqual([245]);
    // Still seeking, though the time reads short of the kept part.
    video.state.time = 244.8;
    tick(3);
    expect(video.seeks).toEqual([245]);
    land(video, 244.95);
    tick(3);
    expect(video.seeks).toEqual([245]);
    playTo(video, 244.8);
    expect(video.seeks).toEqual([245, 245]);
  });

  it("a place the tutor drags to while it plays is played from", () => {
    const video = standIn({ time: 300 });
    const { onDone } = start(() => video.element);
    playTo(video, 530);
    expect(video.seeks).toEqual([545]);
    land(video);
    playTo(video, 2);
    expect(video.seeks).toEqual([545, 4]);
    land(video);
    playTo(video, 760);
    expect([video.element.pause.mock.calls.length, onDone.mock.calls.length]).toEqual([1, 1]);
  });

  it("leaves a paused video alone", () => {
    const video = standIn({ time: 300 });
    const { onDone } = start(() => video.element);
    Object.assign(video.state, { paused: true, time: 530 });
    tick(10);
    expect([video.seeks, onDone.mock.calls.length]).toEqual([[], 0]);
    video.state.paused = false;
    tick();
    expect(video.seeks).toEqual([545]);
  });

  it("a play the browser refuses ends the play without a pause, and an aborted one does not", async () => {
    // A refused play leaves the video paused.
    const refused = standIn();
    refused.element.play.mockImplementation(() => Promise.reject(refusal("NotAllowedError")));
    const ended = start(() => refused.element);
    await settlePlay();
    expect([ended.onDone.mock.calls.length, refused.element.pause.mock.calls.length, refused.state.paused]).toEqual([1, 0, true]);
    expect(jest.getTimerCount()).toBe(0);
    // An aborted play had started it: the tutor's pause or a rebuild aborts a play that is out.
    const aborted = standIn();
    aborted.element.play.mockImplementation(() => {
      aborted.state.paused = false;
      return Promise.reject(refusal("AbortError"));
    });
    const going = start(() => aborted.element);
    await settlePlay();
    expect(going.onDone).not.toHaveBeenCalled();
    land(aborted);
    playTo(aborted, 200);
    expect(aborted.seeks).toEqual([4, 245]);
  });

  it("the stop it returns clears its timer and nothing happens after it", async () => {
    const video = standIn({ time: 300 });
    let refuse: (reason: unknown) => void = () => undefined;
    video.element.play.mockImplementation(() => new Promise<void>((_resolve, reject) => {
      video.state.paused = false;
      refuse = reject;
    }));
    const { stop, onDone } = start(() => video.element);
    stop();
    expect(jest.getTimerCount()).toBe(0);
    playTo(video, 530);
    tick(3);
    refuse(refusal("NotAllowedError"));
    await settlePlay();
    stop();
    expect([video.seeks, video.element.pause.mock.calls.length, onDone.mock.calls.length]).toEqual([[], 0, 0]);
    // A timer that fires after the stop all the same, as one whose clear did nothing, runs no step.
    const late = standIn({ time: 300 });
    const lateDone = jest.fn();
    const lateStop = playEdit({ media: () => late.element, kept: KEPT, setTimer: (run, ms) => setTimeout(run, ms), clearTimer: () => undefined, onDone: lateDone });
    lateStop();
    playTo(late, 530);
    expect([late.seeks, lateDone.mock.calls.length, jest.getTimerCount()]).toEqual([[], 0, 0]);
  });

  it("with nothing kept it is done at once and sets no timer", () => {
    const video = standIn();
    const { stop, onDone } = start(() => video.element, []);
    expect([onDone.mock.calls.length, video.events, jest.getTimerCount()]).toEqual([1, [], 0]);
    stop();
    tick(3);
    expect([onDone.mock.calls.length, video.events]).toEqual([1, []]);
  });

  it("calls the timer functions bare, one timer at a time", () => {
    const video = standIn();
    const these: unknown[] = [];
    const delays: number[] = [];
    function setTimer(this: unknown, run: () => void, ms: number): ReturnType<typeof setTimeout> {
      these.push(this);
      delays.push(ms);
      return setTimeout(run, ms);
    }
    function clearTimer(this: unknown, id: ReturnType<typeof setTimeout>): void {
      these.push(this);
      clearTimeout(id);
    }
    const stop = playEdit({ media: () => video.element, kept: KEPT, setTimer, clearTimer, onDone: jest.fn() });
    const counts = [jest.getTimerCount()];
    land(video);
    for (const time of [10, 191.97, 245, 400, 519.97]) {
      playTo(video, time);
      land(video);
      counts.push(jest.getTimerCount());
    }
    stop();
    expect(counts).toEqual([1, 1, 1, 1, 1, 1]);
    expect(delays).toEqual(delays.map(() => TICK_MS));
    expect(these).toHaveLength(delays.length + 1);
    expect(these.every((self) => self === undefined)).toBe(true);
  });

  it("a play asked for before the element is ready starts at the first tick that finds it ready", () => {
    const video = standIn({ readyState: 1 });
    let current: PlayMedia | null = null;
    start(() => current);
    tick(2);
    current = video.element;
    tick(2);
    expect(video.events).toEqual([]);
    video.state.readyState = 4;
    tick();
    expect(video.events).toEqual(["seek 4", "play"]);
  });

  it("calls onDone once, however the end comes", async () => {
    const atEnd = standIn({ time: 700 });
    const first = start(() => atEnd.element);
    playTo(atEnd, 750.97);
    tick(5);
    // A copy a little shorter than the original ends inside the last kept part.
    const short = standIn({ time: 700 });
    const second = start(() => short.element);
    short.state.ended = true;
    playTo(short, 750.5);
    tick(5);
    const refused = standIn({ time: 700 });
    refused.element.play.mockImplementation(() => Promise.reject(refusal("NotAllowedError")));
    const third = start(() => refused.element);
    await settlePlay();
    tick(5);
    expect([first, second, third].map(({ onDone }) => onDone.mock.calls.length)).toEqual([1, 1, 1]);
    expect([atEnd, short, refused].map(({ element }) => element.pause.mock.calls.length)).toEqual([1, 1, 0]);
    expect(jest.getTimerCount()).toBe(0);
  });
});

// The caption editor's side of the lesson video (plan task 5.2c-1): the file the preview track
// plays, the Blob URL it plays from, the playhead read from the video, and play from a caption.
// Everything the browser gives comes in as an argument, so these tests hand in stand-ins: a video
// with a writable time, URL functions that write down their calls, and timers that tick by hand.
// Escaping, rounding and the header are caption-cues.test.ts's to pin. previewVtt's cases hold what it
// adds, which rows a browser can show; the two on markup and on a caption's lines only check that the
// preview's file is captionVtt's, so it is escaped and cleaned as a save writes it.
import {
  PLAYHEAD_MS, browserUrls, playFrom, playheadReader, previewVtt, startPreview, watchPlayhead,
  type EditorVideoElement, type PreviewRow, type PreviewUrls,
} from "@/lib/captions/caption-preview";

const LF = "\n";
const HEADER = `WEBVTT${LF}`;
// HTMLMediaElement's readyState: nothing loaded yet, and enough to play through.
const HAVE_NOTHING = 0;
const HAVE_ENOUGH_DATA = 4;

const row = (start: number | null, end: number | null, text: string): PreviewRow => ({ start, end, text });

/** Freezes a value and everything in it, so a write into any part throws. */
function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

type StandIn = { currentTime: number; readonly readyState: number; readonly paused: boolean; readonly play: jest.Mock<Promise<void>, []> };

/** A video as the editor sees it: its time can be set, and play writes down each call. */
const standIn = ({ time = 0, ready = HAVE_ENOUGH_DATA, play = jest.fn((): Promise<void> => Promise.resolve()) }: {
  readonly time?: number; readonly ready?: number; readonly play?: jest.Mock<Promise<void>, []>;
} = {}): StandIn => ({ currentTime: time, readyState: ready, paused: true, play });

/** Lets every pending promise and the rejections they leave run their course. */
const settle = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });

/** URL functions that write down their calls in one list, in order, and make blob:1, blob:2 and so on. */
function watchedUrls(): { readonly urls: PreviewUrls; readonly calls: (readonly [string, string])[] } {
  const calls: (readonly [string, string])[] = [];
  let made = 0;
  const urls: PreviewUrls = {
    make: (vtt) => { made += 1; calls.push(["make", vtt]); return `blob:${made}`; },
    revoke: (url) => { calls.push(["revoke", url]); },
  };
  return { urls, calls };
}

describe("previewVtt", () => {
  it("writes the rows a browser can show, in the order given, and leaves out the rest", () => {
    const rows = [
      row(360.5, 363.8, "and those buffers add up."),
      row(null, 363.8, "a start still being typed"),
      row(361, null, "an end still being typed"),
      row(364.2, 363.9, "Across a whole chain, that's weeks of stock."),
      row(370, 370, "x"),
      row(371.4, 374.2, "   "),
      row(Number.NaN, 380, "a start that is not a number"),
      row(-1, 381, "a start before the video"),
      row(382, Number.POSITIVE_INFINITY, "an end that never comes"),
      row(349.8, 353.1, "Most stock sits between the steps, not inside them."),
    ];
    // Each block as caption-cues.test.ts's "writes the exact file: the header, then one numbered
    // block per cue" writes one. The later row stays first: nothing is sorted.
    expect(previewVtt(rows)).toBe(
      `WEBVTT${LF}${LF}1${LF}00:06:00.500 --> 00:06:03.800${LF}and those buffers add up.${LF}`
      + `${LF}2${LF}00:05:49.800 --> 00:05:53.100${LF}Most stock sits between the steps, not inside them.${LF}`,
    );
  });

  const UNREADABLE: readonly (readonly [string, number | null])[] = [
    ["null", null], ["NaN", Number.NaN], ["Infinity", Number.POSITIVE_INFINITY], ["-0.0006", -0.0006], ["2 ** 53", 2 ** 53],
  ];
  it.each(UNREADABLE.flatMap(([name, time]) => [
    [`${name} as the start`, row(time, 5, "words")] as const,
    [`${name} as the end`, row(1, time, "words")] as const,
  ]))("a row whose time doesn't read is left out, and nothing is thrown: %s", (_label, unreadable) => {
    expect(previewVtt([unreadable])).toBe(HEADER);
  });

  it("with no rows it is a file with no captions", () => {
    expect(previewVtt([])).toBe(`WEBVTT${LF}`);
  });

  it("markup in a caption is written as text, never as a tag (the security review's note N4)", () => {
    const file = previewVtt([row(1, 2, "<img src=x onerror=alert(1)> <b>bold</b> & more")]);
    expect(file).toContain(`${LF}&lt;img src=x onerror=alert(1)&gt; &lt;b&gt;bold&lt;/b&gt; &amp; more${LF}`);
    expect(file).not.toContain("<");
  });

  it("keeps captions that overlap, and one that runs past any length", () => {
    expect(previewVtt([row(0, 5, "a"), row(2, 3, "b"), row(14399, 99999, "c")])).toBe(
      `WEBVTT${LF}${LF}1${LF}00:00:00.000 --> 00:00:05.000${LF}a${LF}`
      + `${LF}2${LF}00:00:02.000 --> 00:00:03.000${LF}b${LF}`
      + `${LF}3${LF}03:59:59.000 --> 27:46:39.000${LF}c${LF}`,
    );
  });

  it("writes a caption's lines as one line, trimmed, as a save does", () => {
    expect(previewVtt([row(1, 2, `  Most stock sits ${LF}  between the steps.  `)])).toBe(
      `WEBVTT${LF}${LF}1${LF}00:00:01.000 --> 00:00:02.000${LF}Most stock sits between the steps.${LF}`,
    );
  });

  it("never changes its rows", () => {
    const rows = deepFreeze([row(364.2, 366, "b"), row(null, 3, "left out"), row(1, 2, "a")]);
    const copy = rows.map((each) => ({ ...each }));
    expect(() => previewVtt(rows)).not.toThrow();
    expect(rows).toEqual(copy);
  });
});

describe("startPreview and browserUrls", () => {
  const FILE = `WEBVTT${LF}${LF}1${LF}00:00:01.000 --> 00:00:02.000${LF}a${LF}`;

  it("startPreview makes one URL for the file, shows it, and gives exactly that URL back in its cleanup", () => {
    const make = jest.fn((_vtt: string): string => "blob:http://localhost:3000/one");
    const revoke = jest.fn((_url: string): void => undefined);
    const show = jest.fn((_url: string): void => undefined);
    const cleanup = startPreview({ vtt: FILE, urls: { make, revoke }, show });
    expect(make.mock.calls).toEqual([[FILE]]);
    expect(show.mock.calls).toEqual([["blob:http://localhost:3000/one"]]);
    expect(revoke).not.toHaveBeenCalled();
    cleanup();
    expect(revoke.mock.calls).toEqual([["blob:http://localhost:3000/one"]]);
  });

  it("each new file gets a URL of its own, and the one before goes back first", () => {
    const { urls, calls } = watchedUrls();
    const show = (url: string): void => { calls.push(["show", url]); };
    const first = startPreview({ vtt: "file 1", urls, show });
    // As React does for a changed dep: the last effect's cleanup, then the new effect.
    first();
    startPreview({ vtt: "file 2", urls, show });
    expect(calls).toEqual([["make", "file 1"], ["show", "blob:1"], ["revoke", "blob:1"], ["make", "file 2"], ["show", "blob:2"]]);
  });

  it("browserUrls makes a text/vtt Blob URL of the file and hands a URL back to the browser", async () => {
    const createUrl = jest.spyOn(URL, "createObjectURL").mockReturnValue("blob:http://localhost:3000/made");
    const revokeUrl = jest.spyOn(URL, "revokeObjectURL").mockReturnValue(undefined);
    try {
      const urls = browserUrls();
      expect(urls.make(FILE)).toBe("blob:http://localhost:3000/made");
      expect(createUrl).toHaveBeenCalledTimes(1);
      const [[blob]] = createUrl.mock.calls as unknown as [[Blob]];
      expect(blob).toBeInstanceOf(Blob);
      expect(blob.type).toBe("text/vtt");
      expect(await blob.text()).toBe(FILE);
      expect(revokeUrl).not.toHaveBeenCalled();
      urls.revoke("blob:http://localhost:3000/made");
      expect(revokeUrl.mock.calls).toEqual([["blob:http://localhost:3000/made"]]);
    } finally {
      createUrl.mockRestore();
      revokeUrl.mockRestore();
    }
  });
});

describe("playheadReader", () => {
  it.each([
    ["no video", null],
    ["NaN", standIn({ time: Number.NaN })],
    ["-1", standIn({ time: -1 })],
    ["Infinity", standIn({ time: Number.POSITIVE_INFINITY })],
  ] as const)("reads nothing from no video, or from a time that is not a number of 0 or more: %s", (_label, video) => {
    expect(playheadReader()(video)).toBeNull();
  });

  // A fresh reader for each reading, so no reading follows another.
  it("a video that holds nothing yet says nothing at 0, and gives its time once it has one", () => {
    expect(playheadReader()(standIn({ time: 0, ready: HAVE_NOTHING }))).toBeNull();
    // A time set before the first play: the browser keeps it as where playback starts.
    expect(playheadReader()(standIn({ time: 349.8, ready: HAVE_NOTHING }))).toBe(349.8);
    expect(playheadReader()(standIn({ time: 0, ready: HAVE_ENOUGH_DATA }))).toBe(0);
  });

  it("holds back one 0 after a later time, then believes it", () => {
    const read = playheadReader();
    const at = (time: number): number | null => read(standIn({ time, ready: HAVE_ENOUGH_DATA }));
    expect([at(358), at(0), at(358.25), at(0), at(0), at(0)]).toEqual([358, null, 358.25, null, 0, 0]);
  });

  it("each reader keeps its own count", () => {
    const first = playheadReader();
    const at = (read: (video: EditorVideoElement | null) => number | null, time: number): number | null =>
      read(standIn({ time, ready: HAVE_ENOUGH_DATA }));
    expect([at(first, 358), at(first, 0)]).toEqual([358, null]);
    expect(at(playheadReader(), 0)).toBe(0);
    // And a reader that last gave a later time, and held nothing back, holds back no other reader's 0.
    expect(at(first, 358.25)).toBe(358.25);
    expect(at(playheadReader(), 0)).toBe(0);
  });
});

describe("watchPlayhead", () => {
  const TIMER = { id: "the editor's interval" };

  /** Starts a watch with stand-ins, and hands back its tick, its cleanup and the stand-ins. */
  function started(readings: readonly (number | null)[], videos: readonly StandIn[] = [standIn()]) {
    const video = jest.fn((): EditorVideoElement | null => null);
    videos.forEach((each) => video.mockReturnValueOnce(each));
    const read = jest.fn((_video: EditorVideoElement | null): number | null => null);
    readings.forEach((each) => read.mockReturnValueOnce(each));
    const every = jest.fn((_run: () => void, _ms: number) => TIMER);
    const stop = jest.fn((_id: typeof TIMER): void => undefined);
    const onTime = jest.fn((_seconds: number): void => undefined);
    const cleanup = watchPlayhead({ video, read, every, stop, onTime });
    const tick = every.mock.calls[0]?.[0] ?? ((): void => undefined);
    return { tick, cleanup, video, read, every, stop, onTime };
  }

  it("asks four times a second and passes each new reading on once", () => {
    const { tick, every, onTime } = started([null, 1, 1, 2, null, 2]);
    expect(every.mock.calls).toEqual([[expect.any(Function), 250]]);
    expect(PLAYHEAD_MS).toBe(250);
    for (let i = 0; i < 6; i += 1) tick();
    expect(onTime.mock.calls).toEqual([[1], [2]]);
  });

  it("asks for the video afresh at every tick", () => {
    const [one, another] = [standIn({ time: 1 }), standIn({ time: 2 })];
    const { tick, read, video } = started([], [one, another]);
    expect(video).not.toHaveBeenCalled();
    tick();
    tick();
    expect(read.mock.calls).toHaveLength(2);
    expect(read.mock.calls[0][0]).toBe(one);
    expect(read.mock.calls[1][0]).toBe(another);
  });

  it("its cleanup stops exactly its own timer", () => {
    const { tick, cleanup, stop } = started([1]);
    tick();
    expect(stop).not.toHaveBeenCalled();
    cleanup();
    expect(stop.mock.calls).toHaveLength(1);
    expect(stop.mock.calls[0][0]).toBe(TIMER);
  });
});

describe("playFrom", () => {
  it("playFrom puts the video at the caption's start, then plays", () => {
    const seen: number[] = [];
    const video = standIn({ time: 12 });
    video.play.mockImplementation(() => { seen.push(video.currentTime); return Promise.resolve(); });
    playFrom(video, 349.8);
    expect(video.play).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([349.8]);
    expect(video.currentTime).toBe(349.8);
  });

  it("a refused play leaves nothing unhandled", async () => {
    const unhandled = jest.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const video = standIn({ play: jest.fn((): Promise<void> => Promise.reject(new Error("NotAllowedError"))) });
      playFrom(video, 349.8);
      await settle();
      await settle();
      expect(video.play).toHaveBeenCalledTimes(1);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it.each([
    ["no video", false, 349.8],
    ["no time", true, null],
    ["NaN", true, Number.NaN],
    ["-1", true, -1],
    ["Infinity", true, Number.POSITIVE_INFINITY],
  ] as const)("does nothing without a video, without a time, or for a time that is not a number of 0 or more: %s", (_label, withVideo, seconds) => {
    const video = standIn({ time: 12 });
    playFrom(withVideo ? video : null, seconds);
    expect(video.currentTime).toBe(12);
    expect(video.play).not.toHaveBeenCalled();
  });
});

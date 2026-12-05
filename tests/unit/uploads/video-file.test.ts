// The browser's checks on a chosen video, before anything is saved or sent (plan task 3.2b1, decision
// 9; the upload mock's U6 a to c). The container comes from the name first, then the type; the size
// may reach the server's cap but not pass it; and a length the file states is refused only past the
// cap plus the server's own half second, so the browser never refuses a video the server would take.
// The length is read from the file's metadata through a video element, here a stand-in, and every way
// the read ends lets the file go: the object URL revoked, src cleared, both listeners removed and the
// time limit cleared.
import {
  containerOf, fileRefusal, LENGTH_TOLERANCE_SECONDS, lengthRefusal, READ_LENGTH_LIMIT_MS, readVideoSeconds,
  type LectureVideoLimits, type MetadataVideo, type ReadSecondsDeps,
} from "@/lib/uploads/video-file";

const GIB = 1024 ** 3;
/** The production defaults: 16 GB and 4 hours. */
const LIMITS: LectureVideoLimits = Object.freeze({ maxUploadBytes: 16 * GIB, maxDurationSeconds: 14_400 });
const URL_MADE = "blob:http://localhost:3000/5f0c6a1e";

type ReadEvent = "loadedmetadata" | "error";

/** A stand-in video element: it keeps its listeners, and what preload, muted and the listeners were each time src was set. */
function standInVideo(duration: number) {
  const listeners = new Map<ReadEvent, Set<() => void>>([["loadedmetadata", new Set()], ["error", new Set()]]);
  const srcSets: { readonly src: string; readonly preload: string; readonly muted: boolean; readonly listening: number }[] = [];
  const listening = (): number => [...listeners.values()].reduce((sum, set) => sum + set.size, 0);
  let src = "";
  const video: MetadataVideo = {
    preload: "",
    muted: false,
    duration,
    get src() { return src; },
    set src(value: string) {
      srcSets.push({ src: value, preload: video.preload, muted: video.muted, listening: listening() });
      src = value;
    },
    addEventListener: (type, listener) => { listeners.get(type)?.add(listener); },
    removeEventListener: (type, listener) => { listeners.get(type)?.delete(listener); },
  };
  const fire = (type: ReadEvent): void => [...(listeners.get(type) ?? [])].forEach((listener) => listener());
  return { video, srcSets, listening, fire };
}

/** Test dependencies around one stand-in element, with Jest's fake timers behind setTimer and clearTimer. */
function standInDeps(duration: number) {
  const element = standInVideo(duration);
  const deps = {
    createVideo: jest.fn(() => element.video),
    createUrl: jest.fn((_file: Blob) => URL_MADE),
    revokeUrl: jest.fn((_url: string) => undefined),
    setTimer: (run: () => void, ms: number): unknown => setTimeout(run, ms),
    clearTimer: (timer: unknown): void => clearTimeout(timer as ReturnType<typeof setTimeout>),
  } satisfies ReadSecondsDeps;
  return { ...element, deps };
}

/** A read in progress: its answer once it settles, and undefined until then. */
function started(file: Blob, deps?: ReadSecondsDeps): { readonly answer: () => number | null | undefined } {
  let answer: number | null | undefined;
  void readVideoSeconds(file, deps).then((seconds) => { answer = seconds; });
  return { answer: () => answer };
}

const settle = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve(); };
const FILE = new Blob(["not really a video"], { type: "video/mp4" });

describe("the browser's checks on a chosen video", () => {
  it("names the container from the extension first, then the type", () => {
    expect(containerOf("week-3.mp4", "")).toBe("mp4");
    expect(containerOf("week-3.mov", "")).toBe("mov");
    expect(containerOf("week-3.webm", "")).toBe("webm");
    expect(containerOf("week-3.mkv", "")).toBe("mkv");
    // In any case, and only the last extension counts.
    expect(containerOf("WEEK-3.MP4", "")).toBe("mp4");
    expect(containerOf("week.3.final.MoV", "")).toBe("mov");
    // The extension wins over the type.
    expect(containerOf("week-3.mov", "video/mp4")).toBe("mov");
    expect(containerOf("week-3.webm", "video/x-matroska")).toBe("webm");
    // With no known extension, the type decides.
    expect(containerOf("week-3", "video/mp4")).toBe("mp4");
    expect(containerOf("week-3", "video/quicktime")).toBe("mov");
    expect(containerOf("week-3.video", "video/webm")).toBe("webm");
    expect(containerOf("week-3", "video/x-matroska")).toBe("mkv");
    // Nothing else: no .m4v or .avi, and no other type.
    const others: readonly (readonly [string, string])[] = [
      ["week-3.m4v", ""], ["week-3.m4v", "video/x-m4v"], ["week-3.avi", "video/x-msvideo"], ["notes.txt", "text/plain"],
      ["week-3", ""], ["mp4", ""], ["week-3.mp4.zip", "application/zip"],
    ];
    for (const [name, type] of others) expect(containerOf(name, type)).toBeNull();
  });

  it("refuses a file that isn't a usable video or is over the size cap", () => {
    const file = (name: string, type: string, size: number) => ({ name, type, size });
    expect(fileRefusal(file("week-3.mp4", "video/mp4", 1), LIMITS)).toBeNull();
    // Exactly the cap is allowed; a byte more is too big.
    expect(fileRefusal(file("week-3.mp4", "video/mp4", LIMITS.maxUploadBytes), LIMITS)).toBeNull();
    expect(fileRefusal(file("week-3.mp4", "video/mp4", LIMITS.maxUploadBytes + 1), LIMITS)).toEqual({ kind: "too_big", sizeBytes: LIMITS.maxUploadBytes + 1 });
    // An empty file, or one that names no video container, isn't a video that can be used, whatever its size.
    expect(fileRefusal(file("week-3.mp4", "video/mp4", 0), LIMITS)).toEqual({ kind: "not_video" });
    expect(fileRefusal(file("notes.txt", "text/plain", 1000), LIMITS)).toEqual({ kind: "not_video" });
    expect(fileRefusal(file("notes.txt", "text/plain", LIMITS.maxUploadBytes + 1), LIMITS)).toEqual({ kind: "not_video" });
    // The cap is whatever the server is set to: here its lowest, 5 MiB.
    const lowest = { ...LIMITS, maxUploadBytes: 5 * 1024 ** 2 };
    expect(fileRefusal(file("take.webm", "", lowest.maxUploadBytes + 1), lowest)).toEqual({ kind: "too_big", sizeBytes: lowest.maxUploadBytes + 1 });
  });

  it("refuses a stated length past the cap and the server's half second, and lets an unknown one through", () => {
    const cap = LIMITS.maxDurationSeconds;
    expect(LENGTH_TOLERANCE_SECONDS).toBe(0.5);
    expect(lengthRefusal(cap, LIMITS)).toBeNull();
    expect(lengthRefusal(cap + 0.5, LIMITS)).toBeNull();
    expect(lengthRefusal(cap + 0.501, LIMITS)).toEqual({ kind: "too_long", seconds: cap + 0.501 });
    expect(lengthRefusal(18_720, LIMITS)).toEqual({ kind: "too_long", seconds: 18_720 });
    expect(lengthRefusal(0, LIMITS)).toBeNull();
    // A length the file doesn't state goes through: the server refuses the video after processing if it
    // runs over the cap (overCap in reconcile.ts), rather than trimming it.
    for (const unknown of [null, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) expect(lengthRefusal(unknown, LIMITS)).toBeNull();
    // The dev account's 30 minutes.
    const dev = { ...LIMITS, maxDurationSeconds: 1800 };
    expect(lengthRefusal(1800.5, dev)).toBeNull();
    expect(lengthRefusal(1800.501, dev)).toEqual({ kind: "too_long", seconds: 1800.501 });
  });

  describe("reading the length", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it("reads the length from the file's metadata and always lets it go", async () => {
      expect(READ_LENGTH_LIMIT_MS).toBe(5000);
      // The file states its length: the read gives it once the metadata loads.
      const told = standInDeps(2538.4);
      const read = started(FILE, told.deps);
      expect(told.deps.createUrl).toHaveBeenCalledWith(FILE);
      // preload and muted are set, and both listeners added, before src points at the file.
      expect(told.srcSets).toEqual([{ src: URL_MADE, preload: "metadata", muted: true, listening: 2 }]);
      told.fire("loadedmetadata");
      await settle();
      expect(read.answer()).toBe(2538.4);
      const letGo = (deps: typeof told) => {
        expect(deps.deps.revokeUrl.mock.calls).toEqual([[URL_MADE]]);
        expect(deps.video.src).toBe("");
        expect(deps.listening()).toBe(0);
        expect(jest.getTimerCount()).toBe(0);
      };
      letGo(told);

      // A length the file doesn't state, Infinity or NaN, is no length.
      for (const duration of [Number.POSITIVE_INFINITY, Number.NaN]) {
        const unstated = standInDeps(duration);
        const unknown = started(FILE, unstated.deps);
        unstated.fire("loadedmetadata");
        await settle();
        expect(unknown.answer()).toBeNull();
        letGo(unstated);
      }

      // The element can't read the file.
      const broken = standInDeps(Number.NaN);
      const failed = started(FILE, broken.deps);
      broken.fire("error");
      await settle();
      expect(failed.answer()).toBeNull();
      letGo(broken);

      // Nothing within the time limit: the read gives up at 5 seconds, not before.
      const silent = standInDeps(Number.NaN);
      const waited = started(FILE, silent.deps);
      jest.advanceTimersByTime(READ_LENGTH_LIMIT_MS - 1);
      await settle();
      expect(waited.answer()).toBeUndefined();
      expect(silent.listening()).toBe(2);
      jest.advanceTimersByTime(1);
      await settle();
      expect(waited.answer()).toBeNull();
      letGo(silent);
      // A late event changes nothing once the read has ended.
      silent.fire("loadedmetadata");
      await settle();
      expect(waited.answer()).toBeNull();
      expect(silent.deps.revokeUrl).toHaveBeenCalledTimes(1);
    });

    it("uses the browser's own video element, object URLs and timers by default", async () => {
      const element = standInVideo(61);
      const createElement = jest.fn((_tag: string) => element.video);
      Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement } });
      const createUrl = jest.spyOn(URL, "createObjectURL").mockReturnValue(URL_MADE);
      const revokeUrl = jest.spyOn(URL, "revokeObjectURL").mockReturnValue(undefined);
      try {
        const read = started(FILE);
        expect(createElement).toHaveBeenCalledWith("video");
        expect(createUrl).toHaveBeenCalledWith(FILE);
        expect(jest.getTimerCount()).toBe(1);
        element.fire("loadedmetadata");
        await settle();
        expect(read.answer()).toBe(61);
        expect(revokeUrl.mock.calls).toEqual([[URL_MADE]]);
        expect(jest.getTimerCount()).toBe(0);
      } finally {
        createUrl.mockRestore();
        revokeUrl.mockRestore();
        Reflect.deleteProperty(globalThis, "document");
      }
    });
  });
});

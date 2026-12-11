// The speed carried on to the next lesson (Q5 of the owner's approved mock of 11 Dec,
// player-controls.html, option B): kept in this browser, not in the learner's account, under one
// localStorage key. Only a speed the menu offers is read back; anything else, or a storage that
// throws, as Safari's private mode once did on writing and a browser blocking site data does on
// reaching localStorage at all, reads as 1x, and nothing throws. The quality is never kept: a size
// the learner picked goes back to Auto on each new video.
import { speedChoices } from "@/lib/player/bar-speeds";
import { KEPT_SPEED_KEY, keepSpeed, readKeptSpeed, type StorageView } from "@/lib/player/kept-speed";
import { PLAYBACK_SPEEDS } from "@/lib/player/playback-choices";

type MemoryWindow = {
  readonly view: StorageView;
  /** Every write, in order: the key and the text. */
  readonly writes: ReadonlyArray<readonly [key: string, text: string]>;
};

/** A window whose localStorage holds what it is given, and writes down every write. */
function memoryWindow(entries: Readonly<Record<string, string>> = {}): MemoryWindow {
  const held = new Map(Object.entries(entries));
  const writes: Array<readonly [string, string]> = [];
  const localStorage = {
    getItem: (key: string): string | null => held.get(key) ?? null,
    setItem: (key: string, text: string): void => {
      writes.push([key, text]);
      held.set(key, text);
    },
  };
  return { view: { localStorage }, writes };
}

const refused = (): never => {
  throw new Error("refused");
};

// A storage that refuses to read, one that refuses to write (Safari's private mode before Safari 11,
// or a full one), and a window whose localStorage throws when reached, as Chrome's does where the
// learner blocks site data.
const UNREADABLE: StorageView = { localStorage: { getItem: refused, setItem: () => undefined } };
const UNWRITABLE: StorageView = { localStorage: { getItem: () => null, setItem: refused } };
const BLOCKED = Object.defineProperty({}, "localStorage", { get: refused }) as StorageView;
const MISSING = { localStorage: null } as unknown as StorageView;

describe("the kept speed", () => {
  it("is kept under one key, as the menu's number", () => {
    const { view, writes } = memoryWindow();
    keepSpeed(view, 1.5);
    expect(KEPT_SPEED_KEY).toBe("requisor-player-speed");
    expect(writes).toEqual([[KEPT_SPEED_KEY, "1.5"]]);
  });

  it("reads back each speed the menu offers", () => {
    const read = PLAYBACK_SPEEDS.map((speed) => {
      const { view } = memoryWindow();
      keepSpeed(view, speed);
      return readKeptSpeed(view);
    });
    expect(read).toEqual([...PLAYBACK_SPEEDS]);
  });

  it("reads the speed kept last", () => {
    const { view } = memoryWindow();
    keepSpeed(view, 2);
    keepSpeed(view, 0.75);
    expect(readKeptSpeed(view)).toBe(0.75);
  });

  it("reads 1x with nothing kept", () => {
    expect(readKeptSpeed(memoryWindow().view)).toBe(1);
  });

  // The key holds only what keepSpeed writes, so only its exact text counts: no number parsing.
  it.each(["", "0.5", "2.5", "1.50", " 1.5", "1.5 ", "1.5x", "1e0", "0x1", "+2", "NaN", "Infinity", "-1", "true", "null", '"1.5"', "[1.5]", "{}"])(
    "reads %p as 1x",
    (text) => {
      expect(readKeptSpeed(memoryWindow({ [KEPT_SPEED_KEY]: text }).view)).toBe(1);
    },
  );

  it("reads 1x, and never throws, where the storage refuses, can't be reached or isn't there", () => {
    expect([UNREADABLE, BLOCKED, MISSING, null, undefined].map((view) => readKeptSpeed(view))).toEqual([1, 1, 1, 1, 1]);
  });

  // The menu stops at 2x where Safari's own HLS plays the video (bar-speeds.ts), so a kept 3x
  // never plays there.
  it("reads 1x for a kept speed the menu doesn't offer here", () => {
    const fast = memoryWindow({ [KEPT_SPEED_KEY]: "3" }).view;
    const double = memoryWindow({ [KEPT_SPEED_KEY]: "2" }).view;
    expect([readKeptSpeed(fast, speedChoices(true)), readKeptSpeed(double, speedChoices(true))]).toEqual([1, 2]);
    expect(readKeptSpeed(fast, speedChoices(false))).toBe(3);
  });

  // Choices that aren't the menu's let nothing else in: only a speed PLAYBACK_SPEEDS holds is read.
  it("reads only a speed PLAYBACK_SPEEDS holds, whatever the choices", () => {
    expect(readKeptSpeed(memoryWindow({ [KEPT_SPEED_KEY]: "0.5" }).view, [0.5, 1])).toBe(1);
  });

  it("keeps only a speed the menu offers", () => {
    const { view, writes } = memoryWindow();
    [0.5, 2.5, 0, -1, Number.NaN, Number.POSITIVE_INFINITY].forEach((speed) => keepSpeed(view, speed));
    expect(writes).toEqual([]);
  });

  it("keeps nothing, and never throws, where the storage refuses, can't be reached or isn't there", () => {
    expect(() => [UNWRITABLE, BLOCKED, MISSING, null, undefined].forEach((view) => keepSpeed(view, 2))).not.toThrow();
  });

  // A size the learner picked goes back to Auto on each new video (Q5).
  it("keeps the speed alone, never the quality", () => {
    const { view, writes } = memoryWindow();
    PLAYBACK_SPEEDS.forEach((speed) => keepSpeed(view, speed));
    expect(new Set(writes.map(([key]) => key))).toEqual(new Set([KEPT_SPEED_KEY]));
  });
});

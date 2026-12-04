// What VideoEmbed knows of re-reads after a refused session (plan task 4.2.16; D7, D12 and D16),
// for the mock's P7, "This lesson was updated.". Jest runs in node, with no DOM, so useState and
// useCallback are stand-ins that keep each state and callback between renders by its place in the
// hook order, as React keeps them, and a test calls the hook again after each change, as React
// renders the component again. The rest of React stays real. Like React's, the stand-in setter
// skips a value that is the same as the state by Object.is, and it counts the changes it makes, so
// a test can tell a change from a set that React would skip. Each render names the lesson
// VideoEmbed shows, since what the hook knows belongs to that lesson (task 4.2.16a). What
// VideoEmbed does with the hook is video-embed.test.ts's.
import type { DependencyList } from "react";
import { useLessonReread, type LessonRereadHook } from "@/components/lesson/uploaded-video/use-lesson-reread";
import type { RereadNote } from "@/lib/player/lesson-reread";

/** What React keeps for one hook between renders: its value, and a state's one setter or a callback's deps. */
type Cell = { value: unknown; readonly set?: (next: unknown) => void; deps?: DependencyList };

// What React keeps for one component that calls the hook: its hooks by their place in the order,
// the place the next one takes in this render, every value handed to a setter, and how many of
// those changed a state, each of which React would render for.
type Kept = { readonly cells: Cell[]; next: number; readonly set: unknown[]; changes: number };

/** A component on the page for the first time, with nothing kept yet. */
const fresh = (): Kept => ({ cells: [], next: 0, set: [], changes: 0 });
let mockKept: Kept = fresh();

jest.mock("react", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  /** The cell at this hook's place in the order, made on the first render, as React makes it. */
  const cellAt = (make: () => Cell): Cell => (mockKept.cells[mockKept.next++] ??= make());
  /** Whether React keeps a callback: it compares each dependency with Object.is, and keeps none without a list. */
  const sameDeps = (before: DependencyList | undefined, after: DependencyList | undefined): boolean =>
    before !== undefined && after !== undefined && before.length === after.length
    && before.every((dependency, index) => Object.is(dependency, after[index]));
  return {
    ...actual,
    // One setter for the state's whole life, as React's. It takes a value or an updater.
    useState: (initial: unknown): readonly [unknown, (next: unknown) => void] => {
      const cell = cellAt(() => {
        const made: Cell = {
          value: typeof initial === "function" ? (initial as () => unknown)() : initial,
          set: (next: unknown) => {
            const value = typeof next === "function" ? (next as (state: unknown) => unknown)(made.value) : next;
            mockKept.set.push(value);
            if (Object.is(value, made.value)) return;
            made.value = value;
            mockKept.changes += 1;
          },
        };
        return made;
      });
      return [cell.value, cell.set as (next: unknown) => void];
    },
    // The first callback while its deps stay the same, as React keeps it; a new one otherwise.
    useCallback: (callback: unknown, deps?: DependencyList): unknown => {
      const cell = cellAt(() => ({ value: callback, deps }));
      if (!sameDeps(cell.deps, deps)) Object.assign(cell, { value: callback, deps });
      return cell.value;
    },
  };
});

/** One render, for a lesson, of a component that calls the hook: its hooks take their places from the first again. */
function render(lessonId: string | undefined): LessonRereadHook {
  mockKept.next = 0;
  return useLessonReread(lessonId);
}

/** What a render knows, without its two functions. */
const known = ({ reread, dismissed }: LessonRereadHook): RereadNote => ({ reread, dismissed });

// Two lessons, for a component kept across a lesson switch (task 4.2.16a).
const LESSON_A = "lesson-a";
const LESSON_B = "lesson-b";

describe("useLessonReread", () => {
  beforeEach(() => {
    mockKept = fresh();
  });

  it("starts with nothing to say, then markReread, then dismiss", () => {
    const first = render(LESSON_A);
    first.markReread();
    const second = render(LESSON_A);
    second.dismiss();
    const third = render(LESSON_A);
    expect([first, second, third].map(known)).toEqual([
      { reread: false, dismissed: false },
      { reread: true, dismissed: false },
      // Dismiss leaves reread as it was, so VideoEmbed keeps its wrapper and the lesson under the note stays mounted.
      { reread: true, dismissed: true },
    ]);
    expect(mockKept.changes).toBe(2);
  });

  // Security review F2c part 2, note 1. UploadedVideo calls onRefused once for each refused
  // session, and the re-read guard holds back only the catalog reloads, not those calls. Each call
  // sets the same two values, its lesson as the one re-read and none as the one dismissed, so
  // React's Object.is check skips every render after the first: a refusal that comes again changes
  // nothing on the page. A counter, a time or a fresh object would make each call a change.
  it("markReread called twice changes state once", () => {
    const { markReread } = render(LESSON_A);
    markReread();
    markReread();
    expect(mockKept.set).toEqual([LESSON_A, null, LESSON_A, null]);
    expect(mockKept.changes).toBe(1);
    expect(known(render(LESSON_A))).toEqual({ reread: true, dismissed: false });
  });

  // Dismiss shows only above a YouTube, reading or code lesson, and only the uploaded player can be
  // refused, so a re-read after Dismiss means the lesson changed again since: its note shows again,
  // as P5's does for each new version (player-state.ts). markReread runs while the uploaded player
  // shows, which never has the note, so clearing Dismiss there shows nothing over the video.
  it("a re-read after Dismiss shows the note again", () => {
    const { markReread, dismiss } = render(LESSON_A);
    markReread();
    dismiss();
    markReread();
    expect(mockKept.set).toEqual([LESSON_A, null, LESSON_A, LESSON_A, null]);
    expect(mockKept.changes).toBe(3);
    expect(known(render(LESSON_A))).toEqual({ reread: true, dismissed: false });
  });

  // Today the note's Dismiss button goes with the note after one press, but a second call, from a
  // later handler such as an Escape key, must not bring the note back: dismiss sets its lesson, never flips.
  it("dismiss called twice changes state once", () => {
    const { markReread, dismiss } = render(LESSON_A);
    markReread();
    dismiss();
    dismiss();
    expect(mockKept.set).toEqual([LESSON_A, null, LESSON_A, LESSON_A]);
    expect(mockKept.changes).toBe(2);
    expect(known(render(LESSON_A))).toEqual({ reread: true, dismissed: true });
  });

  // UploadedVideo keeps onRefused in a ref, so a new function there restarts nothing; still, the
  // same two functions on every render keep anything they are handed to from changing. Each records
  // its own lesson, so another lesson id makes new ones (task 4.2.16a).
  it("hands back the same markReread and dismiss on every render", () => {
    const first = render(LESSON_A);
    first.markReread();
    const second = render(LESSON_A);
    second.dismiss();
    const third = render(LESSON_A);
    for (const later of [second, third]) {
      expect(later.markReread).toBe(first.markReread);
      expect(later.dismiss).toBe(first.dismiss);
    }
    const other = render(LESSON_B);
    expect([other.markReread === first.markReread, other.dismiss === first.dismiss]).toEqual([false, false]);
  });

  // Task 4.2.16a (4.2.16's review S2). The learn page keys VideoEmbed by the lesson, so each lesson
  // gets a fresh hook there; a mount without that key keeps one VideoEmbed, and its hook, across
  // lessons, and a note about one lesson must never show above another.
  it("a re-read belongs to its lesson: another lesson id has nothing to say", () => {
    render(LESSON_A).markReread();
    const other = render(LESSON_B);
    const back = render(LESSON_A);
    expect([other, back].map(known)).toEqual([
      { reread: false, dismissed: false },
      { reread: true, dismissed: false },
    ]);
  });

  // Nor may one lesson's Dismiss hide another's note. Without a lesson id there is no lesson to
  // know about, whatever was recorded before and whatever is called.
  it("Dismiss belongs to its lesson", () => {
    render(LESSON_A).markReread();
    render(LESSON_A).dismiss();
    const other = render(LESSON_B);
    other.markReread();
    const otherReread = render(LESSON_B);
    const none = render(undefined);
    none.markReread();
    none.dismiss();
    expect([other, otherReread, none, render(undefined)].map(known)).toEqual([
      { reread: false, dismissed: false },
      // B's own re-read clears Dismiss, as every markReread does, and shows B's note; the row above
      // is the one that shows A's Dismiss never reached B.
      { reread: true, dismissed: false },
      { reread: false, dismissed: false },
      { reread: false, dismissed: false },
    ]);
  });
});

// What VideoEmbed knows of re-reads after a refused session (plan task 4.2.16; D7, D12 and D16),
// for the mock's P7, "This lesson was updated.". Jest runs in node, with no DOM, so useState and
// useCallback are stand-ins that keep each state and callback between renders by its place in the
// hook order, as React keeps them, and a test calls the hook again after each change, as React
// renders the component again. The rest of React stays real. Like React's, the stand-in setter
// skips a value that is the same as the state by Object.is, and it counts the changes it makes, so
// a test can tell a change from a set that React would skip. Each render names the lesson
// VideoEmbed shows, since what the hook knows belongs to that lesson (task 4.2.16a), and whether
// its uploaded player shows (task 4.R-F). What VideoEmbed does with the hook is
// video-embed.test.ts's, and video-embed-reread.test.ts's with the real hook.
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

/**
 * One render, for a lesson, of a component that calls the hook: its hooks take their places from
 * the first again. The uploaded player shows only where a test says so.
 */
function render(lessonId: string | undefined, showsUploaded = false): LessonRereadHook {
  mockKept.next = 0;
  return useLessonReread(lessonId, showsUploaded);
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

  // Task 4.R-F (4.R's U1). A catalog reload, on a return to the tab after 30 s or on the
  // data-changed event (store.tsx), can take the uploaded video off the lesson before any session
  // is refused, so no markReread comes. VideoEmbed says on every render whether the uploaded player
  // shows, and the hook keeps which lesson's has shown: once that lesson shows another view, it
  // reads as re-read. The hook records it during render, as React's "storing information from
  // previous renders" does, and only when it changes: React renders again at once after each set
  // made during render, so a set on every render would never settle.
  it("uploaded, then not uploaded, gives reread without markReread", () => {
    const shown = [render(LESSON_A, true), render(LESSON_A, true)];
    const away = [render(LESSON_A, false), render(LESSON_A, false)];
    expect([...shown, ...away].map(known)).toEqual([
      { reread: false, dismissed: false },
      { reread: false, dismissed: false },
      { reread: true, dismissed: false },
      { reread: true, dismissed: false },
    ]);
    // One set, in the first render the player showed in; none of markReread's.
    expect(mockKept.set).toEqual([LESSON_A]);
  });

  // A YouTube, reading or code lesson that never had the uploaded player has nothing to say.
  it("never uploaded gives none", () => {
    expect([render(LESSON_A), render(LESSON_A)].map(known)).toEqual([
      { reread: false, dismissed: false },
      { reread: false, dismissed: false },
    ]);
    expect(mockKept.set).toEqual([]);
  });

  // What the hook keeps belongs to its lesson (task 4.2.16a): in a component kept across lessons,
  // A's uploaded player says nothing about B, and going back finds A's as it was. Without a lesson
  // id, the uploaded player records none, so nothing is said about none.
  it("another lesson id gives none", () => {
    render(LESSON_A, true);
    const other = render(LESSON_B);
    const back = render(LESSON_A);
    render(undefined, true);
    const none = render(undefined);
    expect([other, back, none].map(known)).toEqual([
      { reread: false, dismissed: false },
      { reread: true, dismissed: false },
      { reread: false, dismissed: false },
    ]);
    expect(mockKept.set).toEqual([LESSON_A]);
  });

  // One lesson's uploaded player is kept, as one lesson of each is: where a mount keeps VideoEmbed
  // across lessons, the last lesson whose player showed takes the place of the one before, so a
  // reload that takes B's video off is noted above B, and A's player, shown earlier, says nothing.
  it("another lesson's uploaded player is recorded in its place", () => {
    render(LESSON_A, true);
    render(LESSON_B, true);
    expect([render(LESSON_B), render(LESSON_A)].map(known)).toEqual([
      { reread: true, dismissed: false },
      { reread: false, dismissed: false },
    ]);
    expect(mockKept.set).toEqual([LESSON_A, LESSON_B]);
  });

  // Dismiss hides the note and leaves reread as it is, so VideoEmbed keeps its wrapper and the
  // lesson under it stays mounted: a remounted YouTube frame would come back empty.
  it("after Dismiss the wrapper stays", () => {
    render(LESSON_A, true);
    render(LESSON_A).dismiss();
    expect([render(LESSON_A), render(LESSON_A)].map(known)).toEqual([
      { reread: true, dismissed: true },
      { reread: true, dismissed: true },
    ]);
  });

  // The uploaded player showing again after a Dismiss means the lesson changed since: a reload
  // brought the video back, and a later one can take it off again. So, as markReread does, the
  // player's return clears that lesson's Dismiss, once, and the next swap shows the note again. It
  // runs while the uploaded player shows, which never has the note, so nothing flashes over it.
  it("the uploaded player again after Dismiss lets the next swap show the note", () => {
    render(LESSON_A, true);
    render(LESSON_A).dismiss();
    const dismissed = render(LESSON_A);
    render(LESSON_A, true);
    render(LESSON_A, true);
    expect([dismissed, render(LESSON_A)].map(known)).toEqual([
      { reread: true, dismissed: true },
      { reread: true, dismissed: false },
    ]);
    expect(mockKept.set).toEqual([LESSON_A, LESSON_A, null]);
  });

  // Only the lesson's own player clears its Dismiss (task 4.2.16a): in a component kept across
  // lessons, B's player leaves A's note hidden above A, which hasn't changed since.
  it("another lesson's uploaded player leaves a Dismiss as it was", () => {
    render(LESSON_A, true).markReread();
    render(LESSON_A).dismiss();
    render(LESSON_B, true);
    expect(known(render(LESSON_A))).toEqual({ reread: true, dismissed: true });
    expect(mockKept.set).toEqual([LESSON_A, LESSON_A, null, LESSON_A, LESSON_B]);
  });
});

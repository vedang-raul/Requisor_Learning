// Re-reading the lesson after a refused session (plan tasks 4.2.9 and 4.2.13, D12): the player asks
// the catalog store to reload, through the store's own event, at most once per 30 s on the
// monotonic clock (security review F2b, note 1). Node's EventTarget stands in for the window. The
// store doesn't export the event's name, so the copy is checked against store.tsx's text. Then
// whether the note "This lesson was updated." shows once the lesson is read again (task 4.2.16).
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  LESSON_DATA_CHANGED, guardedLessonReread, rereadNoteShown, type LessonReread, type LessonView, type RereadNote,
} from "@/lib/player/lesson-reread";

const ROOT = resolve(__dirname, "..", "..", "..");
const STORE_LINES: readonly string[] = readFileSync(join(ROOT, "src", "lib", "store.tsx"), "utf8").split(/\r?\n/);

/** A stand-in window, and the store's events it carries, in order. */
function storeWindow(): { readonly win: EventTarget; readonly heard: readonly string[] } {
  const win = new EventTarget();
  const heard: string[] = [];
  win.addEventListener("requisor:data-changed", (event) => heard.push(event.type));
  return { win, heard };
}

/**
 * The page's one re-read, from a fresh copy of the module, as a page load gives. Its guard lasts as
 * long as the module, so each test that uses it loads its own: in any order, none holds another back.
 */
function pageLoad(): LessonReread {
  let reread: LessonReread = () => {
    throw new Error("the module did not load");
  };
  jest.isolateModules(() => {
    ({ requestLessonReread: reread } = require("@/lib/player/lesson-reread") as typeof import("@/lib/player/lesson-reread"));
  });
  return reread;
}

describe("requestLessonReread", () => {
  it("asks the store to reload the catalog", () => {
    const requestLessonReread = pageLoad();
    const { win, heard } = storeWindow();
    expect(requestLessonReread(win, 0)).toBe(true);
    expect(heard).toEqual(["requisor:data-changed"]);
  });

  // Only the declaring lines are compared, so a failure shows them rather than the whole file.
  it("uses the store's own event name", () => {
    const declared = STORE_LINES.filter((line) => line.includes("CATALOG_CHANGED_EVENT ="));
    expect(declared).toEqual([`const CATALOG_CHANGED_EVENT = "${LESSON_DATA_CHANGED}";`]);
  });

  // The event reaches the store only because the store listens for it on the window (store.tsx:312).
  // This pins store code that is already there, so it has no RED: it passed from the first run.
  it("is heard where the store listens: on the window", () => {
    const listening = STORE_LINES.filter((line) => line.includes("addEventListener(CATALOG_CHANGED_EVENT"));
    expect(listening).toEqual([expect.stringMatching(/^\s*window\.addEventListener\(CATALOG_CHANGED_EVENT, \w+\);$/)]);
  });

  // The readings are performance.now()'s, in milliseconds since the page opened.
  it("a second re-read within 30 s is skipped", () => {
    const reread = guardedLessonReread();
    const { win, heard } = storeWindow();
    expect(reread(win, 1_000)).toBe(true);
    expect(reread(win, 1_000)).toBe(false);
    expect(reread(win, 30_999)).toBe(false);
    expect(heard).toEqual(["requisor:data-changed"]);
  });

  // The 30 s count from the last re-read sent, so a skipped one doesn't push the next one back.
  it("a re-read 30 s later is sent", () => {
    const reread = guardedLessonReread();
    const { win, heard } = storeWindow();
    expect(reread(win, 1_000)).toBe(true);
    expect(reread(win, 20_000)).toBe(false);
    expect(reread(win, 31_000)).toBe(true);
    expect(reread(win, 61_000)).toBe(true);
    expect(heard).toEqual(["requisor:data-changed", "requisor:data-changed", "requisor:data-changed"]);
  });

  // performance.now() never reads NaN, but the 30 s is all that holds back the loop of 404, re-read,
  // reload and remount, so the guard fails closed: a reading that isn't a number never switches it off.
  it("a reading that isn't a number is skipped, and leaves the last one sent as it was", () => {
    const reread = guardedLessonReread();
    const { win, heard } = storeWindow();
    expect(reread(win, Number.NaN)).toBe(false);
    expect(reread(win, 1_000)).toBe(true);
    expect(reread(win, Number.NaN)).toBe(false);
    expect(reread(win, 20_000)).toBe(false);
    expect(reread(win, 31_000)).toBe(true);
    expect(heard).toEqual(["requisor:data-changed", "requisor:data-changed"]);
  });

  // A remounted container starts with an empty handled-refusal ref, so it asks again for its first
  // refusal. The module's guard is the same one for every mount: only a page load resets it.
  it("the guard is shared, so a remount can't reset it", () => {
    const requestLessonReread = pageLoad();
    const { win, heard } = storeWindow();
    expect(requestLessonReread(win, 600_000)).toBe(true);
    expect(requestLessonReread(win, 601_000)).toBe(false);
    expect(heard).toEqual(["requisor:data-changed"]);
    // A guard of its own would have sent it: the hold comes from the module's shared one.
    expect(guardedLessonReread()(win, 601_000)).toBe(true);
    expect(heard).toEqual(["requisor:data-changed", "requisor:data-changed"]);
  });
});

// Mock P7 (task 4.2.16; D7): VideoEmbed asks with the branch it renders and what useLessonReread
// knows. The note goes above a lesson that a re-read turned into a YouTube video, a reading or
// code. The placeholder's own words already say the video is gone, and the uploaded player has its
// own notes and errors (P4 a when the lesson still has its video).
describe("rereadNoteShown", () => {
  const NOTED: readonly LessonView[] = ["youtube", "reading", "code"];
  const QUIET: readonly LessonView[] = ["placeholder", "uploaded"];
  const REREAD: RereadNote = { reread: true, dismissed: false };

  it("shows the note above YouTube, reading and code after a re-read", () => {
    expect(NOTED.map((view) => rereadNoteShown(view, REREAD))).toEqual([true, true, true]);
  });

  it("never above the placeholder or the uploaded player", () => {
    expect(QUIET.map((view) => rereadNoteShown(view, REREAD))).toEqual([false, false]);
  });

  // Dismiss shows only with the note, after a re-read, so the last state can't come from the page;
  // it pins that the note waits for a re-read whatever else is set.
  it("never before a re-read or after Dismiss", () => {
    const notes: readonly RereadNote[] = [
      { reread: false, dismissed: false },
      { reread: true, dismissed: true },
      { reread: false, dismissed: true },
    ];
    const views = [...NOTED, ...QUIET];
    expect(notes.map((note) => views.map((view) => rereadNoteShown(view, note))))
      .toEqual(notes.map(() => views.map(() => false)));
  });
});

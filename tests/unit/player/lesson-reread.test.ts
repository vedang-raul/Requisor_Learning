// Re-reading the lesson after a refused session (plan task 4.2.9, D12): the player asks the catalog
// store to reload, through the store's own event. Node's EventTarget stands in for the window. The
// store doesn't export the event's name, so the copy is checked against store.tsx's text.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { LESSON_DATA_CHANGED, requestLessonReread } from "@/lib/player/lesson-reread";

const ROOT = resolve(__dirname, "..", "..", "..");
const STORE_LINES: readonly string[] = readFileSync(join(ROOT, "src", "lib", "store.tsx"), "utf8").split(/\r?\n/);

describe("requestLessonReread", () => {
  it("asks the store to reload the catalog", () => {
    const win = new EventTarget();
    const heard: string[] = [];
    win.addEventListener("requisor:data-changed", (event) => heard.push(event.type));
    requestLessonReread(win);
    expect(heard).toEqual(["requisor:data-changed"]);
  });

  // Only the declaring lines are compared, so a failure shows them rather than the whole file.
  it("uses the store's own event name", () => {
    const declared = STORE_LINES.filter((line) => line.includes("CATALOG_CHANGED_EVENT ="));
    expect(declared).toEqual([`const CATALOG_CHANGED_EVENT = "${LESSON_DATA_CHANGED}";`]);
  });

  // The event reaches the store only because the store listens for it on the window (store.tsx:311).
  // This pins store code that is already there, so it has no RED: it passed from the first run.
  it("is heard where the store listens: on the window", () => {
    const listening = STORE_LINES.filter((line) => line.includes("addEventListener(CATALOG_CHANGED_EVENT"));
    expect(listening).toEqual([expect.stringMatching(/^\s*window\.addEventListener\(CATALOG_CHANGED_EVENT, \w+\);$/)]);
  });
});

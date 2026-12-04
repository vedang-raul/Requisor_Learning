// Re-reading the lesson after the session route refused its video with a 404 (plan task 4.2.9,
// D12). Learners can't read a single lesson (fact 4), so the player asks the catalog store to read
// every course again, through the event the store already listens for on the window. The store
// reloads at once on every event (fact 17), so sending it once per refusal is the caller's job.

/**
 * The store's CATALOG_CHANGED_EVENT (src/lib/store.tsx:12), copied rather than imported: store.tsx
 * doesn't export it, and importing it would pull the store into a pure helper (D12).
 * lesson-reread.test.ts checks the copy against store.tsx's text.
 */
export const LESSON_DATA_CHANGED = "requisor:data-changed";

/** Asks the catalog store to read the courses again, so the lesson shows as it is now. */
export function requestLessonReread(win: Pick<EventTarget, "dispatchEvent">): void {
  win.dispatchEvent(new Event(LESSON_DATA_CHANGED));
}

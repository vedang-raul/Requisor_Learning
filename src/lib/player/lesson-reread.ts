// Re-reading the lesson after the session route refused its video with a 404 (plan tasks 4.2.9 and
// 4.2.13, D12). Learners can't read a single lesson (fact 4), so the player asks the catalog store
// to read every course again, through the event the store already listens for on the window. The
// store reloads at once on every event (fact 17): the player's container sends it once per refusal
// (player-effects.ts), and a guard here spaces the events at least 30 s apart, whichever mount
// sends them.

/**
 * The store's CATALOG_CHANGED_EVENT (src/lib/store.tsx:13), copied rather than imported: store.tsx
 * doesn't export it, and importing it would pull the store into a pure helper (D12).
 * lesson-reread.test.ts checks the copy against store.tsx's text.
 */
export const LESSON_DATA_CHANGED = "requisor:data-changed";

// The store's own spacing for the reloads it starts when the tab comes back (store.tsx:311).
const SPACING_MS = 30_000;

/**
 * Asks the store to reload the catalog, unless the last request went out less than 30 s before,
 * and says whether it asked. mono is the monotonic clock's reading, as performance.now() gives it.
 */
export type LessonReread = (win: Pick<EventTarget, "dispatchEvent">, mono: number) => boolean;

/**
 * A re-read with a guard of its own (security review F2b, note 1). The session route answers its
 * 404 before its rate limit, and the catalog route has none, so if the container were ever
 * remounted by each catalog reload, its handled-refusal ref would empty each time, and 404, re-read,
 * reload and remount would loop. The guard limits the catalog reloads, and only those: the container
 * still tells the page of every refusal, whatever the guard says. The session requests are limited
 * by the container never remounting on a refusal or a catalog reload: inside it the only key is the
 * boundary's mountKey (task 4.2.14's key test); its own key in VideoEmbed is the lesson id, which
 * neither changes (task 4.2.16a's key parse of video-embed.tsx); and VideoEmbed keeps one unkeyed
 * wrapper around it from the start, so a re-read changes nothing above it (task 4.2.16's
 * one-wrapper test; security review F2c part 2, note 1).
 * The 30 s count on the monotonic clock, which setting the computer's clock can't move, from the
 * last request sent.
 */
export function guardedLessonReread(): LessonReread {
  let lastSent = Number.NEGATIVE_INFINITY;
  return (win, mono) => {
    // Written so it fails closed: a reading that isn't a number is held back, and leaves lastSent as
    // it was, since nothing else holds that loop back.
    if (!(mono - lastSent >= SPACING_MS)) return false;
    lastSent = mono;
    win.dispatchEvent(new Event(LESSON_DATA_CHANGED));
    return true;
  };
}

/** The page's one re-read, at module scope: no remount of the player resets its guard, only a page load. */
export const requestLessonReread: LessonReread = guardedLessonReread();

// P7's note, "This lesson was updated." (task 4.2.16; mock P7, D7), once the lesson is read again after a
// refused session, or once a catalog reload took its uploaded video off (task 4.R-F).

/** What VideoEmbed shows for a lesson, one name for each of its branches. */
export type LessonView = "code" | "reading" | "uploaded" | "placeholder" | "youtube";

/**
 * Whether the lesson was read again after a refused session, or a catalog reload took its uploaded video
 * off (task 4.R-F), and whether its note was dismissed since.
 */
export type RereadNote = { readonly reread: boolean; readonly dismissed: boolean };

// The note goes above a lesson that the re-read, or the reload that took its uploaded video off, turned
// into a YouTube video, a reading or code (mock P7 a and b). The placeholder's own words already say the
// video is gone, and the uploaded player has its own notes and errors: P4 a shows there when the lesson
// still has its video (D12).
const NOTED_VIEWS: readonly LessonView[] = ["youtube", "reading", "code"];

/**
 * Whether the note shows above the lesson, from the branch VideoEmbed renders and what
 * useLessonReread knows: only after a re-read or a reload that took the uploaded video off, until
 * Dismiss, and only above the views named above.
 */
export function rereadNoteShown(view: LessonView, note: RereadNote): boolean {
  return note.reread && !note.dismissed && NOTED_VIEWS.includes(view);
}

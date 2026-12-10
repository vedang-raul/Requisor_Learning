"use client";

// What VideoEmbed knows of re-reads after a refused session (plan tasks 4.2.16 and 4.2.16a; D7, D12
// and D16), for the mock's P7, "This lesson was updated.", kept by lesson. UploadedVideo calls
// markReread, as its onRefused, once for each refused session while the lesson is read again;
// Dismiss calls dismiss. A catalog reload that takes the uploaded video off the lesson counts as a
// re-read too (task 4.R-F). Whether the note shows is rereadNoteShown's (lesson-reread.ts).
// Nothing here logs (D14).
import { useCallback, useState } from "react";
import type { RereadNote } from "@/lib/player/lesson-reread";

/** What the hook hands VideoEmbed: what it knows of the lesson, and the two calls that change it. */
export type LessonRereadHook = RereadNote & {
  /** Records a re-read of the lesson, which also clears an earlier Dismiss. UploadedVideo calls it as its onRefused (D12). */
  readonly markReread: () => void;
  /** Hides the lesson's note, for its Dismiss; VideoEmbed then moves focus (D16). */
  readonly dismiss: () => void;
};

/**
 * Starts with nothing to say about lessonId, the lesson VideoEmbed shows; markReread records a
 * re-read of it, and dismiss hides its note. Dismiss shows only above a YouTube, reading or code
 * lesson, and only the uploaded player can be refused, so a re-read after Dismiss means the lesson
 * changed again: markReread clears Dismiss, and the note shows again, as P5's does for each new
 * version (player-state.ts). It runs while the uploaded player shows, which never has the note, so
 * nothing flashes over the video. Each call sets fixed values, so a second call sets the very same
 * ones, and React, which compares with Object.is, skips the render: a refusal that comes again
 * changes nothing on the page (security review F2c part 2, note 1). dismiss leaves the re-read as
 * it is, so VideoEmbed keeps its wrapper and the lesson under the note stays mounted.
 *
 * The hook keeps which lesson was re-read and which lesson's note was dismissed, and compares each
 * with lessonId (task 4.2.16a, from 4.2.16's review S2). The learn page keys VideoEmbed by the
 * lesson, so there each lesson gets a fresh hook; where a mount keeps one VideoEmbed across
 * lessons, a lesson switch leaves the new lesson with nothing to say, so no lesson's note shows
 * above another, or is hidden by another's Dismiss, and going back finds the old lesson's note as
 * it was, unless another lesson was recorded meanwhile, since one lesson of each is kept. Each
 * holds a lesson id, or null for none, as at the start, and neither ever equals a missing lesson
 * id: without one there is nothing to say, and the calls record none. Both functions stay the same
 * while lessonId does, so passing them down restarts nothing; a new lesson id makes new ones, which
 * record that lesson.
 *
 * A catalog reload, on a return to the tab after 30 s or on the data-changed event (store.tsx), can
 * take the uploaded video off the lesson before any session is refused, and then no markReread
 * comes (task 4.R-F, from 4.R's U1). So VideoEmbed says on every render, in showsUploaded, whether
 * its uploaded player shows, and the hook keeps which lesson's player has shown: while that lesson
 * shows another view, reread is true, as after markReread, and Dismiss leaves it so. It is worked
 * out during render, never in an effect, which would bring VideoEmbed's wrapper a render late and
 * remount the YouTube frame's holder after the effect that fills it had run. The lesson is recorded
 * during render too, as React's "storing information from previous renders" does, and only when it
 * changes: React renders the component again at once after each set made during render, so a set
 * on every render would never settle. Like the other two, it holds a lesson id or null, and a
 * missing lesson id records none. The player showing again after its lesson's Dismiss means the
 * lesson changed since, so, as markReread does, the hook clears that Dismiss, during render and only
 * when there is one to clear, and the next swap shows the note again; nothing shows over the player.
 */
export function useLessonReread(lessonId: string | undefined, showsUploaded: boolean): LessonRereadHook {
  const [rereadOf, setRereadOf] = useState<string | null>(null);
  const [dismissedOf, setDismissedOf] = useState<string | null>(null);
  const [uploadedOf, setUploadedOf] = useState<string | null>(null);
  const uploadedNow = showsUploaded ? lessonId ?? null : null;
  if (uploadedNow !== null && uploadedNow !== uploadedOf) setUploadedOf(uploadedNow);
  // The player again after its lesson's Dismiss: the lesson changed since, so the next swap is noted.
  if (uploadedNow !== null && dismissedOf === uploadedNow) setDismissedOf(null);
  const markReread = useCallback(() => {
    setRereadOf(lessonId ?? null);
    setDismissedOf(null);
  }, [lessonId]);
  const dismiss = useCallback(() => setDismissedOf(lessonId ?? null), [lessonId]);
  // The lesson's uploaded player has shown, and another view shows now: a reload took it off.
  const leftUploaded = !showsUploaded && uploadedOf === lessonId;
  return { reread: rereadOf === lessonId || leftUploaded, dismissed: dismissedOf === lessonId, markReread, dismiss };
}

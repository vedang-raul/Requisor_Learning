// The lesson the tutor's wizard saves (plan task 3.2b1): its id, made once when the wizard opens so a
// retry or a later save updates the same lesson; the duration rule the wizard's full save shares, so the
// draft and the full save can't drift; and the draft 3.2b2's automatic save sends when a video is added
// to a lesson that doesn't exist yet. page.tsx imports it, so nothing here may need the server.
import type { Lesson } from "@/lib/types";
import { PLACEHOLDER_VIDEO } from "@/lib/utils";

/**
 * A new lesson's id: the course slug and the time, as the wizard has always made it. Only a whole,
 * non-negative time keeps the id to the course save's lesson-id rule (lowercase letters and digits
 * joined by hyphens, at most 120 characters, which an 80-character slug and Date.now() stay within).
 */
export function newLessonId(courseSlug: string, now: number): string {
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("A lesson id needs a whole, non-negative time.");
  return `${courseSlug}-${now}`;
}

/** The lesson's minutes from the wizard's duration field: the nearest minute from 1 to a day, and 20 for anything unusable, 0 included. */
export function lessonMinutes(text: string): number {
  return Math.min(1440, Math.max(1, Math.round(Number(text) || 20)));
}

/** Step 1 of the wizard, as the draft needs it. */
export type LessonDraftInput = {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly durationText: string;
  readonly section: string;
};

/**
 * The draft the automatic save sends: step 1, unpublished, with the placeholder video, and nothing
 * else, since the tutor's full save sends the rest. A blank module is left out, because the course
 * save refuses a blank section.
 */
export function draftLesson({ id, title, description, durationText, section }: LessonDraftInput): Lesson {
  const moduleName = section.trim();
  return {
    id,
    title: title.trim(),
    description: description.trim(),
    format: "video",
    youtubeId: PLACEHOLDER_VIDEO,
    durationMin: lessonMinutes(durationText),
    published: false,
    resources: [],
    keyTakeaways: [],
    ...(moduleName ? { section: moduleName } : {}),
  };
}

// The lesson the admin Courses & Lessons tab's lesson form saves (plan task F2c3-N7). The course save
// replaces every lesson row with the lessons it is sent (updateOwnedCourse in course-catalog.ts), so
// a field the form leaves out is gone. When the form rebuilt the lesson field by field, a save took
// the lesson out of its module, deleted the reading below a video for good, and published a draft or
// launched a scheduled lesson at once. So the lesson starts from the one loaded, and the form writes
// over it only what it edits, worked out as the form always has.
import type { Lesson } from "@/lib/types";
import { PLACEHOLDER_VIDEO } from "@/lib/utils";

/** The form's state when Save is pressed (LessonForm in src/app/app/admin/page.tsx). */
export type AdminLessonForm = {
  readonly title: string;
  readonly description: string;
  readonly mode: NonNullable<Lesson["format"]>;
  /** The YouTube id found in the link field; null when the field is empty or holds no id. */
  readonly videoId: string | null;
  /** The duration field as typed, in minutes. */
  readonly duration: string;
  readonly body: string;
  readonly starterCode: string;
  readonly codeLanguage: NonNullable<Lesson["language"]>;
};

/** A loaded lesson, or what a new one starts from: its id, no video yet, and no resources or takeaways. */
type Start = Pick<Lesson, "id" | "youtubeId" | "resources" | "keyTakeaways"> & Partial<Lesson>;

/**
 * The lesson to save: the loaded one with what the form edits written over it, or for a new lesson
 * (lesson null) the form's fields under newId. A field the form clears is left out, not set to
 * undefined, so the object holds just what JSON will send.
 */
export function lessonFromAdminForm(lesson: Lesson | null, form: AdminLessonForm, newId: string): Lesson {
  const start: Start = lesson ?? { id: newId, youtubeId: PLACEHOLDER_VIDEO, resources: [], keyTakeaways: [] };
  const text = form.body.trim();
  const starter = form.starterCode.trim();
  const isCode = form.mode === "code-tutorial";
  return withoutUndefined({
    ...start,
    title: form.title.trim(),
    description: form.description.trim() || "New lesson.",
    youtubeId: form.mode === "video" ? form.videoId ?? start.youtubeId : "",
    durationMin: Math.max(1, parseInt(form.duration) || 20),
    format: form.mode,
    // Every format keeps its text: the form loads a video's reading even though it can't show it, and
    // a lesson switched to video keeps its text below the video, as the tutor's editor does.
    body: text || undefined,
    // The course save takes a file only on a reading, and a reading's text replaces its file.
    bodyFileUrl: form.mode === "reading" && !text ? start.bodyFileUrl : undefined,
    starterCode: isCode && starter ? starter : undefined,
    language: isCode ? form.codeLanguage : undefined,
    // Never sent back: the server sets media on each load, and removeVideo is an order for one save.
    media: undefined,
    removeVideo: undefined,
  });
}

/** The lesson less its keys set to undefined. */
function withoutUndefined(lesson: Lesson): Lesson {
  return Object.fromEntries(Object.entries(lesson).filter(([, value]) => value !== undefined)) as Lesson;
}

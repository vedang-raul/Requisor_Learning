// The lesson lists' video rules (plan task 4.4; decision 24, the 4.0 mock's lists.html L1 and L2):
// the course page and the tutor's and admin's lesson lists show a ready uploaded video's poster as
// the lesson's picture, and stop saying the lesson has no video. A course read gives a lesson whose
// uploaded video is live the placeholder id, and media only while that video is ready
// (lesson-video-mask.ts), so these rules read media, as VideoEmbed does. Jest renders no page, so
// the rules live here, where tests can reach them.
import type { Lesson } from "@/lib/types";
import { isPlaceholder, lessonThumbnail } from "@/lib/utils";

/** What the lists' pictures and labels read of a lesson. */
export type PictureLesson = Pick<Lesson, "id" | "youtubeId" | "format" | "thumbnailUrl" | "media">;

/** A lesson's picture: the tutor's own, its uploaded video's poster, or its YouTube video's thumbnail. */
export type LessonPictureSource = { readonly kind: "own" | "poster" | "youtube"; readonly src: string };

// fields.ts's LESSON_ID, which ignores case: the poster route refuses any other id. posterPath
// (src/lib/server/media/playback-links.ts) builds this address, but its module imports node:crypto,
// which a page can't load, so this copies its rule, as src/lib/player/playback-session.ts:31-39
// copies that module's patterns. A test holds the copy to posterPath.
const LESSON_ID = /^[A-Za-z0-9-]{3,120}$/;

/** A lesson of any format but these carries a video; no format means "video". */
const isVideoLesson = (lesson: PictureLesson): boolean => lesson.format !== "reading" && lesson.format !== "code-tutorial";

/** Whether the lesson plays a ready uploaded video, as VideoEmbed decides it. Captions don't matter. */
export function playsUploadedVideo(lesson: PictureLesson): boolean {
  return isVideoLesson(lesson) && lesson.media?.status === "ready";
}

/** The poster route's address for the lesson, or null for an id the route would refuse. */
export function lessonPosterPath(lessonId: string): string | null {
  // No ?v=: the route's redirect is never cached, and course reads carry no version.
  return LESSON_ID.test(lessonId) ? `/api/media/lessons/${lessonId}/poster/` : null;
}

/** The lesson's picture, in L1's order: the tutor's own, the poster, YouTube's thumbnail, else none. */
export function lessonPicture(lesson: PictureLesson): LessonPictureSource | null {
  if (lesson.thumbnailUrl) return { kind: "own", src: lesson.thumbnailUrl };
  const poster = playsUploadedVideo(lesson) ? lessonPosterPath(lesson.id) : null;
  if (poster !== null) return { kind: "poster", src: poster };
  const youtube = lessonThumbnail(lesson);
  return youtube === null ? null : { kind: "youtube", src: youtube };
}

/**
 * Whether a video lesson still has no video: neither a YouTube video nor a ready uploaded one. A
 * first upload that is still processing counts as none, so the label stays until it is ready.
 */
export function needsVideo(lesson: PictureLesson): boolean {
  return isVideoLesson(lesson) && isPlaceholder(lesson.youtubeId) && !playsUploadedVideo(lesson);
}

/** What the admin's lesson row says after the lesson's length. */
export function adminLessonLine(lesson: PictureLesson): string {
  if (lesson.format === "code-tutorial") return "Code tutorial";
  if (lesson.format === "reading") return "Reading lesson";
  if (playsUploadedVideo(lesson)) return "Uploaded video";
  return isPlaceholder(lesson.youtubeId) ? "No video yet" : `youtu.be/${lesson.youtubeId}`;
}

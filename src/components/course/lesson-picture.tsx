"use client";

// A lesson's picture in the course page's and the tutor's and admin's lesson lists (plan task 4.4;
// the 4.0 mock's lists.html L1 and L2): the tutor's own, else a ready uploaded video's poster, else
// a YouTube video's thumbnail, else the list's own tile. Course reads can't say whether a poster
// exists, and the poster route can refuse (404, 429 past 60 a minute, 503 with videos off), so a
// poster that fails to load gives way to the tile: never an empty box. The tutor's own picture and
// YouTube's keep today's behaviour, with no handler.
import { useState, type ReactNode } from "react";
import { lessonPicture, type PictureLesson } from "@/lib/courses/lesson-list-video";

export function LessonPicture({ lesson, className, fallback, title }: {
  lesson: PictureLesson;
  className?: string;
  /** The list's own tile, shown when the lesson has no picture or its poster fails to load. */
  fallback: ReactNode;
  title?: string;
}) {
  // The failed poster's address rather than a flag, so a row React reuses for another lesson never
  // inherits the failure.
  const [failedPoster, setFailedPoster] = useState<string | null>(null);
  const picture = lessonPicture(lesson);
  if (picture === null || (picture.kind === "poster" && picture.src === failedPoster)) return <>{fallback}</>;
  const onError = picture.kind === "poster" ? () => setFailedPoster(picture.src) : undefined;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={picture.src} alt="" title={title} className={className} loading="lazy" onError={onError} />;
}

import type { Course } from "@/lib/types";

export type TutorCourseSummary = {
  course: Course;
  averageRating: number;
  ratingCount: number;
  ratingDistribution: number[] | Record<string, number>;
};

export function reconcileTutorCourses(
  courses: TutorCourseSummary[],
  selectedSlug?: string | null,
): { items: TutorCourseSummary[]; selected: Course | null } {
  return {
    items: courses,
    selected: selectedSlug ? courses.find((item) => item.course.slug === selectedSlug)?.course ?? null : null,
  };
}

export function mergeSavedTutorCourse(
  courses: TutorCourseSummary[],
  saved: Course,
): TutorCourseSummary[] {
  const existing = courses.find((item) => item.course.slug === saved.slug);
  if (!existing) {
    return [...courses, {
      course: saved,
      averageRating: 0,
      ratingCount: 0,
      ratingDistribution: {},
    }];
  }
  return courses.map((item) => item.course.slug === saved.slug ? { ...item, course: saved } : item);
}

// Whether a reload, or a course card, brings back the open course at another revision: a change made
// outside the editor, such as by the assistant, so the editor starts again from the newer course
// (plan task 3.2b1). Another course never counts, and neither does the revision this tab's own save
// just loaded. A course with no revision yet counts as revision 0, as the editor's old key read it.
export function openCourseChanged(open: Pick<Course, "slug" | "revision"> | null, reloaded: Course | null): boolean {
  return open !== null && reloaded !== null && open.slug === reloaded.slug && (open.revision ?? 0) !== (reloaded.revision ?? 0);
}
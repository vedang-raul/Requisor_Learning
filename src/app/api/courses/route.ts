import { isLessonLive } from "@/lib/utils";
import { HIDDEN_ASSIGNMENT_AI } from "@/lib/ai/assignment-ai";
import { lessonForLearner } from "@/lib/courses/assignment-brand";
import { canManageCourse, manageReach, manageSql, newCourseUniversity, reachParams, seeReach, seeSql } from "@/lib/server/course-scope";
import type { Course } from "@/lib/types";
import { db } from "@/lib/server/db";
import { NextRequest, NextResponse } from "next/server";
import { getServerSession, type Session } from "next-auth";
import { authOptions } from "@/lib/auth/auth";
import { InvalidJsonBodyError, readJsonBody, RequestBodyTooLargeError } from "@/lib/server/request-body";
import { CourseConflictError, ensureCourseCatalog, getCourses, replaceCourse, validateCourse } from "@/lib/courses/course-catalog";

const requestId = () => crypto.randomUUID();
const canManage = (role: unknown) => role === "admin" || role === "tutor";

/**
 * A course as a learner gets it, and as an admin gets a course they can't save (plan task
 * F2c3-N2):
 *   - live lessons only: a draft, or a lesson waiting for its launch, is still the tutor's
 *     (tutors edit theirs through /api/tutor/courses);
 *   - the AI switch without the tutor's guardrails, which steer every learner's brief;
 *   - no brief behind an NDA: it stays on the server, and /api/assignment/nda serves it once the
 *     learner signs;
 *   - no revision (plan task F2c3-N2r): the course PUT takes a save only with the course's
 *     revision, so this copy is never accepted as one, whatever catalog the client still holds. The
 *     store keeps its catalog when a session's access widens (a university admin made super admin),
 *     and a save of this copy would delete the lessons and briefs it leaves out.
 */
function courseForLearner(course: Course): Course {
  const { revision: _revision, ...rest } = course;
  void _revision;
  return {
    ...rest,
    lessons: course.lessons.filter((lesson) => isLessonLive(lesson))
      .map((lesson) => lessonForLearner(lesson.assignmentAi ? { ...lesson, assignmentAi: HIDDEN_ASSIGNMENT_AI } : lesson)),
  };
}

/**
 * An admin's catalog: the courses they can save come whole, the rest as a learner gets them. They
 * can save a course they manage (a super admin every course, a university admin their university's)
 * or one they own (a tutor made an admin keeps the platform courses they were given), the rule
 * updateOwnedCourse applies. The admin Content tab saves lessons from this copy, and the PUT refuses
 * every save of a trimmed copy (courseForLearner), so a course they can save must come whole. Media
 * counts the same owners as managers (media/authorization.ts).
 */
async function adminCatalog(user: Session["user"], see: [boolean, number | null]): Promise<Course[]> {
  const [courses, owned] = await Promise.all([
    getCourses(`WHERE (c.published = TRUE AND ${seeSql("c", 1, 2)}) OR ${manageSql("c", 3, 4)}`, [...see, ...reachParams(manageReach(user))]),
    db.query<{ slug: string }>("SELECT slug FROM courses WHERE owner_user_id = $1", [Number(user.id)]),
  ]);
  const mine = new Set(owned.rows.map((row) => row.slug));
  return courses.map((course) => (canManageCourse(user, course.universityId) || mine.has(course.slug) ? course : courseForLearner(course)));
}

export async function GET() {
  const id = requestId();
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    await ensureCourseCatalog();
    // Everyone sees published platform courses and their own university's; an admin also sees
    // every course they manage, drafts included. A learner, or a tutor browsing as one, gets the
    // learner's copy of each; an admin gets the courses they can save whole (adminCatalog).
    const see = reachParams(seeReach(session.user));
    const courses = session.user.role === "admin"
      ? await adminCatalog(session.user, see)
      : (await getCourses(`WHERE c.published = TRUE AND ${seeSql("c", 1, 2)}`, see)).map((course) => courseForLearner(course));
    return NextResponse.json({ courses });
  }
  catch (error) { console.error(JSON.stringify({ operation: "courses.get", requestId: id, error: error instanceof Error ? error.message : "unknown" })); return NextResponse.json({ error: "Unable to load courses." }, { status: 500 }); }
}
export async function POST(req: NextRequest) {
  const id = requestId(); const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!canManage(session.user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  try {
    const result = validateCourse(await readJsonBody(req, 256_000));
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 422 });
    await ensureCourseCatalog();
    const exists = await getCourses("WHERE c.slug = $1", [result.course.slug]);
    if (exists.length) return NextResponse.json({ error: "Course slug already exists." }, { status: 409 });
    await replaceCourse(result.course, Number(session.user.id), false, true, newCourseUniversity(session.user));
    result.course.revision = 1;
    return NextResponse.json({ course: result.course }, { status: 201 });
  } catch (error) {
    if (error instanceof CourseConflictError) return NextResponse.json({ error: error.message }, { status: 409 });
    if (error instanceof RequestBodyTooLargeError) return NextResponse.json({ error: "Request body too large." }, { status: 413 });
    if (error instanceof InvalidJsonBodyError) return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
    console.error(JSON.stringify({ operation: "courses.create", requestId: id, error: error instanceof Error ? error.message : "unknown" }));
    return NextResponse.json({ error: "Unable to create course." }, { status: 500 });
  }
}
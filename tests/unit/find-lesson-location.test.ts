// findLessonLocation tells the comments route, the assignment routes and the assistant where a
// lesson lives and whether learners can see it (plan task SW1). Every route test stubs it, so its
// statement and its mapping are pinned here: a one-token change in either (an OR for an AND, a
// dropped condition, a constant for a column) would show drafts, or other universities' lessons,
// to people the screens refuse, and no route test would notice. The database is a mock that
// records each statement and answers with the rows a test gives it.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { findLessonLocation } from "@/lib/courses/course-catalog";
import { db } from "@/lib/server/db";

const query = (db as unknown as { query: jest.Mock }).query;

/** SQL with each run of whitespace made one space, so that statements compare by their words alone. */
const squeeze = (sql: string): string => sql.replace(/\s+/g, " ").trim();

// Learners see a lesson only when its course and the lesson are both published and any scheduled
// launch has passed. The course comes from the lesson row, and the lesson from the id alone.
const VISIBLE = "(c.published AND l.published AND (l.publish_at IS NULL OR l.publish_at <= NOW())) AS visible";
const LESSON_AND_COURSE = "FROM course_lessons l JOIN courses c ON c.slug = l.course_slug";
const BY_ID = "WHERE l.id = $1";
// The whole statement, word for word: a check for fragments alone would pass a clause added beside them.
const LOCATION_READ = squeeze(`
  SELECT l.id, l.title, l.requires_submission, c.slug AS course_slug, c.title AS course_title, c.owner_user_id, c.university_id,
         ${VISIBLE}
  ${LESSON_AND_COURSE}
  ${BY_ID}`);

type LocationRow = {
  readonly id: string;
  readonly title: string;
  readonly requires_submission: boolean;
  readonly course_slug: string;
  readonly course_title: string;
  readonly owner_user_id: number | null;
  readonly university_id: number | null;
  readonly visible: boolean;
};

// The two booleans differ within each row and take both values across the two rows below, so a
// constant for either column, or the two swapped, fails.
const row = (changes: Partial<LocationRow> = {}): LocationRow => ({
  id: "acme-live", title: "Lesson one", requires_submission: false, course_slug: "acme-course", course_title: "Acme's course",
  owner_user_id: 7, university_id: 3, visible: true, ...changes,
});

/** The statements run so far, squeezed, with their parameters. */
const statements = () => query.mock.calls.map(([sql, params]) => [squeeze(String(sql)), params]);

beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue({ rows: [] });
});

it("findLessonLocation reads a lesson's course, owner, university and whether learners can see it", async () => {
  // In the database the id asked for and the id found are the same string. The row here carries
  // another, so the test can tell which of the two the lesson's id is read from.
  query.mockResolvedValueOnce({ rows: [row()] });
  expect(await findLessonLocation("asked-for-id")).toEqual({
    lessonId: "acme-live", lessonTitle: "Lesson one", requiresSubmission: false, courseSlug: "acme-course",
    courseTitle: "Acme's course", ownerUserId: 7, universityId: 3, visibleToLearners: true,
  });
  expect(statements()).toEqual([[LOCATION_READ, ["asked-for-id"]]]);

  // A draft lesson of a platform course with no owner, which asks for a submission.
  query.mockResolvedValueOnce({ rows: [row({ owner_user_id: null, university_id: null, visible: false, requires_submission: true })] });
  expect(await findLessonLocation("acme-live")).toEqual({
    lessonId: "acme-live", lessonTitle: "Lesson one", requiresSubmission: true, courseSlug: "acme-course",
    courseTitle: "Acme's course", ownerUserId: null, universityId: null, visibleToLearners: false,
  });
});

it("findLessonLocation answers null with no query for an id that isn't a lesson id", async () => {
  // Made strings, the first four would read "undefined", "null", "12345" and "acme-live", which all
  // fit a lesson id's pattern: they fail only for not being strings.
  const notLessonIds: readonly unknown[] = [undefined, null, 12345, ["acme-live"], "ab", "a".repeat(121), "acme/live", "acme live"];
  const found = await Promise.all(notLessonIds.map((id) => findLessonLocation(id)));
  expect(found).toEqual(notLessonIds.map(() => null));
  expect(query).not.toHaveBeenCalled();
});

it("findLessonLocation answers null when no lesson has the id", async () => {
  // The shortest and the longest lesson ids both reach the database, which finds nothing for them.
  const shortest = "abc";
  const longest = "a".repeat(120);
  expect(await findLessonLocation(shortest)).toBeNull();
  expect(await findLessonLocation(longest)).toBeNull();
  expect(statements()).toEqual([[LOCATION_READ, [shortest]], [LOCATION_READ, [longest]]]);
});

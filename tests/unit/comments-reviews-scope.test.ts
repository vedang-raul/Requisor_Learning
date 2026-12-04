// Comments and reviews answer only for lessons and courses the person may open (plan task SW1).
// The rule is the screens' own (src/lib/server/course-scope.ts): a live lesson of a course the
// person can see, or any lesson of a course they own or manage; a published course they can see,
// or one they own or manage; and a review only on a published course they can see. Owning counts
// only for a tutor or an admin, as on the screens. A lesson or course they may not open answers
// exactly as one that doesn't exist. The handlers are called directly with the session mocked.
// findLessonLocation is a stand-in that finds the lessons below, the database is a fake that knows
// the routes' statements word for word and answers them from the lessons and courses below, and
// the course scope is the real one.
jest.mock("next-auth", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn() } }));
jest.mock("@/lib/courses/course-catalog", () => ({
  ensureCourseCatalog: jest.fn().mockResolvedValue(undefined),
  findLessonLocation: jest.fn(),
}));
jest.mock("@/lib/courses/data", () => ({ seedCourses: [] }));
// The real limiter refuses a person's 21st comment in a minute, and these tests post more than that.
jest.mock("@/lib/server/rate-limit", () => ({
  createRateLimiter: () => ({ check: async () => ({ limited: false, retryAfterMs: 0 }) }),
  rateLimitResponse: jest.fn(),
}));
// Moderation waits for a shared AI slot, which holds a database lock; here it runs at once.
jest.mock("@/lib/ai/ai-semaphore", () => ({
  withAiConcurrency: jest.fn((run: () => Promise<unknown>) => run()),
  SemaphoreFullError: class SemaphoreFullError extends Error {},
}));

import { NextRequest } from "next/server";
import { getServerSession } from "next-auth";
import { GET as commentsGet, POST as commentsPost } from "@/app/api/comments/route";
import { GET as reviewsGet, POST as reviewsPost } from "@/app/api/reviews/route";
import { withAiConcurrency } from "@/lib/ai/ai-semaphore";
import { findLessonLocation, type LessonLocation } from "@/lib/courses/course-catalog";
import { db } from "@/lib/server/db";

const session = getServerSession as jest.Mock;
const query = (db as unknown as { query: jest.Mock }).query;
const lookUp = findLessonLocation as jest.MockedFunction<typeof findLessonLocation>;
const moderation = withAiConcurrency as unknown as jest.Mock;

type Role = "employee" | "tutor" | "admin";
type Person = {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
  readonly superAdmin: boolean;
  readonly universityId: number | null;
};
type Answer = { readonly status: number; readonly body: unknown };

// Acme (university 3) is the learner's; Globex (university 5) is another.
const ACME = 3;
const GLOBEX = 5;

const person = (id: string, name: string, role: Role, universityId: number | null, superAdmin = false): Person => ({
  id, name, email: `person${id}@example.test`, role, superAdmin, universityId,
});

const acmeLearner = person("31", "Acme's learner", "employee", ACME);
const noUniversityLearner = person("40", "A learner with no university", "employee", null);
const acmeTutor = person("7", "Acme's tutor, who owns its course", "tutor", ACME);
const otherAcmeTutor = person("8", "Another tutor at Acme", "tutor", ACME);
const acmeAdmin = person("2", "Acme's admin", "admin", ACME);
const globexAdmin = person("52", "Globex's admin", "admin", GLOBEX);
const superAdmin = person("1", "A super admin", "admin", null, true);

const lesson = (
  lessonId: string, courseSlug: string, universityId: number | null, ownerUserId: number | null, visibleToLearners: boolean,
): LessonLocation => ({
  lessonId, lessonTitle: `Lesson ${lessonId}`, requiresSubmission: false,
  courseSlug, courseTitle: `Course ${courseSlug}`, ownerUserId, universityId, visibleToLearners,
});

// What findLessonLocation finds for each id: lessons of Acme's course (owned by tutor 7), of
// Globex's (tutor 9's), of a platform course with no owner, and of the unpublished platform course
// Acme's admin owns (see COURSES). A draft and a lesson still waiting for its launch both read as
// not visible to learners, as does every lesson of an unpublished course.
const LESSONS: ReadonlyMap<string, LessonLocation> = new Map([
  ["acme-live", lesson("acme-live", "acme-course", ACME, 7, true)],
  ["acme-draft", lesson("acme-draft", "acme-course", ACME, 7, false)],
  ["acme-scheduled", lesson("acme-scheduled", "acme-course", ACME, 7, false)],
  ["globex-live", lesson("globex-live", "globex-course", GLOBEX, 9, true)],
  ["globex-draft", lesson("globex-draft", "globex-course", GLOBEX, 9, false)],
  ["platform-live", lesson("platform-live", "platform-course", null, null, true)],
  ["platform-draft", lesson("platform-draft", "platform-course", null, null, false)],
  ["admin-owned-draft", lesson("admin-owned-draft", "platform-unpublished", null, 2, false)],
]);

type CourseRow = { readonly university_id: number | null; readonly owner_user_id: number | null; readonly published: boolean };

// The courses table, as the reviews route reads it.
const COURSES: ReadonlyMap<string, CourseRow> = new Map([
  ["acme-course", { university_id: ACME, owner_user_id: 7, published: true }],
  ["acme-unpublished", { university_id: ACME, owner_user_id: 7, published: false }],
  ["globex-course", { university_id: GLOBEX, owner_user_id: 9, published: true }],
  ["platform-course", { university_id: null, owner_user_id: null, published: true }],
  // Acme's admin owns it, and can't manage a platform course, so only the owner term lets them in.
  ["platform-unpublished", { university_id: null, owner_user_id: 2, published: false }],
  ["unowned-unpublished", { university_id: null, owner_user_id: null, published: false }],
]);

const NOW = "2026-12-04T09:00:00.000Z";
const COMMENT = "How does the second step work?";
const REVIEW = "Clear and well paced.";

// Each lesson has one comment, stored under its own id, and each course one review.
const commentRow = (lessonId: string) => ({ id: 11, user_name: "Ada", body: `A question about ${lessonId}`, created_at: NOW });
const reviewRow = (slug: string) => ({
  id: 21, user_name: "Grace", course_slug: slug, rating: 4, comment: `Notes on ${slug}`, created_at: NOW, is_own: false,
});

const LESSON_NOT_FOUND: Answer = { status: 404, body: { error: "Lesson not found." } };
const COURSE_NOT_FOUND: Answer = { status: 404, body: { error: "Course not found." } };
const commentsRead = (lessonId: string): Answer => ({
  status: 200, body: { comments: [commentRow(lessonId)], total: 1, page: 1, pageSize: 20 },
});
const commentPosted = (who: Person): Answer => ({
  status: 201, body: { comment: { id: 12, user_name: who.name, body: COMMENT, created_at: NOW } },
});
const reviewsRead = (slug: string): Answer => ({ status: 200, body: { reviews: [reviewRow(slug)] } });
const reviewPosted = (who: Person, slug: string): Answer => ({
  status: 201, body: { review: { id: 22, user_name: who.name, course_slug: slug, rating: 5, comment: REVIEW, created_at: NOW } },
});

/** SQL with each run of whitespace made one space, so that statements compare by their words alone. */
const squeeze = (sql: string): string => sql.replace(/\s+/g, " ").trim();

// The routes' statements, word for word. The fake database answers only these and throws for
// anything else, so a change to which lesson or course a statement reads or writes (an OR for an
// AND, a NOT, another parameter, a clause added to a course read) fails every test that runs it.
// A fake that looked only for a fragment of each would answer the changed statement as before.
const COMMENTS_READ = squeeze(`
  SELECT id, user_name, body, created_at, COUNT(*) OVER() AS total
  FROM lesson_comments
  WHERE lesson_id = $1
  ORDER BY created_at DESC
  LIMIT $2 OFFSET $3`);
const COMMENT_INSERT = squeeze(`
  INSERT INTO lesson_comments (user_id, user_name, user_email, lesson_id, body)
  VALUES ($1, $2, $3, $4, $5)
  RETURNING id, user_name, body, created_at`);
const COURSE_READ = "SELECT university_id, owner_user_id, published FROM courses WHERE slug = $1";
const REVIEWS_READ = squeeze(`
  SELECT id, user_name, course_slug, rating, comment, created_at, (user_id = $2) AS is_own
  FROM course_reviews
  WHERE course_slug = $1
  ORDER BY created_at DESC`);
// The review insert reads the course it writes to, and only a published one the person can see.
const REVIEW_INSERT = squeeze(`
  WITH course AS (
    SELECT c.slug FROM courses c
     WHERE c.slug = $4 AND c.published AND ($7::boolean OR c.university_id IS NULL OR c.university_id = $8::int)
     FOR KEY SHARE
  )
  INSERT INTO course_reviews (user_id, user_name, user_email, course_slug, rating, comment)
  SELECT $1, $2, $3, slug, $5, $6 FROM course
  ON CONFLICT (user_id, course_slug) DO UPDATE
    SET rating = EXCLUDED.rating, comment = EXCLUDED.comment, user_name = EXCLUDED.user_name, created_at = NOW()
  RETURNING id, user_name, course_slug, rating, comment, created_at`);

// What REVIEW_INSERT's course read finds: the course named by $4, if it is published and the
// person can see it ($7 is whether they see every course, $8 their university).
function courseTakesReview(params: readonly unknown[]): boolean {
  const course = COURSES.get(String(params[3]));
  if (!course || !course.published) return false;
  return params[6] === true || course.university_id === null || course.university_id === params[7];
}

function fakeQuery(sql: string, params: readonly unknown[]): { readonly rows: readonly object[] } {
  switch (squeeze(sql)) {
    case COMMENTS_READ:
      return { rows: LESSONS.has(String(params[0])) ? [{ ...commentRow(String(params[0])), total: "1" }] : [] };
    case COMMENT_INSERT:
      return { rows: [{ id: 12, user_name: params[1], body: params[4], created_at: NOW }] };
    case COURSE_READ: {
      const course = COURSES.get(String(params[0]));
      return { rows: course ? [course] : [] };
    }
    case REVIEWS_READ:
      return { rows: COURSES.has(String(params[0])) ? [reviewRow(String(params[0]))] : [] };
    case REVIEW_INSERT:
      return {
        rows: courseTakesReview(params)
          ? [{ id: 22, user_name: params[1], course_slug: params[3], rating: params[4], comment: params[5], created_at: NOW }]
          : [],
      };
    default:
      throw new Error(`the fake database doesn't know this query: ${squeeze(sql)}`);
  }
}

const answer = async (response: Response): Promise<Answer> => ({ status: response.status, body: await response.json() });

const postRequest = (url: string, body: unknown): NextRequest =>
  new NextRequest(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

type Ask = (who: Person, target: string) => Promise<Answer>;

const readComments: Ask = async (who, lessonId) => {
  session.mockResolvedValue({ user: who });
  return answer(await commentsGet(new NextRequest(`http://localhost/api/comments?lessonId=${encodeURIComponent(lessonId)}`)));
};

const postComment: Ask = async (who, lessonId) => {
  session.mockResolvedValue({ user: who });
  return answer(await commentsPost(postRequest("http://localhost/api/comments", { lessonId, body: COMMENT })));
};

const readReviews: Ask = async (who, courseSlug) => {
  session.mockResolvedValue({ user: who });
  return answer(await reviewsGet(new NextRequest(`http://localhost/api/reviews?courseSlug=${encodeURIComponent(courseSlug)}`)));
};

const postReview: Ask = async (who, courseSlug) => {
  session.mockResolvedValue({ user: who });
  return answer(await reviewsPost(postRequest("http://localhost/api/reviews", { courseSlug, rating: 5, comment: REVIEW })));
};

/** Asks for every target as every person, and compares all the answers at once, keyed "who / what", so a failure names both. */
async function expectAnswers(
  ask: Ask, people: readonly Person[], targets: readonly string[], expected: (target: string, who: Person) => Answer,
): Promise<void> {
  const got: Record<string, Answer> = {};
  const want: Record<string, Answer> = {};
  for (const target of targets) {
    for (const who of people) {
      got[`${who.name} / ${target}`] = await ask(who, target);
      want[`${who.name} / ${target}`] = expected(target, who);
    }
  }
  expect(got).toEqual(want);
}

/** The parameters of every query whose SQL holds the fragment, in order. */
const paramsOf = (fragment: string): (readonly unknown[])[] =>
  query.mock.calls.filter(([sql]) => String(sql).includes(fragment)).map(([, params]) => params as readonly unknown[]);
const commentReads = () => paramsOf("FROM lesson_comments").map((params) => params[0]);
const commentInserts = () => paramsOf("INSERT INTO lesson_comments").map((params) => params[3]);
const reviewReads = () => paramsOf("FROM course_reviews").map((params) => params[0]);
/** Every query so far as [its squeezed SQL, its parameters], in order. */
const statements = () => query.mock.calls.map(([sql, params]) => [squeeze(String(sql)), params]);

const lessonNamed = (lessonId: string): LessonLocation => {
  const found = LESSONS.get(lessonId);
  if (!found) throw new Error(`no lesson ${lessonId} among the fixtures`);
  return found;
};

// Moderation calls xAI only when a key is set, so a fake key makes the call happen and the fetch
// stand-in answers it: nothing leaves the machine.
const xai = jest.spyOn(globalThis, "fetch");
const previousKey = process.env.XAI_API_KEY;

beforeAll(() => {
  process.env.XAI_API_KEY = "unit-test-only";
});

afterAll(() => {
  if (previousKey === undefined) delete process.env.XAI_API_KEY;
  else process.env.XAI_API_KEY = previousKey;
  xai.mockRestore();
});

beforeEach(() => {
  jest.clearAllMocks();
  query.mockImplementation(async (sql: string, params?: readonly unknown[]) => fakeQuery(sql, params ?? []));
  lookUp.mockImplementation(async (lessonId) => (typeof lessonId === "string" ? LESSONS.get(lessonId) ?? null : null));
  xai.mockImplementation(async () => Response.json({ choices: [{ message: { content: '{"relevant":true}' } }] }));
});

describe("lesson comments", () => {
  it("a learner can't read the comments of another university's lesson", async () => {
    expect(await readComments(acmeLearner, "globex-live")).toEqual(LESSON_NOT_FOUND);
    expect(commentReads()).toEqual([]);
  });

  it("nobody can read the comments of a draft or scheduled lesson but its owner and managers", async () => {
    const hidden = ["acme-draft", "acme-scheduled"];
    await expectAnswers(readComments, [acmeLearner, otherAcmeTutor, globexAdmin, noUniversityLearner], hidden, () => LESSON_NOT_FOUND);
    expect(commentReads()).toEqual([]);
    await expectAnswers(readComments, [acmeTutor, acmeAdmin, superAdmin], hidden, commentsRead);
  });

  // In the database the id asked for and the id found are the same string. The stand-in hands the
  // lesson back for another id, so the test can tell which of the two the route reads with.
  it("a learner reads the comments of a lesson they can open, by the lesson's own id", async () => {
    lookUp.mockResolvedValueOnce(lessonNamed("acme-live"));
    expect(await readComments(acmeLearner, "asked-for-id")).toEqual(commentsRead("acme-live"));
    expect(lookUp).toHaveBeenCalledWith("asked-for-id");
    expect(commentReads()).toEqual(["acme-live"]);
  });

  it("a tutor reads the comments of their own draft lesson", async () => {
    expect(await readComments(acmeTutor, "acme-draft")).toEqual(commentsRead("acme-draft"));
    // Their own: a tutor at the same university who doesn't own the course gets nothing.
    expect(await readComments(otherAcmeTutor, "acme-draft")).toEqual(LESSON_NOT_FOUND);
  });

  // Owning counts for an admin as for a tutor: a tutor made a university admin keeps the platform
  // courses they were given. No university admin manages a platform course, so only the owner term
  // lets Acme's admin in, and another admin, or a tutor who owns another course, stays out.
  it("an admin reads and posts comments on a draft lesson of a platform course they own", async () => {
    expect(await readComments(acmeAdmin, "admin-owned-draft")).toEqual(commentsRead("admin-owned-draft"));
    expect(await postComment(acmeAdmin, "admin-owned-draft")).toEqual(commentPosted(acmeAdmin));
    await expectAnswers(readComments, [acmeLearner, acmeTutor, globexAdmin], ["admin-owned-draft"], () => LESSON_NOT_FOUND);
    await expectAnswers(postComment, [acmeLearner, acmeTutor, globexAdmin], ["admin-owned-draft"], () => LESSON_NOT_FOUND);
    expect(commentReads()).toEqual(["admin-owned-draft"]);
    expect(moderation).toHaveBeenCalledTimes(1);
    expect(commentInserts()).toEqual(["admin-owned-draft"]);
  });

  it("a university admin reads their university's draft lesson comments, and a super admin any", async () => {
    expect(await readComments(acmeAdmin, "acme-draft")).toEqual(commentsRead("acme-draft"));
    await expectAnswers(readComments, [superAdmin], ["acme-draft", "globex-draft", "platform-draft"], commentsRead);
    // Their university's: not Globex's drafts, nor a platform course's.
    await expectAnswers(readComments, [acmeAdmin], ["globex-draft", "platform-draft"], () => LESSON_NOT_FOUND);
  });

  it("nobody can post a comment on a lesson they can't open or a lesson id with no lesson", async () => {
    await expectAnswers(postComment, [acmeLearner, noUniversityLearner], ["globex-live", "acme-draft", "no-such-lesson"], () => LESSON_NOT_FOUND);
    expect(moderation).not.toHaveBeenCalled();
    expect(xai).not.toHaveBeenCalled();
    expect(commentInserts()).toEqual([]);
  });

  // As above, the stand-in finds the lesson for another id, to show which id the insert carries.
  it("a learner posts a comment on a lesson they can open, under the lesson's own id", async () => {
    lookUp.mockResolvedValueOnce(lessonNamed("acme-live"));
    expect(await postComment(acmeLearner, "asked-for-id")).toEqual(commentPosted(acmeLearner));
    expect(lookUp).toHaveBeenCalledWith("asked-for-id");
    expect(moderation).toHaveBeenCalledTimes(1);
    expect(xai).toHaveBeenCalledTimes(1);
    expect(commentInserts()).toEqual(["acme-live"]);
  });

  // Posting follows the same rule as reading, so a draft takes its owner's and managers' comments.
  it("the owner and managers post comments on a draft lesson, and nobody else does", async () => {
    await expectAnswers(postComment, [acmeTutor, acmeAdmin, superAdmin], ["acme-draft"], (_lessonId, who) => commentPosted(who));
    await expectAnswers(postComment, [otherAcmeTutor, globexAdmin], ["acme-draft"], () => LESSON_NOT_FOUND);
    expect(moderation).toHaveBeenCalledTimes(3);
    expect(commentInserts()).toEqual(["acme-draft", "acme-draft", "acme-draft"]);
  });
});

describe("course reviews", () => {
  it("a learner can't read or post the reviews of another university's course", async () => {
    expect(await readReviews(acmeLearner, "globex-course")).toEqual(COURSE_NOT_FOUND);
    expect(reviewReads()).toEqual([]);
    expect(await postReview(acmeLearner, "globex-course")).toEqual(COURSE_NOT_FOUND);
  });

  it("an unpublished course shows learners no reviews and takes none", async () => {
    await expectAnswers(readReviews, [acmeLearner], ["acme-unpublished"], () => COURSE_NOT_FOUND);
    await expectAnswers(readReviews, [noUniversityLearner], ["unowned-unpublished"], () => COURSE_NOT_FOUND);
    expect(reviewReads()).toEqual([]);
    await expectAnswers(postReview, [acmeLearner], ["acme-unpublished"], () => COURSE_NOT_FOUND);
    await expectAnswers(postReview, [noUniversityLearner], ["unowned-unpublished"], () => COURSE_NOT_FOUND);
  });

  it("a learner reads and posts reviews of a published course they can see", async () => {
    expect(await readReviews(acmeLearner, "acme-course")).toEqual(reviewsRead("acme-course"));
    // The course is read first, and its reviews only once the learner may see it.
    expect(statements()).toEqual([[COURSE_READ, ["acme-course"]], [REVIEWS_READ, ["acme-course", "31"]]]);

    query.mockClear();
    expect(await postReview(acmeLearner, "acme-course")).toEqual(reviewPosted(acmeLearner, "acme-course"));
    // One statement reads the course, with both conditions, and writes the review, with the
    // learner's reach after the review's own values.
    expect(statements()).toEqual([
      [REVIEW_INSERT, ["31", "Acme's learner", "person31@example.test", "acme-course", 5, REVIEW, false, ACME]],
    ]);
  });

  it("the owner and managers of an unpublished course read its reviews, but nobody posts one", async () => {
    await expectAnswers(readReviews, [acmeAdmin, superAdmin], ["acme-unpublished"], reviewsRead);
    await expectAnswers(readReviews, [acmeAdmin], ["platform-unpublished"], reviewsRead);
    await expectAnswers(readReviews, [globexAdmin], ["acme-unpublished"], () => COURSE_NOT_FOUND);
    await expectAnswers(postReview, [acmeAdmin, superAdmin], ["acme-unpublished"], () => COURSE_NOT_FOUND);
    await expectAnswers(postReview, [acmeAdmin], ["platform-unpublished"], () => COURSE_NOT_FOUND);
  });

  it("a super admin reads and posts the reviews of any university's published course", async () => {
    await expectAnswers(readReviews, [superAdmin], ["acme-course", "globex-course"], reviewsRead);
    await expectAnswers(postReview, [superAdmin], ["acme-course", "globex-course"], (slug, who) => reviewPosted(who, slug));
    expect(paramsOf("INSERT INTO course_reviews").map((params) => params.slice(6))).toEqual([[true, null], [true, null]]);
  });
});

describe("both routes", () => {
  it("a hidden lesson or course answers exactly like a missing one", async () => {
    const missingLessonRead = await readComments(acmeLearner, "no-such-lesson");
    expect(missingLessonRead).toEqual(LESSON_NOT_FOUND);
    expect(await readComments(acmeLearner, "globex-live")).toEqual(missingLessonRead);
    expect(await readComments(acmeLearner, "acme-draft")).toEqual(missingLessonRead);

    const missingLessonPost = await postComment(acmeLearner, "no-such-lesson");
    expect(missingLessonPost).toEqual(LESSON_NOT_FOUND);
    expect(await postComment(acmeLearner, "globex-live")).toEqual(missingLessonPost);
    expect(await postComment(acmeLearner, "acme-draft")).toEqual(missingLessonPost);

    const missingCourseRead = await readReviews(acmeLearner, "no-such-course");
    expect(missingCourseRead).toEqual(COURSE_NOT_FOUND);
    expect(await readReviews(acmeLearner, "globex-course")).toEqual(missingCourseRead);
    expect(await readReviews(acmeLearner, "acme-unpublished")).toEqual(missingCourseRead);

    const missingCoursePost = await postReview(acmeLearner, "no-such-course");
    expect(missingCoursePost).toEqual(COURSE_NOT_FOUND);
    expect(await postReview(acmeLearner, "globex-course")).toEqual(missingCoursePost);
    expect(await postReview(acmeLearner, "acme-unpublished")).toEqual(missingCoursePost);

    // Nothing behind the check ran for any of them.
    expect(commentReads()).toEqual([]);
    expect(commentInserts()).toEqual([]);
    expect(reviewReads()).toEqual([]);
    expect(moderation).not.toHaveBeenCalled();
  });

  it("a person with no university sees only platform courses' comments and reviews", async () => {
    await expectAnswers(readComments, [noUniversityLearner], ["platform-live"], commentsRead);
    await expectAnswers(readComments, [noUniversityLearner], ["acme-live", "globex-live"], () => LESSON_NOT_FOUND);
    await expectAnswers(postComment, [noUniversityLearner], ["platform-live"], (_lessonId, who) => commentPosted(who));
    await expectAnswers(postComment, [noUniversityLearner], ["acme-live"], () => LESSON_NOT_FOUND);
    await expectAnswers(readReviews, [noUniversityLearner], ["platform-course"], reviewsRead);
    await expectAnswers(readReviews, [noUniversityLearner], ["acme-course", "globex-course"], () => COURSE_NOT_FOUND);
    await expectAnswers(postReview, [noUniversityLearner], ["platform-course"], (slug, who) => reviewPosted(who, slug));
    await expectAnswers(postReview, [noUniversityLearner], ["acme-course"], () => COURSE_NOT_FOUND);
  });

  // Each rule's first term is everyone's, not only learners'. None of these people owns or manages
  // the course they open: a tutor manages nothing, and no university admin manages a platform course.
  it("tutors and admins open live lessons and published courses they can see, as learners do", async () => {
    await expectAnswers(readComments, [otherAcmeTutor], ["acme-live", "platform-live"], commentsRead);
    await expectAnswers(readComments, [acmeAdmin, globexAdmin], ["platform-live"], commentsRead);
    await expectAnswers(postComment, [otherAcmeTutor], ["acme-live"], (_lessonId, who) => commentPosted(who));
    await expectAnswers(postComment, [globexAdmin], ["platform-live"], (_lessonId, who) => commentPosted(who));
    await expectAnswers(readReviews, [acmeAdmin, globexAdmin], ["platform-course"], reviewsRead);
    await expectAnswers(postReview, [acmeAdmin], ["platform-course"], (slug, who) => reviewPosted(who, slug));
  });

  // The session's id is a string. Read as a number it must be a positive whole number to own
  // anything: a reading that fell back to null would otherwise match every course with no owner,
  // and one that kept the leading digits ("7abc", "7.5") would match tutor 7's courses. They are
  // admins because only a tutor's or an admin's id is read, and reviews refuse tutors; Globex's,
  // because a Globex admin manages neither a platform course nor Acme's, so only the owner term
  // could let them in.
  it("a session id that is not a positive whole number owns nothing, not even a course with no owner", async () => {
    const odd = ["abc", "7abc", "0", "-7", "7.5", "9007199254740993"].map((id) => person(id, `A session whose id is ${id}`, "admin", GLOBEX));
    await expectAnswers(readComments, odd, ["platform-draft", "acme-draft"], () => LESSON_NOT_FOUND);
    await expectAnswers(readReviews, odd, ["unowned-unpublished", "acme-unpublished"], () => COURSE_NOT_FOUND);
  });

  // People > Remove makes a tutor an employee with no university, but leaves them their courses'
  // owner: only the super admin's tutor assignment changes that. Every screen refuses them as owner,
  // so these routes do too.
  it("a tutor removed from their university gets no comments or reviews of the courses they still own", async () => {
    const removedTutor = person("7", "A tutor removed from Acme, still its course's owner", "employee", null);
    await expectAnswers(readComments, [removedTutor], ["acme-live", "acme-draft"], () => LESSON_NOT_FOUND);
    expect(await postComment(removedTutor, "acme-live")).toEqual(LESSON_NOT_FOUND);
    expect(moderation).not.toHaveBeenCalled();
    expect(xai).not.toHaveBeenCalled();
    expect(commentReads()).toEqual([]);
    expect(commentInserts()).toEqual([]);
    // With no university they can't see a university course, published or not.
    await expectAnswers(readReviews, [removedTutor], ["acme-unpublished", "acme-course"], () => COURSE_NOT_FOUND);
    expect(reviewReads()).toEqual([]);
  });

  // A university admin can also set a tutor back to employee and keep them in the university; they
  // too stay their courses' owner. Acme's learner is asked beside them, for the same answers.
  it("an employee who owns a course gets only what a learner of their university gets", async () => {
    const employeeOwner = person("7", "An employee at Acme, still its course's owner", "employee", ACME);
    await expectAnswers(readComments, [employeeOwner, acmeLearner], ["acme-live"], commentsRead);
    await expectAnswers(readComments, [employeeOwner, acmeLearner], ["acme-draft"], () => LESSON_NOT_FOUND);
    await expectAnswers(readReviews, [employeeOwner, acmeLearner], ["acme-unpublished"], () => COURSE_NOT_FOUND);
  });

  // Unchanged by SW1, and so passing before it too: the lookup comes after these checks.
  it("keeps the session, role and input checks ahead of the lookup", async () => {
    session.mockResolvedValue(null);
    expect((await commentsGet(new NextRequest("http://localhost/api/comments?lessonId=acme-live"))).status).toBe(401);
    session.mockResolvedValue({ user: acmeLearner });
    expect((await commentsGet(new NextRequest("http://localhost/api/comments"))).status).toBe(400);
    expect((await commentsPost(postRequest("http://localhost/api/comments", { lessonId: "globex-live", body: "  " }))).status).toBe(400);
    expect((await commentsPost(postRequest("http://localhost/api/comments", { lessonId: "globex-live", body: "x".repeat(2001) }))).status).toBe(422);
    session.mockResolvedValue({ user: acmeTutor });
    expect((await reviewsGet(new NextRequest("http://localhost/api/reviews?courseSlug=acme-course"))).status).toBe(403);
    // A valid review of a published course of the tutor's own university: only the role refuses it.
    expect((await reviewsPost(postRequest("http://localhost/api/reviews", { courseSlug: "acme-course", rating: 5, comment: REVIEW }))).status).toBe(403);
    session.mockResolvedValue({ user: acmeLearner });
    expect((await reviewsGet(new NextRequest("http://localhost/api/reviews"))).status).toBe(400);
    expect((await reviewsPost(postRequest("http://localhost/api/reviews", { courseSlug: "globex-course", rating: 9 }))).status).toBe(400);
    expect(lookUp).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });
});

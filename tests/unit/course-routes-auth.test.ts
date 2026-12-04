// Who may load which courses through the course routes, and what GET /api/courses sends each person
// (plan tasks F2c3-N2 and F2c3-N2r): a learner's copy of every course, except the courses an admin
// manages or owns, which they get whole; a learner's copy carries no revision, so the course PUT
// refuses a save built from it. The handlers are called directly, with the session and the reads
// mocked; the PUT checks the save with the real validateCourse.
jest.mock("next-auth", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn() } }));
jest.mock("@/lib/courses/course-catalog", () => ({
  ensureCourseCatalog: jest.fn().mockResolvedValue(undefined),
  getCourses: jest.fn(),
  validateCourse: jest.requireActual<typeof import("@/lib/courses/course-catalog")>("@/lib/courses/course-catalog").validateCourse,
  updateOwnedCourse: jest.fn(),
}));

import { GET as catalogGet } from "@/app/api/courses/route";
import { PUT as coursePut } from "@/app/api/courses/[slug]/route";
import { GET as tutorGet } from "@/app/api/tutor/courses/route";
import { NextRequest } from "next/server";
import { getServerSession } from "next-auth";
import { db } from "@/lib/server/db";
import { getCourses, updateOwnedCourse } from "@/lib/courses/course-catalog";
import type { AssignmentBrand } from "@/lib/courses/assignment-brand";
import type { Course, Lesson } from "@/lib/types";

const session = getServerSession as jest.Mock;
const query = (db as unknown as { query: jest.Mock }).query;
const mockGetCourses = getCourses as jest.Mock;
const mockUpdateOwnedCourse = updateOwnedCourse as jest.Mock;

describe("course route authorization and ownership isolation", () => {
  // An admin's catalog also asks which courses they own: none, unless a test says otherwise.
  beforeEach(() => { jest.clearAllMocks(); query.mockResolvedValue({ rows: [] }); });

  it("does not disclose the catalog without a session", async () => {
    session.mockResolvedValue(null);
    const response = await catalogGet();
    expect(response.status).toBe(401);
    expect(mockGetCourses).not.toHaveBeenCalled();
  });

  it("hides draft courses and other universities' courses from the learner catalog", async () => {
    session.mockResolvedValue({ user: { id: "8", role: "employee", universityId: 4 } });
    mockGetCourses.mockResolvedValue([]);
    const response = await catalogGet();
    expect(response.status).toBe(200);
    const [where, params] = mockGetCourses.mock.calls[0];
    expect(where).toMatch(/^WHERE c\.published = TRUE AND /);
    expect(where).toContain("c.university_id IS NULL OR c.university_id = $2::int");
    expect(params).toEqual([false, 4]);
  });

  it("lets a university admin load their own university's drafts, and a super admin every course", async () => {
    session.mockResolvedValue({ user: { id: "1", role: "admin", superAdmin: false, universityId: 4 } });
    mockGetCourses.mockResolvedValue([]);
    expect((await catalogGet()).status).toBe(200);
    expect(mockGetCourses.mock.calls[0][0]).toContain("c.university_id = $4::int");
    expect(mockGetCourses.mock.calls[0][1]).toEqual([false, 4, false, 4]);

    mockGetCourses.mockClear();
    session.mockResolvedValue({ user: { id: "2", role: "admin", superAdmin: true, universityId: null } });
    expect((await catalogGet()).status).toBe(200);
    expect(mockGetCourses.mock.calls[0][1]).toEqual([true, null, true, null]);
  });

  it("scopes tutor summary queries to their owner id and returns full course contract", async () => {
    session.mockResolvedValue({ user: { id: "7", role: "tutor" } });
    const course = { slug: "owned-course", title: "Owned", lessons: [] };
    mockGetCourses.mockResolvedValue([course]);
    query.mockResolvedValue({ rows: [{
      course_slug: "owned-course", average_rating: "4.5", review_count: "2",
      one_star: "0", two_star: "0", three_star: "0", four_star: "1", five_star: "1",
    }] });
    const response = await tutorGet();
    expect(response.status).toBe(200);
    // A tutor reaches only their own courses: the university part is switched off for them.
    expect(mockGetCourses.mock.calls[0][0]).toMatch(/^WHERE c\.owner_user_id=\$1 OR /);
    expect(mockGetCourses.mock.calls[0][1]).toEqual([7, false, null]);
    expect(query.mock.calls[0][1]).toEqual([7, false, null]);
    await expect(response.json()).resolves.toEqual({
      courses: [{ course, averageRating: 4.5, ratingCount: 2, ratingDistribution: { 1: 0, 2: 0, 3: 0, 4: 1, 5: 1 } }],
    });
  });

  it("rejects employee access to tutor-only summaries before database work", async () => {
    session.mockResolvedValue({ user: { id: "7", role: "employee" } });
    const response = await tutorGet();
    expect(response.status).toBe(403);
    expect(query).not.toHaveBeenCalled();
  });
});

// One lesson of each kind a learner's copy trims, and that copy written out by hand rather than
// built with the route's own helpers, so a change to the trimming shows here too.
const GUARDRAILS = "One page on the learner's own team, with no real names in it.";
const BRIEF = "Forecast next quarter's sales from the figures Acme attached.";
// Far ahead, so the lesson is still waiting for its launch whenever the tests run.
const LAUNCH = "2999-01-01T09:00:00.000Z";

const lesson = (id: string, extra: Partial<Lesson> = {}): Lesson => ({
  id, title: `Lesson ${id}`, description: "", youtubeId: "REPLACE_ME", durationMin: 5,
  resources: [], keyTakeaways: [], format: "video", requiresSubmission: false, ...extra,
});

const ndaBrand = (): AssignmentBrand => ({
  name: "Acme", links: [], nda: { text: "Everything Acme shares in this assignment stays confidential, during the course and after it." },
});

/** A course's lessons as the course read returns them: live, draft, scheduled, AI-written, NDA-held, and both. */
const wholeLessons = (): Lesson[] => [
  lesson("live"),
  lesson("draft", { published: false }),
  lesson("scheduled", { publishAt: LAUNCH }),
  lesson("ai", { assignmentAi: { guardrails: GUARDRAILS, use: ["background", "goal"] } }),
  lesson("nda", { assignment: BRIEF, assignmentBrand: ndaBrand() }),
  // Both trims on one lesson, so neither trim can depend on the other: a tutor may keep a brief
  // beside the AI switch (the original the AI personalizes) and put it behind an NDA.
  lesson("ai-nda", { assignment: BRIEF, assignmentAi: { guardrails: GUARDRAILS, use: ["background", "goal"] }, assignmentBrand: ndaBrand() }),
];

/** The same lessons as a learner gets them: live ones only, the AI switch without its guardrails, the NDA without the brief. */
const learnerLessons = (): Lesson[] => [
  lesson("live"),
  lesson("ai", { assignmentAi: { guardrails: "", use: [] } }),
  lesson("nda", { assignmentBrand: ndaBrand() }),
  lesson("ai-nda", { assignmentAi: { guardrails: "", use: [] }, assignmentBrand: ndaBrand() }),
];

// New objects on every call, so a route that changed the courses it was given could not change
// the expected value along with them.
const course = (slug: string, universityId: number | null, lessons: Lesson[], published = true): Course => ({
  slug, title: `Course ${slug}`, tagline: "", category: "data", level: "Beginner", tags: [], cover: "",
  addedAt: "2026-12-01", revision: 1, tutorName: null, published, universityId, lessons,
});

/** A course as a learner gets it: the learner's lessons, and no revision, so it can't be sent back as a save. */
const learnerCourse = (slug: string, universityId: number | null): Course => {
  const { revision: _revision, ...copy } = course(slug, universityId, learnerLessons());
  void _revision;
  return copy;
};

const forecastingLesson = (name: string, extra: Partial<Lesson> = {}): Lesson =>
  lesson(`forecasting-${name}`, { description: "Reading last quarter's figures.", ...extra });

// A platform course the PUT would take as a save but for its revision: words where validateCourse
// wants them, lesson ids under its slug, and no AI lesson, whose blanked guardrails it refuses on
// their own. A trimmed copy leaves out the draft, the scheduled lesson and the brief, so saving that
// copy over the course would delete all three.
const forecasting = (): Course => ({
  ...course("forecasting", null, [
    forecastingLesson("live"),
    forecastingLesson("draft", { published: false }),
    forecastingLesson("scheduled", { publishAt: LAUNCH }),
    forecastingLesson("nda", { assignment: BRIEF, assignmentBrand: ndaBrand() }),
  ]),
  tagline: "Next quarter's plan, from this quarter's figures.",
  cover: "from-sky-500 to-indigo-600",
});

/** PUT /api/courses/<slug>/ with this body, as the store sends a save. */
function putCourse(slug: string, body: unknown): Promise<Response> {
  const request = new NextRequest(`https://learning.example/api/courses/${slug}/`, { method: "PUT", body: JSON.stringify(body) });
  return coursePut(request, { params: Promise.resolve({ slug }) });
}

type Who = { readonly user: { readonly id: string; readonly role: string; readonly superAdmin: boolean; readonly universityId: number | null } };
const LEARNER: Who = { user: { id: "8", role: "employee", superAdmin: false, universityId: 4 } };
const TUTOR: Who = { user: { id: "7", role: "tutor", superAdmin: false, universityId: 4 } };
const UNIVERSITY_ADMIN: Who = { user: { id: "1", role: "admin", superAdmin: false, universityId: 4 } };
const SUPER_ADMIN: Who = { user: { id: "2", role: "admin", superAdmin: true, universityId: null } };

type Catalog = { readonly courses: readonly Course[] };

/** What GET /api/courses sends this person when the course read returns these courses. */
async function catalogFor(who: Who, courses: readonly Course[]): Promise<unknown> {
  session.mockResolvedValue(who);
  mockGetCourses.mockResolvedValue(courses);
  const response = await catalogGet();
  expect(response.status).toBe(200);
  return response.json();
}

describe("what GET /api/courses sends each person", () => {
  // No owned courses, unless a test says otherwise.
  beforeEach(() => { jest.clearAllMocks(); query.mockResolvedValue({ rows: [] }); });

  // Pins the learner's copy, which an admin now also gets of a course they neither manage nor own.
  it("a learner gets live lessons only, no AI guardrails, no brief behind an unsigned NDA", async () => {
    await expect(catalogFor(LEARNER, [course("platform", null, wholeLessons())]))
      .resolves.toEqual({ courses: [learnerCourse("platform", null)] });
    // Owning a course changes nothing for a learner, so their catalog never asks.
    expect(query).not.toHaveBeenCalled();
  });

  // A tutor edits their own courses through /api/tutor/courses, so this catalog never asks which they
  // own: even a course of theirs comes as a learner gets it, with no revision, so the PUT refuses it as
  // a save if the tutor is later made an admin.
  it("a tutor gets a learner's copy of every course, even one they own", async () => {
    query.mockResolvedValue({ rows: [{ slug: "platform" }] });
    await expect(catalogFor(TUTOR, [course("platform", null, wholeLessons())]))
      .resolves.toEqual({ courses: [learnerCourse("platform", null)] });
    expect(query).not.toHaveBeenCalled();
  });

  it("a university admin gets a platform course as a learner does: live lessons only, no AI guardrails, no brief behind an unsigned NDA", async () => {
    // Another university's course too: the read never returns one to this admin, and if it did,
    // canManageCourse would still give them the learner's copy.
    const read = () => [course("platform", null, wholeLessons()), course("elsewhere", 9, wholeLessons())];
    const sent = await catalogFor(UNIVERSITY_ADMIN, read());
    // The read keeps out unpublished courses the admin doesn't manage: a learner's copy trims lessons, never a whole course.
    expect(mockGetCourses.mock.calls[0][0]).toMatch(/^WHERE \(c\.published = TRUE AND \(\$1::boolean OR c\.university_id IS NULL OR c\.university_id = \$2::int\)\) OR /);
    expect(sent).toEqual({ courses: [learnerCourse("platform", null), learnerCourse("elsewhere", 9)] });
    expect(sent).toEqual(await catalogFor(LEARNER, read()));
  });

  it("a university admin still gets their own university's courses whole, drafts included", async () => {
    // A platform course between them, so the route must decide course by course, not once for the list.
    await expect(catalogFor(UNIVERSITY_ADMIN, [course("ours", 4, wholeLessons()), course("platform", null, wholeLessons()), course("ours-draft", 4, wholeLessons(), false)]))
      .resolves.toEqual({ courses: [course("ours", 4, wholeLessons()), learnerCourse("platform", null), course("ours-draft", 4, wholeLessons(), false)] });
  });

  it("a super admin still gets every course whole", async () => {
    const every = () => [course("platform", null, wholeLessons()), course("theirs", 4, wholeLessons()), course("elsewhere-draft", 9, wholeLessons(), false)];
    await expect(catalogFor(SUPER_ADMIN, every())).resolves.toEqual({ courses: every() });
  });

  // An admin can save a course they own as well as one they manage (updateOwnedCourse), and the admin
  // Content tab saves lessons from this copy. A learner's copy has no revision, so the PUT would refuse
  // every save of it.
  it("a university admin who owns a platform course still gets it whole", async () => {
    query.mockResolvedValue({ rows: [{ slug: "owned" }] });
    await expect(catalogFor(UNIVERSITY_ADMIN, [course("owned", null, wholeLessons()), course("platform", null, wholeLessons())]))
      .resolves.toEqual({ courses: [course("owned", null, wholeLessons()), learnerCourse("platform", null)] });
    expect(query).toHaveBeenCalledWith("SELECT slug FROM courses WHERE owner_user_id = $1", [1]);
  });

  // A save must carry the course's revision (the PUT's validateCourse(..., slug, true)), so a trimmed
  // copy this route sends can't be saved over the whole course, even once the session's access widens
  // while the store still holds this catalog: a university admin made super admin, or a tutor who owns
  // a platform course made admin. The store also trims its own copy of a save answer for a non-admin
  // (syncCatalog in src/lib/store.tsx); this test covers only the copies this route sends.
  it("a trimmed copy carries no revision, so a save built from it is refused", async () => {
    const learner = await catalogFor(LEARNER, [forecasting()]) as Catalog;
    expect(learner.courses[0]).not.toHaveProperty("revision");
    const [ours, trimmed] = (await catalogFor(UNIVERSITY_ADMIN, [course("ours", 4, wholeLessons()), forecasting()]) as Catalog).courses;
    expect(ours.revision).toBe(1);
    expect(trimmed).not.toHaveProperty("revision");
    expect(trimmed.lessons).toEqual([forecastingLesson("live"), forecastingLesson("nda", { assignmentBrand: ndaBrand() })]);

    session.mockResolvedValue(SUPER_ADMIN);
    const refused = await putCourse("forecasting", trimmed);
    expect(refused.status).toBe(422);
    await expect(refused.json()).resolves.toEqual({ error: "Invalid course revision." });
    expect(mockUpdateOwnedCourse).not.toHaveBeenCalled();

    // With its revision back, the copy is a save the PUT hands to the write, as F2c3-N2's copies were:
    // the write would keep two lessons of four, and no brief.
    mockUpdateOwnedCourse.mockResolvedValueOnce("updated");
    await putCourse("forecasting", { ...trimmed, revision: 1 });
    expect(mockUpdateOwnedCourse).toHaveBeenCalledTimes(1);
    expect(mockUpdateOwnedCourse.mock.calls[0][0].lessons).toEqual(trimmed.lessons);
  });

  // Without the owner read the route can't tell which courses the admin may save, so it sends nothing
  // rather than a trimmed copy in place of a whole one.
  it("if the owner read fails, an admin gets a 500 and no courses", async () => {
    const logged = jest.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      session.mockResolvedValue(UNIVERSITY_ADMIN);
      mockGetCourses.mockResolvedValue([course("owned", null, wholeLessons())]);
      query.mockRejectedValue(new Error("connection reset"));
      const response = await catalogGet();
      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toEqual({ error: "Unable to load courses." });
    } finally {
      logged.mockRestore();
    }
  });
});

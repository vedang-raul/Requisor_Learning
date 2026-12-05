// What the assistant's lesson tools show of a course's drafts, scheduled lessons and NDA briefs (plan
// task F2c3-N3, this branch's copy of HF10). The people who can save the course (updateOwnedCourse's
// lock) get everything: its owner and the admins who manage it. This branch has no collaborators.
// Everyone else, tutors and admins included, gets what a learner gets from the same tool: live lessons
// only, and a note in place of a brief behind an NDA. getCourses is stubbed and the database answered
// by exact statement; course-scope stays real, so canManageCourse decides who manages a course, and
// each course read is compared whole with its seeSql and manageSql.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn() } }));
jest.mock("@/lib/courses/course-catalog", () => ({
  getCourses: jest.fn(),
  validateCourse: jest.fn(),
  findLessonLocation: jest.fn(),
}));

import { db } from "@/lib/server/db";
import { getCourses } from "@/lib/courses/course-catalog";
import { manageSql, seeSql } from "@/lib/server/course-scope";
import { runAssistantTool, type ToolContext } from "@/lib/assistant/assistant-tools";
import type { AssignmentBrand } from "@/lib/courses/assignment-brand";
import type { Course, Lesson } from "@/lib/types";

const query = db.query as jest.Mock;
const mockGetCourses = getCourses as jest.Mock;

// HF4's brief and launch time (course-routes-auth.test.ts).
const BRIEF = "Forecast next quarter's sales from the figures Acme attached.";
/** Every run of twelve characters in the brief: an answer that holds the brief back contains none of them. */
const BRIEF_PIECES = Array.from({ length: BRIEF.length - 11 }, (_, at) => BRIEF.slice(at, at + 12));
// Far ahead, so the lesson is still waiting for its launch whenever the tests run.
const LAUNCH = "2999-01-01T09:00:00.000Z";

const lesson = (id: string, extra: Partial<Lesson> = {}): Lesson => ({
  id, title: `Lesson ${id}`, description: "", youtubeId: "REPLACE_ME", durationMin: 5,
  resources: [], keyTakeaways: [], format: "video", requiresSubmission: false, ...extra,
});

const ndaBrand = (): AssignmentBrand => ({
  name: "Acme", links: [], nda: { text: "Everything Acme shares in this assignment stays confidential, during the course and after it." },
});

const SLUGS = ["platform", "ours", "theirs", "given"] as const;
type Slug = (typeof SLUGS)[number];
// Two platform courses and two of university 1, everyone's university but the super admin's.
const UNIVERSITY: Readonly<Record<Slug, number | null>> = { platform: null, ours: 1, theirs: 1, given: null };

const liveText = (slug: Slug) => `What everyone taking ${slug} reads.`;
const draftText = (slug: Slug) => `The ${slug} draft's own text, not yet for learners.`;
const draftAssignment = (slug: Slug) => `Hand in the ${slug} draft's exercise.`;
const NDA_TEXT = "Read the sponsor's brief below.";
// The live lesson's assignment: sponsored too, but with no NDA, so everyone who opens the lesson reads it.
const OPEN_BRIEF = "Chart the results Acme has already made public.";
// A saved transcript for each draft; no other lesson has one.
const TRANSCRIPTS: ReadonlyMap<string, string> = new Map(SLUGS.map((slug) => [`${slug}-draft`, `[0:05] What the ${slug} draft's video says.`]));

/**
 * A course as getCourses returns it, new on every call. It carries no ownerUserId, as this branch's
 * courses don't: who owns it comes from the owner read. The NDA lesson is a reading, because
 * get_lesson_content reads the transcript of every video lesson it returns. The live lesson's
 * assignment has the same sponsor and no NDA, so the NDA, not the sponsor, decides what is held back.
 * given is unpublished, a private draft only its owner and super admins reach, which its owner still edits.
 */
const course = (slug: Slug): Course => ({
  slug, title: `Course ${slug}`, tagline: "", category: "data", level: "Beginner", tags: [], cover: "",
  addedAt: "2026-12-01", revision: 1, tutorName: null, published: slug !== "given", universityId: UNIVERSITY[slug],
  lessons: [
    lesson(`${slug}-live`, { format: "reading", youtubeId: "", body: liveText(slug), assignment: OPEN_BRIEF, assignmentBrand: { name: "Acme", links: [] } }),
    lesson(`${slug}-draft`, { published: false, youtubeId: "dQw4w9WgXcQ", body: draftText(slug), assignment: draftAssignment(slug) }),
    lesson(`${slug}-scheduled`, { publishAt: LAUNCH }),
    lesson(`${slug}-nda`, { format: "reading", youtubeId: "", body: NDA_TEXT, assignment: BRIEF, assignmentBrand: ndaBrand() }),
  ],
});

const LEARNER: ToolContext = { userId: 4, role: "employee", superAdmin: false, universityId: 1 };
// People > Remove made this tutor an employee and left them theirs.
const REMOVED_TUTOR: ToolContext = { userId: 64, role: "employee", superAdmin: false, universityId: 1 };
// Owns and manages nothing.
const TUTOR: ToolContext = { userId: 7, role: "tutor", superAdmin: false, universityId: 1 };
const OWNER: ToolContext = { userId: 50, role: "tutor", superAdmin: false, universityId: 1 };
const UNIVERSITY_ADMIN: ToolContext = { userId: 9, role: "admin", superAdmin: false, universityId: 1 };
// A tutor made an admin, who still owns given.
const OWNING_ADMIN: ToolContext = { userId: 51, role: "admin", superAdmin: false, universityId: 1 };
const SUPER_ADMIN: ToolContext = { userId: 130, role: "admin", superAdmin: true, universityId: null };
// A learner whose session carries superAdmin. accessFor never makes one (src/lib/auth/roles.ts gives every super admin
// the admin role), and the course save refuses every role but tutor and admin, so the tools trim for them too.
const SUPER_LEARNER: ToolContext = { userId: 4, role: "employee", superAdmin: true, universityId: null };

const OWNERS: Readonly<Record<Slug, number>> = { platform: 50, ours: 50, theirs: 64, given: 51 };

// Each read answered by its exact SQL. Any other statement throws: a failed ownership read makes the
// tool answer that the lookup failed, and a failed transcript read leaves the transcript out, which the
// draft assertions catch. So a changed or unknown read fails a test instead of passing on a default
// answer. Test 3 counts find_lessons' reads, so reading once per course fails too.
const OWNER_SQL = "SELECT slug FROM courses WHERE owner_user_id = $1";
const TRANSCRIPT_SQL = "SELECT transcript, source FROM lesson_transcripts WHERE lesson_id = $1";
function fakeDb(failing?: string): void {
  query.mockImplementation(async (sql: string, params: readonly unknown[] = []) => {
    const [key] = params;
    if (sql === failing) throw new Error("connection reset");
    if (sql === OWNER_SQL) return { rows: SLUGS.filter((slug) => OWNERS[slug] === key).map((slug) => ({ slug })) };
    if (sql === TRANSCRIPT_SQL) {
      const transcript = TRANSCRIPTS.get(String(key));
      return { rows: transcript ? [{ transcript, source: "manual" }] : [] };
    }
    throw new Error(`unexpected SQL: ${sql}`);
  });
}

beforeEach(() => { jest.clearAllMocks(); fakeDb(); });

const NOT_FOUND = { error: "Lesson not found. Use find_lessons to get the lesson_id." };
const LOOKUP_FAILED = { error: "That lookup failed. Try again in a moment." };

/** What find_lessons answers this person for these words, when the course read returns these courses. */
async function search(who: ToolContext, words: string, ...slugs: Slug[]): Promise<unknown> {
  mockGetCourses.mockImplementation(async () => slugs.map(course));
  return JSON.parse((await runAssistantTool("find_lessons", JSON.stringify({ query: words }), who)).content);
}

/** What find_lessons answers this person for the query "", which every lesson matches, when the course read returns these courses. */
const find = (who: ToolContext, ...slugs: Slug[]): Promise<unknown> => search(who, "", ...slugs);

type Kind = "live" | "draft" | "scheduled" | "nda";
const EVERY: readonly Kind[] = ["live", "draft", "scheduled", "nda"];
const LIVE: readonly Kind[] = ["live", "nda"];

/** The rows find_lessons lists for these lessons of a course, a draft flagged as one and a scheduled lesson with its launch. */
const rows = (slug: Slug, kinds: readonly Kind[]) => kinds.map((kind) => ({
  lesson_id: `${slug}-${kind}`, lesson_title: `Lesson ${slug}-${kind}`, course_slug: slug, course_title: `Course ${slug}`,
  format: kind === "live" || kind === "nda" ? "reading" : "video",
  ...(kind === "draft" ? { draft: true } : {}),
  ...(kind === "scheduled" ? { scheduled_for: LAUNCH } : {}),
}));

/** What get_lesson_content answers this person for this lesson, when the course read returns the course holding it, if any. */
async function read(who: ToolContext, lessonId: string): Promise<Record<string, unknown>> {
  const holder = SLUGS.find((slug) => lessonId.startsWith(`${slug}-`));
  mockGetCourses.mockImplementation(async () => (holder ? [course(holder)] : []));
  return JSON.parse((await runAssistantTool("get_lesson_content", JSON.stringify({ lesson_id: lessonId }), who)).content);
}

/** What an answer gives of the lesson's text, its video's transcript and its assignment, and the note shown in the brief's place. */
const material = (answer: Record<string, unknown>) => ({
  lesson_text: answer.lesson_text, video_transcript: answer.video_transcript, assignment: answer.assignment, assignment_note: answer.assignment_note,
});

/** A draft as the course's editors read it: its own text, its video's transcript and its assignment. */
const wholeDraft = (slug: Slug) => ({ lesson_text: draftText(slug), video_transcript: TRANSCRIPTS.get(`${slug}-draft`), assignment: draftAssignment(slug) });
/** An NDA lesson as the course's editors read it: the whole brief, and no note in its place. */
const WHOLE_BRIEF = { lesson_text: NDA_TEXT, assignment: BRIEF };
/** An NDA lesson as everyone else reads it: no brief, and a note that it is confidential and whose it is. */
const BRIEF_HELD_BACK = { lesson_text: NDA_TEXT, assignment: null, assignment_note: expect.stringContaining("The brief is confidential (sponsored by Acme)") };

it("find_lessons: a tutor finds only the live lessons of another tutor's courses, on the platform and at their own university", async () => {
  expect(await find(TUTOR, "platform", "ours")).toEqual({ lessons: [...rows("platform", LIVE), ...rows("ours", LIVE)], total: 4 });
  // The course read tutors and admins already had (published courses they can see, or ones they own or
  // manage), compared whole: the tools now trim lessons, never which courses they read.
  expect(mockGetCourses).toHaveBeenCalledWith(`WHERE (c.published = TRUE AND ${seeSql("c", 1, 2)}) OR c.owner_user_id = $3 OR ${manageSql("c", 4, 5)}`, [false, 1, 7, false, null]);
  // Each course in the list is decided on its own: 50 owns platform, not theirs, which is 64's.
  expect(await find(OWNER, "platform", "theirs")).toEqual({ lessons: [...rows("platform", EVERY), ...rows("theirs", LIVE)], total: 6 });
  // A search by title trims the same way: only the owner finds the draft by its name.
  expect(await search(TUTOR, "draft", "platform")).toEqual({ lessons: [], total: 0 });
  expect(await search(OWNER, "draft", "platform")).toEqual({ lessons: rows("platform", ["draft"]), total: 1 });
});

it("find_lessons: a university admin finds only the live lessons of a platform course, and every lesson of their own university's course", async () => {
  expect(await find(UNIVERSITY_ADMIN, "platform", "ours")).toEqual({ lessons: [...rows("platform", LIVE), ...rows("ours", EVERY)], total: 6 });
});

it("find_lessons: the owner and a super admin still find every lesson, drafts and scheduled ones included", async () => {
  const every = { lessons: [...rows("platform", EVERY), ...rows("ours", EVERY)], total: 8 };
  expect(await find(OWNER, "platform", "ours")).toEqual(every);
  // One ownership read for the whole list of two courses, never one per course.
  expect(query).toHaveBeenCalledTimes(1);
  expect(await find(SUPER_ADMIN, "platform", "ours")).toEqual(every);
});

it("get_lesson_content: a tutor gets 'Lesson not found' for a draft or scheduled lesson of a course they don't edit, and still reads a live one", async () => {
  // The last id is in no course, so the course read returns nothing.
  for (const lessonId of ["platform-draft", "platform-scheduled", "ours-draft", "nowhere-draft"]) {
    expect({ lessonId, answer: await read(TUTOR, lessonId) }).toEqual({ lessonId, answer: NOT_FOUND });
  }
  // Owning one course doesn't open another: 50 owns platform and ours, not theirs.
  expect(await read(OWNER, "theirs-draft")).toEqual(NOT_FOUND);
  // A sponsored assignment without an NDA is held back from no one.
  expect(await read(TUTOR, "platform-live")).toMatchObject({ lesson_id: "platform-live", lesson_text: liveText("platform"), assignment: OPEN_BRIEF });
  // The course read tutors and admins already had, compared whole as in test 1.
  expect(mockGetCourses).toHaveBeenLastCalledWith(`WHERE c.slug = (SELECT course_slug FROM course_lessons WHERE id = $1) AND ((c.published = TRUE AND ${seeSql("c", 2, 3)}) OR c.owner_user_id = $4 OR ${manageSql("c", 5, 6)})`, ["platform-live", false, 1, 7, false, null]);
});

it("get_lesson_content: a university admin gets 'Lesson not found' for a draft or scheduled lesson of a platform course", async () => {
  for (const lessonId of ["platform-draft", "platform-scheduled"]) {
    expect({ lessonId, answer: await read(UNIVERSITY_ADMIN, lessonId) }).toEqual({ lessonId, answer: NOT_FOUND });
  }
});

it("get_lesson_content: a tutor and a university admin get the note, not the brief, on an NDA lesson of a course they don't edit", async () => {
  // The owner owns platform and ours, not theirs.
  const asks: readonly (readonly [ToolContext, string])[] = [[TUTOR, "platform-nda"], [TUTOR, "ours-nda"], [UNIVERSITY_ADMIN, "platform-nda"], [OWNER, "theirs-nda"]];
  for (const [who, lessonId] of asks) {
    const answer = await read(who, lessonId);
    expect({ userId: who.userId, lessonId, material: material(answer) }).toEqual({ userId: who.userId, lessonId, material: BRIEF_HELD_BACK });
    // No part of the brief in any field: not even twelve of its characters in a row.
    const leaked = BRIEF_PIECES.filter((piece) => JSON.stringify(answer).includes(piece));
    expect({ userId: who.userId, lessonId, leaked }).toEqual({ userId: who.userId, lessonId, leaked: [] });
  }
});

it("get_lesson_content: the owner, a super admin and a university admin on their own university's course still read drafts and the whole brief", async () => {
  expect(material(await read(OWNER, "platform-draft"))).toEqual(wholeDraft("platform"));
  expect(material(await read(OWNER, "platform-nda"))).toEqual(WHOLE_BRIEF);
  expect(material(await read(SUPER_ADMIN, "platform-draft"))).toEqual(wholeDraft("platform"));
  expect(material(await read(SUPER_ADMIN, "ours-nda"))).toEqual(WHOLE_BRIEF);
  expect(material(await read(UNIVERSITY_ADMIN, "ours-draft"))).toEqual(wholeDraft("ours"));
  expect(material(await read(UNIVERSITY_ADMIN, "ours-nda"))).toEqual(WHOLE_BRIEF);
  // And a lesson waiting for its launch, which learners can't open either.
  expect(await read(OWNER, "platform-scheduled")).toMatchObject({ lesson_id: "platform-scheduled" });
  expect(await read(UNIVERSITY_ADMIN, "ours-scheduled")).toMatchObject({ lesson_id: "ours-scheduled" });
});

it("a learner, even one who still owns a course, finds and reads only what learners get, and nothing is read about their courses", async () => {
  expect(await find(LEARNER, "platform", "ours")).toEqual({ lessons: [...rows("platform", LIVE), ...rows("ours", LIVE)], total: 4 });
  expect(await find(REMOVED_TUTOR, "theirs", "platform")).toEqual({ lessons: [...rows("theirs", LIVE), ...rows("platform", LIVE)], total: 4 });
  // The removed tutor asks for the brief of the course they still own.
  const ndaAsks: readonly (readonly [ToolContext, string])[] = [[LEARNER, "platform-nda"], [REMOVED_TUTOR, "theirs-nda"]];
  for (const [who, ndaLesson] of ndaAsks) {
    expect({ userId: who.userId, answer: await read(who, "theirs-draft") }).toEqual({ userId: who.userId, answer: NOT_FOUND });
    expect({ userId: who.userId, material: material(await read(who, ndaLesson)) }).toEqual({ userId: who.userId, material: BRIEF_HELD_BACK });
  }
  expect(await find(SUPER_LEARNER, "platform")).toEqual({ lessons: rows("platform", LIVE), total: 2 });
  expect(await read(SUPER_LEARNER, "platform-draft")).toEqual(NOT_FOUND);
  expect(material(await read(SUPER_LEARNER, "platform-nda"))).toEqual(BRIEF_HELD_BACK);
  expect(query).not.toHaveBeenCalled();
  // The learners' own course reads, as before and compared whole: published courses they can see, never the ones they own.
  expect(mockGetCourses).toHaveBeenCalledWith(`WHERE c.published = TRUE AND ${seeSql("c", 1, 2)}`, [false, 1]);
  expect(mockGetCourses).toHaveBeenCalledWith(`WHERE c.published = TRUE AND c.slug = (SELECT course_slug FROM course_lessons WHERE id = $1) AND ${seeSql("c", 2, 3)}`, ["platform-nda", false, 1]);
});

it("if the ownership read fails, both tools answer that the lookup failed and show nothing", async () => {
  const logged = jest.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    fakeDb(OWNER_SQL);
    expect(await find(TUTOR, "platform", "ours")).toEqual(LOOKUP_FAILED);
    expect(await read(TUTOR, "platform-nda")).toEqual(LOOKUP_FAILED);
    expect(query).toHaveBeenCalledWith(OWNER_SQL, [7]);
  } finally {
    logged.mockRestore();
  }
});

it("find_lessons and get_lesson_content: a university admin who owns a platform course still finds every lesson of it and reads its drafts and brief", async () => {
  expect(await find(OWNING_ADMIN, "given")).toEqual({ lessons: rows("given", EVERY), total: 4 });
  expect(material(await read(OWNING_ADMIN, "given-draft"))).toEqual(wholeDraft("given"));
  expect(material(await read(OWNING_ADMIN, "given-nda"))).toEqual(WHOLE_BRIEF);
  // canManageCourse is false for a university admin on a platform course, so given comes from the owner
  // read. given is unpublished, and its owner still gets every lesson of it.
  expect(query).toHaveBeenCalledWith(OWNER_SQL, [51]);
});

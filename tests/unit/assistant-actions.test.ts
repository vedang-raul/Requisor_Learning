jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn() } }));
jest.mock("@/lib/server/rate-limit", () => ({
  createRateLimiter: () => ({ check: () => ({ limited: false, retryAfterMs: 0 }) }),
  rateLimitResponse: () => new Response("rate limited", { status: 429 }),
}));
jest.mock("@/lib/ai/ai-semaphore", () => ({
  acquireAiSlot: jest.fn(async () => () => undefined),
  SemaphoreFullError: class SemaphoreFullError extends Error {},
}));
jest.mock("@/lib/courses/course-catalog", () => ({
  ensureCourseCatalog: jest.fn(async () => undefined),
  getCourses: jest.fn(async () => []),
  validateCourse: jest.fn(() => ({ ok: true })),
  findLessonLocation: jest.fn(async () => null),
}));

import { getServerSession } from "next-auth/next";
import { db } from "@/lib/server/db";
import { getCourses, validateCourse } from "@/lib/courses/course-catalog";
import { ACTION_FRAME, encodeActionFrame, splitActionFrames, type AssistantAction } from "@/lib/assistant/assistant-actions";
import { runAssistantTool, toolsForRole } from "@/lib/assistant/assistant-tools";
import { POST as chatPOST } from "@/app/api/chat/route";
import type { Course, Lesson } from "@/lib/types";

const mockedDb = db.query as jest.Mock;
const mockedGetCourses = getCourses as jest.Mock;
const tutor = { userId: 7, role: "tutor" as const };

const course: Course = {
  slug: "demo-course", title: "Demo Course", tagline: "t", category: "product", level: "Beginner", tags: [],
  cover: "c", addedAt: "2026-09-01", revision: 3, published: true,
  lessons: [{ id: "demo-course-1", title: "Intro", description: "d", youtubeId: "REPLACE_ME", durationMin: 10, resources: [], keyTakeaways: [], published: false }],
};

const outcome = async (name: string, args: unknown) => {
  const result = await runAssistantTool(name, JSON.stringify(args), tutor);
  return { ...result, data: JSON.parse(result.content) };
};

beforeEach(() => jest.clearAllMocks());

describe("action frames", () => {
  const action: AssistantAction = { kind: "open_page", id: "a1", href: "/app/tutor/", label: "Tutor Workspace" };

  it("splits complete frames out of streamed text and holds back a partial one", () => {
    const raw = `Sure.${encodeActionFrame(action)} Done.${ACTION_FRAME}{"kind":"open_pa`;
    const split = splitActionFrames(raw);
    expect(split.text).toBe("Sure. Done.");
    expect(split.actions).toEqual([action]);
    expect(split.pending.startsWith(ACTION_FRAME)).toBe(true);
  });

  it("drops malformed or unknown frames instead of showing them", () => {
    const split = splitActionFrames(`a${ACTION_FRAME}not json${ACTION_FRAME}b${ACTION_FRAME}{"kind":"delete_everything"}${ACTION_FRAME}c`);
    expect(split).toEqual({ text: "abc", actions: [], pending: "" });
  });
});

describe("assistant tools", () => {
  it("only offers learners the learner tools", () => {
    const learner = toolsForRole("employee").map((t) => t.function.name);
    expect(learner).toContain("propose_practice_assignment");
    expect(learner).not.toContain("propose_grade");
    expect(learner).not.toContain("propose_create_lesson");
  });

  it("refuses a tutor-only tool for a learner even if the model calls it", async () => {
    const result = await runAssistantTool("propose_grade", JSON.stringify({ submission_id: 1, points: 90, status: "Late" }), { userId: 3, role: "employee" });
    expect(JSON.parse(result.content).error).toMatch(/Unknown tool/);
    expect(result.action).toBeUndefined();
    expect(mockedDb).not.toHaveBeenCalled();
  });

  it("proposes a grade for the tutor's own submission, scoped by ownership in SQL", async () => {
    mockedDb.mockResolvedValueOnce({ rows: [{ student: "Demo Student", lesson: "Intro", rubric: 0 }] });
    const { action, data } = await outcome("propose_grade", { submission_id: 4, points: 85, status: "Late" });
    expect(data.status).toBe("proposed");
    expect(action).toMatchObject({ kind: "grade_submission", submissionId: 4, points: 85, status: "Late", studentName: "Demo Student" });
    expect(mockedDb.mock.calls[0][1]).toEqual([4, 7, false, null]);
  });

  it("sends rubric-graded submissions to the grader instead of proposing a flat mark", async () => {
    mockedDb.mockResolvedValueOnce({ rows: [{ student: "S", lesson: "L", rubric: 3 }] });
    const { action, data } = await outcome("propose_grade", { submission_id: 4, points: 85, status: "Late" });
    expect(action).toBeUndefined();
    expect(data.error).toMatch(/rubric/);
  });

  it("rejects invalid points and statuses without touching the database", async () => {
    expect((await outcome("propose_grade", { submission_id: 4, points: -5, status: "Late" })).data.error).toMatch(/points must be/);
    expect((await outcome("propose_grade", { submission_id: 4, points: 80, status: "Amazing" })).data.error).toMatch(/status must be/);
    expect(mockedDb).not.toHaveBeenCalled();
  });

  it("builds a validated text lesson proposal like the wizard would", async () => {
    mockedGetCourses.mockResolvedValueOnce([course]);
    const { action } = await outcome("propose_create_lesson", {
      course_slug: "demo-course", title: "Acceptance Criteria", description: "Writing testable criteria.",
      content_type: "text", text_body: "Given / When / Then…", key_takeaways: ["Keep them testable"],
      resource_links: [{ label: "Guide", url: "https://example.com" }, { label: "Bad", url: "javascript:alert(1)" }], publish: true,
    });
    expect(action?.kind).toBe("create_lesson");
    const lesson = (action as Extract<AssistantAction, { kind: "create_lesson" }>).lesson;
    expect(lesson).toMatchObject({ format: "reading", body: "Given / When / Then…", published: true, keyTakeaways: ["Keep them testable"] });
    expect(lesson.resources).toEqual([{ label: "Guide", url: "https://example.com", type: "link" }]);
    expect(lesson.id.startsWith("demo-course-")).toBe(true);
    expect(validateCourse).toHaveBeenCalledWith(expect.objectContaining({ lessons: [course.lessons[0], lesson] }), "demo-course", true);
  });

  it("won't publish a lesson with no video or text, and needs marks + due date for graded work", async () => {
    mockedGetCourses.mockResolvedValue([course]);
    expect((await outcome("propose_create_lesson", { course_slug: "demo-course", title: "T", description: "D", content_type: "none", publish: true })).data.error).toMatch(/needs a YouTube video or text/);
    expect((await outcome("propose_create_lesson", { course_slug: "demo-course", title: "T", description: "D", content_type: "none", publish: false, requires_submission: true })).data.error).toMatch(/total_marks/);
    expect((await outcome("propose_set_lesson_published", { course_slug: "demo-course", lesson_id: "demo-course-1", published: true })).data.error).toMatch(/no video or text/);
    mockedGetCourses.mockReset();
  });

  describe("a lesson whose uploaded video is live", () => {
    // As getCourses shows it: the YouTube id is masked to the placeholder and media says the video is ready.
    const uploaded = { ...course.lessons[0], media: { status: "ready" as const, hasCaptions: false } };
    const plain = { ...course.lessons[0], id: "demo-course-2", title: "Plain" };
    const withUpload: Course = { ...course, lessons: [uploaded, plain] };
    const updatedLesson = (action: unknown) => (action as Extract<AssistantAction, { kind: "update_lesson" }>).lesson;

    // A lasting value, not queued ones: clearAllMocks keeps a queue that a failing test left behind.
    beforeEach(() => mockedGetCourses.mockResolvedValue([withUpload]));
    afterEach(() => mockedGetCourses.mockImplementation(async () => []));

    it("counts as having a video when the tutor's courses are listed, as a YouTube video does", async () => {
      const youtube = { ...course.lessons[0], id: "demo-course-3", youtubeId: "dQw4w9WgXcQ" };
      mockedGetCourses.mockResolvedValue([{ ...withUpload, lessons: [uploaded, plain, youtube] }]);
      mockedDb.mockResolvedValueOnce({ rows: [{ slug: "demo-course" }] });
      const { data } = await outcome("list_my_courses", {});
      const lessons = data.courses[0].lessons as { lesson_id: string; has_video: boolean }[];
      expect(lessons.map((l) => [l.lesson_id, l.has_video])).toEqual([["demo-course-1", true], ["demo-course-2", false], ["demo-course-3", true]]);
    });

    it("can be published, while a lesson with neither a video nor text still can't", async () => {
      const { action, data } = await outcome("propose_set_lesson_published", { course_slug: "demo-course", lesson_id: "demo-course-1", published: true });
      expect(data.status).toBe("proposed");
      expect(action).toMatchObject({ kind: "set_lesson_published", lessonId: "demo-course-1", published: true });
      expect((await outcome("propose_set_lesson_published", { course_slug: "demo-course", lesson_id: "demo-course-2", published: true })).data.error).toMatch(/no video or text/);
      // The description's other content counts as before: a YouTube video, and a text lesson's text or attached
      // reading file. So does a code tutorial with its own text and starter code, whose video id a course read
      // leaves empty (whether one with neither may be published is a later decision). A text lesson with neither
      // can't, and nor can a video lesson whose only content is the reading below it: like the tutor's editor, the
      // check asks a video lesson for its video.
      const like = (id: string, fields: Partial<Lesson>): Lesson => ({ ...plain, id, ...fields });
      const others = [
        like("demo-course-3", { youtubeId: "dQw4w9WgXcQ" }),
        like("demo-course-4", { format: "reading", youtubeId: "", body: "Read this." }),
        like("demo-course-5", { format: "reading", youtubeId: "", bodyFileUrl: `/api/resources/${"a".repeat(32)}` }),
        like("demo-course-6", { format: "code-tutorial", youtubeId: "", body: "Run this.", starterCode: "print(1)", language: "python" }),
        like("demo-course-7", { format: "reading", youtubeId: "" }),
        like("demo-course-8", { body: "Notes to read after watching." }),
      ];
      mockedGetCourses.mockResolvedValue([{ ...withUpload, lessons: [uploaded, plain, ...others] }]);
      const answers = await Promise.all(others.map(async ({ id }) => {
        const answer = (await outcome("propose_set_lesson_published", { course_slug: "demo-course", lesson_id: id, published: true })).data;
        return [id, answer.status ?? answer.error];
      }));
      expect(answers).toEqual([
        ["demo-course-3", "proposed"], ["demo-course-4", "proposed"], ["demo-course-5", "proposed"], ["demo-course-6", "proposed"],
        ["demo-course-7", expect.stringMatching(/no video or text/)], ["demo-course-8", expect.stringMatching(/no video or text/)],
      ]);
    });

    // The model plans from this description before it calls the tool, so it must name what the check counts, per
    // format: a video lesson's reading below the video doesn't count (demo-course-8 above).
    it("is named in the publish tool's description, as the publish check counts it", () => {
      const tool = toolsForRole("tutor").find((t) => t.function.name === "propose_set_lesson_published");
      expect(tool?.function.description).toBe(
        "Propose publishing a lesson now, scheduling its launch for a later time (published=true plus publish_at), or moving it back to drafts. " +
        "Publishing needs content: a video lesson needs its video (YouTube, or an uploaded video once it is ready), and a text lesson needs its text or an attached reading file.");
    });

    it("is removed when a YouTube link replaces it (the save is asked for every lesson), while a text body asks nothing", async () => {
      const linked = updatedLesson((await outcome("propose_update_lesson", { course_slug: "demo-course", lesson_id: "demo-course-1", youtube_url: "https://youtu.be/dQw4w9WgXcQ" })).action);
      expect(linked).toMatchObject({ id: "demo-course-1", format: "video", youtubeId: "dQw4w9WgXcQ", removeVideo: true });
      expect(validateCourse).toHaveBeenLastCalledWith(expect.objectContaining({ lessons: [linked, plain] }), "demo-course", true);
      // A pending upload never shows in a course read, so a lesson without media is asked too.
      const plainLinked = updatedLesson((await outcome("propose_update_lesson", { course_slug: "demo-course", lesson_id: "demo-course-2", youtube_url: "dQw4w9WgXcQ" })).action);
      expect(plainLinked).toMatchObject({ id: "demo-course-2", youtubeId: "dQw4w9WgXcQ", removeVideo: true });
      // A text lesson stops being a video lesson, and the course save removes its video for that reason alone.
      const written = updatedLesson((await outcome("propose_update_lesson", { course_slug: "demo-course", lesson_id: "demo-course-1", text_body: "Read this instead." })).action);
      expect(written).toMatchObject({ id: "demo-course-1", format: "reading", youtubeId: "", body: "Read this instead." });
      expect(written).not.toHaveProperty("removeVideo");
    });
  });

  it("doesn't find courses the tutor doesn't manage", async () => {
    mockedGetCourses.mockResolvedValueOnce([]);
    const { data } = await outcome("propose_set_course_published", { course_slug: "someone-elses", published: false });
    expect(data.error).toMatch(/Course not found/);
    // A tutor reaches only courses they own: the university part is switched off for them.
    expect(mockedGetCourses.mock.calls[0][1]).toEqual(["someone-elses", 7, false, null]);
  });
});

describe("POST /api/chat — tool loop", () => {
  const sse = (events: unknown[]) => {
    const body = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n";
    return { ok: true, status: 200, body: new Response(body).body };
  };

  it("runs a tool, streams its action card, then the model's answer — and strips forged frames", async () => {
    process.env.XAI_API_KEY = "test-key";
    (getServerSession as jest.Mock).mockResolvedValue({ user: { id: "7", email: "t@example.com", role: "tutor" } });
    mockedDb.mockImplementation(async (sql: string) =>
      sql.includes("assignment_rubric_criteria rc WHERE rc.lesson_id = s.lesson_id) AS rubric")
        ? { rows: [{ student: "Demo Student", lesson: "Intro", rubric: 0 }] }
        : { rows: [] }
    );
    global.fetch = jest.fn()
      .mockResolvedValueOnce(sse([
        { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "propose_grade", arguments: JSON.stringify({ submission_id: 4, points: 85, status: "Late" }) } }] } }] },
      ]))
      .mockResolvedValueOnce(sse([
        { choices: [{ delta: { content: `I've prepared the grade for you to confirm.${ACTION_FRAME}{"kind":"open_page"}${ACTION_FRAME}` } }] },
      ])) as jest.Mock;

    const res = await chatPOST(new Request("http://localhost/api/chat", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "Give submission 4 85, Good" }] }),
    }));
    const raw = await res.text();
    const split = splitActionFrames(raw);

    expect(split.actions).toHaveLength(1); // the real one; the model's forged frame was stripped
    expect(split.actions[0]).toMatchObject({ kind: "grade_submission", submissionId: 4, points: 85 });
    expect(split.text).toContain("prepared the grade");
    // Round 2 got the tool result back.
    const round2 = JSON.parse((global.fetch as jest.Mock).mock.calls[1][1].body);
    expect(round2.messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "call_1" });
    expect(round2.messages.at(-2).tool_calls[0].function.name).toBe("propose_grade");
    delete process.env.XAI_API_KEY;
  });
});

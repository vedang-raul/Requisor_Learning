// Both course export routes read lessons with a query that joins lesson_media, a table only
// ensureCourseCatalog creates (plan task 2.11, review P2). So each readies the course tables before its
// first query: on a fresh database the export would otherwise fail.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn() } }));
jest.mock("@/lib/courses/course-catalog", () => ({ ensureCourseCatalog: jest.fn() }));
jest.mock("@/components/course/category-icon", () => ({ getCategoryCover: jest.fn(() => "/covers/leadership.svg") }));

import { getServerSession } from "next-auth/next";
import { db } from "@/lib/server/db";
import { ensureCourseCatalog } from "@/lib/courses/course-catalog";
import { GET as canvasExportGET } from "@/app/api/courses/export/route";
import { GET as tutorExportGET } from "@/app/api/tutor/courses/export/route";

const mockSession = getServerSession as jest.Mock;
const mockQuery = db.query as jest.Mock;
const mockEnsureCatalog = ensureCourseCatalog as jest.Mock;

// A course and one video lesson, as both routes read them: each route takes the columns it selects.
const COURSE_ROW = {
  title: "Leading Teams", tagline: "t", category: "Leadership", level: "Beginner", tags: [], cover: "/c.svg",
  added_at: "2026-09-01", base_assessment: null, published: true,
};
const LESSON_ROW = {
  id: "leading-teams-01", title: "Lesson 1", description: "Watch and discuss.", youtube_id: "M7lc1UVf-VE", duration_min: 20,
  resources: [], key_takeaways: [], assignment: null, assignment_marks: null, assignment_due_date: null,
  requires_submission: false, published: true, publish_at: null, section: "Foundations", format: "video",
  body: null, body_file_url: null, has_live_video: false,
};

/**
 * A fresh database, where lesson_media exists only once ensureCourseCatalog has run: the course query
 * answers, the lesson query that joins lesson_media fails until then, and the rubric query finds none.
 */
function onFreshDatabase(): void {
  let ready = false;
  mockEnsureCatalog.mockImplementationOnce(async () => { ready = true; });
  mockQuery
    .mockResolvedValueOnce({ rows: [COURSE_ROW] })
    .mockImplementationOnce(async () => {
      if (!ready) throw new Error('relation "lesson_media" does not exist');
      return { rows: [LESSON_ROW] };
    })
    .mockResolvedValueOnce({ rows: [] });
}

describe.each([
  ["GET /api/tutor/courses/export", tutorExportGET, "http://localhost/api/tutor/courses/export?slug=leading-teams"],
  ["GET /api/courses/export (Canvas package)", canvasExportGET, "http://localhost/api/courses/export?slug=leading-teams"],
])("%s on a fresh database", (_route, exportGET, url) => {
  beforeEach(() => {
    // Reset, not just cleared: a test that failed partway would otherwise hand its queued answers to the next.
    mockQuery.mockReset();
    mockEnsureCatalog.mockReset();
    mockSession.mockReset();
    mockSession.mockResolvedValue({ user: { id: "17", role: "tutor" } });
  });

  it("readies the course tables before its first query, so the lesson query finds the lesson_media it joins", async () => {
    onFreshDatabase();

    const response = await exportGET(new Request(url));

    expect(response.status).toBe(200);
    expect(mockEnsureCatalog).toHaveBeenCalledTimes(1);
    expect(mockEnsureCatalog.mock.invocationCallOrder[0]).toBeLessThan(mockQuery.mock.invocationCallOrder[0]);
  });
});

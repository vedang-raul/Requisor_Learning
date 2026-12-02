jest.mock("next-auth", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn() } }));
jest.mock("@/lib/server/request-body", () => ({
  readJsonBody: jest.fn().mockResolvedValue({}),
  RequestBodyTooLargeError: class RequestBodyTooLargeError extends Error {},
  InvalidJsonBodyError: class InvalidJsonBodyError extends Error {},
}));
jest.mock("@/lib/courses/course-catalog", () => ({
  ensureCourseCatalog: jest.fn().mockResolvedValue(undefined),
  getCourses: jest.fn(),
  updateOwnedCourse: jest.fn(),
  deleteOwnedCourse: jest.fn(),
  validateCourse: jest.fn(),
}));

import { DELETE, PUT } from "@/app/api/courses/[slug]/route";
import { getServerSession } from "next-auth";
import { deleteOwnedCourse, getCourses, updateOwnedCourse, validateCourse } from "@/lib/courses/course-catalog";

const session = getServerSession as jest.Mock;
const update = updateOwnedCourse as jest.Mock;
const remove = deleteOwnedCourse as jest.Mock;
const validate = validateCourse as jest.Mock;
const reread = getCourses as jest.Mock;
const course = { slug: "owned-course", revision: 3, lessons: [] };
const request = new Request("http://localhost/api/courses/owned-course", { method: "PUT" }) as unknown as import("next/server").NextRequest;

describe("course update ownership and revision conflicts", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    session.mockResolvedValue({ user: { id: "9", role: "tutor" } });
    validate.mockReturnValue({ ok: true, course, removeVideoIds: [] });
  });

  it("returns forbidden when the locked owner condition does not match", async () => {
    update.mockResolvedValue("not-found-or-forbidden");
    expect((await PUT(request, { params: Promise.resolve({ slug: "owned-course" }) })).status).toBe(403);
    expect(update).toHaveBeenCalledWith(course, 9, expect.objectContaining({ role: "tutor" }), []);
    expect(reread).not.toHaveBeenCalled();
  });

  it("returns conflict for a stale optimistic revision", async () => {
    update.mockResolvedValue("stale");
    expect((await PUT(request, { params: Promise.resolve({ slug: "owned-course" }) })).status).toBe(409);
    expect(reread).not.toHaveBeenCalled();
  });

  it("hands the save the lessons to take videos off, then answers with the course as a course read shows it", async () => {
    // The re-read carries the video mask and media, which the validated input never has (plan task 2.11).
    const saved = { ...course, revision: 4, lessons: [{ id: "owned-course-a", youtubeId: "REPLACE_ME", media: { status: "ready", hasCaptions: false } }] };
    validate.mockReturnValue({ ok: true, course, removeVideoIds: ["owned-course-a"] });
    update.mockResolvedValue("updated");
    reread.mockResolvedValue([saved]);
    const response = await PUT(request, { params: Promise.resolve({ slug: "owned-course" }) });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ course: saved });
    expect(update).toHaveBeenCalledWith(course, 9, expect.objectContaining({ role: "tutor" }), ["owned-course-a"]);
    expect(reread).toHaveBeenCalledWith("WHERE c.slug = $1", ["owned-course"]);
    expect(reread.mock.invocationCallOrder[0]).toBeGreaterThan(update.mock.invocationCallOrder[0]);
  });

  it("answers not found when the saved course can't be read back", async () => {
    update.mockResolvedValue("updated");
    reread.mockResolvedValue([]);
    const response = await PUT(request, { params: Promise.resolve({ slug: "owned-course" }) });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Course not found." });
  });

  it("uses the ownership-scoped cleanup deletion repository", async () => {
    remove.mockResolvedValue(true);
    const response = await DELETE(request, { params: Promise.resolve({ slug: "owned-course" }) });
    expect(response.status).toBe(204);
    expect(remove).toHaveBeenCalledWith("owned-course", 9, expect.objectContaining({ role: "tutor" }));
  });
});
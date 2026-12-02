// Course reads and saves with pipeline video (plan task 2.11, build 2.11a): getCourses masks a live
// video lesson's YouTube id and adds media only for a ready video of the course's university;
// validateCourse drops media and turns removeVideo into removeVideoIds for the course save (2.7).
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { db } from "@/lib/server/db";
import { getCourses, validateCourse } from "@/lib/courses/course-catalog";
import { HAS_LIVE_VIDEO, LESSON_MEDIA_JOIN, LIVE_ASSET_JOIN, LIVE_VIDEO_READY } from "@/lib/courses/lesson-video-mask";
import { buildPreview } from "@/lib/courses/preview-modules";
import type { Course, Lesson } from "@/lib/types";
import { PLACEHOLDER_VIDEO } from "@/lib/utils";

const query = (db as unknown as { query: jest.Mock }).query;
const YOUTUBE = "dQw4w9WgXcQ";
const SLUG = "media-course";
const READY_MEDIA = { status: "ready", hasCaptions: false };

const courseRow = {
  slug: SLUG, title: "Media course", tagline: "Lectures", category: "ai", level: "Beginner", tags: ["x"], cover: "c",
  added_at: "2026-11-01", owner_user_id: 7, university_id: 3, base_assessment: null, revision: 4, tutor_name: "Ada",
  published: true, syllabus: null, modules: null,
};
const lessonRow = (name: string, extra: Record<string, unknown> = {}) => ({
  ...courseRow, id: `${SLUG}-${name}`, course_slug: SLUG, lesson_title: `Lesson ${name}`, lesson_description: "About it",
  youtube_id: YOUTUBE, duration_min: 10, resources: [], key_takeaways: [], assignment: null, assignment_marks: null,
  assignment_due_date: null, assignment_ai: null, assignment_brand: null, section: null, format: "video",
  requires_submission: false, body: null, body_file_url: null, thumbnail_url: null, starter_code: null, language: null,
  lesson_published: true, publish_at: null, ...extra,
});
const LIVE = { has_live_video: true, live_video_ready: true };

async function readLessons(...rows: Record<string, unknown>[]): Promise<Lesson[]> {
  query.mockResolvedValueOnce({ rows });
  const [course] = await getCourses("WHERE c.slug = $1", [SLUG]);
  return course.lessons;
}

const lesson = (name: string, extra: Record<string, unknown> = {}) => ({
  id: `${SLUG}-${name}`, title: `Lesson ${name}`, description: "About it", youtubeId: YOUTUBE, durationMin: 10,
  resources: [], keyTakeaways: [], ...extra,
});
const course = (lessons: Record<string, unknown>[]) => ({
  slug: SLUG, title: "Media course", tagline: "Lectures", category: "ai", level: "Beginner", tags: ["x"], cover: "c",
  addedAt: "2026-11-01", revision: 4, lessons,
});

beforeEach(() => query.mockReset());

describe("getCourses with pipeline video", () => {
  it("reads only the live video's two flags, through the shared mask SQL, after the lessons and before the caller's filter", async () => {
    query.mockResolvedValueOnce({ rows: [] });
    await getCourses("WHERE c.slug = $1", [SLUG]);
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    for (const part of [LESSON_MEDIA_JOIN, LIVE_ASSET_JOIN, HAS_LIVE_VIDEO, LIVE_VIDEO_READY]) expect(sql).toContain(part);
    const at = (text: string) => sql.indexOf(text);
    expect(at("LEFT JOIN course_lessons l ON l.course_slug = c.slug")).toBeLessThan(at(LESSON_MEDIA_JOIN));
    expect(at(LESSON_MEDIA_JOIN)).toBeLessThan(at(LIVE_ASSET_JOIN));
    expect(at(LIVE_ASSET_JOIN)).toBeLessThan(at("WHERE c.slug = $1"));
    expect(sql).toMatch(/WHERE c\.slug = \$1 ORDER BY c\.added_at, c\.slug, l\.position, l\.id$/);
    expect(params).toEqual([SLUG]);
    // Nothing else comes from the media tables: no asset ids, no pending upload, no file names.
    const select = sql.slice(0, at("FROM courses c")).replace(HAS_LIVE_VIDEO, "").replace(LIVE_VIDEO_READY, "");
    expect(select).not.toMatch(/\b(lm|ma)\./);
  });

  it("masks a live video lesson's YouTube id and says its video is ready, with no ids", async () => {
    const [live] = await readLessons(lessonRow("a", LIVE));
    expect(live.youtubeId).toBe(PLACEHOLDER_VIDEO);
    expect(live.media).toEqual(READY_MEDIA);
    expect(JSON.stringify(live)).not.toContain(YOUTUBE);
  });

  it("keeps the placeholder but gives no media while the live video isn't ready, is deleted or is another university's", async () => {
    // The SQL folds all three into live_video_ready, which is false, or NULL when the asset is gone.
    const lessons = await readLessons(
      lessonRow("a", { has_live_video: true, live_video_ready: false }),
      lessonRow("b", { has_live_video: true, live_video_ready: null }),
    );
    for (const item of lessons) {
      expect(item.youtubeId).toBe(PLACEHOLDER_VIDEO);
      expect(item).not.toHaveProperty("media");
    }
  });

  it("shows nothing for a pending upload or a text lesson, beside a live video", async () => {
    const [live, pending, reading, code, older] = await readLessons(
      lessonRow("live", LIVE),
      // A pending upload leaves the live pointer empty, so the flag is false and the asset never joins.
      lessonRow("pending", { has_live_video: false, live_video_ready: null }),
      lessonRow("reading", { ...LIVE, format: "reading", body: "Read me" }),
      lessonRow("code", { ...LIVE, format: "code-tutorial", body: "Try it" }),
      lessonRow("older"),
    );
    expect(live).toMatchObject({ youtubeId: PLACEHOLDER_VIDEO, media: READY_MEDIA });
    expect(pending.youtubeId).toBe(YOUTUBE);
    expect(older.youtubeId).toBe(YOUTUBE);
    for (const text of [reading, code]) expect(text.youtubeId).toBe("");
    for (const item of [pending, reading, code, older]) expect(item).not.toHaveProperty("media");
  });

  it("keeps a masked lesson's video out of a preview link, which shows only real YouTube videos", async () => {
    query.mockResolvedValueOnce({ rows: [lessonRow("a", LIVE)] });
    const [loaded] = await getCourses("WHERE c.slug = $1", [SLUG]);
    const preview = buildPreview(loaded, [""], new Date("2026-12-01T00:00:00Z"));
    const [module] = preview.modules;
    expect(module.open && module.lessons[0].youtubeId).toBeNull();
    expect(module.open && module.lessons[0]).not.toHaveProperty("media");
    expect(JSON.stringify(preview)).not.toContain(YOUTUBE);
  });

  // Characterization: this rule moved into getCourses' lesson video helper and must not change.
  it("keeps the stored-id rule for a lesson without a live video: a link becomes its id, a missing id the placeholder", async () => {
    const [link, missing, junk] = await readLessons(
      lessonRow("link", { youtube_id: `https://www.youtube.com/watch?v=${YOUTUBE}`, has_live_video: false }),
      lessonRow("missing", { youtube_id: null, has_live_video: false }),
      lessonRow("junk", { youtube_id: "not a video", has_live_video: false }),
    );
    expect(link.youtubeId).toBe(YOUTUBE);
    expect(missing.youtubeId).toBe(PLACEHOLDER_VIDEO);
    expect(junk.youtubeId).toBe(PLACEHOLDER_VIDEO);
  });
});

describe("validateCourse with pipeline video", () => {
  it("accepts media as getCourses sends it and drops it, so a forged one changes nothing", () => {
    const typed: Lesson = { ...lesson("typed"), media: { status: "ready", hasCaptions: false }, removeVideo: false };
    const result = validateCourse(course([
      { ...typed, youtubeId: PLACEHOLDER_VIDEO },
      lesson("forged", { media: { status: "ready", hasCaptions: true, assetId: "00000000-0000-4000-8000-000000000000" } }),
      lesson("junk", { media: "anything" }),
    ]), SLUG, true);
    expect(result).toEqual(expect.objectContaining({ ok: true, removeVideoIds: [] }));
    if (!result.ok) return;
    for (const saved of result.course.lessons) {
      expect(saved).not.toHaveProperty("media");
      expect(saved).not.toHaveProperty("removeVideo");
    }
    expect(result.course.lessons[0].youtubeId).toBe(PLACEHOLDER_VIDEO);
  });

  it("drops removeVideo from every lesson and lists those sent with true, in order, whatever their format", () => {
    const result = validateCourse(course([
      lesson("a", { removeVideo: true }),
      lesson("b", { removeVideo: false }),
      lesson("c"),
      lesson("d", { format: "reading", youtubeId: "", body: "Text", removeVideo: true }),
    ]), SLUG, true);
    expect(result.ok && result.removeVideoIds).toEqual([`${SLUG}-a`, `${SLUG}-d`]);
    expect(result.ok && result.course.lessons.map((saved) => "removeVideo" in saved)).toEqual([false, false, false, false]);
  });

  it("accepts only true or false as removeVideo", () => {
    expect(validateCourse(course([lesson("a", { removeVideo: true })])).ok).toBe(true);
    for (const value of ["true", 1, 0, null, {}, []]) {
      expect(validateCourse(course([lesson("a", { removeVideo: value })]))).toEqual({ ok: false, error: "Invalid lesson fields." });
    }
  });

  it("returns an empty removeVideoIds on every other save", () => {
    const result = validateCourse(course([lesson("a"), lesson("b", { format: "reading", youtubeId: "", body: "Text" })]));
    expect(result).toEqual(expect.objectContaining({ ok: true, removeVideoIds: [] }));
  });

  it("saves a course exactly as getCourses returned it with a live video, as the store sends it back whole", async () => {
    query.mockResolvedValueOnce({ rows: [lessonRow("a", LIVE), lessonRow("b")] });
    const [loaded] = await getCourses("WHERE c.slug = $1", [SLUG]);
    expect(loaded.lessons[0].media).toEqual(READY_MEDIA);
    const result = validateCourse(JSON.parse(JSON.stringify(loaded)) as Course, SLUG, true);
    expect(result).toEqual(expect.objectContaining({ ok: true, removeVideoIds: [] }));
    expect(result.ok && result.course.lessons.map((saved) => [saved.youtubeId, "media" in saved])).toEqual([
      [PLACEHOLDER_VIDEO, false],
      [YOUTUBE, false],
    ]);
  });
});

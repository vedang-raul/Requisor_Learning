// The lesson the wizard will save on its own when a video is added (plan task 3.2b1, decisions 5 to
// 7): its id, made once when the wizard opens, so a retry or a later save updates the same lesson;
// the duration rule the wizard's full save shares, so the two can't drift; and the draft itself,
// which holds only step 1, the draft state and the placeholder video, and must pass the course
// save's own checks.
//
// course-catalog imports the database pool. validateCourse never queries it, and the stand-in keeps
// the test from making a pool at all.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { validateCourse } from "@/lib/courses/course-catalog";
import { draftLesson, lessonMinutes, newLessonId, type LessonDraftInput } from "@/lib/courses/lesson-draft";
import type { Course, Lesson } from "@/lib/types";
import { PLACEHOLDER_VIDEO } from "@/lib/utils";

const SLUG = "supply-chains";
/** A time as Date.now() gives it, in December 2025. */
const NOW = 1_764_900_000_000;
const ID = `${SLUG}-1764900000000`;

const STEP_ONE: LessonDraftInput = {
  id: ID,
  title: "  Supply chains basics ",
  description: " What a supply chain is, end to end. ",
  durationText: "42",
  section: "  Module 1: Planning ",
};

/** The course a draft is saved into, as the course save checks it. */
const courseWith = (slug: string, lesson: Lesson): Course => ({
  slug,
  title: "Supply chains",
  tagline: "From supplier to shelf.",
  category: "product",
  level: "Beginner",
  tags: ["operations"],
  cover: "from-violet-500 to-purple-500",
  addedAt: "2026-12-05",
  lessons: [lesson],
  revision: 4,
});

describe("the lesson draft", () => {
  it("makes the lesson id from the course slug and the time", () => {
    expect(newLessonId(SLUG, NOW)).toBe(ID);
    expect(newLessonId(SLUG, 0)).toBe(`${SLUG}-0`);
    // Only a whole, non-negative time gives an id the course save's lesson-id rule accepts.
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, "1764900000000"]) {
      expect(() => newLessonId(SLUG, bad as number)).toThrow(TypeError);
    }
  });

  it("lessonMinutes keeps the wizard's duration rule", () => {
    expect(lessonMinutes("20")).toBe(20);
    expect(lessonMinutes(" 45 ")).toBe(45);
    // The nearest minute: neither rounded down nor up.
    expect(lessonMinutes("1.4")).toBe(1);
    expect(lessonMinutes("2.5")).toBe(3);
    expect(lessonMinutes("7.6")).toBe(8);
    // Nothing usable gives the wizard's 20 minutes, and so does 0.
    for (const text of ["", "0", "abc", "NaN"]) expect(lessonMinutes(text)).toBe(20);
    // At least a minute, at most a day.
    expect(lessonMinutes("0.2")).toBe(1);
    expect(lessonMinutes("-5")).toBe(1);
    expect(lessonMinutes("1440")).toBe(1440);
    expect(lessonMinutes("5000")).toBe(1440);
  });

  it("the draft holds only step 1, the draft state and the placeholder", () => {
    const draft = draftLesson(STEP_ONE);
    expect(draft).toStrictEqual({
      id: ID,
      title: "Supply chains basics",
      description: "What a supply chain is, end to end.",
      format: "video",
      youtubeId: PLACEHOLDER_VIDEO,
      durationMin: 42,
      published: false,
      resources: [],
      keyTakeaways: [],
      section: "Module 1: Planning",
    });
    // A blank module is left out, not sent as text the course save would refuse.
    const loose = draftLesson({ ...STEP_ONE, section: "   " });
    expect(Object.keys(loose).sort()).toEqual(["description", "durationMin", "format", "id", "keyTakeaways", "published", "resources", "title", "youtubeId"]);
    expect(draftLesson({ ...STEP_ONE, section: "" })).toStrictEqual(loose);
    // The duration follows the wizard's rule.
    expect(draftLesson({ ...STEP_ONE, durationText: "0" }).durationMin).toBe(20);
    expect(draftLesson({ ...STEP_ONE, durationText: "12.5" }).durationMin).toBe(13);
    // New arrays on each call, so no two drafts share one.
    const again = draftLesson(STEP_ONE);
    expect(again.resources).not.toBe(draft.resources);
    expect(again.keyTakeaways).not.toBe(draft.keyTakeaways);
  });

  it("the draft passes the course save's own checks", () => {
    // The longest slug a course may have (80) still gives an id within the lesson-id limit (120).
    const longest = "a".repeat(80);
    const cases: readonly (readonly [slug: string, section: string, durationText: string])[] = [
      [SLUG, "Module 1: Planning", "42"],
      [SLUG, "   ", ""],
      [longest, "", "99999"],
    ];
    for (const [slug, section, durationText] of cases) {
      const lesson = draftLesson({ ...STEP_ONE, id: newLessonId(slug, NOW), section, durationText });
      const result = validateCourse(courseWith(slug, lesson));
      expect(result.ok ? "accepted" : result.error).toBe("accepted");
    }
  });
});

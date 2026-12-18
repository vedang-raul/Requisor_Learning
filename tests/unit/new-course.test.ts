// A new course's web address (slug) and first tag, as the tutor's and the admin's New category /
// course forms make them from its title (board row COURSE-L1). The first tests pin what the forms
// already made for the titles they handled. The rest pin that any title the forms accept, up to 160
// characters, makes a course the course check accepts: a slug of at most 80 characters and a first
// tag of at most 50, neither with a space at either end, and a tag never cut in half of a character.
import { validateCourse } from "@/lib/courses/course-catalog";
import { courseSlugAttempt, courseSlugFromTitle, courseTagFromTitle } from "@/lib/courses/new-course";

/** The course check's slug rule (slugPattern in course-catalog.ts). */
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The fields both forms send for a new course made from what was typed as its title. */
const newCourse = (typed: string) => ({
  slug: courseSlugFromTitle(typed) || `course-${Date.now()}`,
  title: typed.trim(),
  tagline: "New learning path.",
  category: "study",
  level: "Beginner",
  tags: [courseTagFromTitle(typed)],
  cover: "from-indigo-500 via-blue-500 to-cyan-600",
  addedAt: "2026-12-18",
  lessons: [],
  published: false,
});

describe("a new course's slug and tag", () => {
  it("a short title becomes its own slug and tag", () => {
    expect(courseSlugFromTitle("System Design")).toBe("system-design");
    expect(courseTagFromTitle("System Design")).toBe("System Design");
    expect(courseSlugFromTitle("  C++ & Go!  ")).toBe("c-go");
    expect(courseTagFromTitle("  C++ & Go!  ")).toBe("C++ & Go!");
  });

  it("a title of symbols only, or in a script the address can't hold, gives an empty slug and keeps its tag", () => {
    // The forms then use their own course-<time> address.
    const titles = ["!!! ???", String.fromCodePoint(0x41a, 0x443, 0x440, 0x441), String.fromCodePoint(0x8bfe, 0x7a0b)];
    for (const title of titles) {
      expect(courseSlugFromTitle(title)).toBe("");
      expect(courseTagFromTitle(` ${title} `)).toBe(title);
    }
    // Letters outside a to z are dropped as symbols are, and the rest is kept.
    const accented = String.fromCodePoint(0xe9);
    expect(courseSlugFromTitle(`Caf${accented} R${accented}sum${accented}`)).toBe("caf-r-sum");
  });

  it("a title over 50 characters gives a tag of its first 50", () => {
    const title = "Introduction to Machine Learning for Healthcare Staff";
    expect(title).toHaveLength(53);
    expect(courseTagFromTitle(title)).toBe("Introduction to Machine Learning for Healthcare St");
    expect(courseTagFromTitle(title)).toHaveLength(50);
  });

  it("a tag never ends in a space or in half of a character", () => {
    expect(courseTagFromTitle(`${"a".repeat(49)} b c`)).toBe("a".repeat(49));
    const emoji = String.fromCodePoint(0x1f600);
    const tag = courseTagFromTitle(`${"a".repeat(49)}${emoji}!`);
    expect(tag).toBe("a".repeat(49));
    expect(tag).toHaveLength(49);
    const last = tag.charCodeAt(tag.length - 1);
    expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
    // A whole character at the cut is kept; half of one after a space goes with the space.
    expect(courseTagFromTitle(`${"a".repeat(48)}${emoji}b`)).toBe(`${"a".repeat(48)}${emoji}`);
    expect(courseTagFromTitle(`${"a".repeat(48)} ${emoji}`)).toBe("a".repeat(48));
  });

  it("a long title gives a slug of at most 80 that never ends in a dash", () => {
    const title = "Advanced topic ".repeat(10).trim();
    expect(title).toHaveLength(149);
    const slug = courseSlugFromTitle(title);
    expect(slug).toBe(`${"advanced-topic-".repeat(5)}advan`);
    expect(slug).toHaveLength(80);
    expect(slug).toMatch(SLUG_PATTERN);
    // A cut that lands on a dash drops it.
    expect(courseSlugFromTitle(`${"a".repeat(79)} b`)).toBe("a".repeat(79));
  });

  it("a new course made from a 53- or 160-character title passes the course check", () => {
    const titles = ["Introduction to Machine Learning for Healthcare Staff", "Advanced topic ".repeat(11).slice(0, 160)];
    expect(titles.map((title) => title.length)).toEqual([53, 160]);
    for (const title of titles) expect(validateCourse(newCourse(title))).toEqual(expect.objectContaining({ ok: true }));
  });

  it("a new course made from any title the forms accept passes the course check, with no space at either end of what it sends", () => {
    const emoji = String.fromCodePoint(0x1f600);
    const titles = [
      ...[1, 50, 51, 53, 80, 81, 160].map((length) => `${"Learning design for teams ".repeat(7).slice(0, length - 1)}s`),
      `${"a".repeat(49)}${emoji} and more`,
      `${"b".repeat(79)}${emoji}${"c".repeat(20)}`,
      "!!! ???",
      String.fromCodePoint(0x8bfe, 0x7a0b),
    ];
    for (const title of titles) {
      // The admin's form passes the title as typed, the tutor's trims it first: both give the same.
      for (const typed of [title, `  ${title}  `]) {
        const course = newCourse(typed);
        expect(validateCourse(course)).toEqual(expect.objectContaining({ ok: true }));
        // No space at either end, so a check of the untrimmed lengths passes as well.
        expect([course.slug.length <= 80, course.title.length <= 160, course.tags.every((tag) => tag === tag.trim() && tag.length <= 50)])
          .toEqual([true, true, true]);
      }
    }
  });
});

// When a new course's address is taken, the store tries the next one, up to 20 attempts.
describe("a new course's create attempts", () => {
  it("a first attempt keeps the slug and a later one adds its number", () => {
    expect(courseSlugAttempt("demo", 1)).toBe("demo");
    expect(courseSlugAttempt("demo", 2)).toBe("demo-2");
    expect(courseSlugAttempt("a".repeat(80), 20)).toBe(`${"a".repeat(74)}-20`);
    expect(courseSlugAttempt("a".repeat(80), 20)).toHaveLength(77);
  });

  it("a later attempt never puts two dashes where a long slug is cut", () => {
    // A long title's slug whose dash falls where an attempt cuts it.
    const base = `${"a".repeat(73)}-${"b".repeat(6)}`;
    expect(courseSlugFromTitle(`${"a".repeat(73)} ${"b".repeat(20)}`)).toBe(base);
    expect(base).toHaveLength(80);
    expect(courseSlugAttempt(base, 2)).toBe(`${"a".repeat(73)}-2`);
    // A dash just before, at and just after the cut, on every attempt the store makes.
    for (const at of [72, 73, 74, 75]) {
      const long = `${"a".repeat(at)}-${"b".repeat(79 - at)}`;
      for (let attempt = 2; attempt <= 20; attempt++) {
        const slug = courseSlugAttempt(long, attempt);
        expect([slug, SLUG_PATTERN.test(slug) && slug.length <= 80]).toEqual([slug, true]);
      }
    }
  });
});

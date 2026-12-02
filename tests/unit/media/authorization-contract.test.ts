// What every authorization check keeps to, whatever its rule (plan task 2.4): a pending user is
// refused before any read; each check reads once, through the client it is given or else the shared
// pool's query, and never takes a pool connection or a row lock; the text of its query; and how it
// checks who, client and ids. authorization.test.ts covers the rules themselves.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canManageAsset, canUploadForLesson, type QueryClient, type Who } from "@/lib/server/media/authorization";
import { isRefusalOf, loose } from "./fixtures/errors";
import {
  ALLOWED, ASSET, assetRow, connect, courseRow, decide, learner, LESSON, LESSON_CHECKS, MANAGE_CHECKS,
  manageAsset, owner, query, rejectionOf, resetPool, sqlOf, superAdmin, watch, without,
} from "./fixtures/authorization";

const ROOT = join(__dirname, "..", "..", "..");

beforeEach(resetPool);

describe("a pending user", () => {
  it.each(ALLOWED)("is refused by %s at once, before any query", async (_name, check, who, row, id) => {
    expect(await decide(check, who, row, id)).toBe(true);
    query.mockClear();
    expect(await decide(check, { ...who, pending: true }, row, id)).toBe(false);
    expect(query).not.toHaveBeenCalled();
  });

  it.each(ALLOWED)("is refused by %s even as a super admin", async (_name, check, _who, row, id) => {
    expect(await decide(check, superAdmin, row, id)).toBe(true);
    query.mockClear();
    expect(await decide(check, { ...superAdmin, pending: true }, row, id)).toBe(false);
    expect(query).not.toHaveBeenCalled();
  });
});

describe("the query client", () => {
  it.each(ALLOWED)("%s runs its one query on the client it is given, never on the pool", async (_name, check, who, row, id) => {
    const client = { query: jest.fn().mockResolvedValue({ rows: [row], rowCount: 1 }) };
    expect(await check(who, id, loose<QueryClient>(client))).toBe(true);
    expect(client.query).toHaveBeenCalledTimes(1);
    expect(client.query.mock.calls[0][1]).toEqual([id]);
    expect(query).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it.each(ALLOWED)("%s uses the shared pool's query when given no client, and never takes a connection", async (_name, check, who, row, id) => {
    expect(await decide(check, who, row, id)).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
    expect(connect).not.toHaveBeenCalled();
    query.mockClear();
    expect(await check(who, id, undefined)).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
    expect(connect).not.toHaveBeenCalled();
  });
});

describe("the queries", () => {
  const catalog = readFileSync(join(ROOT, "src", "lib", "courses", "course-catalog.ts"), "utf8");
  const VISIBLE = "(c.published AND l.published AND (l.publish_at IS NULL OR l.publish_at <= NOW())) AS visible";

  it.each(MANAGE_CHECKS)("%s reads the course from the lesson id alone", async (_name, check) => {
    expect(await decide(check, owner, courseRow(), LESSON)).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
    expect(sqlOf()).toMatch(/^SELECT c\.owner_user_id, c\.university_id FROM /);
    expect(sqlOf()).toContain("FROM course_lessons l JOIN courses c ON c.slug = l.course_slug WHERE l.id = $1");
    expect(query.mock.calls[0][1]).toEqual([LESSON]);
  });

  it("canWatchLessonMedia joins the lesson's media row by lesson, and only its live asset", async () => {
    expect(await watch(learner)).toBe(true);
    expect(sqlOf()).toContain("FROM course_lessons l JOIN courses c ON c.slug = l.course_slug");
    expect(sqlOf()).toContain("LEFT JOIN lesson_media lm ON lm.lesson_id = l.id");
    expect(sqlOf()).toContain("LEFT JOIN media_assets a ON a.id = lm.asset_id");
    expect(sqlOf()).toMatch(/ WHERE l\.id = \$1$/);
    expect(sqlOf()).not.toContain("pending_asset_id");
    expect(query.mock.calls[0][1]).toEqual([LESSON]);
  });

  it("canWatchLessonMedia selects every column its decision reads", async () => {
    expect(await watch(learner)).toBe(true);
    const columns = [
      "c.slug AS course_slug", "c.owner_user_id", "c.university_id", "l.format",
      "lm.course_slug AS media_course_slug", "a.status AS asset_status", "a.deleted_at AS asset_deleted_at",
      "a.university_id AS asset_university_id",
    ];
    for (const column of columns) expect(sqlOf()).toContain(column);
  });

  it("reads draft lessons, unpublished courses and scheduled lessons as hidden, with findLessonLocation's own expression", async () => {
    expect(catalog).toContain(VISIBLE); // the rule copied is still findLessonLocation's
    expect(await watch(learner)).toBe(true);
    expect(sqlOf()).toContain(VISIBLE);
  });

  it("checks lesson ids with findLessonLocation's rule, which course-catalog.ts doesn't export", async () => {
    expect(catalog).toContain("const lessonIdPattern = /^[a-z0-9-]{3,120}$/i;");
    expect(await decide(canUploadForLesson, owner, courseRow(), "a".repeat(120))).toBe(true);
    expect(await decide(canUploadForLesson, owner, courseRow(), "a".repeat(121))).toBe(false);
  });

  it("canManageAsset reads the asset's owner, university and deletion by its id", async () => {
    expect(await manageAsset(owner)).toBe(true);
    expect(sqlOf()).toBe("SELECT owner_user_id, university_id, deleted_at FROM media_assets WHERE id = $1");
    expect(query.mock.calls[0][1]).toEqual([ASSET]);
  });

  it.each(ALLOWED)("%s takes no row lock, so it never changes a caller's lock order", async (_name, check, who, row, id) => {
    expect(await decide(check, who, row, id)).toBe(true);
    expect(sqlOf()).not.toMatch(/\bFOR\s+(UPDATE|SHARE|NO\s+KEY\s+UPDATE|KEY\s+SHARE)\b/i);
  });
});

describe("inputs", () => {
  const BAD_WHO: readonly (readonly [string, unknown])[] = [
    ["who", null],
    ["who", undefined],
    ["who", "tutor"],
    ["who", 7],
    ["who.userId", { ...owner, userId: 0 }],
    ["who.userId", { ...owner, userId: -7 }],
    ["who.userId", { ...owner, userId: 7.5 }],
    ["who.userId", { ...owner, userId: "7" }],
    ["who.userId", { ...owner, userId: Number.NaN }],
    ["who.userId", { ...owner, userId: 2 ** 53 }],
    ["who.userId", without(owner, "userId")],
    ["who.role", { ...owner, role: "student" }],
    ["who.role", { ...owner, role: "TUTOR" }],
    ["who.role", { ...owner, role: "" }],
    ["who.role", { ...owner, role: "constructor" }],
    ["who.role", { ...owner, role: "__proto__" }],
    ["who.role", without(owner, "role")],
    ["who.superAdmin", { ...owner, superAdmin: "false" }],
    ["who.superAdmin", { ...owner, superAdmin: 1 }],
    ["who.superAdmin", without(owner, "superAdmin")],
    ["who.universityId", { ...owner, universityId: 0 }],
    ["who.universityId", { ...owner, universityId: -11 }],
    ["who.universityId", { ...owner, universityId: 1.5 }],
    ["who.universityId", { ...owner, universityId: "11" }],
    ["who.universityId", without(owner, "universityId")],
    ["who.pending", { ...owner, pending: "false" }],
    ["who.pending", { ...owner, pending: 0 }],
    ["who.pending", without(owner, "pending")],
  ];
  const BAD_CLIENTS: readonly unknown[] = [null, {}, { query: "SELECT 1" }, "client", 5];
  const BAD_LESSON_IDS: readonly unknown[] = [
    42, null, undefined, {}, "", "ab", "a".repeat(121), "lesson one", "lesson/1", "lesson_1", "lesson.1",
    "l\u00e9sson-1", "lesson-1'--", "../lesson", "lesson-1\n",
  ];
  const GOOD_LESSON_IDS: readonly string[] = ["abc", "a".repeat(120), "Lesson-ABC-1"];
  const BAD_ASSET_IDS: readonly unknown[] = [
    42, null, undefined, "", "not-a-uuid", ASSET.toUpperCase(), `{${ASSET}}`, `${ASSET} `, ASSET.replace(/-/g, ""), LESSON,
  ];

  describe.each(ALLOWED)("%s", (_name, check, who, row, id) => {
    it.each(BAD_WHO)("refuses a bad %s with a TypeError naming it, before any query", async (field, bad) => {
      expect(isRefusalOf(await rejectionOf(() => check(loose<Who>(bad), id)), field)).toBe(true);
      expect(query).not.toHaveBeenCalled();
      expect(await decide(check, who, row, id)).toBe(true);
    });

    it.each(BAD_CLIENTS)("refuses the client %p, which has no query function", async (client) => {
      expect(isRefusalOf(await rejectionOf(() => check(who, id, loose<QueryClient>(client))), "client")).toBe(true);
      expect(query).not.toHaveBeenCalled();
    });
  });

  it("never puts the bad value in its message", async () => {
    const role = await rejectionOf(() => canUploadForLesson(loose<Who>({ ...owner, role: "role-value-9f2c" }), LESSON));
    const userId = await rejectionOf(() => canManageAsset(loose<Who>({ ...owner, userId: 987654321.5 }), ASSET));
    expect(role).toBeInstanceOf(TypeError);
    expect(userId).toBeInstanceOf(TypeError);
    expect((role as Error).message).not.toContain("role-value-9f2c");
    expect((userId as Error).message).not.toContain("987654321");
  });

  describe.each(LESSON_CHECKS)("%s with a lesson id", (_name, check, who, row) => {
    it.each(BAD_LESSON_IDS)("refuses %p without a query", async (bad) => {
      expect(await decide(check, who, row, loose<string>(bad))).toBe(false);
      expect(query).not.toHaveBeenCalled();
      expect(await decide(check, who, row, LESSON)).toBe(true);
    });

    it.each(GOOD_LESSON_IDS)("reads %p", async (good) => {
      expect(await decide(check, who, row, good)).toBe(true);
      expect(query.mock.calls[0][1]).toEqual([good]);
    });
  });

  it.each(BAD_ASSET_IDS)("canManageAsset refuses the asset id %p without a query", async (bad) => {
    expect(await decide(canManageAsset, owner, assetRow(), loose<string>(bad))).toBe(false);
    expect(query).not.toHaveBeenCalled();
    expect(await manageAsset(owner)).toBe(true);
  });
});

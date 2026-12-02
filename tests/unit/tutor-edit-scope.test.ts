jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { db } from "@/lib/server/db";
import { deleteOwnedCourse, updateOwnedCourse } from "@/lib/courses/course-catalog";
import { canManageLesson } from "@/lib/courses/lesson-transcript";
import { manageReach } from "@/lib/server/course-scope";
import type { Course, Lesson } from "@/lib/types";
import { PLACEHOLDER_VIDEO } from "@/lib/utils";
import { isRefusalOf, loose } from "./media/fixtures/errors";
import {
  ASSET, COURSE, LIVE_ASSET, callWith, connectTo, fakeClient, firstIndex, poolQuery, ran, rejectionOf, resetPool, statementsOf,
  type Answer, type FakeClient, type Row,
} from "./media/fixtures/repository";

const query = (db as unknown as { query: jest.Mock }).query;
const connect = (db as unknown as { connect: jest.Mock }).connect;

const tutor = { role: "tutor", superAdmin: false, universityId: 1 };
const course = { slug: "someone-elses-course", revision: 3, lessons: [] } as unknown as Course;

/**
 * Tutors edit only courses they own. Other tutors' published courses they can
 * open as learners, but every route that changes a course checks ownership,
 * with an admin's reach as the only way past it.
 */
describe("a tutor editing another tutor's course", () => {
  let client: { query: jest.Mock; release: jest.Mock };
  beforeEach(() => {
    client = { query: jest.fn().mockResolvedValue({ rows: [] }), release: jest.fn() };
    connect.mockResolvedValue(client);
    query.mockReset();
    query.mockResolvedValue({ rows: [] });
  });

  it("is refused an update: the lock only matches a course they own", async () => {
    expect(await updateOwnedCourse(course, 7, tutor)).toBe("not-found-or-forbidden");
    const lock = client.query.mock.calls.find(([sql]) => String(sql).includes("FOR UPDATE"));
    expect(lock?.[0]).toContain("owner_user_id=$2");
    expect(lock?.[1]).toEqual(["someone-elses-course", 7, false, null]);
    expect(client.query.mock.calls.some(([sql]) => String(sql).startsWith("UPDATE courses"))).toBe(false);
  });

  it("is refused a delete", async () => {
    expect(await deleteOwnedCourse("someone-elses-course", 7, tutor)).toBe(false);
    expect(client.query.mock.calls.some(([sql]) => String(sql).startsWith("DELETE FROM courses"))).toBe(false);
  });

  it("can't change a lesson transcript in it", async () => {
    expect(await canManageLesson("someone-elses-course-1", 7, manageReach(tutor))).toBe(false);
    expect(query.mock.calls[0][1]).toEqual(["someone-elses-course-1", 7, false, null]);
  });

  it("gives a university admin their university's courses and nothing more", async () => {
    await canManageLesson("a-lesson", 3, manageReach({ role: "admin", superAdmin: false, universityId: 1 }));
    expect(query.mock.calls[0][1]).toEqual(["a-lesson", 3, false, 1]);
  });
});

/**
 * A course save removes the video links (lesson_media rows) of lessons it drops, of lessons that
 * stop being video, and of lessons sent with removeVideo (plan task 2.7, decision 23), inside its
 * own transaction and after its revision check. Only the course being saved is ever touched.
 */
describe("a course save and its lessons' video links", () => {
  const FIRST = "intro-course-lesson-1";
  const SECOND = "intro-course-lesson-2";
  const THIRD = "intro-course-lesson-3";
  const FOURTH = "intro-course-lesson-4";
  const FOREIGN = "other-course-lesson-1";
  const SAVER = 7;
  const LOCK = "FOR UPDATE";
  const READ = "SELECT id, format FROM course_lessons WHERE course_slug=$1";
  const CLEAN = "DELETE FROM lesson_media";
  const AUDIT = "INSERT INTO media_audit";

  type Format = NonNullable<Lesson["format"]>;
  const lesson = (id: string, format: Format, youtubeId = PLACEHOLDER_VIDEO): Lesson => ({
    id, title: "A lesson", description: "What it covers", youtubeId: format === "video" ? youtubeId : "",
    durationMin: 5, resources: [], keyTakeaways: [], format,
  });
  const saved = (...lessons: Lesson[]): Course => ({ slug: COURSE, revision: 3, lessons } as unknown as Course);
  const stored = (id: string, format: Format): Row => ({ id, format });
  /** A save whose lock finds the course at the given revision, with its stored lessons and the rows the removal returns. */
  const saving = (lessons: readonly Row[], removed: Answer = [], revision = 3): FakeClient =>
    connectTo(fakeClient([[LOCK, [{ revision }]], [READ, lessons], [CLEAN, removed]]));
  const cleansOf = (client: FakeClient) => client.calls.filter((call) => call.sql.includes(CLEAN));
  const touchesMedia = (client: FakeClient) =>
    statementsOf(client).some((sql) => sql.includes(READ) || sql.includes("lesson_media") || sql.includes("media_audit"));
  const commitIndex = (client: FakeClient) => statementsOf(client).indexOf("COMMIT");

  beforeEach(resetPool);

  // The tenancy check first: a tutor must not detach another course's video by naming its lesson.
  it("never reaches another course's lesson, or an id of no lesson, and removes only this course's rows", async () => {
    const client = saving([stored(FIRST, "video"), stored(SECOND, "video")]);
    const named = [FOREIGN, "intro-course-lesson-9", "not a lesson", SECOND];
    expect(await updateOwnedCourse(saved(lesson(FIRST, "video"), lesson(SECOND, "video")), SAVER, tutor, named)).toBe("updated");
    expect(cleansOf(client)).toEqual([{
      sql: "DELETE FROM lesson_media WHERE course_slug = $1 AND lesson_id = ANY($2::text[]) RETURNING lesson_id, asset_id",
      params: [COURSE, [SECOND]],
    }]);
  });

  it("sends no removal when removeVideoIds names only other courses' lessons; the same save naming its own lesson does", async () => {
    const lessons = [stored(FIRST, "video")];
    const foreign = saving(lessons);
    expect(await updateOwnedCourse(saved(lesson(FIRST, "video")), SAVER, tutor, [FOREIGN, "intro-course-lesson-9"])).toBe("updated");
    expect(ran(foreign, READ)).toBe(true);
    expect(ran(foreign, CLEAN)).toBe(false);
    expect(ran(foreign, AUDIT)).toBe(false);
    const own = saving(lessons);
    expect(await updateOwnedCourse(saved(lesson(FIRST, "video")), SAVER, tutor, [FIRST])).toBe("updated");
    expect(callWith(own, CLEAN).params).toEqual([COURSE, [FIRST]]);
  });

  it("reads the stored lessons after the revision check and before they are replaced", async () => {
    const client = saving([stored(FIRST, "video")]);
    await updateOwnedCourse(saved(lesson(FIRST, "video")), SAVER, tutor, []);
    expect(callWith(client, READ).params).toEqual([COURSE]);
    expect(firstIndex(client, READ)).toBeGreaterThan(firstIndex(client, LOCK));
    expect(firstIndex(client, READ)).toBeLessThan(firstIndex(client, "DELETE FROM course_lessons"));
  });

  it("removes a dropped lesson's row on the save's own connection, after the lessons are written and before COMMIT", async () => {
    const client = saving([stored(FIRST, "video"), stored(SECOND, "reading")]);
    expect(await updateOwnedCourse(saved(lesson(FIRST, "video")), SAVER, tutor, [])).toBe("updated");
    expect(callWith(client, CLEAN).params).toEqual([COURSE, [SECOND]]);
    const lastInsert = statementsOf(client).map((sql) => sql.startsWith("INSERT INTO course_lessons")).lastIndexOf(true);
    expect(lastInsert).toBeGreaterThan(-1);
    expect(firstIndex(client, CLEAN)).toBeGreaterThan(lastInsert);
    expect(firstIndex(client, CLEAN)).toBeLessThan(commitIndex(client));
    expect(poolQuery).not.toHaveBeenCalled();
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("removes the row of a lesson that was video and no longer is", async () => {
    const client = saving([stored(FIRST, "video"), stored(SECOND, "video"), stored(THIRD, "video")]);
    await updateOwnedCourse(saved(lesson(FIRST, "reading"), lesson(SECOND, "code-tutorial"), lesson(THIRD, "video")), SAVER, tutor, []);
    expect(callWith(client, CLEAN).params).toEqual([COURSE, [FIRST, SECOND]]);
  });

  it("removes the row of a lesson sent with removeVideo, which takes both its pointers with it", async () => {
    const client = saving([stored(FIRST, "video")], [{ lesson_id: FIRST, asset_id: LIVE_ASSET }]);
    await updateOwnedCourse(saved(lesson(FIRST, "video")), SAVER, tutor, [FIRST]);
    expect(callWith(client, CLEAN).params).toEqual([COURSE, [FIRST]]);
    // The whole row goes, live and pending pointer alike: a save never sets or moves a pointer.
    expect(statementsOf(client).filter((sql) => sql.includes("lesson_media"))).toEqual([expect.stringMatching(/^DELETE FROM lesson_media /)]);
  });

  it("keeps a video lesson saved again as video, even when the save carries an old YouTube id", async () => {
    // Going live doesn't bump the revision, so an older tab's YouTube id is never read as a removal.
    const client = saving([stored(FIRST, "video"), stored(SECOND, "video")]);
    await updateOwnedCourse(saved(lesson(FIRST, "video", "dQw4w9WgXcQ")), SAVER, tutor, []);
    expect(callWith(client, CLEAN).params).toEqual([COURSE, [SECOND]]);
  });

  it("keeps a reading or code lesson saved as reading or code, or as video: it may be waiting for its first video", async () => {
    const client = saving([stored(FIRST, "reading"), stored(SECOND, "code-tutorial"), stored(THIRD, "reading"), stored(FOURTH, "video")]);
    await updateOwnedCourse(saved(lesson(FIRST, "reading"), lesson(SECOND, "reading"), lesson(THIRD, "video")), SAVER, tutor, []);
    expect(callWith(client, CLEAN).params).toEqual([COURSE, [FOURTH]]);
  });

  it("names each lesson once, and skips a stored id that was never a lesson id, which can have no row", async () => {
    const client = saving([stored(FIRST, "video"), stored("legacy_lesson.1", "video"), stored(SECOND, "video")]);
    expect(await updateOwnedCourse(saved(lesson(FIRST, "reading")), SAVER, tutor, [FIRST, SECOND, FIRST])).toBe("updated");
    expect(cleansOf(client).map((call) => call.params)).toEqual([[COURSE, [FIRST, SECOND]]]);
  });

  it("removes dropped and no-longer-video lessons when called without removeVideoIds", async () => {
    const client = saving([stored(FIRST, "video"), stored(SECOND, "video")]);
    expect(await updateOwnedCourse(saved(lesson(FIRST, "reading")), SAVER, tutor)).toBe("updated");
    expect(callWith(client, CLEAN).params).toEqual([COURSE, [FIRST, SECOND]]);
  });

  it("audits detach once, by the person saving, for each removed row that held a live video, before COMMIT", async () => {
    const client = saving([stored(FIRST, "video"), stored(SECOND, "video"), stored(THIRD, "video")], [
      { lesson_id: FIRST, asset_id: LIVE_ASSET }, { lesson_id: SECOND, asset_id: null }, { lesson_id: THIRD, asset_id: ASSET },
    ]);
    await updateOwnedCourse(saved(), SAVER, tutor, []);
    const audits = client.calls.filter((call) => call.sql.includes(AUDIT));
    expect(audits.map((call) => call.params)).toEqual([
      [[SAVER, SAVER], ["detach", "detach"], [LIVE_ASSET, ASSET], [FIRST, THIRD], [null, null]],
    ]);
    expect(firstIndex(client, AUDIT)).toBeGreaterThan(firstIndex(client, CLEAN));
    expect(firstIndex(client, AUDIT)).toBeLessThan(commitIndex(client));
  });

  it("writes no audit row when every removed row held only a pending upload", async () => {
    const client = saving([stored(FIRST, "video"), stored(SECOND, "reading")], [
      { lesson_id: FIRST, asset_id: null }, { lesson_id: SECOND, asset_id: null },
    ]);
    await updateOwnedCourse(saved(), SAVER, tutor, []);
    expect(callWith(client, CLEAN).params).toEqual([COURSE, [FIRST, SECOND]]);
    expect(ran(client, AUDIT)).toBe(false);
  });

  it("a stale save reads and removes nothing; the same save at the current revision does", async () => {
    const lessons = [stored(FIRST, "video")];
    const removed = [{ lesson_id: FIRST, asset_id: LIVE_ASSET }];
    const stale = saving(lessons, removed, 4);
    expect(await updateOwnedCourse(saved(), SAVER, tutor, [FIRST])).toBe("stale");
    expect(statementsOf(stale)).toEqual(["BEGIN", expect.stringContaining(LOCK), "ROLLBACK"]);
    expect(touchesMedia(stale)).toBe(false);
    const current = saving(lessons, removed);
    expect(await updateOwnedCourse(saved(), SAVER, tutor, [FIRST])).toBe("updated");
    expect(callWith(current, CLEAN).params).toEqual([COURSE, [FIRST]]);
    expect(ran(current, AUDIT)).toBe(true);
  });

  it("a save the lock refuses reads and removes nothing; the same save the lock allows does", async () => {
    const lessons = [stored(FIRST, "video")];
    const removed = [{ lesson_id: FIRST, asset_id: LIVE_ASSET }];
    const refused = connectTo(fakeClient([[LOCK, []], [READ, lessons], [CLEAN, removed]]));
    expect(await updateOwnedCourse(saved(), SAVER, tutor, [FIRST])).toBe("not-found-or-forbidden");
    expect(statementsOf(refused)).toEqual(["BEGIN", expect.stringContaining(LOCK), "ROLLBACK"]);
    expect(touchesMedia(refused)).toBe(false);
    const allowed = saving(lessons, removed);
    expect(await updateOwnedCourse(saved(), SAVER, tutor, [FIRST])).toBe("updated");
    expect(callWith(allowed, CLEAN).params).toEqual([COURSE, [FIRST]]);
    expect(ran(allowed, AUDIT)).toBe(true);
  });

  it("rolls the whole save back when the removal fails, so no audit row is written and nothing commits", async () => {
    const failure = new Error("removal failed");
    const client = saving([stored(FIRST, "video")], failure);
    expect(await rejectionOf(() => updateOwnedCourse(saved(), SAVER, tutor, []))).toBe(failure);
    expect(statementsOf(client)).toContain("ROLLBACK");
    expect(statementsOf(client)).not.toContain("COMMIT");
    expect(ran(client, AUDIT)).toBe(false);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("rolls the whole save back when the detach audit fails", async () => {
    const failure = new Error("audit failed");
    const client = connectTo(fakeClient([
      [LOCK, [{ revision: 3 }]], [READ, [stored(FIRST, "video")]], [CLEAN, [{ lesson_id: FIRST, asset_id: LIVE_ASSET }]], [AUDIT, failure],
    ]));
    expect(await rejectionOf(() => updateOwnedCourse(saved(), SAVER, tutor, []))).toBe(failure);
    const statements = statementsOf(client);
    expect(statements[statements.length - 1]).toBe("ROLLBACK");
    expect(statements).not.toContain("COMMIT");
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("refuses a removeVideoIds that isn't a list before writing anything, and rolls back", async () => {
    const client = saving([stored(FIRST, "video")]);
    const error = await rejectionOf(() => updateOwnedCourse(saved(lesson(FIRST, "video")), SAVER, tutor, loose<readonly string[]>(FIRST)));
    expect(isRefusalOf(error, "removeVideoIds")).toBe(true);
    expect(statementsOf(client).some((sql) => /^(UPDATE|DELETE|INSERT) /.test(sql))).toBe(false);
    expect(statementsOf(client)).toContain("ROLLBACK");
    expect(statementsOf(client)).not.toContain("COMMIT");
    expect(client.release).toHaveBeenCalledTimes(1);
  });
});

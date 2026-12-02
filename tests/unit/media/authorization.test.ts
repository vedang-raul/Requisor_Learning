// Who may upload, manage and watch lesson video (plan task 2.4; ARCHITECTURE.md 9.4 and 14.9): the
// rules. authorization-contract.test.ts covers what every check keeps to, whatever its rule. The
// database is mocked as in tests/unit/recording-upload.test.ts: each check runs one query, and the
// rows stand in for what Postgres would return. Every refusal is shown beside an allowed case that
// differs in one thing, so a check that refused everyone would fail these tests too.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { Who } from "@/lib/server/media/authorization";
import {
  assetRow, colleague, courseRow, decide, DELETED_AT, DRAFT, fromAccount, learner, LESSON, loneLearner,
  MANAGE_CHECKS, manageAsset, manageLesson, movedOwner, NO_LIVE_ASSET, NO_MEDIA_ROW, NOT_READY, OTHER_UNI,
  otherAdmin, otherLearner, otherTutor, owner, OWNER, pendingOwner, PLATFORM, query, removedOwner, resetPool,
  type Row, someone, superAdmin, UNI, uniAdmin, upload, watch, watchRow, without,
} from "./fixtures/authorization";

beforeEach(resetPool);

describe("cross-tenant cases (ARCHITECTURE.md 14.9, those before Stage C)", () => {
  it("refuses an upload by an owner who was removed, moved or made pending, as the go-live sees them", async () => {
    expect(await upload(owner)).toBe(true);
    expect(await upload(removedOwner)).toBe(false);
    expect(await upload(movedOwner)).toBe(false);
    expect(await upload(pendingOwner)).toBe(false);
  });

  it("refuses every tutor once the owner's account is deleted, but not the course's admins", async () => {
    // users ON DELETE SET NULL leaves the course with no owner.
    expect(await upload(owner, courseRow({ owner_user_id: null }))).toBe(false);
    expect(await upload(uniAdmin, courseRow({ owner_user_id: null }))).toBe(true);
  });

  it("refuses the previous tutor of a course reassigned meanwhile, and allows the new one", async () => {
    const reassigned = courseRow({ owner_user_id: 99 });
    expect(await upload(owner, reassigned)).toBe(false);
    expect(await upload(someone({ userId: 99, role: "tutor" }), reassigned)).toBe(true);
  });

  it("refuses playback of an asset whose university isn't the course's", async () => {
    expect(await watch(learner)).toBe(true);
    expect(await watch(learner, watchRow({ asset_university_id: OTHER_UNI }))).toBe(false);
    expect(await watch(superAdmin, watchRow({ asset_university_id: OTHER_UNI }))).toBe(false);
    expect(await watch(learner, watchRow({ asset_university_id: null }))).toBe(false);
    expect(await watch(learner, watchRow({ university_id: null, asset_university_id: UNI }))).toBe(false);
  });

  it("refuses a lesson dropped from its course to everyone, super admins included", async () => {
    expect(await upload(superAdmin)).toBe(true);
    expect(await upload(superAdmin, null)).toBe(false);
    expect(await manageLesson(superAdmin, null)).toBe(false);
    expect(await watch(superAdmin)).toBe(true);
    expect(await watch(superAdmin, null)).toBe(false);
  });

  it("lets a university admin upload, manage and preview for their university only", async () => {
    expect(await upload(uniAdmin)).toBe(true);
    expect(await manageLesson(uniAdmin)).toBe(true);
    expect(await watch(uniAdmin, watchRow(DRAFT))).toBe(true);
    expect(await manageAsset(uniAdmin)).toBe(true);
    expect(await upload(otherAdmin)).toBe(false);
    expect(await manageLesson(otherAdmin)).toBe(false);
    expect(await watch(otherAdmin, watchRow(DRAFT))).toBe(false);
    expect(await watch(otherAdmin)).toBe(false); // published too: it isn't their university's course
    expect(await manageAsset(otherAdmin)).toBe(false);
  });

  it("lets a super admin do everything, on university and platform courses", async () => {
    expect(await upload(superAdmin)).toBe(true);
    expect(await upload(superAdmin, courseRow({ owner_user_id: null, university_id: null }))).toBe(true);
    expect(await manageLesson(superAdmin)).toBe(true);
    expect(await watch(superAdmin, watchRow(DRAFT))).toBe(true);
    expect(await watch(superAdmin, watchRow({ ...DRAFT, ...PLATFORM }))).toBe(true);
    expect(await manageAsset(superAdmin)).toBe(true);
    expect(await manageAsset(superAdmin, assetRow({ owner_user_id: null, university_id: null }))).toBe(true);
  });

  it("refuses a pending user every check", async () => {
    expect(await watch(learner)).toBe(true);
    expect(await watch({ ...learner, pending: true })).toBe(false);
    expect(await upload(pendingOwner)).toBe(false);
    expect(await manageLesson(pendingOwner)).toBe(false);
    expect(await manageAsset(pendingOwner)).toBe(false);
  });

  it("plays a platform course's platform video to anyone signed in, with both universities empty", async () => {
    const platform = watchRow(PLATFORM);
    expect(await watch(learner, platform)).toBe(true);
    expect(await watch(otherLearner, platform)).toBe(true);
    expect(await watch(loneLearner, platform)).toBe(true);
  });

  it("keeps a platform course's uploads to its owner and super admins, not a university's admins", async () => {
    const platform = courseRow({ university_id: null });
    expect(await upload(owner, platform)).toBe(true);
    expect(await upload(superAdmin, platform)).toBe(true);
    expect(await upload(uniAdmin, platform)).toBe(false);
    expect(await upload(colleague, platform)).toBe(false);
  });

  it("refuses learners a draft lesson, an unpublished course or a scheduled lesson, which managers may preview", async () => {
    // The query reads all three as visible = false (authorization-contract.test.ts pins the expression).
    expect(await watch(learner)).toBe(true);
    expect(await watch(learner, watchRow(DRAFT))).toBe(false);
    expect(await watch(owner, watchRow(DRAFT))).toBe(true);
  });

  it("refuses a lesson id re-used in another course: the media row must be for the lesson's current course", async () => {
    expect(await watch(learner)).toBe(true);
    expect(await watch(learner, watchRow({ media_course_slug: "older-course" }))).toBe(false);
    expect(await watch(superAdmin, watchRow({ media_course_slug: "older-course" }))).toBe(false);
  });

  it("follows a re-used lesson id to its current course in the manage checks", async () => {
    const elsewhere = courseRow({ owner_user_id: 99, university_id: OTHER_UNI });
    expect(await upload(uniAdmin, elsewhere)).toBe(false);
    expect(await upload(otherAdmin, elsewhere)).toBe(true);
  });

  it("refuses a deleted asset for playback and for management", async () => {
    expect(await watch(learner, watchRow({ asset_deleted_at: DELETED_AT }))).toBe(false);
    expect(await watch(superAdmin, watchRow({ asset_deleted_at: DELETED_AT }))).toBe(false);
    expect(await manageAsset(owner)).toBe(true);
    expect(await manageAsset(owner, assetRow({ deleted_at: DELETED_AT }))).toBe(false);
    expect(await manageAsset(superAdmin, assetRow({ deleted_at: DELETED_AT }))).toBe(false);
  });

  it("refuses a tutor moved to another university the old university's drafts, uploads and assets", async () => {
    expect(await watch(owner, watchRow(DRAFT))).toBe(true);
    expect(await watch(movedOwner, watchRow(DRAFT))).toBe(false);
    expect(await watch(movedOwner)).toBe(false); // published too: it's no longer their university
    expect(await upload(movedOwner)).toBe(false);
    expect(await manageAsset(movedOwner)).toBe(false); // delete, re-render and recaption all ask this
  });

  it("refuses a tutor removed from the university its assets, platform ones included", async () => {
    expect(await manageAsset(owner)).toBe(true);
    expect(await manageAsset(removedOwner)).toBe(false);
    expect(await manageAsset(removedOwner, assetRow({ university_id: null }))).toBe(false);
  });

  it("refuses a member waiting for approval playback", async () => {
    // accessFor gives someone waiting to join no university and pending: true.
    expect(await watch(fromAccount(67, "employee", UNI, "active"))).toBe(true);
    expect(await watch(fromAccount(67, "employee", UNI, "pending"))).toBe(false);
  });

  it("gives a course deleted and re-created with the same slug and lesson ids none of the old videos", async () => {
    // ON DELETE CASCADE removed the old lesson_media rows (media-tables.test.ts), so the lesson has none.
    expect(await watch(superAdmin)).toBe(true);
    expect(await watch(superAdmin, watchRow(NO_MEDIA_ROW))).toBe(false);
    expect(await watch(learner, watchRow(NO_MEDIA_ROW))).toBe(false);
  });
});

describe("the plan's cases (task 2.4)", () => {
  it("gives no playback for a lesson with only a pending upload", async () => {
    expect(await watch(learner)).toBe(true);
    expect(await watch(learner, watchRow(NO_LIVE_ASSET))).toBe(false);
    expect(await watch(owner, watchRow(NO_LIVE_ASSET))).toBe(false);
    expect(await watch(superAdmin, watchRow(NO_LIVE_ASSET))).toBe(false);
    // Both universities are empty on a platform course, which must not stand in for an asset.
    expect(await watch(learner, watchRow({ ...PLATFORM, ...NO_LIVE_ASSET }))).toBe(false);
  });

  it.each(["reading", "code-tutorial"])("refuses a learner a %s lesson with a live video, and lets its managers preview it", async (format) => {
    const notVideo = watchRow({ format });
    expect(await watch(learner)).toBe(true);
    expect(await watch(learner, notVideo)).toBe(false);
    expect(await watch(owner, notVideo)).toBe(true);
    expect(await watch(uniAdmin, notVideo)).toBe(true);
    expect(await watch(superAdmin, notVideo)).toBe(true);
    expect(await watch(colleague, notVideo)).toBe(false);
  });

  it("refuses an upload by a tutor moved to another university who still owns the course", async () => {
    expect(await upload(owner)).toBe(true);
    expect(await upload(movedOwner)).toBe(false);
    expect(await manageLesson(movedOwner)).toBe(false);
  });
});

describe.each(MANAGE_CHECKS)("%s", (_name, check) => {
  const run = (who: Who, row: Row | null = courseRow()) => decide(check, who, row, LESSON);

  it("allows the course's tutor at its university, its university's admins and super admins", async () => {
    expect(await run(owner)).toBe(true);
    expect(await run(uniAdmin)).toBe(true);
    expect(await run(superAdmin)).toBe(true);
  });

  it("allows the owner of a platform course while still a tutor, whatever their university", async () => {
    const platform = courseRow({ university_id: null });
    expect(await run(owner, platform)).toBe(true);
    expect(await run(movedOwner, platform)).toBe(true);
    expect(await run(removedOwner, platform)).toBe(false);
  });

  it("refuses a learner without reading the database", async () => {
    expect(await run(learner)).toBe(false);
    expect(query).not.toHaveBeenCalled();
    expect(await run(owner)).toBe(true);
  });

  it("refuses an owner who is now a learner: unlike canManageLesson, the owner must still be a tutor", async () => {
    expect(await run(owner)).toBe(true);
    expect(await run(removedOwner)).toBe(false);
  });

  it("refuses another university's tutor and admin, who pass only on their own university's courses", async () => {
    expect(await run(otherTutor)).toBe(false);
    expect(await run(otherAdmin)).toBe(false);
    expect(await run(otherTutor, courseRow({ owner_user_id: otherTutor.userId, university_id: OTHER_UNI }))).toBe(true);
    expect(await run(otherAdmin, courseRow({ university_id: OTHER_UNI }))).toBe(true);
  });

  it("refuses a tutor of the course's university who doesn't own it", async () => {
    expect(await run(colleague)).toBe(false);
    expect(await run(colleague, courseRow({ owner_user_id: colleague.userId }))).toBe(true);
  });

  it("refuses a row in a shape it doesn't expect, rather than guessing", async () => {
    expect(await run(superAdmin)).toBe(true);
    const odd = [
      without(courseRow(), "university_id"),
      without(courseRow(), "owner_user_id"),
      courseRow({ university_id: String(UNI) }),
      courseRow({ owner_user_id: String(OWNER) }),
      courseRow({ university_id: 0 }),
    ];
    for (const row of odd) expect(await run(superAdmin, row)).toBe(false);
  });
});

describe("canWatchLessonMedia", () => {
  it("plays a published video lesson's live video to a learner of the course's university", async () => {
    expect(await watch(learner)).toBe(true);
  });

  it("refuses learners of another university, or of none, a university course's video", async () => {
    expect(await watch(learner)).toBe(true);
    expect(await watch(otherLearner)).toBe(false);
    expect(await watch(loneLearner)).toBe(false);
    expect(await watch(otherTutor)).toBe(false);
  });

  it("refuses a lesson with no lesson_media row, managers included", async () => {
    expect(await watch(owner)).toBe(true);
    expect(await watch(learner, watchRow(NO_MEDIA_ROW))).toBe(false);
    expect(await watch(owner, watchRow(NO_MEDIA_ROW))).toBe(false);
  });

  it.each(NOT_READY)("refuses a live asset that is %s, even to super admins", async (status) => {
    expect(await watch(superAdmin)).toBe(true);
    expect(await watch(learner, watchRow({ asset_status: status }))).toBe(false);
    expect(await watch(superAdmin, watchRow({ asset_status: status }))).toBe(false);
  });

  it("lets the course's managers preview a draft, and no other tutor, admin or learner", async () => {
    const draft = watchRow(DRAFT);
    expect(await watch(owner, draft)).toBe(true);
    expect(await watch(uniAdmin, draft)).toBe(true);
    expect(await watch(superAdmin, draft)).toBe(true);
    expect(await watch(learner, draft)).toBe(false);
    expect(await watch(colleague, draft)).toBe(false);
    expect(await watch(otherAdmin, draft)).toBe(false);
    expect(await watch(removedOwner, draft)).toBe(false);
  });

  it("refuses a preview to an owner who is no longer a tutor, at their own university or on a platform course", async () => {
    const demotedOwner = fromAccount(OWNER, "employee", UNI, "active"); // set back to student by set-role
    expect(await watch(owner, watchRow(DRAFT))).toBe(true);
    expect(await watch(demotedOwner, watchRow(DRAFT))).toBe(false);
    expect(await watch(owner, watchRow({ ...DRAFT, ...PLATFORM }))).toBe(true);
    expect(await watch(removedOwner, watchRow({ ...DRAFT, ...PLATFORM }))).toBe(false);
  });

  it("refuses a lesson that doesn't exist", async () => {
    expect(await watch(superAdmin)).toBe(true);
    expect(await watch(superAdmin, null)).toBe(false);
  });

  it("refuses a row in a shape it doesn't expect, rather than guessing", async () => {
    // Without both universities the course would read as a platform course with a platform video.
    const platform = watchRow(PLATFORM);
    expect(await watch(loneLearner, platform)).toBe(true);
    expect(await watch(loneLearner, without(platform, "university_id", "asset_university_id"))).toBe(false);
    expect(await watch(loneLearner, without(platform, "asset_university_id"))).toBe(false);
    expect(await watch(learner, without(watchRow(), "course_slug", "media_course_slug"))).toBe(false);
    expect(await watch(learner, without(watchRow(), "asset_deleted_at"))).toBe(false);
    expect(await watch(learner, without(watchRow(), "asset_status"))).toBe(false);
    expect(await watch(learner, watchRow({ visible: "true" }))).toBe(false);
  });
});

describe("canManageAsset", () => {
  it("allows the asset's owner while the owner rule holds, its university's admins and super admins", async () => {
    expect(await manageAsset(owner)).toBe(true);
    expect(await manageAsset(uniAdmin)).toBe(true);
    expect(await manageAsset(superAdmin)).toBe(true);
  });

  it("allows the owner of a platform asset while still a tutor, whatever their university", async () => {
    const platform = assetRow({ university_id: null });
    expect(await manageAsset(owner, platform)).toBe(true);
    expect(await manageAsset(movedOwner, platform)).toBe(true);
  });

  it("judges by the asset's own university", async () => {
    const theirs = assetRow({ owner_user_id: otherTutor.userId, university_id: OTHER_UNI });
    expect(await manageAsset(otherTutor, theirs)).toBe(true);
    expect(await manageAsset(otherAdmin, theirs)).toBe(true);
    expect(await manageAsset(uniAdmin, theirs)).toBe(false);
    expect(await manageAsset(otherAdmin)).toBe(false);
  });

  it("refuses a university admin a platform asset they don't own", async () => {
    expect(await manageAsset(uniAdmin)).toBe(true);
    expect(await manageAsset(uniAdmin, assetRow({ university_id: null }))).toBe(false);
  });

  it("refuses a tutor of the asset's university who doesn't own it", async () => {
    expect(await manageAsset(colleague)).toBe(false);
    expect(await manageAsset(colleague, assetRow({ owner_user_id: colleague.userId }))).toBe(true);
  });

  it("refuses a learner without reading the database", async () => {
    expect(await manageAsset(learner)).toBe(false);
    expect(query).not.toHaveBeenCalled();
    expect(await manageAsset(owner)).toBe(true);
  });

  it("refuses tutors an asset whose owner's account was deleted, but not its admins", async () => {
    expect(await manageAsset(owner, assetRow({ owner_user_id: null }))).toBe(false);
    expect(await manageAsset(uniAdmin, assetRow({ owner_user_id: null }))).toBe(true);
  });

  it("refuses an asset that doesn't exist", async () => {
    expect(await manageAsset(superAdmin)).toBe(true);
    expect(await manageAsset(superAdmin, null)).toBe(false);
  });

  it("refuses a row in a shape it doesn't expect, rather than guessing", async () => {
    expect(await manageAsset(superAdmin)).toBe(true);
    expect(await manageAsset(superAdmin, without(assetRow(), "deleted_at"))).toBe(false);
    expect(await manageAsset(superAdmin, without(assetRow(), "university_id"))).toBe(false);
    expect(await manageAsset(superAdmin, assetRow({ owner_user_id: String(OWNER) }))).toBe(false);
  });
});

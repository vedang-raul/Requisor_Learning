// The owner-only check of the upload routes (pre-flight C18). GET and DELETE on an upload act for
// the uploader alone: unlike canManageAsset, no university admin passes, and a super admin passes
// only for an upload they started, since the parts and complete calls that follow would put a video
// live in the owner's name. The owner rule of ARCHITECTURE.md 9.4 holds for everyone else: a tutor
// or admin, at the asset's university or on a platform asset. No one passes for a deleted asset. It
// keeps every rule authorization-contract.test.ts pins for the other checks: one read, no
// connection, no lock, pending refused first.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { ownsAsset, type QueryClient, type Who } from "@/lib/server/media/authorization";
import { isRefusalOf, loose } from "./fixtures/errors";
import {
  ASSET, DELETED_AT, LESSON, OTHER_UNI, OWNER, assetRow, colleague, connect, decide, learner, movedOwner, otherAdmin, otherTutor,
  owner, pendingOwner, query, rejectionOf, removedOwner, resetPool, someone, sqlOf, superAdmin, uniAdmin, without, type Row,
} from "./fixtures/authorization";

beforeEach(resetPool);

const owns = (who: Who, row: Row | null = assetRow()): Promise<boolean> => decide(ownsAsset, who, row, ASSET);
const ownAdmin = someone({ userId: OWNER, role: "admin" });

describe("ownsAsset: who passes", () => {
  it("passes the asset's owner, a tutor at the asset's university", async () => {
    expect(await owns(owner)).toBe(true);
  });

  it("passes an owner who is now their university's admin", async () => {
    expect(await owns(ownAdmin)).toBe(true);
  });

  it("passes the owner of a platform asset while still a tutor, whatever their university", async () => {
    const platform = assetRow({ university_id: null });
    expect(await owns(owner, platform)).toBe(true);
    expect(await owns(movedOwner, platform)).toBe(true);
  });

  it("judges by the asset's own university", async () => {
    const theirs = assetRow({ owner_user_id: otherTutor.userId, university_id: OTHER_UNI });
    expect(await owns(otherTutor, theirs)).toBe(true);
    expect(await owns(owner, theirs)).toBe(false);
  });

  // A super admin belongs to no university, but may upload for any lesson (canUploadForLesson), so
  // the asset they start carries the lesson's university.
  it("passes a super admin who owns an asset at a university", async () => {
    expect(await owns(superAdmin, assetRow({ owner_user_id: superAdmin.userId, university_id: 11 }))).toBe(true);
    expect(await owns(superAdmin, assetRow({ owner_user_id: superAdmin.userId, university_id: OTHER_UNI }))).toBe(true);
    expect(await owns(superAdmin, assetRow({ owner_user_id: superAdmin.userId, university_id: null }))).toBe(true);
  });
});

describe("ownsAsset: who is refused (C18's matrix)", () => {
  it.each<readonly [string, Who]>([
    ["a colleague tutor at the same university", colleague],
    ["the university's admin", uniAdmin],
    ["a super admin who didn't start the upload", superAdmin],
    ["another university's tutor", otherTutor],
    ["another university's admin", otherAdmin],
  ])("refuses %s, whom canManageAsset may admit", async (_label, who) => {
    expect(await owns(who)).toBe(false);
  });

  it("refuses an owner moved to another university their old university's asset", async () => {
    expect(await owns(movedOwner)).toBe(false);
  });

  it("refuses an owner made a learner, without reading the database", async () => {
    expect(await owns(removedOwner)).toBe(false);
    expect(await owns(learner)).toBe(false);
    expect(query).not.toHaveBeenCalled();
  });

  it("refuses an owner waiting for approval, before any query", async () => {
    expect(await owns(pendingOwner)).toBe(false);
    expect(await owns({ ...owner, pending: true })).toBe(false);
    expect(query).not.toHaveBeenCalled();
    expect(await owns(owner)).toBe(true);
  });

  it("refuses a deleted asset, even to its owner", async () => {
    expect(await owns(owner, assetRow({ deleted_at: DELETED_AT }))).toBe(false);
    expect(await owns(superAdmin, assetRow({ owner_user_id: superAdmin.userId, deleted_at: DELETED_AT }))).toBe(false);
  });

  it("refuses a super admin who started the upload while they wait for approval, before any query", async () => {
    expect(await owns({ ...superAdmin, pending: true }, assetRow({ owner_user_id: superAdmin.userId }))).toBe(false);
    expect(query).not.toHaveBeenCalled();
  });

  it("refuses an asset whose owner's account was deleted, to everyone", async () => {
    expect(await owns(owner, assetRow({ owner_user_id: null }))).toBe(false);
    expect(await owns(superAdmin, assetRow({ owner_user_id: null }))).toBe(false);
  });

  it("refuses an asset that doesn't exist", async () => {
    expect(await owns(owner, null)).toBe(false);
  });

  it("refuses a row in a shape it doesn't expect, rather than guessing", async () => {
    expect(await owns(owner, without(assetRow(), "deleted_at"))).toBe(false);
    expect(await owns(owner, without(assetRow(), "university_id"))).toBe(false);
    expect(await owns(owner, assetRow({ owner_user_id: String(OWNER) }))).toBe(false);
    expect(await owns(owner, assetRow({ university_id: "11" }))).toBe(false);
  });
});

describe("ownsAsset: its read", () => {
  it("reads the asset's owner, university and deletion by its id, once, with no lock", async () => {
    expect(await owns(owner)).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
    expect(sqlOf()).toBe("SELECT owner_user_id, university_id, deleted_at FROM media_assets WHERE id = $1");
    expect(query.mock.calls[0][1]).toEqual([ASSET]);
    expect(connect).not.toHaveBeenCalled();
  });

  it("runs its one query on the client it is given, never on the pool", async () => {
    const client = { query: jest.fn().mockResolvedValue({ rows: [assetRow()], rowCount: 1 }) };
    expect(await ownsAsset(owner, ASSET, loose<QueryClient>(client))).toBe(true);
    expect(client.query).toHaveBeenCalledTimes(1);
    expect(client.query.mock.calls[0][1]).toEqual([ASSET]);
    expect(query).not.toHaveBeenCalled();
  });
});

describe("ownsAsset: its inputs", () => {
  it.each<readonly [string, unknown]>([
    ["who", null],
    ["who", "tutor"],
    ["who.userId", { ...owner, userId: 0 }],
    ["who.role", { ...owner, role: "student" }],
    ["who.superAdmin", { ...owner, superAdmin: "false" }],
    ["who.universityId", { ...owner, universityId: "11" }],
    ["who.pending", without(owner, "pending")],
  ])("refuses a bad %s with a TypeError naming it, before any query", async (field, bad) => {
    expect(isRefusalOf(await rejectionOf(() => ownsAsset(loose<Who>(bad), ASSET)), field)).toBe(true);
    expect(query).not.toHaveBeenCalled();
  });

  it.each([null, {}, { query: "SELECT 1" }])("refuses the client %p, which has no query function", async (client) => {
    expect(isRefusalOf(await rejectionOf(() => ownsAsset(owner, ASSET, loose<QueryClient>(client))), "client")).toBe(true);
    expect(query).not.toHaveBeenCalled();
  });

  it.each([42, null, "", "not-a-uuid", ASSET.toUpperCase(), `${ASSET} `, LESSON])("refuses the asset id %p without a query", async (bad) => {
    expect(await decide(ownsAsset, owner, assetRow(), loose<string>(bad))).toBe(false);
    expect(query).not.toHaveBeenCalled();
  });
});

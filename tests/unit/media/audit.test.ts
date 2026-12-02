// The media audit log (ARCHITECTURE.md 7.1, plan task 2.3): append-only rows of ids and fixed
// names, written in one statement, inside the caller's transaction when it passes its client.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { QueryClient } from "@/lib/server/media/authorization";
import { AUDIT_ACTIONS, GO_LIVE_CHECKS, writeAudit, type AuditEntry } from "@/lib/server/media/audit";
import { isRefusalOf, loose } from "./fixtures/errors";
import {
  ASSET, LESSON, LIVE_ASSET, OWNER, callWith, fakeClient, poolAnswers, poolConnect, poolQuery, rejectionOf, resetPool,
} from "./fixtures/repository";

const ROOT = join(__dirname, "..", "..", "..");

beforeEach(resetPool);

const created: AuditEntry = { userId: OWNER, action: "upload_create", assetId: ASSET, lessonId: LESSON };
const detached: AuditEntry = { userId: OWNER, action: "detach", assetId: LIVE_ASSET, lessonId: LESSON };

describe("writeAudit", () => {
  it("writes every entry in one INSERT, a column per array, through the client it is given", async () => {
    const client = fakeClient();
    await writeAudit([created, detached], loose<QueryClient>(client));
    expect(client.query).toHaveBeenCalledTimes(1);
    const { sql, params } = callWith(client, "INSERT INTO media_audit");
    expect(sql).toBe(
      "INSERT INTO media_audit (user_id, action, asset_id, lesson_id, detail) "
      + "SELECT * FROM unnest($1::int[], $2::text[], $3::uuid[], $4::text[], $5::text[])",
    );
    expect(params).toEqual([[OWNER, OWNER], ["upload_create", "detach"], [ASSET, LIVE_ASSET], [LESSON, LESSON], [null, null]]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("keeps the failed check in detail for attach_refused, with no user when the asset has no owner", async () => {
    const client = fakeClient();
    await writeAudit([{ userId: null, action: "attach_refused", assetId: ASSET, lessonId: LESSON, detail: "no_owner" }], loose<QueryClient>(client));
    expect(client.calls[0].params).toEqual([[null], ["attach_refused"], [ASSET], [LESSON], ["no_owner"]]);
  });

  it("takes entries with no asset or lesson", async () => {
    const client = fakeClient();
    await writeAudit([{ userId: OWNER, action: "playback_session", assetId: null, lessonId: null, detail: null }], loose<QueryClient>(client));
    expect(client.calls[0].params).toEqual([[OWNER], ["playback_session"], [null], [null], [null]]);
  });

  it("sends nothing for an empty list", async () => {
    const client = fakeClient();
    await writeAudit([], loose<QueryClient>(client));
    expect(client.query).not.toHaveBeenCalled();
  });

  it("uses the shared pool's query when given no client, and never takes a connection", async () => {
    const pool = poolAnswers();
    await writeAudit([created]);
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(poolConnect).not.toHaveBeenCalled();
  });
});

describe("the actions and checks", () => {
  const tables = readFileSync(join(ROOT, "src", "lib", "server", "feature-tables.ts"), "utf8");
  const listAfter = (marker: string): readonly string[] => {
    const match = new RegExp(`${marker} IN \\(([^)]*)\\)`).exec(tables);
    if (match === null) throw new Error(`no ${marker} list in feature-tables.ts`);
    return match[1].split(",").map((item) => item.trim().replace(/^'|'$/g, ""));
  };

  it("are exactly the ones media_audit's CHECK constraints allow", () => {
    expect([...AUDIT_ACTIONS].sort()).toEqual([...listAfter("action")].sort());
    expect([...GO_LIVE_CHECKS].sort()).toEqual([...listAfter("detail")].sort());
  });

  it("are frozen", () => {
    expect(Object.isFrozen(AUDIT_ACTIONS)).toBe(true);
    expect(Object.isFrozen(GO_LIVE_CHECKS)).toBe(true);
  });
});

describe("inputs", () => {
  const BAD_ENTRIES: readonly (readonly [string, unknown])[] = [
    ["entries[0]", null],
    ["entries[0]", "upload_create"],
    ["entries[0].userId", { ...created, userId: 0 }],
    ["entries[0].userId", { ...created, userId: "7" }],
    ["entries[0].userId", { ...created, userId: undefined }],
    ["entries[0].action", { ...created, action: "delete_everything" }],
    ["entries[0].action", { ...created, action: "constructor" }],
    ["entries[0].action", { ...created, action: undefined }],
    ["entries[0].assetId", { ...created, assetId: "not-a-uuid" }],
    ["entries[0].assetId", { ...created, assetId: ASSET.toUpperCase() }],
    ["entries[0].lessonId", { ...created, lessonId: "lesson/1" }],
    ["entries[0].detail", { ...created, action: "attach_refused" }],
    ["entries[0].detail", { ...created, action: "attach_refused", detail: "because" }],
    ["entries[0].detail", { ...created, action: "attach_refused", detail: "toString" }],
    ["entries[0].detail", { ...created, detail: "no_owner" }],
  ];

  it.each(BAD_ENTRIES)("refuses a bad %s before any query", async (field, entry) => {
    const client = fakeClient();
    expect(isRefusalOf(await rejectionOf(() => writeAudit(loose<AuditEntry[]>([entry]), loose<QueryClient>(client))), field)).toBe(true);
    expect(client.query).not.toHaveBeenCalled();
  });

  it("names the entry by its place in the list", async () => {
    const client = fakeClient();
    const refusal = await rejectionOf(() => writeAudit(loose<AuditEntry[]>([created, { ...created, userId: -1 }]), loose<QueryClient>(client)));
    expect(isRefusalOf(refusal, "entries[1].userId")).toBe(true);
  });

  it.each([null, "entries", { length: 1 }])("refuses entries %p, which are no list", async (entries) => {
    expect(isRefusalOf(await rejectionOf(() => writeAudit(loose<AuditEntry[]>(entries), loose<QueryClient>(fakeClient()))), "entries")).toBe(true);
  });

  it.each([null, {}, { query: "SELECT 1" }])("refuses the client %p", async (client) => {
    expect(isRefusalOf(await rejectionOf(() => writeAudit([created], loose<QueryClient>(client))), "client")).toBe(true);
    expect(poolQuery).not.toHaveBeenCalled();
  });
});

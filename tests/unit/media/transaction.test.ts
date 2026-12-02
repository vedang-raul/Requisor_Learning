// One transaction on its own pool connection (plan task 2.3), after course-catalog.ts's
// updateOwnedCourse: BEGIN, COMMIT or ROLLBACK, and the connection always goes back to the pool.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { PoolClient } from "pg";
import { commit, rollBack, withTransaction, type TransactionPool } from "@/lib/server/media/transaction";
import { isRefusalOf, loose } from "./fixtures/errors";
import { connectTo, fakeClient, poolConnect, poolQuery, rejectionOf, resetPool, statementsOf } from "./fixtures/repository";

beforeEach(resetPool);

const selectOne = async (client: PoolClient) => {
  await client.query("SELECT 1");
  return commit("done");
};

describe("withTransaction", () => {
  it("begins, runs the work on its connection, commits, returns the work's value and releases the connection", async () => {
    const client = connectTo(fakeClient());
    expect(await withTransaction(selectOne)).toBe("done");
    expect(statementsOf(client)).toEqual(["BEGIN", "SELECT 1", "COMMIT"]);
    expect(client.release).toHaveBeenCalledTimes(1);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("rolls back a refusal, so it writes nothing, and still returns the refusal", async () => {
    const client = connectTo(fakeClient());
    const refused = await withTransaction(async (tx) => {
      await tx.query("UPDATE something");
      return rollBack({ refused: "upload_exists" });
    });
    expect(refused).toEqual({ refused: "upload_exists" });
    expect(statementsOf(client)).toEqual(["BEGIN", "UPDATE something", "ROLLBACK"]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("rolls back and rethrows when the work throws", async () => {
    const client = connectTo(fakeClient());
    const failure = new Error("work failed");
    expect(await rejectionOf(() => withTransaction(async () => { throw failure; }))).toBe(failure);
    expect(statementsOf(client)).toEqual(["BEGIN", "ROLLBACK"]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("rethrows the work's error, not ROLLBACK's, when the rollback fails too", async () => {
    const client = connectTo(fakeClient([["ROLLBACK", new Error("connection lost")]]));
    const failure = new Error("work failed");
    expect(await rejectionOf(() => withTransaction(async () => { throw failure; }))).toBe(failure);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("rolls back and rethrows when COMMIT fails", async () => {
    const commitFailure = new Error("could not serialize");
    const client = connectTo(fakeClient([["COMMIT", commitFailure]]));
    expect(await rejectionOf(() => withTransaction(selectOne))).toBe(commitFailure);
    expect(statementsOf(client)).toEqual(["BEGIN", "SELECT 1", "COMMIT", "ROLLBACK"]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("releases the connection when BEGIN fails, and never runs the work", async () => {
    const client = connectTo(fakeClient([["BEGIN", new Error("too many connections")]]));
    const work = jest.fn(selectOne);
    expect(await rejectionOf(() => withTransaction(work))).toEqual(new Error("too many connections"));
    expect(work).not.toHaveBeenCalled();
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("never runs the work when no connection can be had", async () => {
    const work = jest.fn(selectOne);
    expect(await rejectionOf(() => withTransaction(work))).toEqual(new Error("no pool connection was set up"));
    expect(work).not.toHaveBeenCalled();
  });

  it("takes a connection from the pool it is given instead of the shared one", async () => {
    const client = fakeClient();
    const pool = { connect: jest.fn().mockResolvedValue(client) };
    expect(await withTransaction(selectOne, loose<TransactionPool>(pool))).toBe("done");
    expect(pool.connect).toHaveBeenCalledTimes(1);
    expect(poolConnect).not.toHaveBeenCalled();
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it.each([null, {}, { connect: "pool" }, "pool"])("refuses the pool %p before connecting", async (pool) => {
    expect(isRefusalOf(await rejectionOf(() => withTransaction(selectOne, loose<TransactionPool>(pool))), "pool")).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it.each([null, "work", {}])("refuses the work %p before connecting", async (work) => {
    const refusal = await rejectionOf(() => withTransaction(loose<typeof selectOne>(work)));
    expect(isRefusalOf(refusal, "work")).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });
});

describe("commit and rollBack", () => {
  it("say what to do with the writes and what to return", () => {
    expect(commit(5)).toEqual({ commit: true, value: 5 });
    expect(rollBack("refused")).toEqual({ commit: false, value: "refused" });
  });
});

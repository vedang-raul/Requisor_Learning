// One database transaction on its own pool connection (plan task 2.3), in course-catalog.ts's
// pattern: BEGIN, then COMMIT or ROLLBACK, and the connection always goes back to the pool. The
// work decides whether to commit, so a refusal rolls back and writes nothing. No AWS call runs
// inside one: callers make those before BEGIN or after the commit (ARCHITECTURE.md 7.2).
import type { Pool, PoolClient } from "pg";
import { db } from "@/lib/server/db";

/** Where a transaction takes its connection: the shared pool, unless a caller passes another. */
export type TransactionPool = Pick<Pool, "connect">;

/** What a transaction's work decided: keep its writes or undo them, and what to return either way. */
export type Settled<T> = { readonly commit: boolean; readonly value: T };

export const commit = <T>(value: T): Settled<T> => ({ commit: true, value });
export const rollBack = <T>(value: T): Settled<T> => ({ commit: false, value });

function checkPool(pool: unknown): asserts pool is TransactionPool {
  if (typeof (pool as { connect?: unknown } | null | undefined)?.connect !== "function") {
    throw new TypeError("pool must have a connect function");
  }
}

/**
 * Runs the work inside BEGIN and COMMIT, or ROLLBACK when the work refuses or throws. A failed
 * ROLLBACK is ignored so the first error is the one that surfaces.
 */
export async function withTransaction<T>(work: (client: PoolClient) => Promise<Settled<T>>, pool: TransactionPool = db): Promise<T> {
  checkPool(pool);
  if (typeof work !== "function") throw new TypeError("work must be a function");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const settled = await work(client);
    await client.query(settled.commit ? "COMMIT" : "ROLLBACK");
    return settled.value;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

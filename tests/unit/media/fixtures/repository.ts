// A pool and transaction client for the media repository tests (plan task 2.3), after
// tests/unit/course-tutor-assignment.test.ts:20-30. Each test file mocks @/lib/server/db itself as
// { query, connect }, since jest.mock is hoisted per file, and this module reads that mocked pool.
// A fake client answers each statement with the rows of the first key its SQL holds, and records
// every statement in order, so tests can check the SQL, its parameters and the lock order.
import { db } from "@/lib/server/db";

export const poolQuery = (db as unknown as { query: jest.Mock }).query;
export const poolConnect = (db as unknown as { connect: jest.Mock }).connect;

export type Row = Readonly<Record<string, unknown>>;
/**
 * Rows, an error to throw, or a function of the parameters, of how often the key was asked before,
 * and of the statement's folded SQL, for a fake that applies a value the SQL itself states.
 */
export type Answer = readonly Row[] | Error | ((params: readonly unknown[], asked: number, sql: string) => readonly Row[]);
export type Answers = readonly (readonly [key: string, answer: Answer])[];
export type Call = { readonly sql: string; readonly params: readonly unknown[] };
export type FakeClient = { readonly query: jest.Mock; readonly release: jest.Mock; readonly calls: readonly Call[] };

/** SQL with its whitespace folded, so a key written on one line matches a statement written over several. */
export const fold = (sql: string): string => sql.replace(/\s+/g, " ").trim();

export function fakeClient(answers: Answers = []): FakeClient {
  const calls: Call[] = [];
  const asked = new Map<string, number>();
  const query = jest.fn(async (sql: string, params: readonly unknown[] = []) => {
    const text = fold(sql);
    calls.push({ sql: text, params });
    const found = answers.find(([key]) => text.includes(key));
    if (found === undefined) return { rows: [], rowCount: 0 };
    const [key, answer] = found;
    const count = asked.get(key) ?? 0;
    asked.set(key, count + 1);
    if (answer instanceof Error) throw answer;
    const rows = typeof answer === "function" ? answer(params, count, text) : answer;
    return { rows, rowCount: rows.length };
  });
  return { query, release: jest.fn(), calls };
}

/** Hands the client out on every db.connect(). */
export function connectTo(client: FakeClient): FakeClient {
  poolConnect.mockResolvedValue(client);
  return client;
}

/** Makes the shared pool's own query answer like a fake client, for functions that take no connection. */
export function poolAnswers(answers: Answers = []): FakeClient {
  const client = fakeClient(answers);
  poolQuery.mockImplementation(client.query);
  return client;
}

/** Starts a test with a pool that answers nothing until the test sets it up. */
export function resetPool(): void {
  poolQuery.mockReset();
  poolConnect.mockReset();
  poolQuery.mockRejectedValue(new Error("no pool query was set up"));
  poolConnect.mockRejectedValue(new Error("no pool connection was set up"));
}

export const statementsOf = (client: FakeClient): readonly string[] => client.calls.map((call) => call.sql);

/** Where the first statement holding the key ran, or -1. */
export const firstIndex = (client: FakeClient, key: string): number => client.calls.findIndex((call) => call.sql.includes(key));

/** The first statement holding the key; a test that expects it fails clearly when it is missing. */
export function callWith(client: FakeClient, key: string): Call {
  const call = client.calls.find((entry) => entry.sql.includes(key));
  if (call === undefined) throw new Error(`no statement holds: ${key}`);
  return call;
}

export const ran = (client: FakeClient, key: string): boolean => firstIndex(client, key) !== -1;

/** What a call rejects with; a call that resolves gives its value, which is no Error. */
export const rejectionOf = (call: () => Promise<unknown>): Promise<unknown> => call().catch((error: unknown) => error);

export const ASSET = "0b9f6c1e-8a1d-4c39-9a51-3f0e2d7c6b5a";
export const OLD_ASSET = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
export const LIVE_ASSET = "2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a";
export const RENDER = "3e4f5a6b-7c8d-4e9f-8a1b-2c3d4e5f6a7b";
export const OTHER_RENDER = "4f5a6b7c-8d9e-4f0a-9b1c-2d3e4f5a6b7c";
export const COURSE = "intro-course";
export const OTHER_COURSE = "other-course";
export const LESSON = "intro-course-lesson-1";
export const UNI = 11;
export const OTHER_UNI = 22;
export const OWNER = 7;
export const CREATED = new Date("2026-11-19T10:00:00.000Z");
export const UPDATED = new Date("2026-11-19T10:05:00.000Z");

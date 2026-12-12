// The statements other caption transactions run on a video's machine translations (FB-LANGS B7, design 3.2
// and 3.4): the lineage an editor save carries onto the translation it replaced, the end of a running
// translation when its language is unticked or removed, and the marks that tell a translated row (class 1)
// and a translation the tutor saved in the editor (class 2) from the tutor's own file (class 3).
// caption-records.ts and the settings change call the first two inside their own transactions, under the
// asset's lock they hold, so the module loads no other caption module and nothing from the AWS SDK.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";
import type { QueryClient } from "@/lib/server/media/authorization";
import { carryLineage, endRunningTranslation, translationMarks } from "@/lib/server/media/caption-lineage";
import {
  ATTEMPT, CAPTION_LINEAGE_SQL as SQL, NEWER_SOURCE, NEW_FILE, OLD_ATTEMPT, SAVED_FILE, SOURCE_FILE, SPANISH_FILE, TUTOR_FILE,
} from "./fixtures/caption-translation";
import { isRefusalOf, loose } from "./fixtures/errors";
import { runtimeReferences } from "./fixtures/module-references";
import { ASSET, fakeClient, poolAnswers, poolQuery, rejectionOf, resetPool, type FakeClient, type Row } from "./fixtures/repository";

beforeEach(resetPool);

const FILE = join(__dirname, "..", "..", "..", "src", "lib", "server", "media", "caption-lineage.ts");
/** A complete attempt's row as the marks read gives it: by default the one that made SPANISH_FILE from SOURCE_FILE. */
const markRow = (changes: Readonly<Record<string, unknown>> = {}): Row => ({
  language: "es", source_language: "en", source_file_id: SOURCE_FILE, file_id: SPANISH_FILE, saved_file_id: null, ...changes,
});

describe("carryLineage (an editor save, design 3.2)", () => {
  it("moves saved_file_id to the editor's new file on the translation whose file or saved file the save replaced, in one statement", async () => {
    const client = fakeClient([[SQL.carry, [{ id: ATTEMPT }]]]);
    expect(await carryLineage(client, ASSET, "es", SPANISH_FILE, SAVED_FILE)).toBe(true);
    expect(client.calls).toEqual([{ sql: SQL.carry, params: [ASSET, "es", SPANISH_FILE, SAVED_FILE] }]);
  });

  // Repeated editor saves keep the lineage: each save's expected file is the one the last save wrote.
  it("matches file_id or saved_file_id, on complete rows of that video and language only", () => {
    expect(SQL.carry).toContain("WHERE asset_id = $1 AND language = $2 AND status = 'complete' AND (file_id = $3 OR saved_file_id = $3)");
    expect(SQL.carry).toContain("SET saved_file_id = $4 WHERE");
  });

  it("answers false when no translation's lineage leads to the replaced file, as for the tutor's own file", async () => {
    const client = fakeClient([[SQL.carry, []]]);
    expect(await carryLineage(client, ASSET, "fr", TUTOR_FILE, NEW_FILE)).toBe(false);
    expect(client.calls).toEqual([{ sql: SQL.carry, params: [ASSET, "fr", TUTOR_FILE, NEW_FILE] }]);
  });

  it.each<readonly [string, (client: FakeClient) => Promise<unknown>]>([
    ["assetId", (client) => carryLineage(client, "x", "es", SPANISH_FILE, SAVED_FILE)],
    ["language", (client) => carryLineage(client, ASSET, "Spanish", SPANISH_FILE, SAVED_FILE)],
    ["expectedFileId", (client) => carryLineage(client, ASSET, "es", SPANISH_FILE.toUpperCase(), SAVED_FILE)],
    ["newFileId", (client) => carryLineage(client, ASSET, "es", SPANISH_FILE, loose(null))],
  ])("refuses a bad %s before any statement", async (field, call) => {
    const client = fakeClient([[SQL.carry, [{ id: ATTEMPT }]]]);
    expect(isRefusalOf(await rejectionOf(() => call(client)), field)).toBe(true);
    expect(client.calls).toEqual([]);
  });
});

describe("endRunningTranslation (an untick or a Remove, design 3.4)", () => {
  it("ends the language's starting attempt held, its reservation lowered to what it sent, in one statement", async () => {
    const client = fakeClient([[SQL.endRunning, [{ id: ATTEMPT }]]]);
    expect(await endRunningTranslation(client, ASSET, "es")).toBe(true);
    expect(client.calls).toEqual([{ sql: SQL.endRunning, params: [ASSET, "es"] }]);
    expect(SQL.endRunning).toContain("SET status = 'held', char_count = LEAST(char_count, sent_chars), completed_at = NOW()");
    expect(SQL.endRunning).toContain("WHERE asset_id = $1 AND language = $2 AND status = 'starting'");
  });

  it("leaves an attempt that has already ended alone, and answers false", async () => {
    const client = fakeClient([[SQL.endRunning, []]]);
    expect(await endRunningTranslation(client, ASSET, "pt-BR")).toBe(false);
    expect(client.calls).toEqual([{ sql: SQL.endRunning, params: [ASSET, "pt-BR"] }]);
  });

  it.each<readonly [string, (client: FakeClient) => Promise<unknown>]>([
    ["assetId", (client) => endRunningTranslation(client, "x", "es")],
    ["language", (client) => endRunningTranslation(client, ASSET, "ES")],
    ["client", () => endRunningTranslation(loose<QueryClient>({}), ASSET, "es")],
  ])("refuses a bad %s before any statement", async (field, call) => {
    const client = fakeClient([[SQL.endRunning, [{ id: ATTEMPT }]]]);
    expect(isRefusalOf(await rejectionOf(() => call(client)), field)).toBe(true);
    expect(client.calls).toEqual([]);
  });
});

describe("translationMarks (who made a row, design 3.2)", () => {
  it("marks a translation's own file machine-made, a file the tutor saved from it in the editor not, and nothing else", async () => {
    const pool = poolAnswers([[SQL.marks, [markRow({ saved_file_id: SAVED_FILE })]]]);
    const marks = await translationMarks(ASSET);
    expect(pool.calls).toEqual([{ sql: SQL.marks, params: [ASSET] }]);
    expect(marks.get(SPANISH_FILE)).toStrictEqual({ language: "es", from: "en", sourceFileId: SOURCE_FILE, machine: true });
    expect(marks.get(SAVED_FILE)).toStrictEqual({ language: "es", from: "en", sourceFileId: SOURCE_FILE, machine: false });
    expect(marks.get(TUTOR_FILE)).toBeUndefined();
    expect(marks.size).toBe(2);
    expect([...marks.values()].every(Object.isFrozen)).toBe(true);
  });

  it("reads every complete translation of the video in one statement, oldest first, so each keeps its own source", async () => {
    const client = fakeClient([[SQL.marks, [markRow({ file_id: NEW_FILE }), markRow({ source_file_id: NEWER_SOURCE })]]]);
    const marks = await translationMarks(ASSET, client);
    expect(marks.get(NEW_FILE)?.sourceFileId).toBe(SOURCE_FILE);
    expect(marks.get(SPANISH_FILE)?.sourceFileId).toBe(NEWER_SOURCE);
    expect(client.calls).toEqual([{ sql: SQL.marks, params: [ASSET] }]);
    expect(poolQuery).not.toHaveBeenCalled();
    expect(SQL.marks).toContain("WHERE asset_id = $1 AND status = 'complete' ORDER BY created_at, id");
  });

  it("gives no marks for a video with no complete translation", async () => {
    poolAnswers([[SQL.marks, []]]);
    expect((await translationMarks(ASSET)).size).toBe(0);
  });

  it.each<readonly [string, Row, string]>([
    ["a language off the allow-list", { language: "fr" }, "language"],
    ["a source language in another case", { source_language: "EN" }, "source_language"],
    ["a translation into its own source language", { source_language: "es" }, "language"],
    ["a source file id that isn't one", { source_file_id: "x" }, "source_file_id"],
    ["a complete row with no file", { file_id: null }, "file_id"],
    ["a saved file id that isn't one", { saved_file_id: OLD_ATTEMPT.toUpperCase() }, "saved_file_id"],
  ])("refuses a damaged row: %s, naming the column", async (_label, changes, column) => {
    poolAnswers([[SQL.marks, [markRow(changes)]]]);
    expect(isRefusalOf(await rejectionOf(() => translationMarks(ASSET)), column)).toBe(true);
  });

  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["a bad asset id", () => translationMarks("x"), "assetId"],
    ["a client without query", () => translationMarks(ASSET, loose<QueryClient>(null)), "client"],
  ])("refuses %s before any statement", async (_label, call, field) => {
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
    expect(poolQuery).not.toHaveBeenCalled();
  });
});

describe("the module", () => {
  // caption-records.ts (B8) and the settings change (C3) import it inside their transactions, and
  // caption-translations.ts loads caption-records.ts, so it may load no caption module at all.
  it("loads no other caption module, so caption-records.ts and the settings change can import it without a cycle", () => {
    const source = ts.createSourceFile(FILE, readFileSync(FILE, "utf8"), ts.ScriptTarget.Latest, true);
    const loaded = runtimeReferences(source);
    expect(loaded.length).toBeGreaterThan(0);
    expect(loaded.filter((specifier) => /caption/.test(specifier))).toEqual([]);
  });

  it("logs nothing: checked in the code itself, comments left out", () => {
    const code = ts.transpileModule(readFileSync(FILE, "utf8"), { compilerOptions: { removeComments: true } }).outputText;
    expect(code).not.toContain("console.");
    expect(code).toContain("media_caption_translations");
  });
});

// A video's caption languages (FB-LANGS B6, design 3.1 and 3.3): one media_caption_settings row per video
// with its spoken language, its ticked languages, those whose translation is still to start (due) and
// whether its automatic captions in the spoken language were removed. A video with no row reads as the
// defaults while it has no caption job and translation is on, and as English alone otherwise; its first
// change writes the row. Every write is one statement run inside its caller's transaction, under the
// asset's lock the caller already holds, and every value goes in as a parameter. The module imports no
// other caption module, so caption-records.ts can call it without a cycle.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";
import { AUTO_LANGUAGES } from "@/lib/media/auto-languages";
import {
  captionSettingsFor, changedSettings, DEFAULT_CAPTION_SETTINGS, effectiveSettings, lockSettings, MADE_BEFORE_SETTINGS, markSpokenRemoved, putDue,
  readCaptionSettings, saveSettings, takeDue, untickLanguage, writeDefaultSettings, writeFirstSettings, type CaptionSettings,
} from "@/lib/server/media/caption-settings";
import { CAPTION_LANGUAGES_MAX } from "@/lib/server/media/fields";
import { CAPTION_SETTINGS_SQL as SQL, NEWEST_JOB_TEST, settingsRow } from "./fixtures/caption-settings";
import { isRefusalOf, loose, thrownBy } from "./fixtures/errors";
import { runtimeReferences } from "./fixtures/module-references";
import { ASSET, callWith, fakeClient, OWNER, poolAnswers, rejectionOf, resetPool, statementsOf, type FakeClient, type Row } from "./fixtures/repository";

beforeEach(resetPool);

const SETTINGS = (spokenLanguage: string, languages: readonly string[], due: readonly string[], spokenRemoved = false): CaptionSettings =>
  loose<CaptionSettings>({ spokenLanguage, languages, due, spokenRemoved });
const ENGLISH_ONLY = SETTINGS("en", ["en"], []);
const BOTH_DUE = SETTINGS("en", ["en", "es"], ["es"]);
const BOTH_MADE = SETTINGS("en", ["en", "es"], []);
const MOVED: readonly Row[] = [{ asset_id: ASSET }];
const DEEP_FROZEN = (settings: CaptionSettings): boolean =>
  Object.isFrozen(settings) && Object.isFrozen(settings.languages) && Object.isFrozen(settings.due);
/** A connection whose statements holding each key answer as given; anything else answers no rows. */
const world = (answers: readonly (readonly [string, readonly Row[]])[] = []): FakeClient => fakeClient(answers);
const refusalOf = (call: () => unknown): string => {
  const error = thrownBy(call);
  return error instanceof TypeError ? error.message : "no TypeError";
};

describe("readCaptionSettings", () => {
  it("reads a row into frozen settings, its lists in the allow-list's order", () => {
    const settings = readCaptionSettings(settingsRow({ languages: ["es", "en"], spoken_removed: true }));
    expect(settings).toEqual({ spokenLanguage: "en", languages: ["en", "es"], due: ["es"], spokenRemoved: true });
    expect(DEEP_FROZEN(settings)).toBe(true);
  });

  it("reads a row with nothing due, and one spoken in Spanish (Part E's)", () => {
    expect(readCaptionSettings(settingsRow({ languages: ["en"], due: [] }))).toEqual(ENGLISH_ONLY);
    expect(readCaptionSettings(settingsRow({ spoken_language: "es", due: ["en"] })))
      .toEqual({ spokenLanguage: "es", languages: ["en", "es"], due: ["en"], spokenRemoved: false });
  });

  it.each<readonly [string, string, unknown]>([
    ["spoken_language", "French", "fr"], ["spoken_language", "a tag in another case", "EN"], ["spoken_language", "Latin American Spanish", "es-419"],
    ["spoken_language", "empty", ""], ["spoken_language", "null", null], ["spoken_language", "a number", 5],
    ["spoken_language", "a name every object inherits", "constructor"],
    ["languages", "text", "en"], ["languages", "null", null], ["languages", "an object", { en: true }], ["languages", "an empty list", []],
    ["languages", "a list without the spoken language", ["es"]], ["languages", "a repeated language", ["en", "en"]],
    ["languages", "a language off the allow-list", ["en", "fr"]], ["languages", "a number in the list", ["en", 5]],
    ["due", "text", "es"], ["due", "null", null], ["due", "the spoken language", ["en"]], ["due", "a language off the allow-list", ["fr"]],
    ["due", "a repeated language", ["es", "es"]],
    ["spoken_removed", "text", "false"], ["spoken_removed", "a number", 0], ["spoken_removed", "null", null], ["spoken_removed", "a missing value", undefined],
  ])("refuses %s as %s, naming the column", (column, _label, value) => {
    expect(refusalOf(() => readCaptionSettings(settingsRow({ [column]: value })))).toMatch(new RegExp(`^${column} must be `));
  });

  it("refuses a due language that isn't ticked, naming due", () => {
    expect(refusalOf(() => readCaptionSettings(settingsRow({ languages: ["en"], due: ["es"] })))).toMatch(/^due must be /);
  });

  it.each([null, "row", 5])("refuses %p as a row", (row) => {
    expect(refusalOf(() => readCaptionSettings(row))).toBe("row must be a media_caption_settings row");
  });

  // The 10-language rule (CAPTION_LANGUAGES_MAX) holds through the allow-list: a list of different
  // automatic languages can't pass it. A longer allow-list must bring the check itself.
  it("needs no check of its own for the 10-language rule while the allow-list is shorter than it", () => {
    expect(AUTO_LANGUAGES.length).toBeLessThanOrEqual(CAPTION_LANGUAGES_MAX);
  });
});

describe("the defaults and effectiveSettings", () => {
  it("defaults to English spoken, English and Spanish ticked, Spanish due (Q3, Q10), and English alone for a video made earlier (L1 c)", () => {
    expect(DEFAULT_CAPTION_SETTINGS).toEqual({ spokenLanguage: "en", languages: ["en", "es"], due: ["es"], spokenRemoved: false });
    expect(MADE_BEFORE_SETTINGS).toEqual({ spokenLanguage: "en", languages: ["en"], due: [], spokenRemoved: false });
    expect([DEEP_FROZEN(DEFAULT_CAPTION_SETTINGS), DEEP_FROZEN(MADE_BEFORE_SETTINGS)]).toEqual([true, true]);
  });

  it.each([[false, true], [true, true], [false, false], [true, false]])("gives a video's own row whatever else holds: jobs %p, translation on %p", (hasJobs, translateOn) => {
    expect(effectiveSettings(BOTH_MADE, { hasJobs, translateOn })).toEqual(BOTH_MADE);
  });

  it("reads a video with no row and no job as the defaults while translation is on", () => {
    expect(effectiveSettings(null, { hasJobs: false, translateOn: true })).toBe(DEFAULT_CAPTION_SETTINGS);
  });

  it.each([[true, true], [false, false], [true, false]])("reads a video with no row as English alone otherwise: jobs %p, translation on %p", (hasJobs, translateOn) => {
    expect(effectiveSettings(null, { hasJobs, translateOn })).toBe(MADE_BEFORE_SETTINGS);
  });

  it("refuses a context that isn't two booleans, and settings that break a rule, naming the field", () => {
    expect(refusalOf(() => effectiveSettings(null, loose({ hasJobs: 1, translateOn: true })))).toMatch(/^context.hasJobs must be /);
    expect(refusalOf(() => effectiveSettings(null, loose({ hasJobs: false })))).toMatch(/^context.translateOn must be /);
    expect(refusalOf(() => effectiveSettings(null, loose(null)))).toMatch(/^context must be /);
    expect(refusalOf(() => effectiveSettings(SETTINGS("en", ["es"], []), { hasJobs: true, translateOn: true }))).toMatch(/^settings.languages must be /);
    expect(refusalOf(() => effectiveSettings(loose("settings"), { hasJobs: true, translateOn: true }))).toMatch(/^settings must be /);
  });
});

describe("changedSettings, the change a settings save writes (3.3)", () => {
  it("puts a newly ticked language that holds no file on due, so it is translated", () => {
    expect(changedSettings(ENGLISH_ONLY, ["en", "es"], [])).toEqual(BOTH_DUE);
  });

  it("leaves a newly ticked language that holds a file off due: the file stays, nothing is translated", () => {
    expect(changedSettings(ENGLISH_ONLY, ["en", "es"], ["en", "es", "fr"])).toEqual(BOTH_MADE);
  });

  it("drops an unticked language from the ticks and from due, and leaves the spoken one", () => {
    expect(changedSettings(BOTH_DUE, ["en"], [])).toEqual(ENGLISH_ONLY);
    expect(changedSettings(BOTH_MADE, ["en"], ["es"])).toEqual(ENGLISH_ONLY);
  });

  it("keeps a language's place on due, or off it, when it stays ticked", () => {
    expect(changedSettings(BOTH_DUE, ["en", "es"], ["es"])).toEqual(BOTH_DUE);
    expect(changedSettings(BOTH_MADE, ["en", "es"], [])).toEqual(BOTH_MADE);
  });

  it("keeps spoken_removed and gives a frozen result in the allow-list's order", () => {
    const changed = changedSettings(SETTINGS("en", ["en"], [], true), ["es", "en"], []);
    expect(changed).toEqual(SETTINGS("en", ["en", "es"], ["es"], true));
    expect(DEEP_FROZEN(changed)).toBe(true);
  });

  it("works from the spoken language Part E may set", () => {
    expect(changedSettings(SETTINGS("es", ["es"], []), ["en", "es"], [])).toEqual(SETTINGS("es", ["en", "es"], ["en"]));
  });

  it.each<readonly [string, unknown]>([
    ["a list without the spoken language", ["es"]], ["an empty list", []], ["a repeated language", ["en", "es", "es"]],
    ["a language off the allow-list", ["en", "fr"]], ["text", "en"],
  ])("refuses %s as the ticks, naming languages", (_label, languages) => {
    expect(refusalOf(() => changedSettings(ENGLISH_ONLY, loose(languages), []))).toMatch(/^languages must be /);
  });

  it.each<readonly [string, unknown]>([["text", "es"], ["a tag in another case", ["ES"]], ["null", null]])("refuses %s as the held languages", (_label, held) => {
    expect(refusalOf(() => changedSettings(ENGLISH_ONLY, ["en"], loose(held)))).toMatch(/^held must be /);
  });

  it("refuses settings that break a rule, naming the field", () => {
    expect(refusalOf(() => changedSettings(SETTINGS("en", ["en"], ["es"]), ["en"], []))).toMatch(/^settings.due must be /);
    expect(refusalOf(() => changedSettings(loose({ ...ENGLISH_ONLY, spokenRemoved: "no" }), ["en"], []))).toMatch(/^settings.spokenRemoved must be /);
  });
});

describe("captionSettingsFor and lockSettings", () => {
  it("captionSettingsFor reads the row unlocked, through the shared pool by default", async () => {
    const pool = poolAnswers([[SQL.find, [settingsRow()]]]);
    expect(await captionSettingsFor(ASSET)).toEqual(BOTH_DUE);
    expect(pool.calls).toEqual([{ sql: SQL.find, params: [ASSET] }]);
  });

  it("captionSettingsFor gives null for a video with no row, through the client it is given", async () => {
    const client = world();
    expect(await captionSettingsFor(ASSET, client)).toBeNull();
    expect(statementsOf(client)).toEqual([SQL.find]);
  });

  it("lockSettings locks and reads the row through the caller's client, or gives null", async () => {
    const client = world([[SQL.lock, [settingsRow({ spoken_removed: true })]]]);
    expect(await lockSettings(client, ASSET)).toEqual(SETTINGS("en", ["en", "es"], ["es"], true));
    expect(await lockSettings(world(), ASSET)).toBeNull();
    expect(client.calls).toEqual([{ sql: SQL.lock, params: [ASSET] }]);
  });

  it("throws the reader's refusal for a damaged row", async () => {
    const failure = await rejectionOf(() => lockSettings(world([[SQL.lock, [settingsRow({ due: ["en"] })]]]), ASSET));
    expect(isRefusalOf(failure, "due")).toBe(true);
  });

  it("refuses a bad client or asset id before any statement", async () => {
    expect(isRefusalOf(await rejectionOf(() => lockSettings(loose({}), ASSET)), "client")).toBe(true);
    const client = world();
    expect(isRefusalOf(await rejectionOf(() => lockSettings(client, "x")), "assetId")).toBe(true);
    expect(isRefusalOf(await rejectionOf(() => captionSettingsFor("x", client)), "assetId")).toBe(true);
    expect(client.calls).toEqual([]);
  });
});

describe("the writes, for a caller holding the asset's lock", () => {
  it("writeDefaultSettings inserts the defaults once, with no one as their writer, and keeps a row already there", async () => {
    const client = world([[SQL.insert, MOVED]]);
    expect(await writeDefaultSettings(client, ASSET)).toBe(true);
    expect(client.calls).toEqual([{ sql: SQL.insert, params: [ASSET, "en", '["en","es"]', '["es"]', false, null] }]);
    expect(await writeDefaultSettings(world(), ASSET)).toBe(false);
  });

  it("writeFirstSettings writes a video's effective settings with the change applied, once, and gives them back", async () => {
    const client = world([[SQL.insert, MOVED]]);
    expect(await writeFirstSettings(client, ASSET, DEFAULT_CAPTION_SETTINGS, ["en"], [], OWNER)).toEqual(ENGLISH_ONLY);
    expect(client.calls).toEqual([{ sql: SQL.insert, params: [ASSET, "en", '["en"]', "[]", false, OWNER] }]);
  });

  it("writeFirstSettings puts a tick of a language with no file on due, and not one that holds a file", async () => {
    const ticked = world([[SQL.insert, MOVED]]);
    expect(await writeFirstSettings(ticked, ASSET, MADE_BEFORE_SETTINGS, ["en", "es"], [], OWNER)).toEqual(BOTH_DUE);
    expect(callWith(ticked, SQL.insert).params).toEqual([ASSET, "en", '["en","es"]', '["es"]', false, OWNER]);
    const held = world([[SQL.insert, MOVED]]);
    expect(await writeFirstSettings(held, ASSET, MADE_BEFORE_SETTINGS, ["en", "es"], ["es"], OWNER)).toEqual(BOTH_MADE);
    expect(callWith(held, SQL.insert).params).toEqual([ASSET, "en", '["en","es"]', "[]", false, OWNER]);
  });

  it("writeFirstSettings throws when the video has a row already, which its caller should have locked and saved", async () => {
    const failure = await rejectionOf(() => writeFirstSettings(world(), ASSET, MADE_BEFORE_SETTINGS, ["en"], [], OWNER));
    expect(failure).toEqual(new Error("the video's caption settings were written already: lock them and save instead"));
  });

  it("saveSettings writes the changed ticks and due list with the person who changed them, and gives them back", async () => {
    const client = world([[SQL.save, MOVED]]);
    expect(await saveSettings(client, ASSET, BOTH_DUE, ["en"], [], OWNER)).toEqual(ENGLISH_ONLY);
    expect(client.calls).toEqual([{ sql: SQL.save, params: [ASSET, '["en"]', "[]", OWNER] }]);
    const ticked = world([[SQL.save, MOVED]]);
    expect(await saveSettings(ticked, ASSET, ENGLISH_ONLY, ["en", "es"], ["fr"], OWNER)).toEqual(BOTH_DUE);
    expect(callWith(ticked, SQL.save).params).toEqual([ASSET, '["en","es"]', '["es"]', OWNER]);
  });

  it("saveSettings throws when the video has no row, whose first change writeFirstSettings writes", async () => {
    const failure = await rejectionOf(() => saveSettings(world(), ASSET, BOTH_DUE, ["en"], [], OWNER));
    expect(failure).toEqual(new Error("the video has no caption settings yet: write its first ones instead"));
  });

  it("untickLanguage takes a ticked language off the ticks and off due in one statement, never the spoken one", async () => {
    const client = world([[SQL.untick, MOVED]]);
    expect(await untickLanguage(client, ASSET, "es", OWNER)).toBe(true);
    expect(client.calls).toEqual([{ sql: SQL.untick, params: [ASSET, "es", OWNER] }]);
    // The spoken one, one not ticked, or no row: the statement's own guards move nothing.
    expect(await untickLanguage(world(), ASSET, "en", OWNER)).toBe(false);
  });

  it("untickLanguage takes any caption language, as Remove does, so a tutor's own file's language moves nothing", async () => {
    const client = world();
    expect(await untickLanguage(client, ASSET, "pt-BR", OWNER)).toBe(false);
    expect(callWith(client, SQL.untick).params).toEqual([ASSET, "pt-BR", OWNER]);
  });

  it("takeDue and putDue each move a language in one statement, and a repeat moves nothing", async () => {
    const take = fakeClient([[SQL.takeDue, (_params, asked) => (asked === 0 ? MOVED : [])]]);
    expect([await takeDue(take, ASSET, "es"), await takeDue(take, ASSET, "es")]).toEqual([true, false]);
    expect(take.calls).toEqual([{ sql: SQL.takeDue, params: [ASSET, "es"] }, { sql: SQL.takeDue, params: [ASSET, "es"] }]);
    const put = fakeClient([[SQL.putDue, (_params, asked) => (asked === 0 ? MOVED : [])]]);
    expect([await putDue(put, ASSET, "es"), await putDue(put, ASSET, "es")]).toEqual([true, false]);
    expect(put.calls).toEqual([{ sql: SQL.putDue, params: [ASSET, "es"] }, { sql: SQL.putDue, params: [ASSET, "es"] }]);
  });

  it("puts on due only a ticked language that isn't spoken and isn't due yet, and takes off only a due one, in the statements' own guards", () => {
    expect(SQL.putDue).toContain("spoken_language <> $2::text AND languages @> jsonb_build_array($2::text) AND NOT (due @> jsonb_build_array($2::text))");
    expect(SQL.takeDue).toContain("WHERE asset_id = $1 AND due @> jsonb_build_array($2::text)");
  });
});

describe("markSpokenRemoved (L3's note: the line's first sentence goes once automatic captions were removed)", () => {
  /** A connection whose statements answer by the newest job's status, as their own SQL tests it. */
  const withNewestJob = (status: string | null): FakeClient => fakeClient([
    [SQL.markRemoved, (_params, _asked, sql) => (sql.includes(NEWEST_JOB_TEST) && status === "complete" ? MOVED : [])],
    [SQL.markRemovedFirst, (_params, _asked, sql) => (sql.includes(NEWEST_JOB_TEST) && status === "complete" ? MOVED : [])],
  ]);

  it("sets the flag on the row in one statement that tests the spoken language's newest job itself, and leaves its box ticked", async () => {
    const client = withNewestJob("complete");
    expect(await markSpokenRemoved(client, ASSET, BOTH_DUE, OWNER)).toBe(true);
    expect(client.calls).toEqual([{ sql: SQL.markRemoved, params: [ASSET, "en", OWNER] }]);
    expect(SQL.markRemoved).not.toContain("languages");
  });

  it("with no row, inserts the made-before reading with the flag set, in one statement with the same test", async () => {
    const client = withNewestJob("complete");
    expect(await markSpokenRemoved(client, ASSET, null, OWNER)).toBe(true);
    expect(client.calls).toEqual([{ sql: SQL.markRemovedFirst, params: [ASSET, "en", '["en"]', "[]", OWNER] }]);
  });

  it.each(["failed", "held", "skipped", "no_speech", "starting", "submitted", null])("writes nothing when the newest job is %s", async (status) => {
    expect(await markSpokenRemoved(withNewestJob(status), ASSET, BOTH_DUE, OWNER)).toBe(false);
    expect(await markSpokenRemoved(withNewestJob(status), ASSET, null, OWNER)).toBe(false);
  });

  it("tests the stored spoken language's own job, which Part E may make Spanish", async () => {
    const client = withNewestJob("complete");
    await markSpokenRemoved(client, ASSET, SETTINGS("es", ["en", "es"], ["en"]), OWNER);
    expect(callWith(client, SQL.markRemoved).params).toEqual([ASSET, "es", OWNER]);
  });
});

describe("every write", () => {
  const writes: readonly (readonly [string, (client: FakeClient) => Promise<unknown>])[] = [
    ["writeDefaultSettings", (client) => writeDefaultSettings(client, ASSET)],
    ["writeFirstSettings", (client) => writeFirstSettings(client, ASSET, MADE_BEFORE_SETTINGS, ["en", "es"], [], OWNER)],
    ["saveSettings", (client) => saveSettings(client, ASSET, BOTH_DUE, ["en"], [], OWNER)],
    ["untickLanguage", (client) => untickLanguage(client, ASSET, "es", OWNER)],
    ["markSpokenRemoved", (client) => markSpokenRemoved(client, ASSET, BOTH_DUE, OWNER)],
    ["markSpokenRemoved with no row", (client) => markSpokenRemoved(client, ASSET, null, OWNER)],
    ["takeDue", (client) => takeDue(client, ASSET, "es")],
    ["putDue", (client) => putDue(client, ASSET, "es")],
  ];
  const everything: readonly (readonly [string, readonly Row[]])[] = Object.values(SQL).map((sql) => [sql, MOVED] as const);

  it.each(writes)("%s runs one pinned statement, with every value as a parameter", async (_name, write) => {
    const client = world(everything);
    await write(client);
    expect(client.calls).toHaveLength(1);
    const [{ sql }] = client.calls;
    expect(Object.values(SQL)).toContain(sql);
    expect([ASSET, String(OWNER), "'en'", "'es'", "\"en\"", "'[]'", "true,", "false"].filter((value) => sql.includes(value))).toEqual([]);
  });

  it.each(writes)("%s refuses a client without query before anything else", async (_name, write) => {
    expect(isRefusalOf(await rejectionOf(() => write(loose({}))), "client")).toBe(true);
  });

  it.each<readonly [string, string, (client: FakeClient) => Promise<unknown>]>([
    ["assetId", "writeDefaultSettings", (client) => writeDefaultSettings(client, "x")],
    ["assetId", "writeFirstSettings", (client) => writeFirstSettings(client, "x", MADE_BEFORE_SETTINGS, ["en"], [], OWNER)],
    ["userId", "writeFirstSettings", (client) => writeFirstSettings(client, ASSET, MADE_BEFORE_SETTINGS, ["en"], [], 0)],
    ["languages", "writeFirstSettings", (client) => writeFirstSettings(client, ASSET, MADE_BEFORE_SETTINGS, ["es"], [], OWNER)],
    ["assetId", "saveSettings", (client) => saveSettings(client, ASSET.toUpperCase(), BOTH_DUE, ["en"], [], OWNER)],
    ["userId", "saveSettings", (client) => saveSettings(client, ASSET, BOTH_DUE, ["en"], [], loose("7"))],
    ["settings.languages", "saveSettings", (client) => saveSettings(client, ASSET, SETTINGS("en", [], []), ["en"], [], OWNER)],
    ["assetId", "untickLanguage", (client) => untickLanguage(client, "x", "es", OWNER)],
    ["language", "untickLanguage", (client) => untickLanguage(client, ASSET, "Spanish", OWNER)],
    ["userId", "untickLanguage", (client) => untickLanguage(client, ASSET, "es", -1)],
    ["assetId", "markSpokenRemoved", (client) => markSpokenRemoved(client, "x", null, OWNER)],
    ["userId", "markSpokenRemoved", (client) => markSpokenRemoved(client, ASSET, null, 1.5)],
    ["settings.spokenLanguage", "markSpokenRemoved", (client) => markSpokenRemoved(client, ASSET, SETTINGS("fr", ["fr"], []), OWNER)],
    ["assetId", "takeDue", (client) => takeDue(client, "x", "es")],
    ["language", "takeDue", (client) => takeDue(client, ASSET, loose("fr"))],
    ["assetId", "putDue", (client) => putDue(client, "x", "es")],
    ["language", "putDue", (client) => putDue(client, ASSET, loose("es-419"))],
  ])("refuses a bad %s for %s before any statement", async (field, _name, write) => {
    const client = world(everything);
    expect(isRefusalOf(await rejectionOf(() => write(client)), field)).toBe(true);
    expect(client.calls).toEqual([]);
  });
});

describe("the module", () => {
  const FILE = join(__dirname, "..", "..", "..", "src", "lib", "server", "media", "caption-settings.ts");

  // caption-records.ts calls it from inside its own transactions (B8), and so do the translation and
  // settings-change modules, so it may load none of them (design B6 and consequence 33).
  it("loads no other caption module, so every caption transaction can call it without a cycle", () => {
    const source = ts.createSourceFile(FILE, readFileSync(FILE, "utf8"), ts.ScriptTarget.Latest, true);
    const loaded = runtimeReferences(source);
    expect(loaded.length).toBeGreaterThan(0);
    expect(loaded.filter((specifier) => /caption/.test(specifier))).toEqual([]);
  });
});

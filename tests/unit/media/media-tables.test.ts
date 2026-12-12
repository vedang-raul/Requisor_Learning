import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isContainer } from "@/lib/media/keys";
import { PART_SIZE, S3_MAX_PARTS } from "@/lib/media/parts";
import {
  ASSET_TRANSITIONS, INITIAL_ASSET_STATUS, INITIAL_RENDER_STATUS, RENDER_TRANSITIONS, TERMINAL_RENDER_STATUSES, type Transition,
} from "@/lib/media/state";
import { ASSIGNMENT_NDA_TABLES, MEDIA_TABLES } from "@/lib/server/feature-tables";
import { ACTIVE_CAPTION_JOB_STATUSES, CAPTION_JOB_ERRORS, CAPTION_JOB_STATUSES } from "@/lib/server/media/caption-jobs";
import { TRANSLATION_ERRORS, TRANSLATION_STATUSES } from "@/lib/server/media/caption-translations";
import { CAPTION_CUES_MAX, CAPTION_LABEL_MAX } from "@/lib/server/media/fields";

// Every fresh copy of the db module hands out the client the case set up, so a catalog loaded
// inside jest.isolateModules talks to it too. Nothing here reaches a database.
const mockConnect = jest.fn();
jest.mock("@/lib/server/db", () => ({
  db: { query: jest.fn(), connect: (...args: unknown[]) => mockConnect(...args) },
}));

const ROOT = join(__dirname, "..", "..", "..");

/** SQL without its line comments, with whitespace folded, so only the statements' text is compared. */
const fold = (sql: string): string => sql.replace(/--[^\n]*/g, " ").replace(/\s+/g, " ").trim();

/** A SQL string's statements, folded. MEDIA_TABLES puts no semicolon inside a literal. */
const statementsOf = (sql: string): readonly string[] =>
  fold(sql).split(";").map((statement) => statement.trim()).filter((statement) => statement !== "");

const MEDIA_STATEMENTS = statementsOf(MEDIA_TABLES);

/** The one CREATE TABLE statement for `table` in MEDIA_TABLES. */
function createTable(table: string): string {
  const found = MEDIA_STATEMENTS.filter((statement) => statement.startsWith(`CREATE TABLE IF NOT EXISTS ${table} (`));
  if (found.length !== 1) throw new Error(`MEDIA_TABLES has ${found.length} CREATE TABLE statements for ${table}`);
  return found[0];
}

/** A CREATE TABLE's column and constraint definitions: its body split at the top-level commas. */
function definitions(table: string): readonly string[] {
  const statement = createTable(table);
  const body = statement.slice(statement.indexOf("(") + 1, statement.lastIndexOf(")"));
  const split = [...body].reduce(
    (acc, char) => {
      const depth = acc.depth + (char === "(" ? 1 : 0) - (char === ")" ? 1 : 0);
      return char === "," && acc.depth === 0
        ? { depth, parts: [...acc.parts, acc.current], current: "" }
        : { depth, parts: acc.parts, current: acc.current + char };
    },
    { depth: 0, parts: [] as readonly string[], current: "" },
  );
  return [...split.parts, split.current].map((part) => part.trim());
}

/** One column's definition, found by the column's name. */
function column(table: string, name: string): string {
  const found = definitions(table).filter((definition) => definition.split(" ")[0] === name);
  if (found.length !== 1) throw new Error(`${table} has ${found.length} definitions of ${name}`);
  return found[0];
}

/** The quoted values of a definition's IN (...) list, sorted. */
function inList(definition: string): readonly string[] {
  const list = /\bIN \(([^)]*)\)/.exec(definition);
  if (!list) throw new Error(`no IN list in: ${definition}`);
  return list[1].split(",").map((value) => value.trim().replace(/^'(.*)'$/, "$1")).sort();
}

/** Every status a state machine names, from its edges and its first status, sorted. */
const statusesOf = <S extends string>(edges: Readonly<Record<string, Transition<S>>>, initial: S): readonly S[] =>
  [...new Set([initial, ...Object.values(edges).flatMap((edge) => [...edge.from, edge.to])])].sort();

const quoted = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(",");

const ASSET_STATUSES = ["awaiting_upload", "uploading", "uploaded", "processing", "ready", "failed", "rejected", "quarantined", "deleting", "deleted"];
const RENDER_STATUSES = ["queued", "submitted", "complete", "error", "canceled"];
// ARCHITECTURE.md 7.1's media_audit actions, and the checks a refused go-live can name.
const AUDIT_ACTIONS = ["upload_create", "upload_complete", "attach", "attach_refused", "detach", "playback_session", "render", "delete", "report", "quarantine", "release"];
const REFUSAL_DETAILS = ["lesson_not_in_course", "university_mismatch", "no_owner", "owner_not_allowed"];
// Both sides are booleans that are never NULL (action is NOT NULL), so the CHECK can't pass as unknown.
const AUDIT_DETAIL_CHECK = "CHECK ((action = 'attach_refused') = (detail IS NOT NULL))";
// A caption job's statuses, in the CHECK's order: skipped (the main session's ruling) comes last.
const CAPTION_JOB_STATUS_LIST = ["starting", "submitted", "complete", "no_speech", "held", "failed", "skipped"];
// A machine translation's statuses, in the CHECK's order, and the fixed error codes its module writes
// (FB-LANGS, design 3.1 and 3.4), taken from caption-translations.ts's frozen lists (B7; B1 had them written
// out here until that module came), so the CHECK and the module can't drift apart.
const TRANSLATION_STATUS_LIST = TRANSLATION_STATUSES;
const TRANSLATION_ERROR_LIST = TRANSLATION_ERRORS;
// Both sides are booleans that are never NULL (status is NOT NULL), so the CHECK can't pass as unknown.
const TRANSLATION_ERROR_CHECK = "CHECK ((status = 'failed') = (error_code IS NOT NULL))";
const SENT_CHARS_CHECK = "CHECK (sent_chars <= char_count)";

// Each table's definitions, folded, in order. Ids with no foreign key are deliberate: an asset of
// a deleted university must stop matching its courses, and audit rows outlive what they name.
const EXPECTED: Readonly<Record<string, readonly string[]>> = {
  media_assets: [
    "id UUID PRIMARY KEY",
    "university_id INT NULL",
    "owner_user_id INT NULL REFERENCES users(id) ON DELETE SET NULL",
    "kind VARCHAR(16) NOT NULL CHECK (kind IN ('video','audio'))",
    `status VARCHAR(24) NOT NULL CHECK (status IN (${quoted(ASSET_STATUSES)}))`,
    "source_key TEXT NOT NULL",
    "container VARCHAR(8) NOT NULL CHECK (container IN ('webm','mp4','mov','mkv'))",
    "source VARCHAR(16) NOT NULL CHECK (source IN ('file','recording'))",
    "file_name VARCHAR(200) NULL",
    "source_bytes BIGINT NULL",
    "duration_ms INT NULL",
    "upload_id TEXT NULL",
    "current_render_id UUID NULL",
    "created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
    "updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
    "deleted_at TIMESTAMPTZ NULL",
  ],
  media_upload_parts: [
    "asset_id UUID NOT NULL REFERENCES media_assets(id) ON DELETE CASCADE",
    "part_number INT NOT NULL CHECK (part_number BETWEEN 1 AND 10000)",
    "etag TEXT NOT NULL",
    "size_bytes BIGINT NOT NULL",
    "PRIMARY KEY (asset_id, part_number)",
  ],
  media_renders: [
    "id UUID PRIMARY KEY",
    "asset_id UUID NOT NULL REFERENCES media_assets(id)",
    "kind VARCHAR(16) NOT NULL CHECK (kind IN ('transcode','edit'))",
    "edit JSONB NULL",
    "job_id TEXT NULL",
    `status VARCHAR(16) NOT NULL CHECK (status IN (${quoted(RENDER_STATUSES)}))`,
    "master_playlist TEXT NULL",
    "media_playlists JSONB NULL",
    "renditions JSONB NULL",
    "content_key_wrapped BYTEA NOT NULL",
    "duration_ms INT NULL",
    "error_code VARCHAR(64) NULL",
    "error_message TEXT NULL",
    "checked_at TIMESTAMPTZ NULL",
    "poster_key TEXT NULL",
    "created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
    "completed_at TIMESTAMPTZ NULL",
  ],
  media_audit: [
    "id BIGSERIAL PRIMARY KEY",
    "at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
    "user_id INT NULL REFERENCES users(id) ON DELETE SET NULL",
    `action VARCHAR(32) NOT NULL CHECK (action IN (${quoted(AUDIT_ACTIONS)}))`,
    "asset_id UUID NULL",
    "lesson_id VARCHAR(120) NULL",
    `detail VARCHAR(40) NULL CHECK (detail IS NULL OR detail IN (${quoted(REFUSAL_DETAILS)}))`,
    AUDIT_DETAIL_CHECK,
  ],
  media_captions: [
    "asset_id UUID NOT NULL REFERENCES media_assets(id) ON DELETE CASCADE",
    "language VARCHAR(16) NOT NULL",
    "label VARCHAR(40) NOT NULL",
    "source VARCHAR(16) NOT NULL CHECK (source IN ('upload','transcribe'))",
    "file_id UUID NOT NULL UNIQUE",
    "cue_count INT NOT NULL CHECK (cue_count BETWEEN 1 AND 20000)",
    "uploaded_by INT NULL REFERENCES users(id) ON DELETE SET NULL",
    "created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
    "updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
    "PRIMARY KEY (asset_id, language)",
  ],
  media_caption_jobs: [
    "id UUID PRIMARY KEY",
    "asset_id UUID NOT NULL",
    "render_id UUID NOT NULL",
    "language VARCHAR(16) NOT NULL",
    `status VARCHAR(16) NOT NULL CHECK (status IN (${quoted(CAPTION_JOB_STATUS_LIST)}))`,
    "error_code VARCHAR(40) NULL",
    "started_by INT NULL REFERENCES users(id) ON DELETE SET NULL",
    "checked_at TIMESTAMPTZ NULL",
    "created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
    "completed_at TIMESTAMPTZ NULL",
  ],
  // FB-LANGS (design 3.1): one row per video, and one row per translation attempt. Every column the
  // design needs is here from the start, since no ALTER may come later.
  media_caption_settings: [
    "asset_id UUID PRIMARY KEY REFERENCES media_assets(id) ON DELETE CASCADE",
    "spoken_language VARCHAR(16) NOT NULL",
    "languages JSONB NOT NULL CHECK (jsonb_typeof(languages) = 'array')",
    "due JSONB NOT NULL CHECK (jsonb_typeof(due) = 'array')",
    "spoken_removed BOOLEAN NOT NULL DEFAULT FALSE",
    "updated_by INT NULL REFERENCES users(id) ON DELETE SET NULL",
    "created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
    "updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
  ],
  media_caption_translations: [
    "id UUID PRIMARY KEY",
    "asset_id UUID NOT NULL",
    "language VARCHAR(16) NOT NULL",
    "source_language VARCHAR(16) NOT NULL",
    "source_file_id UUID NOT NULL",
    "replaces_file_id UUID NULL",
    `status VARCHAR(16) NOT NULL CHECK (status IN (${quoted(TRANSLATION_STATUS_LIST)}))`,
    "error_code VARCHAR(40) NULL",
    "char_count INT NOT NULL CHECK (char_count >= 0)",
    "sent_chars INT NOT NULL DEFAULT 0 CHECK (sent_chars >= 0)",
    "file_id UUID NULL UNIQUE",
    "saved_file_id UUID NULL",
    "started_by INT NULL REFERENCES users(id) ON DELETE SET NULL",
    "checked_at TIMESTAMPTZ NULL",
    "created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
    "completed_at TIMESTAMPTZ NULL",
    TRANSLATION_ERROR_CHECK,
    SENT_CHARS_CHECK,
  ],
  lesson_media: [
    "lesson_id VARCHAR(120) PRIMARY KEY",
    "course_slug VARCHAR(80) NOT NULL REFERENCES courses(slug) ON DELETE CASCADE",
    "asset_id UUID NULL UNIQUE REFERENCES media_assets(id)",
    "pending_asset_id UUID NULL UNIQUE REFERENCES media_assets(id)",
    "attached_by INT NULL REFERENCES users(id) ON DELETE SET NULL",
    "attached_at TIMESTAMPTZ NULL",
    "CHECK (asset_id <> pending_asset_id)",
  ],
};

const OWNER_INDEX = "CREATE INDEX IF NOT EXISTS media_assets_owner_status_idx ON media_assets (owner_user_id, status, created_at)";
const COURSE_INDEX = "CREATE INDEX IF NOT EXISTS lesson_media_course_idx ON lesson_media (course_slug)";
const RENDER_INDEX = "CREATE INDEX IF NOT EXISTS media_renders_asset_idx ON media_renders (asset_id, created_at, id)";
const ACTIVE_RENDER_INDEX =
  "CREATE UNIQUE INDEX IF NOT EXISTS media_renders_one_active_idx ON media_renders (asset_id) WHERE status IN ('queued','submitted')";
const JOB_INDEX = "CREATE INDEX IF NOT EXISTS media_caption_jobs_asset_idx ON media_caption_jobs (asset_id, created_at, id)";
const ACTIVE_JOB_INDEX =
  "CREATE UNIQUE INDEX IF NOT EXISTS media_caption_jobs_one_active_idx ON media_caption_jobs (asset_id) WHERE status IN ('starting','submitted')";
const TRANSLATION_INDEX =
  "CREATE INDEX IF NOT EXISTS media_caption_translations_asset_idx ON media_caption_translations (asset_id, language, created_at, id)";
const ACTIVE_TRANSLATION_INDEX =
  "CREATE UNIQUE INDEX IF NOT EXISTS media_caption_translations_one_active_idx ON media_caption_translations (asset_id, language) WHERE status IN ('starting')";
const TRANSLATION_DAY_INDEX = "CREATE INDEX IF NOT EXISTS media_caption_translations_day_idx ON media_caption_translations (created_at)";
// FB-LANGS added two tables and three indexes to the 13 statements before it (design section 8).
const MEDIA_STATEMENT_COUNT = 18;

/** The SQL scripts/migrate.js runs: its one template literal, read as text and never run. */
function migrateSql(): string {
  const text = readFileSync(join(ROOT, "scripts", "migrate.js"), "utf8");
  const open = "p.query(`";
  const start = text.indexOf(open);
  const end = text.indexOf("`)", start);
  if (start < 0 || end < 0) throw new Error("scripts/migrate.js has no p.query template literal");
  return fold(text.slice(start + open.length, end));
}

describe("MEDIA_TABLES", () => {
  it("has every table and column, each defined as ARCHITECTURE.md 7.1 and the plan's task 2.1 say", () => {
    for (const [table, expected] of Object.entries(EXPECTED)) expect([table, definitions(table)]).toEqual([table, expected]);
  });

  it("creates the generic media tables first, each naming only users and the tables before it, and lesson_media last", () => {
    expect(MEDIA_STATEMENTS.map((statement) => statement.split(" (")[0])).toEqual([
      "CREATE TABLE IF NOT EXISTS media_assets",
      "CREATE INDEX IF NOT EXISTS media_assets_owner_status_idx ON media_assets",
      "CREATE TABLE IF NOT EXISTS media_upload_parts",
      "CREATE TABLE IF NOT EXISTS media_renders",
      "CREATE INDEX IF NOT EXISTS media_renders_asset_idx ON media_renders",
      "CREATE UNIQUE INDEX IF NOT EXISTS media_renders_one_active_idx ON media_renders",
      "CREATE TABLE IF NOT EXISTS media_audit",
      "CREATE TABLE IF NOT EXISTS media_captions",
      "CREATE TABLE IF NOT EXISTS media_caption_jobs",
      "CREATE INDEX IF NOT EXISTS media_caption_jobs_asset_idx ON media_caption_jobs",
      "CREATE UNIQUE INDEX IF NOT EXISTS media_caption_jobs_one_active_idx ON media_caption_jobs",
      "CREATE TABLE IF NOT EXISTS media_caption_settings",
      "CREATE TABLE IF NOT EXISTS media_caption_translations",
      "CREATE INDEX IF NOT EXISTS media_caption_translations_asset_idx ON media_caption_translations",
      "CREATE UNIQUE INDEX IF NOT EXISTS media_caption_translations_one_active_idx ON media_caption_translations",
      "CREATE INDEX IF NOT EXISTS media_caption_translations_day_idx ON media_caption_translations",
      "CREATE TABLE IF NOT EXISTS lesson_media",
      "CREATE INDEX IF NOT EXISTS lesson_media_course_idx ON lesson_media",
    ]);
    const tables = Object.keys(EXPECTED);
    const strays = tables.flatMap((table, index) => {
      const allowed = ["users", ...tables.slice(0, index), ...(table === "lesson_media" ? ["courses"] : [])];
      const named = [...createTable(table).matchAll(/REFERENCES (\w+)\(/g)].map((match) => match[1]);
      return named.filter((name) => !allowed.includes(name)).map((name) => `${table} -> ${name}`);
    });
    expect(strays).toEqual([]);
  });

  it("drops, truncates and alters nothing: every statement creates", () => {
    expect(MEDIA_STATEMENTS).toHaveLength(MEDIA_STATEMENT_COUNT);
    expect(MEDIA_STATEMENTS.filter((statement) => !statement.startsWith("CREATE "))).toEqual([]);
    expect(MEDIA_TABLES).not.toMatch(/\b(?:DROP|TRUNCATE|ALTER)\b/i);
    expect(MEDIA_TABLES).not.toContain("$$");
  });

  it("creates every table and index only if it does not exist yet", () => {
    const creates = [...MEDIA_TABLES.matchAll(/\bCREATE\s+(?:UNIQUE\s+)?(\w+)\s+(IF\s+NOT\s+EXISTS\s)?/gi)];
    expect(creates).toHaveLength(MEDIA_STATEMENT_COUNT);
    expect(creates.filter(([, kind, guard]) => !/^(?:TABLE|INDEX)$/i.test(kind) || !guard).map(([text]) => text)).toEqual([]);
  });

  it("is in scripts/migrate.js too, statement for statement, once each, in order, after users and courses", () => {
    expect(MEDIA_STATEMENTS).toHaveLength(MEDIA_STATEMENT_COUNT);
    // Both files hold their SQL in template literals, so these would end or interpolate it.
    expect(MEDIA_TABLES).not.toMatch(/`|\$\{/);
    const migrate = migrateSql();
    const counts = MEDIA_STATEMENTS.map((statement) => [statement, migrate.split(`${statement};`).length - 1]);
    expect(counts.filter(([, count]) => count !== 1)).toEqual([]);
    const at = MEDIA_STATEMENTS.map((statement) => migrate.indexOf(`${statement};`));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at[0]).toBeGreaterThan(migrate.indexOf("CREATE TABLE IF NOT EXISTS users ("));
    expect(at[0]).toBeGreaterThan(migrate.indexOf("CREATE TABLE IF NOT EXISTS courses ("));
  });

  it("deletes a course's lesson_media rows with the course", () => {
    expect(column("lesson_media", "course_slug")).toBe("course_slug VARCHAR(80) NOT NULL REFERENCES courses(slug) ON DELETE CASCADE");
  });

  it("deletes an asset's caption rows with the asset and keeps them when the uploader goes", () => {
    expect(column("media_captions", "asset_id")).toBe("asset_id UUID NOT NULL REFERENCES media_assets(id) ON DELETE CASCADE");
    expect(column("media_captions", "uploaded_by")).toBe("uploaded_by INT NULL REFERENCES users(id) ON DELETE SET NULL");
  });

  // A job row outlives its asset, as media_audit's rows do: a hard delete must never take paid jobs out of
  // the daily counts (5.3a's security review).
  it("keeps an asset's caption jobs after the asset, keeps them when the starter goes, and gives asset_id and render_id no foreign key", () => {
    expect(column("media_caption_jobs", "asset_id")).toBe("asset_id UUID NOT NULL");
    expect(column("media_caption_jobs", "started_by")).toBe("started_by INT NULL REFERENCES users(id) ON DELETE SET NULL");
    expect(column("media_caption_jobs", "render_id")).toBe("render_id UUID NOT NULL");
  });

  it("checks a job's status against caption-jobs.ts's statuses, and lets an asset have one starting or submitted job at a time", () => {
    expect(inList(column("media_caption_jobs", "status"))).toEqual([...CAPTION_JOB_STATUSES].sort());
    expect(MEDIA_STATEMENTS).toContain(JOB_INDEX);
    expect(MEDIA_STATEMENTS).toContain(ACTIVE_JOB_INDEX);
    expect(inList(ACTIVE_JOB_INDEX)).toEqual([...ACTIVE_CAPTION_JOB_STATUSES].sort());
  });

  // The main session's ruling: a skipped row records that the tutor's own English was there when
  // the video was checked. It never ran a job, so it is no active job and the index leaves it out.
  it("lists skipped last among the statuses, and never as an active one", () => {
    expect(CAPTION_JOB_STATUSES).toEqual(CAPTION_JOB_STATUS_LIST);
    expect(CAPTION_JOB_STATUSES[CAPTION_JOB_STATUSES.length - 1]).toBe("skipped");
    expect(ACTIVE_CAPTION_JOB_STATUSES).not.toContain("skipped");
    expect(inList(ACTIVE_JOB_INDEX)).not.toContain("skipped");
  });

  it("holds every error code and caption language the job module writes", () => {
    const longest = Math.max(...CAPTION_JOB_ERRORS.map((code) => code.length));
    expect(column("media_caption_jobs", "error_code")).toBe("error_code VARCHAR(40) NULL");
    expect(longest).toBeLessThanOrEqual(40);
    expect(column("media_caption_jobs", "language")).toBe(column("media_captions", "language"));
    expect(column("media_caption_jobs", "language")).toBe("language VARCHAR(16) NOT NULL");
  });

  // FB-LANGS (design 3.1): a translation row outlives its asset, as a caption job's does, so a hard
  // delete never takes paid characters out of the day's sum.
  it("keeps an asset's translations after the asset, keeps them when the starter goes, and gives asset_id no foreign key", () => {
    expect(column("media_caption_translations", "asset_id")).toBe("asset_id UUID NOT NULL");
    expect(column("media_caption_translations", "started_by")).toBe("started_by INT NULL REFERENCES users(id) ON DELETE SET NULL");
    expect(createTable("media_caption_translations")).not.toContain("REFERENCES media_assets");
  });

  it("ties error_code to failed with a CHECK, as media_audit ties detail: a failed row always has its code, no other row has one", () => {
    expect(definitions("media_caption_translations")).toContain(TRANSLATION_ERROR_CHECK);
    expect(column("media_caption_translations", "status")).toMatch(/^status VARCHAR\(16\) NOT NULL /);
  });

  it("never lets the characters sent pass the characters reserved, and counts both from 0", () => {
    expect(definitions("media_caption_translations")).toContain(SENT_CHARS_CHECK);
    expect(column("media_caption_translations", "char_count")).toBe("char_count INT NOT NULL CHECK (char_count >= 0)");
    expect(column("media_caption_translations", "sent_chars")).toBe("sent_chars INT NOT NULL DEFAULT 0 CHECK (sent_chars >= 0)");
  });

  it("checks a translation's status against the design's list, and lets a language have one starting translation at a time", () => {
    expect(inList(column("media_caption_translations", "status"))).toEqual([...TRANSLATION_STATUS_LIST].sort());
    expect(MEDIA_STATEMENTS).toContain(ACTIVE_TRANSLATION_INDEX);
    expect(inList(ACTIVE_TRANSLATION_INDEX)).toEqual(["starting"]);
  });

  // The newest attempt per language is one backward scan, and the day's characters are summed by age.
  it("indexes a video's translations by language and age with the id last, and every translation by age", () => {
    expect(MEDIA_STATEMENTS).toContain(TRANSLATION_INDEX);
    expect(MEDIA_STATEMENTS).toContain(TRANSLATION_DAY_INDEX);
  });

  it("deletes a video's caption settings with the video, and keeps them when the tutor who changed them goes", () => {
    expect(column("media_caption_settings", "asset_id")).toBe("asset_id UUID PRIMARY KEY REFERENCES media_assets(id) ON DELETE CASCADE");
    expect(column("media_caption_settings", "updated_by")).toBe("updated_by INT NULL REFERENCES users(id) ON DELETE SET NULL");
  });

  it("holds the ticked languages and those still to start as JSON arrays", () => {
    expect(column("media_caption_settings", "languages")).toBe("languages JSONB NOT NULL CHECK (jsonb_typeof(languages) = 'array')");
    expect(column("media_caption_settings", "due")).toBe("due JSONB NOT NULL CHECK (jsonb_typeof(due) = 'array')");
  });

  it("records whether the spoken language's automatic captions were removed: never NULL, false until they are", () => {
    expect(column("media_caption_settings", "spoken_removed")).toBe("spoken_removed BOOLEAN NOT NULL DEFAULT FALSE");
  });

  it("holds every translation error code, and each language in media_captions.language's own definition", () => {
    const longest = Math.max(...TRANSLATION_ERROR_LIST.map((code) => code.length));
    expect(column("media_caption_translations", "error_code")).toBe("error_code VARCHAR(40) NULL");
    expect(longest).toBeLessThanOrEqual(40);
    const asLanguage = (definition: string): string => definition.replace(/^\w+ /, "language ");
    expect(column("media_caption_translations", "language")).toBe(column("media_captions", "language"));
    expect(asLanguage(column("media_caption_translations", "source_language"))).toBe(column("media_captions", "language"));
    expect(asLanguage(column("media_caption_settings", "spoken_language"))).toBe(column("media_captions", "language"));
  });

  it("makes both pointers UNIQUE and writes their CHECK with <>, which lets a row with both empty pass", () => {
    expect(column("lesson_media", "asset_id")).toMatch(/^asset_id UUID NULL UNIQUE /);
    expect(column("lesson_media", "pending_asset_id")).toMatch(/^pending_asset_id UUID NULL UNIQUE /);
    expect(definitions("lesson_media")).toContain("CHECK (asset_id <> pending_asset_id)");
    expect(createTable("lesson_media")).not.toMatch(/IS DISTINCT FROM/i);
  });

  it("checks source against the part sizes' sources, and indexes the open-upload count by owner", () => {
    expect(inList(column("media_assets", "source"))).toEqual(Object.keys(PART_SIZE).sort());
    expect(MEDIA_STATEMENTS).toContain(OWNER_INDEX);
    expect(MEDIA_STATEMENTS).toContain(COURSE_INDEX);
  });

  it("indexes an asset's renders by age with the id last, so one backward scan finds the newest render", () => {
    expect(MEDIA_STATEMENTS).toContain(RENDER_INDEX);
  });

  it("lets an asset have one queued or submitted render at a time: the render statuses that can still move", () => {
    expect(MEDIA_STATEMENTS).toContain(ACTIVE_RENDER_INDEX);
    const stillMoving = statusesOf(RENDER_TRANSITIONS, INITIAL_RENDER_STATUS).filter((status) => !TERMINAL_RENDER_STATUSES.includes(status));
    expect(inList(ACTIVE_RENDER_INDEX)).toEqual(stillMoving);
  });

  it("ties detail to attach_refused with a CHECK, as audit.ts does: that row always names its check, no other row has one", () => {
    expect(definitions("media_audit").slice(-1)).toEqual([AUDIT_DETAIL_CHECK]);
    expect(column("media_audit", "action")).toMatch(/^action VARCHAR\(32\) NOT NULL /);
    expect(column("media_audit", "detail")).toContain("CHECK (detail IS NULL OR detail IN (");
  });

  it("lists exactly the asset statuses of ARCHITECTURE.md 7.2 and the render statuses of 7.3", () => {
    expect(inList(column("media_assets", "status"))).toEqual(statusesOf(ASSET_TRANSITIONS, INITIAL_ASSET_STATUS));
    expect(inList(column("media_renders", "status"))).toEqual(statusesOf(RENDER_TRANSITIONS, INITIAL_RENDER_STATUS));
  });

  it("accepts only the containers and part numbers the media core accepts", () => {
    const containers = inList(column("media_assets", "container"));
    expect(containers).toEqual(["mkv", "mov", "mp4", "webm"]);
    expect(containers.filter((value) => !isContainer(value))).toEqual([]);
    expect(column("media_upload_parts", "part_number")).toContain(`CHECK (part_number BETWEEN 1 AND ${S3_MAX_PARTS})`);
  });

  it("accepts only the cue counts and caption names the caption checks accept", () => {
    expect(column("media_captions", "cue_count")).toContain(`CHECK (cue_count BETWEEN 1 AND ${CAPTION_CUES_MAX})`);
    expect(column("media_captions", "label")).toBe(`label VARCHAR(${CAPTION_LABEL_MAX}) NOT NULL`);
  });
});

describe("ensureCourseCatalog", () => {
  const env = process.env as Record<string, string | undefined>;
  const saved = env.MEDIA_PIPELINE;
  const setPipeline = (value: string | undefined) => {
    if (value === undefined) delete env.MEDIA_PIPELINE;
    else env.MEDIA_PIPELINE = value;
  };
  afterEach(() => setPipeline(saved));

  /** A fresh copy of the catalog: it remembers its first run, so each case loads its own. */
  function freshEnsureCourseCatalog(): () => Promise<void> {
    let ensure: () => Promise<void> = () => Promise.reject(new Error("the catalog did not load"));
    jest.isolateModules(() => {
      ({ ensureCourseCatalog: ensure } = require("@/lib/courses/course-catalog") as typeof import("@/lib/courses/course-catalog"));
    });
    return ensure;
  }

  /** The SQL of one run. Every seed batch reads as done, so nothing is seeded. */
  async function catalogSqlWith(pipeline: string | undefined): Promise<readonly string[]> {
    setPipeline(pipeline);
    const client = {
      query: jest.fn(async (text: string) => ({ rows: text.startsWith("SELECT 1 FROM course_catalog_metadata") ? [{}] : [] })),
      release: jest.fn(),
    };
    mockConnect.mockReset();
    mockConnect.mockResolvedValue(client);
    await freshEnsureCourseCatalog()();
    expect(client.release).toHaveBeenCalledTimes(1);
    return client.query.mock.calls.map(([text]) => text);
  }

  it.each([["unset", undefined], ["off", "off"], ["on", "on"]])(
    "runs MEDIA_TABLES once, straight after the course tables, with MEDIA_PIPELINE %s",
    async (_label, pipeline) => {
      const sql = await catalogSqlWith(pipeline);
      const nda = sql.indexOf(ASSIGNMENT_NDA_TABLES);
      expect(nda).toBeGreaterThan(-1);
      expect(sql[nda + 1]).toBe(MEDIA_TABLES);
      expect(sql.filter((text) => text === MEDIA_TABLES)).toHaveLength(1);
    },
  );
});

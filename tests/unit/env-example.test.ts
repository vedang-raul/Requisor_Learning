import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import * as ts from "typescript";
import { loadMediaConfig, MediaConfigError, type MediaConfigProblem } from "@/lib/media/config";
import { LECTURE_V1_CLIP_MARGIN_SECONDS } from "@/lib/media/profiles/lecture-v1";
import { LABEL_RULE, REGION_RULE, TRANSLATE_REGION } from "@/lib/media/rules";
import type { MediaConfig, MediaEnv } from "@/lib/media/types";
import { expectedBucketOwner } from "@/lib/server/media/clients";
import { mediaCspHosts } from "@/lib/server/media/csp-hosts";
import { mediaRequestAllowed } from "@/lib/server/media/dev-guard";
import { mediaResidency } from "@/lib/server/media/residency";
import { getMediaSettings, resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { TEST_MEDIA_ENV } from "./media/fixtures/config";
import { TEST_OLD_WRAP_SECRET, TEST_SETTINGS_ENV, TEST_WRAP_SECRET } from "./media/fixtures/settings";

// .env.example is in a public repo, comments included: names and placeholders only (plan task
// 2.12). This test holds its lecture-video block to the code. It takes the setting names from a
// scan of src/ and scripts/, which sees a name only when it is written whole: as a string
// (read("MEDIA_ENV"), env["MEDIA_ENV"]), as any object's property (process.env.MEDIA_ENV) or in
// a destructuring (const { MEDIA_ENV } = process.env). A name built from pieces, in a template or
// a concatenation, is not seen, so new code must write each setting's name whole, as config.ts's
// read() calls do. hls.js's own names of the same shape (MEDIA_ERROR, MEDIA_ENDED and others, taken
// from its type file) are not settings, and no setting may share one. The tests check that every setting the code reads is listed once; that no
// line lists, and no comment names, a setting the code doesn't read; that every setting line is
// the commented "# NAME=value"; that what `npm run dev:local` sets is warned against and never
// listed; that the block's required settings, defaults, bounds and rules match the code; and that
// nowhere in the file is a secret filled in or an access key id or account id written, and every
// bucket, ARN account and key prefix is a placeholder. A failure names lines, settings or missing
// phrases, never what a line holds.

type Env = Record<string, string | undefined>;
type Assignment = { readonly name: string; readonly value: string; readonly line: number };

const ROOT = resolve(__dirname, "..", "..");
const CODE_FOLDERS: readonly string[] = ["src", "scripts"];
const CODE_FILE = /\.[cm]?[jt]sx?$/;
// The media pipeline's own settings, and the AWS ones its settings loader reads (config.ts). Any
// whole string of this shape in src/ or scripts/ counts as a read, so an event name or an error
// code must not take it, except hls.js's own (HLS_NAMES).
const SETTING = /^(?:MEDIA|MEDIACONVERT|AWS)_[A-Z0-9_]+$/;
const SETTING_IN_TEXT = /\b(?:MEDIA|MEDIACONVERT|AWS)_[A-Z0-9_]+\b/g;
const MAY_NAME_A_SETTING = /(?:MEDIA|MEDIACONVERT|AWS)_/;
// One setting per line, as in an env file; an optional one is commented out ("# NAME=value").
const ASSIGNMENT = /^(?:#\s*)?([A-Z][A-Z0-9_]*)=(.*)$/;
// dotenv also reads NAME = value, export NAME=value and NAME: value, which the line checks here
// would not see. And the file is copied to .env.local as it is, so a setting left uncommented
// would be set there. Every line that sets one must be the commented "# NAME=value".
const SETS_A_SETTING = /\b(?:MEDIA|MEDIACONVERT|AWS)_[A-Z0-9_]+\s*(?:=|:\s)/;
const CANONICAL = /^# (?:MEDIA|MEDIACONVERT|AWS)_[A-Z0-9_]+=/;
// Settings whose value must stay empty in a public file.
const SECRET_NAME = /SECRET|ACCESS_KEY_ID/;
// An AWS account id is 12 digits; an access key id starts AKIA (long-term) or ASIA (temporary).
const ACCOUNT_ID = /\d{12}/;
const ACCESS_KEY_ID = /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/;
// A resource's name in a public file: a bucket's is a placeholder alone, an ARN's account is the
// placeholder, and a key prefix holds one.
const PLACEHOLDERS: readonly (readonly [names: RegExp, form: RegExp])[] = [
  [/_BUCKET$/, /^<[a-z-]+>$/],
  [/_ARN$/, /^arn:aws:[a-z0-9-]+:[a-z0-9-]*:<account-id>:/],
  [/_PREFIX$/, /<[a-z-]+>/],
];
// Neither required nor given a default: the switch itself, and the AWS credentials, which the
// AWS SDK reads and the media settings check only for both being set.
const NEITHER: readonly string[] = ["MEDIA_PIPELINE", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_PROFILE"];
const TOKEN_SECRET = "MEDIA_PLAYBACK_TOKEN_SECRET";
const WRAP_SECRETS = "MEDIA_KEY_WRAP_SECRETS";

const { devLocalCommand } = require("../../scripts/dev-local.js") as {
  devLocalCommand: (env: Env) => { readonly args: readonly string[]; readonly env: Env };
};

function codeFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return codeFiles(path);
    return entry.isFile() && CODE_FILE.test(entry.name) ? [path] : [];
  });
}

/** The key a destructuring reads: MEDIA_ENV in { MEDIA_ENV } and in { MEDIA_ENV: label }. */
function bindingKey(element: ts.BindingElement): readonly string[] {
  const key = element.propertyName ?? element.name;
  return ts.isIdentifier(key) ? [key.text] : [];
}

/** The settings a node names, written whole (see the header). */
function settingsAt(node: ts.Node): readonly string[] {
  const names = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? [node.text]
    : ts.isPropertyAccessExpression(node) ? [node.name.text]
    : ts.isObjectBindingPattern(node) ? node.elements.flatMap(bindingKey)
    : [];
  return names.filter((name) => SETTING.test(name));
}

function settingsNamedIn(source: ts.SourceFile): readonly string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    found.push(...settingsAt(node));
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function settingsInFile(file: string): readonly string[] {
  const text = readFileSync(file, "utf8");
  return MAY_NAME_A_SETTING.test(text) ? settingsNamedIn(ts.createSourceFile(file, text, ts.ScriptTarget.Latest)) : [];
}

/** The settings an environment sets, whatever else it sets. */
const settingsSetBy = (env: Env): readonly string[] => Object.keys(env).filter((name) => SETTING.test(name));

// The names of that shape hls.js itself declares, for its events and error types.
const HLS_NAMES: readonly string[] = [
  ...new Set(readFileSync(join(ROOT, "node_modules", "hls.js", "dist", "hls.d.ts"), "utf8").match(SETTING_IN_TEXT) ?? []),
].sort();

const READ_BY_CODE: readonly string[] = [
  ...new Set(CODE_FOLDERS.flatMap((folder) => codeFiles(join(ROOT, folder))).flatMap(settingsInFile)),
].filter((name) => !HLS_NAMES.includes(name)).sort();
// Set by `npm run dev:local` for its server alone; the media routes' dev guard trusts it.
const SET_BY_DEV_LOCAL: readonly string[] = settingsSetBy(devLocalCommand({}).env);
const LISTED: readonly string[] = READ_BY_CODE.filter((name) => !SET_BY_DEV_LOCAL.includes(name));

const assignmentsOf = (lines: readonly string[]): readonly Assignment[] => lines.flatMap((text, index) => {
  const match = ASSIGNMENT.exec(text);
  return match ? [{ name: match[1], value: match[2].trim(), line: index + 1 }] : [];
});
const lineNumbersOf = (lines: readonly string[], test: (line: string) => boolean): readonly number[] =>
  lines.flatMap((line, index) => (test(line) ? [index + 1] : []));
const isProse = (line: string | undefined): boolean =>
  line !== undefined && line.startsWith("#") && line !== "#" && !ASSIGNMENT.test(line);
const textOf = (lines: readonly string[]): string => lines.map((line) => line.replace(/^#\s*/, "")).join(" ");
const namesIn = (text: string): readonly string[] => [...new Set(text.match(SETTING_IN_TEXT) ?? [])].sort();
/** The phrases a text leaves out. A failure shows them, not the text. */
const unsaid = (text: string, phrases: readonly string[]): readonly string[] => phrases.filter((phrase) => !text.includes(phrase));
/** The form a setting's value takes in a public file when it is a resource's name. */
const placeholderFormOf = (name: string): RegExp | undefined =>
  SETTING.test(name) ? PLACEHOLDERS.find(([names]) => names.test(name))?.[1] : undefined;

/** What would leak from a public file, by line number or setting name, never by value. */
function publicFileProblems(lines: readonly string[]): readonly string[] {
  const assignments = assignmentsOf(lines);
  const isRealName = ({ name, value }: Assignment): boolean => {
    const form = placeholderFormOf(name);
    return form !== undefined && value !== "" && !form.test(value);
  };
  return [
    ...lineNumbersOf(lines, (line) => ACCOUNT_ID.test(line)).map((line) => `line ${line} holds 12 digits in a row, an account id's form`),
    ...lineNumbersOf(lines, (line) => ACCESS_KEY_ID.test(line)).map((line) => `line ${line} holds an access key id`),
    ...assignments.filter(({ name, value }) => SECRET_NAME.test(name) && value !== "").map(({ name }) => `${name} is filled in`),
    ...assignments.filter(isRealName).map(({ name }) => `${name} is not a placeholder`),
  ];
}

/** The lines that set a setting in any form but the commented, canonical "# NAME=value". */
const nonCanonicalLines = (lines: readonly string[]): readonly number[] =>
  lineNumbersOf(lines, (line) => SETS_A_SETTING.test(line) && !CANONICAL.test(line));

/** Setting names in a file's comments that the code doesn't read. */
const unreadNamesInComments = (lines: readonly string[]): readonly string[] =>
  namesIn(textOf(lines.filter(isProse))).filter((name) => !READ_BY_CODE.includes(name));

const EXAMPLE = readFileSync(join(ROOT, ".env.example"), "utf8");
const LINES: readonly string[] = EXAMPLE.split(/\r?\n/).map((line) => line.trim());
const ASSIGNMENTS = assignmentsOf(LINES);
const SETTING_LINES = ASSIGNMENTS.filter(({ name }) => SETTING.test(name));
const linesFor = (name: string): readonly Assignment[] => ASSIGNMENTS.filter((line) => line.name === name);
const namesOf = (lines: readonly Assignment[]): readonly string[] => lines.map(({ name }) => name);
// The lecture video block: from its heading to the next heading, or to the end of the file.
const BLOCK_START = LINES.findIndex((line) => line.startsWith("# ── Lecture video"));
const BLOCK_END = LINES.findIndex((line, index) => index > BLOCK_START && line.startsWith("# ──"));
const BLOCK: readonly string[] = BLOCK_START < 0 ? [] : LINES.slice(BLOCK_START, BLOCK_END < 0 ? LINES.length : BLOCK_END);
/** The block's comments as one text, so a sentence can be found across line breaks. */
const PROSE = textOf(BLOCK.filter(isProse));

/** The comment over a setting: the comment lines just above the run of setting lines it is in. */
function commentFor(name: string): string {
  const [assignment] = linesFor(name);
  if (assignment === undefined) return "";
  let top = assignment.line - 1;
  while (top > 0 && ASSIGNMENT.test(LINES[top - 1])) top -= 1;
  const end = top;
  while (isProse(LINES[top - 1])) top -= 1;
  return textOf(LINES.slice(top, end));
}

/** What getMediaSettings refuses in an environment, read afresh; empty when it accepts it. */
function problemsFor(env: MediaEnv): readonly MediaConfigProblem[] {
  resetMediaSettingsForTests();
  try {
    getMediaSettings(env);
    return [];
  } catch (error) {
    if (error instanceof MediaConfigError) return error.problems;
    throw error;
  } finally {
    resetMediaSettingsForTests();
  }
}
const variablesFor = (env: MediaEnv): readonly string[] => problemsFor(env).map(({ variable }) => variable);
const withSetting = (name: string, value: string | undefined): MediaEnv => ({ ...TEST_SETTINGS_ENV, [name]: value });
const reasonFor = (name: string, value: string): string =>
  problemsFor(withSetting(name, value)).find(({ variable }) => variable === name)?.reason ?? "";
const requiredByCode = (): readonly string[] => LISTED.filter((name) => problemsFor(withSetting(name, undefined))
  .some(({ variable, reason }) => variable === name && reason.startsWith("is required")));
/** The core's settings from the made-up ones with one changed, or null when it refuses them. */
function configWith(name: string, value: string | undefined): MediaConfig | null {
  try {
    return loadMediaConfig({ ...TEST_MEDIA_ENV, [name]: value });
  } catch (error) {
    if (error instanceof MediaConfigError) return null;
    throw error;
  }
}
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A comment's word for a default: "(default 600)", "14400 (4 hours, the default)" or "off (the default)". */
const statesDefault = (value: string): RegExp =>
  new RegExp(`\\(default ${escaped(value)}\\)|\\b${escaped(value)} \\((?:[^()]*, )?the default\\)`);
const plural = (count: number, unit: string): string => `${count} ${unit}${count === 1 ? "" : "s"}`;

describe("the checks themselves", () => {
  const scan = (code: string): readonly string[] => settingsNamedIn(ts.createSourceFile("sample.ts", code, ts.ScriptTarget.Latest));

  it.each([
    ["a string", 'read("MEDIA_A");'],
    ["an index", 'process.env["MEDIA_A"];'],
    ["a property of process.env", "process.env.MEDIA_A;"],
    ["a property of any object", "vars.MEDIA_A;"],
    ["a destructuring", "const { MEDIA_A } = process.env;"],
    ["a destructuring that renames", "const { MEDIA_A: label } = process.env;"],
    ["a destructured parameter", "function f({ MEDIA_A }: Env) { return MEDIA_A; }"],
    ["a cast", "(process.env as Env).MEDIA_A;"],
    ["a non-null assertion", "env!.MEDIA_A;"],
  ])("sees a setting named whole in %s", (_label, code) => {
    expect(scan(code)).toContain("MEDIA_A");
  });

  // hls.js names its own events and error types this way (Events.MEDIA_ENDED, ErrorTypes.MEDIA_ERROR),
  // and the player has to read them from hls.js's statics, so its own type file says which they are.
  it("does not count hls.js's own names, which the player reads from hls.js's statics", () => {
    expect(HLS_NAMES).toEqual(expect.arrayContaining(["MEDIA_ENDED", "MEDIA_ERROR"]));
    expect(READ_BY_CODE.filter((name) => HLS_NAMES.includes(name))).toEqual([]);
  });

  it("lists no setting that shares a name with hls.js, which the scan would miss", () => {
    expect(namesOf(SETTING_LINES).filter((name) => HLS_NAMES.includes(name))).toEqual([]);
  });

  it.each([
    ["a template with a substitution", "process.env[`MEDIA_${name}`];"],
    ["a concatenation", 'process.env["MEDIA_" + name];'],
    ["a name in lowercase", 'read("media_a");'],
    ["a name with another prefix", 'read("NEXT_PUBLIC_A");'],
  ])("does not see a setting in %s", (_label, code) => {
    expect(scan(code)).toEqual([]);
  });

  it("takes only settings from what dev:local sets, whatever else it sets one day", () => {
    expect(settingsSetBy({ ...devLocalCommand({}).env, NODE_OPTIONS: "--max-old-space-size=4096" })).toEqual(["MEDIA_DEV_LOOPBACK"]);
  });

  const lineOf = (name: string): number => linesFor(name)[0]?.line ?? 0;
  const appended = (line: string): readonly string[] => [...LINES, line];
  const replaced = (name: string, value: string): readonly string[] =>
    LINES.map((line) => (line.startsWith(`# ${name}=`) ? `# ${name}=${value}` : line));
  const account = String(TEST_MEDIA_ENV.MEDIACONVERT_ROLE_ARN).split(":")[4];
  // Built here, so no file in the repo holds an access key id's form.
  const accessKeyId = `AKIA${"Z".repeat(16)}`;

  it.each([
    ["an account id in a comment", () => appended(`# e.g. ${TEST_MEDIA_ENV.MEDIA_KMS_KEY_ARN}`),
      () => [`line ${LINES.length + 1} holds 12 digits in a row, an account id's form`]],
    ["an account id in an ARN", () => replaced("MEDIACONVERT_ROLE_ARN", String(TEST_MEDIA_ENV.MEDIACONVERT_ROLE_ARN)),
      () => [`line ${lineOf("MEDIACONVERT_ROLE_ARN")} holds 12 digits in a row, an account id's form`, "MEDIACONVERT_ROLE_ARN is not a placeholder"]],
    ["a bucket's real name", () => replaced("MEDIA_ORIGINALS_BUCKET", "acme-media-originals-main"),
      () => ["MEDIA_ORIGINALS_BUCKET is not a placeholder"]],
    ["a bucket name that is only partly a placeholder", () => replaced("MEDIA_DELIVERY_BUCKET", "acme-media-delivery-<env>"),
      () => ["MEDIA_DELIVERY_BUCKET is not a placeholder"]],
    ["a real key prefix", () => replaced("MEDIA_KEY_PREFIX", "dev-jdoe/"), () => ["MEDIA_KEY_PREFIX is not a placeholder"]],
    ["a filled-in secret", () => replaced(TOKEN_SECRET, "x".repeat(40)), () => [`${TOKEN_SECRET} is filled in`]],
    ["an access key id in a comment", () => appended(`# pasted by mistake: ${accessKeyId}`),
      () => [`line ${LINES.length + 1} holds an access key id`]],
  ])("finds %s in a public file", (_label, lines, problems) => {
    expect(publicFileProblems(lines())).toEqual(problems());
  });

  it("names lines and settings, never what they hold", () => {
    const leaky = [...replaced(TOKEN_SECRET, "x".repeat(40)), `# ${accessKeyId}`, `# account ${account}`];
    const shown = publicFileProblems(leaky).join("\n");
    expect(shown).not.toContain(accessKeyId);
    expect(shown).not.toContain(account);
    expect(shown).not.toContain("x".repeat(40));
  });

  it.each([
    ["spaces around =", "# MEDIA_CAPTIONS = off"],
    ["export", "# export MEDIA_CAPTIONS=off"],
    ["dotenv's colon form", "# MEDIA_CAPTIONS: off"],
    ["a doubled #", "## MEDIA_CAPTIONS=off"],
    ["an example inside a comment", "# e.g. MEDIA_CAPTIONS = off"],
    ["no # at all", "MEDIA_CAPTIONS=off"],
  ])("finds a setting line written with %s", (_label, line) => {
    expect(nonCanonicalLines(appended(line))).toEqual([LINES.length + 1]);
  });

  it("leaves the canonical form, and comments that name a setting, alone", () => {
    expect(nonCanonicalLines(["# MEDIA_CAPTIONS=off", "# MEDIA_CAPTIONS is checked, but nothing uses it yet."])).toEqual([]);
  });

  it("finds a setting named in a comment that the code doesn't read", () => {
    expect(unreadNamesInComments(appended("# Required unless MEDIA_LABEL is prod."))).toEqual(["MEDIA_LABEL"]);
  });

  it.each([
    ["600", "a whole number from 60 to 900 (default 600)", true],
    ["14400", "1 to 14400 (4 hours, the default)", true],
    ["off", "off (the default), upload or auto", true],
    ["600", "a whole number from 60 to 900 (default 6000)", false],
    ["upload", "off (the default), upload or auto", false],
  ])("reads whether a default of %s is stated in %p", (value, comment, stated) => {
    expect(statesDefault(value).test(comment)).toBe(stated);
  });
});

describe(".env.example: the lecture video settings", () => {
  it("finds the settings in the code and the block in the file", () => {
    // Anchors: with an empty scan, the next test would pass with nothing to check, and the one
    // after would blame .env.example rather than the scan. Without the block's heading, every
    // check of what the block says would fail on a missing phrase.
    expect(READ_BY_CODE).toEqual(expect.arrayContaining(["MEDIA_PIPELINE", TOKEN_SECRET, "AWS_REGION"]));
    expect(SET_BY_DEV_LOCAL).toContain("MEDIA_DEV_LOOPBACK");
    expect(READ_BY_CODE).toEqual(expect.arrayContaining([...SET_BY_DEV_LOCAL]));
    expect(BLOCK_START).toBeGreaterThanOrEqual(0);
  });

  it("lists every setting the code reads, once each", () => {
    const wrong = LISTED.flatMap((name) => (linesFor(name).length === 1 ? [] : [{ name, lines: linesFor(name).length }]));
    expect(wrong).toEqual([]);
  });

  it("lists no media or AWS setting the code doesn't read", () => {
    expect(namesOf(SETTING_LINES).filter((name) => !READ_BY_CODE.includes(name))).toEqual([]);
  });

  it("names in its comments only settings the code reads", () => {
    expect(unreadNamesInComments(LINES)).toEqual([]);
  });

  it('writes every setting line as a commented "# NAME=value"', () => {
    expect(nonCanonicalLines(LINES)).toEqual([]);
  });

  it("warns against setting what npm run dev:local sets, and never sets it", () => {
    expect(SET_BY_DEV_LOCAL.flatMap((name) => linesFor(name).map(({ line }) => `${name} on line ${line}`))).toEqual([]);
    expect(SET_BY_DEV_LOCAL.filter((name) => !LINES.some((line) => line.startsWith("#") && line.includes(name) && /never/i.test(line))))
      .toEqual([]);
  });

  it("fills in no secret, access key id, account id or real resource name", () => {
    expect(publicFileProblems(LINES)).toEqual([]);
  });
});

describe(".env.example: what the block says, held to the code", () => {
  it("starts from made-up settings the code accepts", () => {
    expect(problemsFor(TEST_SETTINGS_ENV)).toEqual([]);
  });

  it("names the settings every media route needs, as the code refuses them when unset", () => {
    const required = requiredByCode();
    expect(required).toContain("MEDIA_ENV");
    expect(namesIn(/every media route, uploads included, needs ([^.]+)\./.exec(PROSE)?.[1] ?? "")).toEqual(required);
  });

  it("names the settings with defaults, and gives each its default in the example line and its comment", () => {
    const required = requiredByCode();
    const defaulted = LISTED.filter((name) => !required.includes(name) && !NEITHER.includes(name));
    expect(namesIn(/These have defaults: ([^.]+)\./.exec(PROSE)?.[1] ?? "")).toEqual(defaulted);
    const example = (name: string): string => linesFor(name)[0]?.value ?? "";
    expect(defaulted.filter((name) => !isDeepStrictEqual(configWith(name, example(name)), configWith(name, undefined)))).toEqual([]);
    expect(defaulted.filter((name) => !statesDefault(example(name)).test(commentFor(name)))).toEqual([]);
  });

  it("gives MEDIA_RESIDENCY's values as residency.ts reads them, with its default in the example line", () => {
    const example = linesFor("MEDIA_RESIDENCY")[0]?.value;
    const withPipeline = (pipeline: string, value: string | undefined): MediaEnv => ({ MEDIA_PIPELINE: pipeline, MEDIA_RESIDENCY: value });
    expect(example).toBeDefined();
    // The default itself, in the code's word for unset: an empty value, or another that only reads
    // the same, would hide it. Compared, not shown, so a failure never prints what the line holds.
    expect(example === mediaResidency(withPipeline("on", undefined))).toBe(true);
    expect(mediaResidency(withPipeline("on", example))).toBe(mediaResidency(withPipeline("on", undefined)));
    expect(mediaResidency(withPipeline("on", undefined))).toBe("us-only");
    expect([mediaResidency(withPipeline("on", "off")), mediaResidency(withPipeline("on", "global"))]).toEqual(["off", "us-only"]);
    expect(mediaResidency(withPipeline("off", example))).toBeNull();
    expect(unsaid(commentFor("MEDIA_RESIDENCY"), ["us-only (the default) or off", "Any other value counts as us-only"])).toEqual([]);
  });

  it("says what us-only turns off, and that the rule waits for lecture video, never in production for now (L11)", () => {
    const comment = commentFor("MEDIA_RESIDENCY");
    expect(unsaid(comment, ["no Auphonic tidy-up", "nor its demo", "posts no video to YouTube", "connects no channel", "never in production for now"])).toEqual([]);
    // A boolean, so a failure never prints what the comment holds.
    expect(comment.includes("decides one thing")).toBe(false);
    expect(mediaResidency({ MEDIA_PIPELINE: "on", NODE_ENV: "production" })).toBeNull();
    expect(mediaResidency({ MEDIA_PIPELINE: "on", NODE_ENV: "development" })).toBe("us-only");
  });

  it("gives each number's bounds as the code checks them", () => {
    const numeric = LISTED.filter((name) => /^\d+$/.test(linesFor(name)[0]?.value ?? ""));
    expect(numeric).toEqual(["MEDIA_MAX_DURATION_SECONDS", "MEDIA_MAX_UPLOAD_BYTES", "MEDIA_PLAYBACK_URL_TTL_SECONDS"]);
    const unstated = numeric.filter((name) => {
      const [, min, max] = /from (\d+) to (\d+)/.exec(reasonFor(name, "x")) ?? [];
      return min === undefined || !new RegExp(`\\b${min}\\b[^.]*\\bto ${max}\\b`).test(commentFor(name));
    });
    expect(unstated).toEqual([]);
  });

  it("gives the Regions and the label rule in the code's words", () => {
    expect(unsaid(commentFor("AWS_REGION"), [REGION_RULE.replace(/^must be /, "")])).toEqual([]);
    expect(unsaid(commentFor("MEDIA_ENV"), [LABEL_RULE.replace(/^must be /, "")])).toEqual([]);
  });

  it("says the token secret counts its bytes as written and must differ from the session secrets, as the code checks", () => {
    const comment = commentFor(TOKEN_SECRET);
    const bytes = Number(/at least (\d+) bytes/.exec(reasonFor(TOKEN_SECRET, "short"))?.[1]);
    expect(bytes).toBeGreaterThan(0);
    expect(unsaid(comment, [`At least ${bytes} bytes as written`, "not base64-decoded"])).toEqual([]);
    // As written: that many plain letters pass, though base64-decoded they would be fewer bytes.
    expect(variablesFor(withSetting(TOKEN_SECRET, "a".repeat(bytes)))).toEqual([]);
    expect(variablesFor(withSetting(TOKEN_SECRET, "a".repeat(bytes - 1)))).toEqual([TOKEN_SECRET]);
    const sessionSecrets = ["NEXTAUTH_SECRET", "SESSION_SECRET"];
    const unchecked = sessionSecrets.filter((name) => !comment.includes(name)
      || !variablesFor({ ...TEST_SETTINGS_ENV, [name]: TEST_SETTINGS_ENV[TOKEN_SECRET] }).includes(TOKEN_SECRET));
    expect(unchecked).toEqual([]);
  });

  it("says the wrap secrets take no spaces and decode to the code's length", () => {
    const bytes = Number(/exactly (\d+) bytes/.exec(reasonFor(WRAP_SECRETS, Buffer.alloc(16, 1).toString("base64")))?.[1]);
    expect(bytes).toBeGreaterThan(0);
    expect(unsaid(commentFor(WRAP_SECRETS), [`exactly ${bytes} random bytes`, "comma-separated with no spaces"])).toEqual([]);
    expect(variablesFor(withSetting(WRAP_SECRETS, `${TEST_WRAP_SECRET},${TEST_OLD_WRAP_SECRET}`))).toEqual([]);
    expect(variablesFor(withSetting(WRAP_SECRETS, `${TEST_WRAP_SECRET}, ${TEST_OLD_WRAP_SECRET}`))).toEqual([WRAP_SECRETS]);
  });

  it("says the duration cap cuts videos the code's margin past it, and holds until the app restarts", () => {
    const margin = plural(LECTURE_V1_CLIP_MARGIN_SECONDS, "second");
    const phrases = [`cuts the video ${margin} past it`, `cut ${margin} past the old limit`, "keeps the value until it restarts"];
    expect(unsaid(commentFor("MEDIA_MAX_DURATION_SECONDS"), phrases)).toEqual([]);
    resetMediaSettingsForTests();
    try {
      const first = getMediaSettings(withSetting("MEDIA_MAX_DURATION_SECONDS", "100"));
      const later = getMediaSettings(withSetting("MEDIA_MAX_DURATION_SECONDS", "200"));
      expect([first?.media.maxDurationSeconds, later?.media.maxDurationSeconds]).toEqual([100, 100]);
    } finally {
      resetMediaSettingsForTests();
    }
  });

  it("says an edit over a lowered cap fails on its own, while the live video stays (E1)", () => {
    const phrases = ["an edit over the new limit fails on its own", "the live video and its original stay"];
    expect(unsaid(commentFor("MEDIA_MAX_DURATION_SECONDS"), phrases)).toEqual([]);
  });

  it("says what MEDIA_CAPTIONS does: upload adds a tutor's file the playback session lists, and auto also makes English captions with Transcribe, where the tutor's file wins (5.3b)", () => {
    const comment = commentFor("MEDIA_CAPTIONS");
    const phrases = [
      "upload lets tutors add a .vtt or .srt file to a ready lecture video", "the lesson's playback session lists it for the player",
      "auto also makes English captions with Amazon Transcribe once a video is ready", "a tutor's own English (en) file always wins",
      "English (United Kingdom) counts as another language",
      "only once the account's AI services opt-out is in force",
    ];
    expect(unsaid(comment, phrases)).toEqual([]);
    // Booleans, so a failure never prints what the comment holds.
    expect([comment.includes("auto does the same for now"), comment.includes("come later")]).toEqual([false, false]);
    expect(comment.includes("nothing uses it")).toBe(false);
  });

  it("says what MEDIA_CAPTION_TRANSLATE does, when on works, what it needs from AWS and that its cap is per database, as the code reads it (FB-LANGS)", () => {
    const name = "MEDIA_CAPTION_TRANSLATE";
    const comment = commentFor(name);
    const phrases = [
      "off (the default) or on",
      `works only with MEDIA_CAPTIONS set to auto and AWS_REGION set to ${TRANSLATE_REGION}`,
      "otherwise it stays off and the server log says so",
      `translate:TranslateText in ${TRANSLATE_REGION}`,
      "counted per database",
      "AI services opt-out",
      "Restart the server",
    ];
    expect(unsaid(comment, phrases)).toEqual([]);
    // Its prose names the other settings with "set to", never as NAME=value or NAME: value, which
    // would read as a setting line that isn't the canonical one. A boolean, so a failure shows no text.
    expect(SETS_A_SETTING.test(comment)).toBe(false);
    // Held to the code: on beside auto in Translate's Region is on; beside another mode or Region it
    // reads as off and nothing is refused; any other value is refused by name.
    const western: MediaEnv = {
      AWS_REGION: "us-west-2",
      MEDIA_KMS_KEY_ARN: String(TEST_MEDIA_ENV.MEDIA_KMS_KEY_ARN).replace(`:${TRANSLATE_REGION}:`, ":us-west-2:"),
      MEDIACONVERT_QUEUE_ARN: String(TEST_MEDIA_ENV.MEDIACONVERT_QUEUE_ARN).replace(`:${TRANSLATE_REGION}:`, ":us-west-2:"),
    };
    const translates = (changes: MediaEnv): boolean => loadMediaConfig({ ...TEST_MEDIA_ENV, ...changes, [name]: "on" }).translateCaptions;
    expect(TEST_MEDIA_ENV.AWS_REGION).toBe(TRANSLATE_REGION);
    expect([translates({ MEDIA_CAPTIONS: "auto" }), translates({ MEDIA_CAPTIONS: "upload" }), translates({ ...western, MEDIA_CAPTIONS: "auto" })])
      .toEqual([true, false, false]);
    expect(variablesFor({ ...TEST_SETTINGS_ENV, [name]: "on" })).toEqual([]);
    expect(variablesFor({ ...TEST_SETTINGS_ENV, ...western, MEDIA_CAPTIONS: "auto", [name]: "on" })).toEqual([]);
    expect(variablesFor({ ...TEST_SETTINGS_ENV, [name]: "true" })).toEqual([name]);
  });

  it("says the AWS key or profile is checked only for being set together, as the code checks them", () => {
    expect(unsaid(PROSE, ["the app checks only that both aren't set"])).toEqual([]);
    // No key or profile is needed to pass, and a key's form isn't checked: AWS finds a bad one.
    expect(NEITHER.filter((name) => name.startsWith("AWS_") && TEST_SETTINGS_ENV[name] !== undefined)).toEqual([]);
    expect(problemsFor(TEST_SETTINGS_ENV)).toEqual([]);
    expect(variablesFor({ ...TEST_SETTINGS_ENV, AWS_ACCESS_KEY_ID: "placeholder" })).toEqual([]);
    expect(variablesFor({ ...TEST_SETTINGS_ENV, AWS_PROFILE: "laptop", AWS_ACCESS_KEY_ID: "placeholder" })).toEqual(["AWS_PROFILE"]);
  });

  it("puts the buckets and the KMS key in AWS_REGION, and the key in the buckets' account, as the code uses them", () => {
    expect(unsaid(commentFor("MEDIA_ORIGINALS_BUCKET"), ["S3 buckets in AWS_REGION"])).toEqual([]);
    expect(unsaid(commentFor("MEDIA_KMS_KEY_ARN"), ["in AWS_REGION and in the buckets' own account"])).toEqual([]);
    const region = String(TEST_SETTINGS_ENV.AWS_REGION);
    const kmsKeyArn = String(TEST_SETTINGS_ENV.MEDIA_KMS_KEY_ARN);
    expect(mediaCspHosts(TEST_SETTINGS_ENV).connect).toEqual([
      `https://${TEST_SETTINGS_ENV.MEDIA_ORIGINALS_BUCKET}.s3.${region}.amazonaws.com`,
      `https://${TEST_SETTINGS_ENV.MEDIA_DELIVERY_BUCKET}.s3.${region}.amazonaws.com`,
    ]);
    expect(variablesFor(withSetting("MEDIA_KMS_KEY_ARN", kmsKeyArn.replace(`:${region}:`, ":us-west-2:")))).toEqual(["MEDIA_KMS_KEY_ARN"]);
    // 111122223333 is the account in the made-up key's ARN (fixtures/config.ts).
    expect(expectedBucketOwner({ kmsKeyArn })).toBe("111122223333");
  });

  it("lists the hosts the dev guard allows", () => {
    const hosts = ["localhost", "127.0.0.1", "[::1]"];
    expect(unsaid(PROSE, [`only for requests addressed to ${hosts.slice(0, -1).join(", ")} or ${hosts.at(-1)}`])).toEqual([]);
    const devServer: Env = { NODE_ENV: "development", MEDIA_DEV_LOOPBACK: "1" };
    const allowed = (host: string, env: Env = devServer): boolean => mediaRequestAllowed({ headers: new Headers({ host }) }, env);
    expect(hosts.filter((host) => !allowed(`${host}:3000`))).toEqual([]);
    expect(allowed("lecture.test:3000")).toBe(false);
    expect(allowed("localhost:3000", { NODE_ENV: "development" })).toBe(false);
  });

  it("says lecture video must stay off in production for now, as the code refuses it (L11)", () => {
    // The scope, the reason, the refusal and the log line, each found once in the block.
    const phrases = [
      'In production (NODE_ENV "production") lecture video must stay off for now',
      "until per-account quotas on video processing exist",
      '"on" is refused there like a bad setting (the media routes answer 503)',
      "the server log names MEDIA_PIPELINE",
    ];
    expect(unsaid(PROSE, phrases)).toEqual([]);
    expect(variablesFor({ ...TEST_SETTINGS_ENV, NODE_ENV: "production" })).toEqual(["MEDIA_PIPELINE"]);
    expect(variablesFor({ ...TEST_SETTINGS_ENV, NODE_ENV: "development" })).toEqual([]);
  });

  it("says to open localhost, since dev:local binds the 127.0.0.1 that Next prints", () => {
    const { args } = devLocalCommand({});
    const at = args.indexOf("--hostname");
    expect(args.slice(at, at + 2)).toEqual(["--hostname", "127.0.0.1"]);
    const phrases = ["listens on 127.0.0.1 alone", "Open http://localhost:3000, not the http://127.0.0.1:3000 that Next prints"];
    expect(unsaid(PROSE, phrases)).toEqual([]);
  });
});
